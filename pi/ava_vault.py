#!/usr/bin/env python3
"""Ava Vault: file storage on a Raspberry Pi (or any Linux box) that Ava can search, read, organize and save to.

Runs as a small HTTPS service on your home network (port 47200). Only devices paired with a one-time code can use it:
each gets its own key, and only a hash of it is stored here. Nothing is ever deleted outright: "delete" moves files to
.ava-trash, which is emptied after 30 days.

  ava_vault.py serve   [--config /var/lib/ava-vault/config.json]   run the service (systemd does this)
  ava_vault.py pair    [--config …]                                  print a new pairing code (valid 30 min)
  ava_vault.py status  [--config …]                                  storage folder, paired devices, disk space
  ava_vault.py unpair NAME_OR_ID [--config …]                        remove a paired device

Python 3.9+ standard library only. PDFs are read with pdftotext (poppler-utils) when it's installed.
"""
import argparse
import base64
import hashlib
import hmac
import json
import os
import re
import secrets
import shutil
import socket
import ssl
import subprocess
import sys
import threading
import time
import urllib.parse
import zipfile
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

VERSION = "1.1.1"
DEFAULT_CONFIG = "/var/lib/ava-vault/config.json"
TRASH = ".ava-trash"
TRASH_DAYS = 30
CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"
TEXT_EXT = {
    ".txt", ".md", ".markdown", ".csv", ".tsv", ".json", ".yaml", ".yml", ".xml", ".html", ".htm", ".css", ".js", ".ts",
    ".py", ".sh", ".ini", ".cfg", ".conf", ".log", ".toml", ".sql", ".c", ".h", ".cpp", ".cs", ".java", ".go", ".rs",
    ".rb", ".php", ".srt", ".vtt", ".tex", ".rtf", ".env.example", ".ps1", ".bat",
}
IMAGE_MIME = {".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp"}
READ_CHARS = 40_000
MAX_JSON = 1_000_000
MAX_NOTE = 30_000_000
NOTES = "Notes"
NOTE_EXT = ".avanote"


def now_iso():
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def sha256(s):
    return hashlib.sha256(s.encode()).hexdigest()


# ---- configuration ----------------------------------------------------------------------------------------------

class Config:
    """config.json: storage folder, port, name, paired devices (token hashes) and the current pairing code."""

    def __init__(self, path):
        self.path = path
        self.lock = threading.Lock()
        self._data = None
        self._mtime = 0

    def load(self):
        with self.lock:
            try:
                m = os.stat(self.path).st_mtime
            except FileNotFoundError:
                m = 0
            if self._data is None or m != self._mtime:
                try:
                    with open(self.path, encoding="utf-8") as f:
                        self._data = json.load(f)
                except FileNotFoundError:
                    self._data = {}
                self._mtime = m
                d = self._data
                d.setdefault("root", "/srv/ava-vault")
                d.setdefault("port", 47200)
                d.setdefault("name", socket.gethostname())
                d.setdefault("devices", [])
            return self._data

    def save(self, data):
        with self.lock:
            tmp = self.path + ".tmp"
            fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
            with os.fdopen(fd, "w", encoding="utf-8") as f:
                json.dump(data, f, indent=1)
            os.replace(tmp, self.path)
            self._data = data
            self._mtime = os.stat(self.path).st_mtime

    @property
    def dir(self):
        return os.path.dirname(os.path.abspath(self.path))


def cert_paths(cfg):
    return os.path.join(cfg.dir, "cert.pem"), os.path.join(cfg.dir, "key.pem")


def cert_fingerprint(cert_file):
    with open(cert_file, encoding="ascii") as f:
        der = ssl.PEM_cert_to_DER_cert(f.read())
    return hashlib.sha256(der).hexdigest()


def new_pair_code(cfg, minutes=30):
    """A one-time code: 8 random characters, then the start of the certificate's fingerprint so Ava can check it's
    talking to this Pi (and not something pretending to be it on the network)."""
    data = cfg.load()
    code = "".join(secrets.choice(CODE_ALPHABET) for _ in range(8))
    fp = cert_fingerprint(cert_paths(cfg)[0])[:6]
    data["pair"] = {"hash": sha256(code), "until": time.time() + minutes * 60}
    cfg.save(data)
    return f"{code[:4]}-{code[4:]}-{fp}"


# ---- paths -------------------------------------------------------------------------------------------------------

class PathError(Exception):
    pass


def clean_rel(rel):
    """A path inside the storage folder, as 'a/b/c' (no leading slash, no '..', no empty or odd parts)."""
    rel = (rel or "").replace("\\", "/").strip()
    parts = []
    for p in rel.split("/"):
        if p in ("", "."):
            continue
        if p == ".." or "\x00" in p or len(p) > 255:
            raise PathError("That path isn't allowed.")
        parts.append(p)
    return "/".join(parts)


def resolve(root, rel, must_exist=True):
    """The real path for rel, which must stay inside root (symlinks pointing outside are refused)."""
    rel = clean_rel(rel)
    root_real = os.path.realpath(root)
    full = os.path.join(root_real, rel) if rel else root_real
    real = os.path.realpath(full)
    if real != root_real and not real.startswith(root_real + os.sep):
        raise PathError("That path leads outside the storage folder.")
    if must_exist and not os.path.lexists(full):
        raise PathError(f"Nothing at '{rel or '/'}'.")
    return real, rel


def safe_name(name):
    name = (name or "").replace("\\", "/").split("/")[-1]
    name = re.sub(r'[\x00-\x1f<>:"|?*]', "", name).strip().lstrip(".")
    return name[:200] or "file"


def free_name(path):
    """path, or 'name (2).ext' etc. if it's taken."""
    if not os.path.lexists(path):
        return path
    base, ext = os.path.splitext(path)
    for i in range(2, 10_000):
        p = f"{base} ({i}){ext}"
        if not os.path.lexists(p):
            return p
    raise PathError("Too many files with that name.")


def entry(root_real, full, name=None):
    st = os.stat(full, follow_symlinks=False)
    is_dir = os.path.isdir(full) and not os.path.islink(full)
    rel = os.path.relpath(full, root_real).replace(os.sep, "/")
    return {
        "name": name or os.path.basename(full), "path": "" if rel == "." else rel,
        "type": "dir" if is_dir else ("link" if os.path.islink(full) else "file"),
        "size": 0 if is_dir else st.st_size,
        "mtime": datetime.fromtimestamp(st.st_mtime, timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
    }


# ---- search index -----------------------------------------------------------------------------------------------

class Index:
    """File names under the storage folder, rescanned every 10 minutes and after changes (names only; searching
    inside files reads them on demand)."""

    def __init__(self, cfg):
        self.cfg = cfg
        self.items = []
        self.ready = False
        self.dirty = threading.Event()
        self.scanned = 0.0

    def start(self):
        threading.Thread(target=self.loop, daemon=True).start()

    def loop(self):
        while True:
            try:
                self.scan()
                purge_trash(self.cfg.load()["root"])
            except Exception as e:  # keep the service up whatever the disk does
                print("index:", e, file=sys.stderr)
            self.dirty.wait(600)
            self.dirty.clear()
            time.sleep(2)  # gather bursts of changes

    def scan(self):
        root = os.path.realpath(self.cfg.load()["root"])
        items = []
        for dirpath, dirnames, filenames in os.walk(root):
            dirnames[:] = [d for d in dirnames if not (dirpath == root and d == TRASH) and d != "lost+found"]
            rel_dir = os.path.relpath(dirpath, root).replace(os.sep, "/")
            rel_dir = "" if rel_dir == "." else rel_dir
            for n in dirnames:
                rel = f"{rel_dir}/{n}" if rel_dir else n
                items.append((rel.lower(), rel, True, 0, 0.0))
            for n in filenames:
                rel = f"{rel_dir}/{n}" if rel_dir else n
                try:
                    st = os.stat(os.path.join(dirpath, n))
                except OSError:
                    continue
                items.append((rel.lower(), rel, False, st.st_size, st.st_mtime))
        self.items = items
        self.ready = True
        self.scanned = time.time()

    def search(self, q, under="", limit=50, kind=""):
        words = [w for w in re.split(r"\s+", q.lower().strip()) if w]
        under = clean_rel(under).lower()
        out = []
        for low, rel, is_dir, size, mtime in self.items:
            if under and not (low == under or low.startswith(under + "/")):
                continue
            if kind == "dir" and not is_dir or kind == "file" and is_dir:
                continue
            name = low.rsplit("/", 1)[-1]
            if not all(w in low for w in words):
                continue
            score = sum(3 if w in name else 1 for w in words) + (2 if words and name.startswith(words[0]) else 0)
            out.append((score, mtime, rel, is_dir, size))
        out.sort(key=lambda x: (-x[0], -x[1]))
        return [
            {"path": r, "type": "dir" if d else "file", "size": s,
             "mtime": datetime.fromtimestamp(m, timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ") if m else None}
            for _, m, r, d, s in out[:limit]
        ], len(out)


def is_texty(path):
    ext = os.path.splitext(path)[1].lower()
    return ext in TEXT_EXT or os.path.basename(path).lower() in ("readme", "license", "makefile", "dockerfile")


def content_search(cfg, index, q, under="", limit=30, budget=8.0):
    """Search inside text files (and PDFs/Word files when there's time), newest first, for up to `budget` seconds."""
    root = os.path.realpath(cfg.load()["root"])
    words = [w for w in re.split(r"\s+", q.lower().strip()) if w]
    if not words:
        return [], True
    under = clean_rel(under).lower()
    files = [it for it in index.items if not it[2] and it[3] <= 20_000_000 and (not under or it[0].startswith(under + "/") or it[0] == under)]
    files.sort(key=lambda it: -it[4])
    t0, out, done = time.time(), [], True
    for low, rel, _, size, _ in files:
        if time.time() - t0 > budget:
            done = False
            break
        ext = os.path.splitext(low)[1]
        if not (is_texty(low) and size <= 2_000_000 or ext in (".pdf", ".docx")):
            continue
        try:
            text = extract_text(os.path.join(root, rel), max_chars=400_000)["text"]
        except Exception:
            continue
        tl = text.lower()
        if all(w in tl for w in words):
            i = tl.find(words[0])
            snippet = re.sub(r"\s+", " ", text[max(0, i - 80): i + 160]).strip()
            out.append({"path": rel, "size": size, "snippet": snippet})
            if len(out) >= limit:
                break
    return out, done


# ---- reading -----------------------------------------------------------------------------------------------------

def extract_text(full, max_chars=READ_CHARS * 20):
    ext = os.path.splitext(full)[1].lower()
    if ext == ".pdf":
        exe = shutil.which("pdftotext")
        if not exe:
            raise ValueError("Reading PDFs needs pdftotext on the Pi: sudo apt install poppler-utils")
        r = subprocess.run([exe, "-layout", "-l", "200", "-enc", "UTF-8", full, "-"], capture_output=True, timeout=60)
        return {"kind": "pdf", "text": r.stdout.decode("utf-8", "replace")[:max_chars]}
    if ext == ".docx":
        with zipfile.ZipFile(full) as z:
            xml = z.read("word/document.xml").decode("utf-8", "replace")
        xml = re.sub(r"</w:p>", "\n", xml)
        xml = re.sub(r"<w:tab/>", "\t", xml)
        text = re.sub(r"<[^>]+>", "", xml)
        for a, b in (("&amp;", "&"), ("&lt;", "<"), ("&gt;", ">"), ("&quot;", '"'), ("&apos;", "'")):
            text = text.replace(a, b)
        return {"kind": "docx", "text": text[:max_chars]}
    with open(full, "rb") as f:
        raw = f.read(max_chars * 4)
    if b"\x00" in raw[:8000]:
        raise ValueError("That's not a text file.")
    return {"kind": "text", "text": raw.decode("utf-8", "replace")[:max_chars]}


# ---- trash -------------------------------------------------------------------------------------------------------

def to_trash(root, rel):
    root_real = os.path.realpath(root)
    full, rel = resolve(root, rel)
    if not rel or rel == TRASH or rel.startswith(TRASH + "/"):
        raise PathError("That can't go to the trash.")
    day = datetime.now().strftime("%Y-%m-%d")
    dest = free_name(os.path.join(root_real, TRASH, day, rel))
    os.makedirs(os.path.dirname(dest), exist_ok=True)
    os.rename(full, dest)
    trel = os.path.relpath(dest, root_real).replace(os.sep, "/")
    with open(dest + ".ava-trash.json", "w") as f:  # where it came from, for restoring
        json.dump({"from": rel, "at": now_iso()}, f)
    return trel


def restore(root, trel):
    root_real = os.path.realpath(root)
    full, trel = resolve(root, trel)
    if not trel.startswith(TRASH + "/") or trel.endswith(".ava-trash.json"):
        raise PathError("That isn't in the trash.")
    meta_file = full + ".ava-trash.json"
    try:
        with open(meta_file) as f:
            orig = json.load(f)["from"]
    except Exception:
        orig = "/".join(trel.split("/")[2:])
    dest_full, orig = resolve(root, orig, must_exist=False)
    dest_full = free_name(dest_full)
    os.makedirs(os.path.dirname(dest_full), exist_ok=True)
    os.rename(full, dest_full)
    try:
        os.remove(meta_file)
    except OSError:
        pass
    return os.path.relpath(dest_full, root_real).replace(os.sep, "/")


def purge_trash(root):
    t = os.path.join(os.path.realpath(root), TRASH)
    if not os.path.isdir(t):
        return
    cutoff = time.time() - TRASH_DAYS * 86400
    for day in os.listdir(t):
        p = os.path.join(t, day)
        try:
            if re.fullmatch(r"\d{4}-\d{2}-\d{2}", day) and datetime.strptime(day, "%Y-%m-%d").timestamp() < cutoff:
                shutil.rmtree(p)
        except Exception as e:
            print("trash purge:", e, file=sys.stderr)


# ---- the HTTP service --------------------------------------------------------------------------------------------

# ---- notes -------------------------------------------------------------------------------------------------------------
# A note is one JSON file, Notes/<folder>/<title> [<id>].avanote, plus a .md next to it (title, tags and the text of
# the pages, so search finds handwriting once Ava has read it) and page previews (<title> [<id>] p1.jpg…).
# Your ink ("pages") and Ava's marks ("ava") are kept apart: the tablet saves the first, Ava's tools the second, so
# neither overwrites the other. urev/arev count changes to each.

class Notes:
    def __init__(self, cfg):
        self.cfg = cfg
        self.lock = threading.RLock()
        self.cache = {}  # path -> (mtime, summary)

    def root(self):
        return os.path.realpath(self.cfg.load()["root"])

    def files(self):
        base = os.path.join(self.root(), NOTES)
        out = []
        for dirpath, dirnames, filenames in os.walk(base):
            dirnames[:] = [d for d in dirnames if d != TRASH]
            for n in filenames:
                if n.endswith(NOTE_EXT):
                    out.append(os.path.join(dirpath, n))
        return out

    def summary(self, full):
        st = os.stat(full)
        hit = self.cache.get(full)
        if hit and hit[0] == st.st_mtime:
            return hit[1]
        with open(full, encoding="utf-8") as f:
            n = json.load(f)
        sm = {"id": n.get("id"), "title": n.get("title", ""), "folder": n.get("folder", ""), "tags": n.get("tags", []),
              "updated": n.get("updated"), "urev": n.get("urev", 0), "arev": n.get("arev", 0), "pages": len(n.get("pages", [])),
              "marks": sum(1 for m in n.get("ava", {}).get("marks", []) if not m.get("done")),
              "path": os.path.relpath(full, self.root()).replace(os.sep, "/")}
        self.cache[full] = (st.st_mtime, sm)
        return sm

    def index(self):
        with self.lock:
            notes = []
            for f in self.files():
                try:
                    notes.append(self.summary(f))
                except Exception:
                    continue
            folders = sorted({n["folder"] for n in notes if n["folder"]})
            base = os.path.join(self.root(), NOTES)
            for dirpath, dirnames, _ in os.walk(base):  # empty folders count too
                dirnames[:] = [d for d in dirnames if d != TRASH]
                rel = os.path.relpath(dirpath, base).replace(os.sep, "/")
                if rel != "." and rel not in folders:
                    folders.append(rel)
            notes.sort(key=lambda n: n.get("updated") or "", reverse=True)
            return {"notes": notes, "folders": sorted(folders)}

    def find(self, nid):
        if not re.fullmatch(r"n[0-9a-z]{6,24}", str(nid or "")):
            raise PathError("That isn't a note id.")
        for f in self.files():
            if f.endswith(f"[{nid}]{NOTE_EXT}"):
                return f
        return None

    def load(self, nid):
        f = self.find(nid)
        if not f:
            raise PathError("That note doesn't exist (it may have been deleted).")
        with open(f, encoding="utf-8") as fh:
            return f, json.load(fh)

    def target(self, n):
        folder = clean_rel(n.get("folder", ""))
        title = safe_name(n.get("title") or "Untitled")[:80]
        rel = f"{NOTES}/{folder}/{title} [{n['id']}]{NOTE_EXT}" if folder else f"{NOTES}/{title} [{n['id']}]{NOTE_EXT}"
        full, _ = resolve(self.root(), rel, must_exist=False)
        return full

    def write(self, old, n):
        full = self.target(n)
        os.makedirs(os.path.dirname(full), exist_ok=True)
        tmp = full + ".ava-upload"
        with open(tmp, "w", encoding="utf-8") as fh:
            json.dump(n, fh, separators=(",", ":"))
        os.replace(tmp, full)
        if old and os.path.realpath(old) != os.path.realpath(full):  # renamed or moved: take the extras along
            base_old, base_new = old[: -len(NOTE_EXT)], full[: -len(NOTE_EXT)]
            for ext in [".md"] + [f" p{i}.jpg" for i in range(1, 200)]:
                if os.path.exists(base_old + ext):
                    os.replace(base_old + ext, base_new + ext)
            os.remove(old)
        self.write_md(full, n)
        return full

    def write_md(self, full, n):
        lines = [f"# {n.get('title') or 'Untitled'}", ""]
        if n.get("tags"):
            lines += ["Tags: " + ", ".join("#" + t for t in n["tags"]), ""]
        ava = n.get("ava", {})
        for t in sorted(ava.get("texts", []), key=lambda t: (t.get("page") or 0, t.get("kind") != "tidy")):
            head = {"tidy": "Typed version", "transcript": "Handwriting"}.get(t.get("kind"), "Text")
            lines += [f"## {head}" + (f" (page {t['page']})" if t.get("page") else ""), "", t.get("markdown", ""), ""]
        for m in ava.get("marks", []):
            if not m.get("done"):
                lines.append(f"- [{m.get('kind')}] page {m.get('page')}, lines {m.get('from')}-{m.get('to')}: {m.get('text')}")
        for q in ava.get("quizzes", []):
            lines += ["", "## Quiz", ""] + [f"{i + 1}. {it.get('q')}\n   Answer: {it.get('a')}" for i, it in enumerate(q.get("items", []))]
        with open(full[: -len(NOTE_EXT)] + ".md", "w", encoding="utf-8") as fh:
            fh.write("\n".join(lines) + "\n")

    def put(self, body):
        """The tablet saves your ink and the note's details. base_urev: the version it started from; if the note
        changed elsewhere since, it's refused (409) unless force is set."""
        with self.lock:
            nid = str(body.get("id") or "")
            if not re.fullmatch(r"n[0-9a-z]{6,24}", nid):
                raise PathError("That isn't a note id.")
            old = self.find(nid)
            cur = {}
            if old:
                with open(old, encoding="utf-8") as fh:
                    cur = json.load(fh)
                if not body.get("force") and int(body.get("base_urev", -1)) != int(cur.get("urev", 0)):
                    return 409, {"error": "This note was changed on another device.", "note": cur}
            n = dict(cur)
            for k in ("title", "folder", "tags", "paper", "dark", "pages"):
                if k in body:
                    n[k] = body[k]
            n["id"] = nid
            n["title"] = str(n.get("title") or "Untitled")[:120]
            n["folder"] = clean_rel(n.get("folder", ""))
            n["tags"] = [str(t)[:40] for t in (n.get("tags") or [])][:30]
            n.setdefault("created", now_iso())
            n["updated"] = now_iso()
            n["urev"] = int(cur.get("urev", 0)) + 1
            n.setdefault("arev", 0)
            n.setdefault("ava", {"marks": [], "diagrams": [], "texts": [], "quizzes": []})
            n["v"] = 1
            self.write(old, n)
            return 200, {"ok": True, "urev": n["urev"], "arev": n["arev"], "updated": n["updated"]}

    def ava(self, body):
        """Ava adds marks, diagrams, typed text or quizzes, or the user ticks a mark off (done) or removes one."""
        with self.lock:
            full, n = self.load(body.get("id"))
            a = n.setdefault("ava", {})
            for k in ("marks", "diagrams", "texts", "quizzes"):
                a.setdefault(k, [])
            add = body.get("add") or {}
            for k in ("marks", "diagrams", "texts", "quizzes"):
                for item in add.get(k, [])[:60]:
                    item = dict(item)
                    item.setdefault("id", "a" + secrets.token_hex(4))
                    item["at"] = now_iso()
                    if k == "texts" and item.get("kind") == "transcript":  # one transcript per page
                        a["texts"] = [t for t in a["texts"] if not (t.get("kind") == "transcript" and t.get("page") == item.get("page"))]
                    a[k].append(item)
            done = set(body.get("done") or [])
            for m in a["marks"]:
                if m.get("id") in done:
                    m["done"] = True
            gone = set(body.get("remove") or [])
            for k in ("marks", "diagrams", "texts", "quizzes"):
                a[k] = [x for x in a[k] if x.get("id") not in gone][-200:]
            n["arev"] = int(n.get("arev", 0)) + 1
            self.write(full, n)
            return {"ok": True, "arev": n["arev"], "ava": a}

    def delete(self, nid):
        with self.lock:
            f = self.find(nid)
            if not f:
                raise PathError("That note doesn't exist.")
            rel = os.path.relpath(f, self.root()).replace(os.sep, "/")
            base = f[: -len(NOTE_EXT)]
            extras = [os.path.relpath(base + e, self.root()).replace(os.sep, "/") for e in [".md"] + [f" p{i}.jpg" for i in range(1, 200)] if os.path.exists(base + e)]
            return [to_trash(self.cfg.load()["root"], r) for r in [rel] + extras]


class Guard:
    """Too many wrong keys or pairing codes from one address: that address waits 15 minutes."""

    def __init__(self):
        self.fails = {}
        self.locked = {}
        self.lock = threading.Lock()

    def blocked(self, ip):
        with self.lock:
            return self.locked.get(ip, 0) > time.time()

    def fail(self, ip):
        with self.lock:
            t = time.time()
            lst = [x for x in self.fails.get(ip, []) if t - x < 900] + [t]
            self.fails[ip] = lst
            if len(lst) >= 10:
                self.locked[ip] = t + 900
                self.fails.pop(ip, None)

    def ok(self, ip):
        with self.lock:
            self.fails.pop(ip, None)


class Handler(BaseHTTPRequestHandler):
    server_version = "AvaVault/" + VERSION
    protocol_version = "HTTP/1.1"
    cfg: Config = None
    index: Index = None
    guard: Guard = None
    notes: Notes = None

    def log_message(self, fmt, *args):  # quieter: only errors go to the journal
        pass

    # helpers
    def send_json(self, code, obj):
        body = json.dumps(obj).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def read_json(self, limit=MAX_JSON):
        n = int(self.headers.get("Content-Length") or 0)
        if n > limit:
            raise PathError("Request too large.")
        try:
            return json.loads(self.rfile.read(n) or b"{}")
        except ValueError:
            raise PathError("Bad request.")

    def drain(self):
        """Read and drop a request body nobody wanted (see pair_code)."""
        n = int(self.headers.get("Content-Length") or 0)
        while n > 0:
            chunk = self.rfile.read(min(n, 1 << 16))
            if not chunk:
                break
            n -= len(chunk)

    def device(self):
        auth = self.headers.get("Authorization", "")
        if not auth.startswith("Bearer "):
            return None
        h = sha256(auth[7:].strip())
        data = self.cfg.load()
        for d in data["devices"]:
            if hmac.compare_digest(d.get("hash", ""), h):
                if time.time() - d.get("seen", 0) > 3600:  # don't rewrite the config on every request
                    d["seen"] = time.time()
                    self.cfg.save(data)
                return d
        return None

    def end_headers(self):
        # The Android app (a web page from your PC's address) calls the Pi directly: allow it. Keys travel in the
        # Authorization header (never cookies), so any page without a key gets nothing.
        origin = self.headers.get("Origin")
        if origin:
            self.send_header("Access-Control-Allow-Origin", origin)
            self.send_header("Vary", "Origin")
            self.send_header("Access-Control-Expose-Headers", "Content-Range, Content-Length, Content-Disposition")
        super().end_headers()

    def do_OPTIONS(self):
        self.send_response(204)
        self.send_header("Access-Control-Allow-Methods", "GET, POST, PUT, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Authorization, Content-Type, Range")
        self.send_header("Access-Control-Max-Age", "86400")
        # Chrome asks before a page reaches a device on a private network (a Pi at home): yes.
        if self.headers.get("Access-Control-Request-Private-Network"):
            self.send_header("Access-Control-Allow-Private-Network", "true")
        self.send_header("Content-Length", "0")
        self.end_headers()

    def client_ip(self):
        ip = self.client_address[0]
        # Through Tailscale Funnel every request comes from this machine: use the address Tailscale passes on.
        if ip in ("127.0.0.1", "::1"):
            # The last entry is the one Tailscale added; anything before it came from the client and can be made up.
            fwd = self.headers.get("X-Forwarded-For", "").split(",")[-1].strip()
            if fwd:
                return fwd
        return ip

    def route(self, method):
        url = urllib.parse.urlsplit(self.path)
        q = {k: v[0] for k, v in urllib.parse.parse_qs(url.query).items()}
        p = url.path.rstrip("/") or "/"
        ip = self.client_ip()
        try:
            if p == "/info" and method == "GET":
                return self.send_json(200, self.info(public=True))
            if self.guard.blocked(ip):
                return self.send_json(429, {"error": "Too many wrong attempts. Try again in 15 minutes."})
            if p == "/pair" and method == "POST":
                return self.pair(ip)
            dev = self.device()
            if not dev:
                self.guard.fail(ip)
                if int(self.headers.get("Content-Length") or 0) <= MAX_JSON:
                    self.drain()
                return self.send_json(401, {"error": "Not paired with this Pi."})
            self.guard.ok(ip)
            handler = {
                ("GET", "/status"): lambda: self.send_json(200, self.info(public=False)),
                ("GET", "/list"): lambda: self.list(q),
                ("GET", "/search"): lambda: self.search(q),
                ("GET", "/read"): lambda: self.read(q),
                ("GET", "/download"): lambda: self.download(q),
                ("PUT", "/upload"): lambda: self.upload(q),
                ("POST", "/mkdir"): self.mkdir,
                ("POST", "/move"): self.move,
                ("POST", "/trash"): self.trash,
                ("POST", "/restore"): self.restore,
                ("POST", "/write"): self.write_text,
                ("POST", "/pair-code"): self.pair_code,
                ("GET", "/notes"): lambda: self.send_json(200, self.notes.index()),
                ("GET", "/notes/get"): lambda: self.send_json(200, self.notes.load(q.get("id"))[1]),
                ("PUT", "/notes/put"): self.note_put,
                ("POST", "/notes/ava"): lambda: self.send_json(200, self.notes.ava(self.read_json())),
                ("POST", "/notes/delete"): lambda: self.send_json(200, {"ok": True, "trash": self.notes.delete(self.read_json().get("id")), "days": TRASH_DAYS}),
                ("PUT", "/notes/preview"): lambda: self.note_preview(q),
                ("POST", "/notes/folder"): self.note_folder,
            }.get((method, p))
            if not handler:
                self.drain()
                return self.send_json(404, {"error": "Unknown request."})
            return handler()
        except PathError as e:
            return self.send_json(400, {"error": str(e)})
        except FileExistsError:
            return self.send_json(409, {"error": "Something with that name is already there."})
        except PermissionError:
            return self.send_json(403, {"error": "The Pi isn't allowed to change that file (check its owner)."})
        except (BrokenPipeError, ConnectionResetError):
            return None
        except Exception as e:
            print("error:", method, p, repr(e), file=sys.stderr)
            try:
                return self.send_json(500, {"error": f"Something went wrong on the Pi: {e}"})
            except Exception:
                return None

    def do_GET(self):
        self.route("GET")

    def do_POST(self):
        self.route("POST")

    def do_PUT(self):
        self.route("PUT")

    # requests
    def info(self, public):
        data = self.cfg.load()
        out = {"ava_vault": True, "version": VERSION, "name": data["name"]}
        if not public:
            root = data["root"]
            du = shutil.disk_usage(root)
            out.update({"root": root, "free": du.free, "total": du.total, "used": du.used, "indexed": len(self.index.items),
                        "pdf": bool(shutil.which("pdftotext")), "public_url": data.get("public_url") or None,
                        "devices": [{"id": d["id"], "name": d["name"], "created": d.get("created")} for d in data["devices"]]})
        return out

    def pair(self, ip):
        b = self.read_json()
        data = self.cfg.load()
        # The secret is the first 8 characters; the rest is the certificate check Ava already did.
        code = re.sub(r"[^A-Z0-9]", "", str(b.get("code", "")).upper())[:8]
        pr = data.get("pair")
        if not pr or time.time() > pr.get("until", 0) or not hmac.compare_digest(pr.get("hash", ""), sha256(code)):
            self.guard.fail(ip)
            return self.send_json(403, {"error": "That pairing code is wrong or expired. Make a new one on the Pi: sudo ava-vault pair"})
        token = secrets.token_urlsafe(32)
        dev = {"id": secrets.token_hex(4), "name": str(b.get("device") or "Ava")[:60], "hash": sha256(token), "created": now_iso(), "seen": time.time()}
        data["devices"].append(dev)
        data.pop("pair", None)
        self.cfg.save(data)
        print(f"paired: {dev['name']} ({dev['id']})", file=sys.stderr)
        return self.send_json(200, {"token": token, "id": dev["id"], "name": data["name"]})

    def root(self):
        return self.cfg.load()["root"]

    def list(self, q):
        full, rel = resolve(self.root(), q.get("path", ""))
        if not os.path.isdir(full):
            raise PathError("That's a file, not a folder.")
        root_real = os.path.realpath(self.root())
        items = []
        names = sorted(os.listdir(full), key=str.lower)
        for n in names:
            if not rel and n == TRASH and q.get("trash") != "1":
                continue
            if n.endswith(".ava-trash.json") or n.endswith(".ava-upload"):
                continue
            try:
                items.append(entry(root_real, os.path.join(full, n)))
            except OSError:
                continue
        items.sort(key=lambda e: (e["type"] != "dir", e["name"].lower()))
        limit = min(int(q.get("limit", 2000)), 5000)
        return self.send_json(200, {"path": rel, "items": items[:limit], "total": len(items)})

    def search(self, q):
        query = q.get("q", "")
        if not query.strip():
            raise PathError("Search for something.")
        limit = min(int(q.get("limit", 50)), 500)
        if q.get("content") == "1":
            hits, done = content_search(self.cfg, self.index, query, q.get("path", ""), limit=min(limit, 100))
            return self.send_json(200, {"items": hits, "complete": done, "indexed": len(self.index.items)})
        hits, total = self.index.search(query, q.get("path", ""), limit, q.get("type", ""))
        return self.send_json(200, {"items": hits, "total": total, "ready": self.index.ready, "indexed": len(self.index.items)})

    def read(self, q):
        full, rel = resolve(self.root(), q.get("path", ""))
        if os.path.isdir(full):
            raise PathError("That's a folder. List it instead.")
        size = os.path.getsize(full)
        ext = os.path.splitext(full)[1].lower()
        if ext in IMAGE_MIME:
            if size > 15_000_000:
                raise PathError("That image is too big to look at (over 15 MB).")
            with open(full, "rb") as f:
                return self.send_json(200, {"kind": "image", "path": rel, "size": size, "mime": IMAGE_MIME[ext], "data": base64.b64encode(f.read()).decode()})
        try:
            r = extract_text(full)
        except ValueError as e:
            return self.send_json(200, {"kind": "binary", "path": rel, "size": size, "text": "", "note": str(e)})
        offset = max(0, int(q.get("offset", 0)))
        chunk = r["text"][offset: offset + READ_CHARS]
        nxt = offset + len(chunk)
        return self.send_json(200, {"kind": r["kind"], "path": rel, "size": size, "text": chunk, "total": len(r["text"]), "next": nxt if nxt < len(r["text"]) else None})

    def download(self, q):
        full, rel = resolve(self.root(), q.get("path", ""))
        if os.path.isdir(full):
            raise PathError("That's a folder.")
        size = os.path.getsize(full)
        start, end = 0, size - 1
        rng = re.match(r"bytes=(\d*)-(\d*)$", self.headers.get("Range", ""))
        if rng and size:
            a, b = rng.groups()
            if a:
                start, end = int(a), min(int(b) if b else size - 1, size - 1)
            elif b:
                start = max(0, size - int(b))
            if start > end:
                self.send_response(416)
                self.send_header("Content-Range", f"bytes */{size}")
                self.send_header("Content-Length", "0")
                self.end_headers()
                return
        n = end - start + 1 if size else 0
        self.send_response(206 if rng and size else 200)
        self.send_header("Content-Type", "application/octet-stream")
        self.send_header("Content-Length", str(n))
        self.send_header("Accept-Ranges", "bytes")
        self.send_header("Content-Disposition", "attachment; filename*=UTF-8''" + urllib.parse.quote(os.path.basename(full)))
        if rng and size:
            self.send_header("Content-Range", f"bytes {start}-{end}/{size}")
        self.end_headers()
        with open(full, "rb") as f:
            f.seek(start)
            left = n
            while left > 0:
                buf = f.read(min(1 << 20, left))
                if not buf:
                    break
                self.wfile.write(buf)
                left -= len(buf)

    def upload(self, q):
        """PUT the raw file. path = the folder; name = the file name. Never overwrites unless overwrite=1."""
        n = int(self.headers.get("Content-Length") or -1)
        if n < 0:
            raise PathError("Uploads need a Content-Length.")
        folder, frel = resolve(self.root(), q.get("path", ""))
        if not os.path.isdir(folder):
            raise PathError("Upload into a folder.")
        free = shutil.disk_usage(folder).free
        if n > free - 500_000_000:
            raise PathError("Not enough space on the Pi's drive for that file.")
        dest = os.path.join(folder, safe_name(q.get("name")))
        if q.get("overwrite") != "1":
            dest = free_name(dest)
        tmp = dest + f".{secrets.token_hex(3)}.ava-upload"
        try:
            with open(tmp, "wb") as f:
                left = n
                while left > 0:
                    buf = self.rfile.read(min(1 << 20, left))
                    if not buf:
                        raise PathError("The upload stopped partway.")
                    f.write(buf)
                    left -= len(buf)
                f.flush()
                os.fsync(f.fileno())
            os.replace(tmp, dest)
        finally:
            if os.path.exists(tmp):
                os.remove(tmp)
        self.index.dirty.set()
        return self.send_json(200, {"ok": True, "item": entry(os.path.realpath(self.root()), dest)})

    def write_text(self):
        b = self.read_json()
        folder_rel, _, name = clean_rel(b.get("path", "")).rpartition("/")
        folder, _ = resolve(self.root(), folder_rel, must_exist=False)
        os.makedirs(folder, exist_ok=True)
        dest = os.path.join(folder, safe_name(name))
        if not b.get("overwrite"):
            dest = free_name(dest)
        text = str(b.get("text", ""))
        with open(dest + ".ava-upload", "w", encoding="utf-8") as f:
            f.write(text)
        os.replace(dest + ".ava-upload", dest)
        self.index.dirty.set()
        return self.send_json(200, {"ok": True, "item": entry(os.path.realpath(self.root()), dest)})

    def pair_code(self):
        """A paired device (Ava on the PC) asks for a one-time code to pair another one (the tablet)."""
        self.read_json()  # read the (empty) body: closing with unread data makes the connection reset
        code = new_pair_code(self.cfg, minutes=10)
        data = self.cfg.load()
        return self.send_json(200, {"code": code, "public_url": data.get("public_url") or None, "name": data["name"]})

    def note_put(self):
        code, out = self.notes.put(self.read_json(MAX_NOTE))
        self.index.dirty.set()
        return self.send_json(code, out)

    def note_preview(self, q):
        """A page picture (JPEG) next to the note, for browsing on the PC and for Ava."""
        f = self.notes.find(q.get("id"))
        if not f:
            raise PathError("That note doesn't exist.")
        page = int(q.get("page", 1))
        if not 1 <= page <= 199:
            raise PathError("Bad page number.")
        n = int(self.headers.get("Content-Length") or 0)
        if not 0 < n <= 5_000_000:
            raise PathError("Pictures up to 5 MB.")
        data = self.rfile.read(n)
        if not data.startswith(b"\xff\xd8"):
            raise PathError("Page pictures must be JPEGs.")
        dest = f[: -len(NOTE_EXT)] + f" p{page}.jpg"
        with open(dest + ".ava-upload", "wb") as fh:
            fh.write(data)
        os.replace(dest + ".ava-upload", dest)
        return self.send_json(200, {"ok": True})

    def note_folder(self):
        b = self.read_json()
        rel = clean_rel(b.get("folder", ""))
        if not rel:
            raise PathError("Name the folder.")
        full, _ = resolve(self.root(), f"{NOTES}/{rel}", must_exist=False)
        os.makedirs(full, exist_ok=True)
        return self.send_json(200, {"ok": True, "folder": rel})

    def mkdir(self):
        b = self.read_json()
        full, rel = resolve(self.root(), b.get("path", ""), must_exist=False)
        if not rel:
            raise PathError("Name the folder.")
        os.makedirs(full, exist_ok=True)
        self.index.dirty.set()
        return self.send_json(200, {"ok": True, "path": rel})

    def move(self):
        """Move or rename one or more items: {moves: [{from, to}]}. 'to' ending in '/' (or an existing folder) means
        'into that folder'. Never overwrites: a taken name gets ' (2)'. Returns what happened to each."""
        b = self.read_json()
        moves = b.get("moves") or ([{"from": b.get("from"), "to": b.get("to")}] if b.get("from") else [])
        if not moves or len(moves) > 1000:
            raise PathError("Give 1 to 1000 moves.")
        root_real = os.path.realpath(self.root())
        results = []
        for m in moves:
            try:
                src, srel = resolve(self.root(), m.get("from", ""))
                if not srel or srel == TRASH or srel.startswith(TRASH + "/"):
                    raise PathError("That can't be moved.")
                to = str(m.get("to", ""))
                dst, drel = resolve(self.root(), to, must_exist=False)
                # Like mv: into a folder that exists (or a path ending in '/'), otherwise a rename.
                if to.endswith("/") or os.path.isdir(dst):
                    os.makedirs(dst, exist_ok=True)
                    dst = os.path.join(dst, os.path.basename(src))
                if os.path.realpath(dst) == src:
                    results.append({"from": srel, "to": srel, "ok": True})
                    continue
                if os.path.isdir(src) and (dst + os.sep).startswith(src + os.sep):
                    raise PathError("A folder can't go inside itself.")
                dst = free_name(dst)
                os.makedirs(os.path.dirname(dst), exist_ok=True)
                shutil.move(src, dst)
                results.append({"from": srel, "to": os.path.relpath(dst, root_real).replace(os.sep, "/"), "ok": True})
            except (PathError, OSError) as e:
                results.append({"from": m.get("from"), "ok": False, "error": str(e)})
        self.index.dirty.set()
        return self.send_json(200, {"results": results, "moved": sum(1 for r in results if r["ok"])})

    def trash(self):
        b = self.read_json()
        paths = b.get("paths") or ([b["path"]] if b.get("path") else [])
        if not paths or len(paths) > 1000:
            raise PathError("Give 1 to 1000 paths.")
        results = []
        for rel in paths:
            try:
                results.append({"path": rel, "ok": True, "trash": to_trash(self.root(), rel)})
            except (PathError, OSError) as e:
                results.append({"path": rel, "ok": False, "error": str(e)})
        self.index.dirty.set()
        return self.send_json(200, {"results": results, "days": TRASH_DAYS})

    def restore(self):
        b = self.read_json()
        to = restore(self.root(), b.get("path", ""))
        self.index.dirty.set()
        return self.send_json(200, {"ok": True, "path": to})


class TLSServer(ThreadingHTTPServer):
    """HTTPS where each connection does its TLS handshake on its own thread, with a time limit, so a device that
    connects and says nothing can't hold up everyone else."""
    daemon_threads = True
    ctx: ssl.SSLContext = None

    def handle_error(self, request, client_address):
        # A client hanging up mid-request is normal (phones sleep, Wi-Fi drops): don't fill the log with it.
        if isinstance(sys.exc_info()[1], (BrokenPipeError, ConnectionResetError, ssl.SSLError, TimeoutError)):
            return
        super().handle_error(request, client_address)

    def finish_request(self, request, client_address):
        request.settimeout(20)
        try:
            tls_sock = self.ctx.wrap_socket(request, server_side=True)
        except (ssl.SSLError, OSError):
            return
        tls_sock.settimeout(120)
        try:
            self.RequestHandlerClass(tls_sock, client_address, self)
        finally:
            try:
                tls_sock.close()
            except OSError:
                pass


def ensure_cert(cfg):
    cert, key = cert_paths(cfg)
    if os.path.exists(cert) and os.path.exists(key):
        return cert, key
    exe = shutil.which("openssl")
    if not exe:
        sys.exit("openssl is needed to make the Pi's certificate: sudo apt install openssl")
    subprocess.run([exe, "req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes",
                    "-keyout", key, "-out", cert, "-days", "36500", "-subj", f"/CN={cfg.load()['name']} Ava Vault"],
                   check=True, capture_output=True)
    os.chmod(key, 0o600)
    return cert, key


def serve(cfg):
    data = cfg.load()
    root = data["root"]
    if not os.path.isdir(root):
        sys.exit(f"The storage folder {root} doesn't exist (is the drive plugged in and mounted?).")
    cert, key = ensure_cert(cfg)
    Handler.cfg, Handler.index, Handler.guard, Handler.notes = cfg, Index(cfg), Guard(), Notes(cfg)
    Handler.index.start()
    ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    ctx.minimum_version = ssl.TLSVersion.TLSv1_2
    ctx.load_cert_chain(cert, key)
    TLSServer.ctx = ctx
    srv = TLSServer(("0.0.0.0", int(data["port"])), Handler)
    print(f"Ava Vault {VERSION}: serving {root} on port {data['port']} (certificate {cert_fingerprint(cert)[:12]}…)", file=sys.stderr)
    srv.serve_forever()


def lan_ip():
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        s.connect(("10.255.255.255", 1))
        return s.getsockname()[0]
    except OSError:
        return "127.0.0.1"
    finally:
        s.close()


def tailscale_ip():
    """This Pi's Tailscale address (100.x.y.z), if Tailscale is installed and connected."""
    exe = shutil.which("tailscale")
    if not exe:
        return None
    try:
        r = subprocess.run([exe, "ip", "-4"], capture_output=True, text=True, timeout=5)
        ip = r.stdout.strip().splitlines()[0] if r.returncode == 0 and r.stdout.strip() else ""
        return ip or None
    except Exception:
        return None


def main():
    ap = argparse.ArgumentParser(description="Ava Vault: file storage for Ava")
    ap.add_argument("command", choices=["serve", "pair", "status", "unpair", "set-public"])
    ap.add_argument("name", nargs="?")
    ap.add_argument("--config", default=os.environ.get("AVA_VAULT_CONFIG", DEFAULT_CONFIG))
    a = ap.parse_args()
    cfg = Config(a.config)
    if a.command == "serve":
        return serve(cfg)
    if a.command == "pair":
        ensure_cert(cfg)
        code = new_pair_code(cfg)
        data = cfg.load()
        ts = tailscale_ip()
        host = f"{ts or lan_ip()}:{data['port']}"
        print(f"\n  In Ava on your PC: Settings → Storage, then enter\n\n    Address:  {host}\n    Code:     {code}\n")
        if ts:
            print(f"  That's the Pi's Tailscale address: it works wherever the Pi and your PC are connected.\n  (On the same home network, {lan_ip()}:{data['port']} works too.)\n")
        print("  The code works once, for 30 minutes.\n")
        return None
    if a.command == "set-public":  # run by "ava-vault public on|off" after it changes Tailscale Funnel
        data = cfg.load()
        data["public_url"] = a.name or None
        cfg.save(data)
        return None
    if a.command == "unpair":
        data = cfg.load()
        n = len(data["devices"])
        data["devices"] = [d for d in data["devices"] if d["id"] != a.name and d["name"] != a.name]
        cfg.save(data)
        print(f"Removed {n - len(data['devices'])} device(s).")
        return None
    data = cfg.load()
    du = shutil.disk_usage(data["root"]) if os.path.isdir(data["root"]) else None
    print(f"Ava Vault {VERSION}\n  Storage: {data['root']}" + (f" ({du.free / 1e9:.1f} GB free of {du.total / 1e9:.1f} GB)" if du else " (missing!)"))
    ts = tailscale_ip()
    print(f"  Address: {lan_ip()}:{data['port']}" + (f"  ·  Tailscale: {ts}:{data['port']}" if ts else ""))
    print(f"  Public:  {data.get('public_url') or 'off (sudo ava-vault public on lets your tablet reach it directly)'}")
    print("  Paired:  " + (", ".join(f"{d['name']} ({d['id']})" for d in data["devices"]) or "nothing yet (run: sudo ava-vault pair)"))
    return None


if __name__ == "__main__":
    main()
