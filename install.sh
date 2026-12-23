#!/usr/bin/env bash
# Pasang atau update : sudo ./install.sh
# Hapus              : sudo ./install.sh uninstall
set -euo pipefail

APP=/opt/intiplog
CONF_DIR=/etc/intiplog
CONF=$CONF_DIR/config.json
UNIT=/etc/systemd/system/intiplog.service
BIN=/usr/local/bin/intiplog

die() { echo "Gagal: $*" >&2; exit 1; }

[ "$(id -u)" -eq 0 ] || die "jalankan dengan sudo."
[ -d /run/systemd/system ] || die "server ini tidak memakai systemd."

case "${1:-install}" in
  install) ;;
  uninstall)
    systemctl disable --now intiplog 2>/dev/null || true
    rm -rf "$UNIT" "$APP" "$BIN"
    systemctl daemon-reload
    if id intiplog >/dev/null 2>&1; then userdel intiplog 2>/dev/null; fi
    # userdel menyisakan grup kalau ada user lain di dalamnya.
    if getent group intiplog >/dev/null; then groupdel intiplog; fi
    echo "intiplog sudah dihapus. Config masih ada di $CONF_DIR."
    echo "Hapus juga config-nya: sudo rm -r $CONF_DIR"
    exit 0 ;;
  *) die "perintah tidak dikenal: $1. Pakai ./install.sh atau ./install.sh uninstall." ;;
esac

cd "$(dirname "$0")"

NODE=$(command -v node) || die "Node.js belum terpasang. Di Debian atau Ubuntu: sudo apt install nodejs"
NODE=$(readlink -f "$NODE")
"$NODE" -e 'process.exit(process.versions.node.split(".")[0] >= 18 ? 0 : 1)' \
  || die "butuh Node.js 18 atau lebih baru, yang terpasang $("$NODE" -v)."
case "$NODE" in
  /root/*|/home/*) die "Node.js ada di $NODE (nvm?), tidak bisa dipakai service. Pasang Node.js untuk seluruh sistem." ;;
esac

id intiplog >/dev/null 2>&1 \
  || useradd --system --user-group --no-create-home --home-dir /nonexistent --shell /usr/sbin/nologin intiplog
for group in systemd-journal adm; do
  if getent group "$group" >/dev/null; then usermod -aG "$group" intiplog; fi
done

install -d -m 755 "$APP" "$APP/public"
install -m 644 server.js logs.js cli.js notify.js package.json "$APP/"
install -m 644 public/* "$APP/public/"

printf '#!/bin/sh\nexec "%s" %s/cli.js "$@"\n' "$NODE" "$APP" > "$BIN"
chmod 755 "$BIN"

install -d -m 750 -g intiplog "$CONF_DIR"
PASSWORD=
if [ ! -e "$CONF" ]; then
  PASSWORD=$("$NODE" -p 'require("crypto").randomBytes(15).toString("base64url")')
  install -m 640 -g intiplog /dev/null "$CONF"
  sed "s/\"password\": \"\"/\"password\": \"$PASSWORD\"/" config.example.json > "$CONF"
fi

# Nomor grup bisa berubah setelah pasang ulang.
chgrp intiplog "$CONF"

sed "s|@NODE@|$NODE|" intiplog.service > "$UNIT"
chmod 644 "$UNIT"
systemctl daemon-reload
systemctl enable --quiet intiplog
systemctl restart intiplog
sleep 1
if ! systemctl is-active --quiet intiplog; then
  journalctl -u intiplog -n 5 --no-pager >&2
  die "service tidak mau jalan, lihat pesan di atas."
fi

journalctl -u intiplog -n 1 -o cat --no-pager
if [ -n "$PASSWORD" ]; then
  echo "Username : admin"
  echo "Password : $PASSWORD"
else
  echo "Config lama tetap dipakai: $CONF"
fi
echo "Dari terminal: sudo intiplog"
