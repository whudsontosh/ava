#!/usr/bin/env bash
# Ava Vault installer: turns a Raspberry Pi (or any Debian-style Linux box) into file storage for Ava.
#
#   curl -fsSL https://raw.githubusercontent.com/whudsontosh/ava/main/pi/install.sh | sudo bash
#
# It asks which drive to use (it never formats anything), mounts it at boot, installs a small HTTPS service on your
# home network (port 47200), and prints a pairing code for Ava → Settings → Storage. Running it again updates the
# service and keeps your settings and paired devices.
#
# Settings by environment (optional): AVA_VAULT_DRIVE=/dev/sda1 or AVA_VAULT_DRIVE=folder (skip the question),
# AVA_VAULT_PORT=47200, AVA_VAULT_SRC=/path/to/ava_vault.py (install a local copy instead of downloading).
set -euo pipefail

SRC_URL="https://raw.githubusercontent.com/whudsontosh/ava/main/pi/ava_vault.py"
APP_DIR=/opt/ava-vault
DATA_DIR=/var/lib/ava-vault
CONFIG="$DATA_DIR/config.json"
MOUNT=/mnt/ava-vault
SD_FOLDER=/srv/ava-vault
SVC_USER=ava-vault
PORT="${AVA_VAULT_PORT:-47200}"

say()  { printf '\n\033[1;36m%s\033[0m\n' "$*"; }
note() { printf '  %s\n' "$*"; }
die()  { printf '\n\033[1;31mStopped: %s\033[0m\n' "$*" >&2; exit 1; }

# Questions come from the keyboard even when this script is piped into bash.
ask() {
  local prompt="$1" default="$2" reply=""
  if [ -r /dev/tty ]; then read -r -p "  $prompt " reply < /dev/tty || true; fi
  printf '%s' "${reply:-$default}"
}

[ "$(id -u)" -eq 0 ] || die "run it with sudo:  curl -fsSL $(dirname "$SRC_URL")/install.sh | sudo bash"
[ "$(uname -s)" = Linux ] || die "this is for Linux (Raspberry Pi OS)."
command -v systemctl >/dev/null || die "this needs systemd (Raspberry Pi OS has it)."

say "Ava Vault: file storage for Ava"

# ---- packages ---------------------------------------------------------------------------------------------------
if command -v apt-get >/dev/null; then
  note "Installing what it needs (python3, openssl, poppler-utils for reading PDFs)…"
  export DEBIAN_FRONTEND=noninteractive
  apt-get update -qq >/dev/null || note "(apt update failed; carrying on with what's installed)"
  apt-get install -y -qq python3 openssl ca-certificates curl >/dev/null || die "couldn't install python3/openssl."
  apt-get install -y -qq poppler-utils >/dev/null || note "(poppler-utils didn't install: Ava won't be able to read PDFs)"
fi
python3 -c 'import sys; sys.exit(0 if sys.version_info >= (3, 9) else 1)' || die "Python 3.9 or newer is needed."

# ---- the service's own user ---------------------------------------------------------------------------------------
if ! id "$SVC_USER" >/dev/null 2>&1; then
  useradd --system --home-dir "$DATA_DIR" --shell /usr/sbin/nologin "$SVC_USER"
fi
install -d -m 700 -o "$SVC_USER" -g "$SVC_USER" "$DATA_DIR"
install -d -m 755 "$APP_DIR"

# ---- the program ----------------------------------------------------------------------------------------------------
if [ -n "${AVA_VAULT_SRC:-}" ]; then
  install -m 755 "$AVA_VAULT_SRC" "$APP_DIR/ava_vault.py"
else
  curl -fsSL "$SRC_URL" -o "$APP_DIR/ava_vault.py.new" || die "couldn't download $SRC_URL"
  python3 -m py_compile "$APP_DIR/ava_vault.py.new" || die "the downloaded program is damaged; try again."
  mv "$APP_DIR/ava_vault.py.new" "$APP_DIR/ava_vault.py"
  chmod 755 "$APP_DIR/ava_vault.py"
fi
rm -rf "$APP_DIR/__pycache__"

# ---- where files are kept -------------------------------------------------------------------------------------------
root_disk() { # the disk the system runs from (never offered)
  local src; src=$(findmnt -no SOURCE /)
  lsblk -no PKNAME "$src" 2>/dev/null | head -1
}

setup_drive() { # $1 = partition, e.g. /dev/sda1
  local dev="$1" fstype uuid opts type
  fstype=$(lsblk -no FSTYPE "$dev" | head -1)
  uuid=$(lsblk -no UUID "$dev" | head -1)
  [ -n "$fstype" ] && [ -n "$uuid" ] || die "$dev has no filesystem. Format it first (on a PC, exFAT or NTFS is fine; on the Pi, ext4 is best). Nothing was changed."
  case "$fstype" in
    ext4|ext3|ext2|btrfs|xfs|f2fs) type="$fstype"; opts="defaults,nofail,noatime,x-systemd.device-timeout=15s" ;;
    exfat) type=exfat; opts="defaults,nofail,noatime,uid=$SVC_USER,gid=$SVC_USER,umask=0007,x-systemd.device-timeout=15s" ;;
    vfat) type=vfat; opts="defaults,nofail,noatime,uid=$SVC_USER,gid=$SVC_USER,umask=0007,utf8,x-systemd.device-timeout=15s" ;;
    ntfs)
      if grep -qw ntfs3 /proc/filesystems || modprobe ntfs3 2>/dev/null; then type=ntfs3; else apt-get install -y -qq ntfs-3g >/dev/null; type=ntfs-3g; fi
      opts="defaults,nofail,noatime,uid=$SVC_USER,gid=$SVC_USER,umask=0007,x-systemd.device-timeout=15s" ;;
    *) die "$dev uses $fstype, which this installer doesn't know. Use ext4, exFAT or NTFS." ;;
  esac
  # If the desktop auto-mounted it somewhere else, take it from there.
  local cur; cur=$(lsblk -no MOUNTPOINT "$dev" | head -1)
  if [ -n "$cur" ] && [ "$cur" != "$MOUNT" ]; then umount "$dev" || die "couldn't unmount $dev from $cur (is a program using it?)."; fi
  install -d -m 755 "$MOUNT"
  sed -i "\|[[:space:]]${MOUNT}[[:space:]]|d" /etc/fstab
  printf 'UUID=%s %s %s %s 0 2\n' "$uuid" "$MOUNT" "$type" "$opts" >> /etc/fstab
  systemctl daemon-reload
  mount "$MOUNT" || die "couldn't mount $dev at $MOUNT. Its line in /etc/fstab was added; remove it if you want to undo."
  case "$type" in ext*|btrfs|xfs|f2fs) chown "$SVC_USER:$SVC_USER" "$MOUNT"; chmod 750 "$MOUNT" ;; esac
  STORAGE="$MOUNT"
  note "Using $dev ($fstype, $(lsblk -no SIZE "$dev" | head -1)) at $MOUNT; it mounts by itself at startup."
}

if [ -f "$CONFIG" ]; then
  STORAGE=$(python3 -c "import json;print(json.load(open('$CONFIG')).get('root',''))")
  say "Already set up: keeping your storage ($STORAGE) and paired devices."
else
  say "Where should Ava's files live?"
  rd=$(root_disk || true)
  mapfile -t parts < <(lsblk -rpno NAME,TYPE,PKNAME | awk -v rd="/dev/${rd}" '$2=="part" && $3!=rd {print $1}')
  choice="${AVA_VAULT_DRIVE:-}"
  if [ -z "$choice" ]; then
    i=0
    for p in "${parts[@]}"; do
      i=$((i+1))
      printf '   %d) %s  %s  %s  %s\n' "$i" "$p" "$(lsblk -no SIZE "$p" | head -1)" "$(lsblk -no FSTYPE "$p" | head -1 || true)" "$(lsblk -no LABEL "$p" | head -1 || true)"
    done
    printf '   %d) A folder on the SD card (%s)\n' $((i+1)) "$SD_FOLDER"
    [ "$i" -eq 0 ] && note "(No USB drive found. Plug one in and run this again to use it.)"
    pick=$(ask "Choose [1-$((i+1))]:" "$((i+1))")
    if [[ "$pick" =~ ^[0-9]+$ ]] && [ "$pick" -ge 1 ] && [ "$pick" -le "$i" ]; then choice="${parts[$((pick-1))]}"; else choice=folder; fi
  fi
  if [ "$choice" = folder ]; then
    install -d -m 750 -o "$SVC_USER" -g "$SVC_USER" "$SD_FOLDER"
    STORAGE="$SD_FOLDER"
    note "Using $SD_FOLDER on the SD card."
  else
    [ -b "$choice" ] || die "$choice isn't a drive."
    yn=$(ask "Use $choice for Ava's files? Its existing files stay, and Ava will see them. [Y/n]:" Y)
    case "$yn" in [nN]*) die "nothing was changed." ;; esac
    setup_drive "$choice"
  fi
  cat > "$CONFIG" <<EOF
{"root": "$STORAGE", "port": $PORT, "name": "$(hostname)", "devices": []}
EOF
  chown "$SVC_USER:$SVC_USER" "$CONFIG"; chmod 600 "$CONFIG"
fi

# The service must be able to write the storage folder (for ext4 the installer owns it; for a folder you chose
# yourself, check).
runuser -u "$SVC_USER" -- test -w "$STORAGE" || note "Warning: the service can't write to $STORAGE. Fix with: sudo chown -R $SVC_USER $STORAGE"

# ---- the ava-vault command ------------------------------------------------------------------------------------------
cat > /usr/local/bin/ava-vault <<EOF
#!/bin/sh
# ava-vault pair | status | unpair NAME | public on|off   (run with sudo)
[ "\$(id -u)" -eq 0 ] || { echo "Run it with sudo: sudo ava-vault \$*"; exit 1; }
run() { runuser -u $SVC_USER -- /usr/bin/python3 $APP_DIR/ava_vault.py "\$@" --config $CONFIG; }
if [ "\$1" = public ]; then
  # A public HTTPS address through Tailscale Funnel, so your tablet reaches the Pi without your PC.
  command -v tailscale >/dev/null || { echo "Install Tailscale first:  curl -fsSL https://tailscale.com/install.sh | sh && sudo tailscale up"; exit 1; }
  case "\$2" in
    on)
      tailscale funnel --bg https+insecure://localhost:$PORT || { echo "Tailscale didn't turn Funnel on (open any link it printed to allow Funnel, then try again)."; exit 1; }
      host=\$(tailscale status --json | python3 -c 'import json,sys; print(json.load(sys.stdin)["Self"]["DNSName"].rstrip("."))')
      run set-public "https://\$host"
      echo "Public address on: https://\$host  (only devices you pair can use it; Ava on your PC pairs your tablet)." ;;
    off)
      tailscale funnel --https=443 off >/dev/null 2>&1 || true
      run set-public ""
      echo "Public address off: the Pi is reachable from your own devices only." ;;
    *) echo "Use: sudo ava-vault public on   or   sudo ava-vault public off"; exit 1 ;;
  esac
  exit 0
fi
run "\$@"
EOF
chmod 755 /usr/local/bin/ava-vault

# ---- the service ----------------------------------------------------------------------------------------------------
cat > /etc/systemd/system/ava-vault.service <<EOF
[Unit]
Description=Ava Vault (file storage for Ava)
After=network-online.target local-fs.target
Wants=network-online.target
RequiresMountsFor=$STORAGE

[Service]
User=$SVC_USER
Group=$SVC_USER
ExecStart=/usr/bin/python3 $APP_DIR/ava_vault.py serve --config $CONFIG
Restart=always
RestartSec=5
NoNewPrivileges=yes
ProtectSystem=strict
ProtectHome=yes
PrivateTmp=yes
PrivateDevices=yes
ProtectKernelTunables=yes
ProtectControlGroups=yes
ReadWritePaths=$STORAGE $DATA_DIR
UMask=0007

[Install]
WantedBy=multi-user.target
EOF
systemctl daemon-reload
systemctl enable ava-vault >/dev/null 2>&1
systemctl restart ava-vault

# Firewall (only if ufw is on): allow the home network.
if command -v ufw >/dev/null && ufw status | grep -q "Status: active"; then
  for net in 192.168.0.0/16 10.0.0.0/8 172.16.0.0/12 100.64.0.0/10; do ufw allow from "$net" to any port "$PORT" proto tcp >/dev/null; done
  note "Opened port $PORT in the firewall for your home network and Tailscale."
fi

for _ in $(seq 1 20); do
  if curl -fsk "https://127.0.0.1:$PORT/info" >/dev/null 2>&1; then break; fi
  sleep 0.5
done
curl -fsk "https://127.0.0.1:$PORT/info" >/dev/null 2>&1 || { journalctl -u ava-vault -n 20 --no-pager; die "the service didn't start (see above)."; }

say "Done. Ava Vault is running and starts by itself."
/usr/local/bin/ava-vault pair
note "Lost the code? Run:  sudo ava-vault pair     ·  Check it:  sudo ava-vault status"
note "Tablet without your PC? Run:  sudo ava-vault public on   (needs Tailscale here)"
if ! command -v tailscale >/dev/null; then
  note "On a campus or shared network, your PC may not be able to reach the Pi directly. Install Tailscale here"
  note "(curl -fsSL https://tailscale.com/install.sh | sh && sudo tailscale up), then run: sudo ava-vault pair"
else
  note "Tip: at home, give this Pi a fixed address in your router (a 'DHCP reservation')."
fi
echo
