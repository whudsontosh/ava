// The chat window's behaviour. Talks to the app only through window.ghost (see src/shared/api.ts).
// Loaded as a plain script after markdown.js (no ES modules: they don't load reliably from file://).

(() => {
const ghost = window.ghost;
const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

const shell = $('shell'), log = $('log'), empty = $('empty'), dot = $('dot'), title = $('title');
const form = $<HTMLFormElement>('form'), text = $<HTMLTextAreaElement>('text'), sendBtn = $<HTMLButtonElement>('send');
const auth = $('auth'), authForm = $<HTMLFormElement>('auth-form'), authKey = $<HTMLInputElement>('auth-key');
const authErr = $('auth-err'), authForget = $('auth-forget'), authClaude = $('auth-claude'), authState = $('auth-state');
const signInBtn = $<HTMLButtonElement>('auth-signin'), signOutBtn = $('auth-signout'), authDone = $('auth-done');

/** The reply being streamed right now. */
let live: { id: string; el: HTMLElement; body: HTMLElement; text: string; queued: boolean } | null = null;
let hasKey = false;

// ---- Messages ----------------------------------------------------------------------------------------

function addMessage(kind: 'you' | 'ai' | 'err', content = ''): { el: HTMLElement; body: HTMLElement } {
  empty.hidden = true;
  const el = document.createElement('div');
  el.className = `msg ${kind}`;
  const who = document.createElement('div');
  who.className = 'who';
  who.textContent = kind === 'you' ? 'YOU' : kind === 'ai' ? 'GHOST' : 'SIGNAL LOST';
  const body = document.createElement('div');
  body.className = 'body';
  if (kind === 'you' || kind === 'err') body.textContent = content;
  el.append(who, body);
  log.append(el);
  scrollDown(true);
  return { el, body };
}

function scrollDown(force = false) {
  // Only follow the stream if the user hasn't scrolled up to read something.
  const near = log.scrollHeight - log.scrollTop - log.clientHeight < 80;
  if (force || near) log.scrollTop = log.scrollHeight;
}

function setBusy(busy: boolean) {
  dot.classList.toggle('busy', busy);
  title.classList.toggle('on', busy);
  sendBtn.textContent = busy ? 'HALT' : 'SEND';
  sendBtn.classList.toggle('abort', busy);
}

async function submit() {
  if (live) { await ghost.stop(); return; }
  const msg = text.value.trim();
  if (!msg) return;
  if (!hasKey) { openAuth(); return; }
  text.value = '';
  autosize();
  addMessage('you', msg);
  const { el, body } = addMessage('ai');
  el.classList.add('streaming');
  setBusy(true);
  const { id } = await ghost.send(msg);
  live = { id, el, body, text: '', queued: false };
}

ghost.onChat((e: ChatEvent) => {
  if (!live || e.id !== live.id || e.type === 'visuals') return;
  const cur = live;
  if (e.type === 'delta') {
    cur.text += e.text;
    // Re-render at most once per frame, however fast the text arrives.
    if (!cur.queued) {
      cur.queued = true;
      requestAnimationFrame(() => { cur.queued = false; cur.body.innerHTML = renderMarkdown(cur.text); scrollDown(); });
    }
    return;
  }
  cur.el.classList.remove('streaming');
  if (e.type === 'done') {
    cur.body.innerHTML = renderMarkdown(cur.text);
    if (e.stopped) {
      const note = document.createElement('div');
      note.className = 'note';
      note.textContent = '— halted —';
      cur.el.append(note);
    }
    if (!cur.text && !e.stopped) cur.el.remove();
  } else {
    if (!cur.text) cur.el.remove();
    addMessage('err', e.message);
    dot.classList.add('err');
    setTimeout(() => dot.classList.remove('err'), 3000);
    if (e.code === 'auth') { hasKey = false; openAuth(e.message); }
  }
  live = null;
  setBusy(false);
  scrollDown();
});

// Copy buttons on code blocks.
log.addEventListener('click', async (ev) => {
  const btn = (ev.target as HTMLElement).closest<HTMLButtonElement>('[data-copy]');
  if (!btn) return;
  const code = btn.closest('pre')?.querySelector('code')?.textContent ?? '';
  await navigator.clipboard.writeText(code);
  btn.textContent = 'COPIED';
  setTimeout(() => (btn.textContent = 'COPY'), 1200);
});

// ---- Input -------------------------------------------------------------------------------------------

function autosize() {
  text.style.height = 'auto';
  text.style.height = Math.min(text.scrollHeight, 140) + 'px';
}
text.addEventListener('input', autosize);
text.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); submit(); }
});
form.addEventListener('submit', (e) => { e.preventDefault(); submit(); });

$('chips').addEventListener('click', (e) => {
  const chip = (e.target as HTMLElement).closest('.chip');
  if (!chip) return;
  text.value = chip.textContent ?? '';
  autosize();
  text.focus();
});

$('btn-clear').addEventListener('click', async () => {
  await ghost.clear();
  log.querySelectorAll('.msg').forEach((m) => m.remove());
  empty.hidden = false;
  live = null;
  setBusy(false);
  text.focus();
});
$('btn-hide').addEventListener('click', () => ghost.hide());
$('btn-key').addEventListener('click', () => openAuth());

// Esc: close the key screen, else stop a reply, else hide.
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  if (!auth.hidden && hasKey) closeAuth();
  else if (live) ghost.stop();
  else ghost.hide();
});

// ---- Account screen --------------------------------------------------------------------------------
// Two ways to answer: your Claude subscription (Claude Code's own sign-in) or an API key.

let showing: 'claude' | 'apikey' = 'claude';

async function refreshAuth(message = '') {
  const st = await ghost.authStatus();
  hasKey = st.ready;
  showing = st.mode;
  authClaude.hidden = showing !== 'claude';
  authForm.hidden = showing !== 'apikey';
  authErr.textContent = message || (showing === 'claude' ? st.claude.error ?? '' : st.key.canStore ? '' : 'Windows encryption is unavailable; set ANTHROPIC_API_KEY instead.');
  const signedIn = st.claude.loggedIn;
  authState.className = 'auth-state' + (signedIn ? ' ok' : '');
  authState.textContent = signedIn ? `SIGNED IN WITH CLAUDE${st.claude.method && st.claude.method !== 'none' ? ' · ' + st.claude.method.toUpperCase() : ''}` : 'NOT SIGNED IN';
  signInBtn.hidden = signedIn;
  signOutBtn.hidden = !signedIn;
  authForget.hidden = st.key.source !== 'store';
  authDone.hidden = !st.ready;
  return st;
}
async function openAuth(message = '') {
  auth.hidden = false;
  await refreshAuth(message);
  if (showing === 'apikey') authKey.focus(); else signInBtn.focus();
}
function closeAuth() {
  auth.hidden = true;
  text.focus();
}

signInBtn.addEventListener('click', async () => {
  signInBtn.disabled = true;
  authErr.textContent = '';
  authState.className = 'auth-state wait';
  authState.textContent = 'FINISH SIGNING IN IN YOUR BROWSER';
  const r = await ghost.signIn();
  signInBtn.disabled = false;
  const st = await refreshAuth(r.ok ? '' : r.error);
  if (st.ready) setTimeout(closeAuth, 900);
});
signOutBtn.addEventListener('click', async () => { await ghost.signOut(); await refreshAuth('Signed out.'); });
$('auth-to-key').addEventListener('click', async () => { await ghost.setAuthMode('apikey'); await refreshAuth(); authKey.focus(); });
$('auth-to-claude').addEventListener('click', async () => { await ghost.setAuthMode('claude'); await refreshAuth(); });
authDone.addEventListener('click', closeAuth);
authForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const res = await ghost.setKey(authKey.value);
  authKey.value = '';
  if (!res.ok) { authErr.textContent = res.error ?? 'Could not save the key.'; return; }
  const st = await refreshAuth();
  if (st.ready) closeAuth();
});
authForget.addEventListener('click', async () => {
  await ghost.clearKey();
  await refreshAuth('Key forgotten.');
});

// ---- Updates ---------------------------------------------------------------------------------------
const badge = $<HTMLButtonElement>('update-badge');
function showUpdate(u: import('../shared/api').UpdateState) {
  badge.hidden = !['downloading', 'ready'].includes(u.status);
  badge.classList.toggle('ready', u.status === 'ready');
  badge.textContent = u.status === 'ready' ? `RESTART TO UPDATE · V${u.version}` : `UPDATING ${u.percent ?? 0}%`;
  badge.title = u.status === 'ready' ? 'Install the new version now' : 'Downloading the new version';
}
badge.addEventListener('click', () => ghost.installUpdate());
ghost.onUpdate(showUpdate);
ghost.updateState().then(showUpdate);

// ---- Startup -----------------------------------------------------------------------------------------

function tickClock() {
  $('clock').textContent = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
}

ghost.onShown(() => {
  shell.classList.remove('intro');
  void shell.offsetWidth; // restart the animation
  shell.classList.add('intro');
  if (auth.hidden) text.focus(); else authKey.focus();
});

(async () => {
  const [info, st] = await Promise.all([ghost.info(), ghost.authStatus()]);
  $('meta').textContent = `LINK · ${info.model.toUpperCase()}`;
  $('status-left').textContent = `v${info.version} · ${info.hotkey.toUpperCase()}`;
  hasKey = st.ready;
  if (!hasKey) openAuth();
  tickClock();
  setInterval(tickClock, 15_000);
  text.focus();
})();
})();
