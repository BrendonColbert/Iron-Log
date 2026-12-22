#!/usr/bin/env bash
# Installs Iron Log as a service on a Raspberry Pi. Safe to run again.
set -euo pipefail
cd "$(dirname "$(readlink -f "$0")")"
APP=$PWD DATA=/var/lib/iron-log PORT=8080 ME=$(id -un)

if [ "$ME" = root ]; then
  echo "Run this as your normal user, without sudo. It asks for sudo when it needs it." >&2; exit 1
fi
command -v systemctl >/dev/null || { echo "This needs systemd, as on Raspberry Pi OS." >&2; exit 1; }
python3 -c 'import sys; sys.exit(sys.version_info < (3, 9))' || { echo "Python 3.9 or newer is required." >&2; exit 1; }

sudo install -d -m 700 -o "$ME" -g "$(id -gn)" "$DATA"
[ -f "$DATA/auth.json" ] || python3 "$APP/server.py" --data "$DATA" set-password

sudo tee /etc/systemd/system/iron-log.service >/dev/null <<UNIT
[Unit]
Description=Iron Log
After=network.target

[Service]
User=$ME
WorkingDirectory=$APP
ExecStart=/usr/bin/python3 "$APP/server.py" --data $DATA --port $PORT
Restart=always
RestartSec=3
ReadWritePaths=$DATA
ProtectSystem=strict
ProtectHome=read-only
PrivateTmp=yes
NoNewPrivileges=yes

[Install]
WantedBy=multi-user.target
UNIT
sudo systemctl daemon-reload
sudo systemctl enable iron-log
sudo systemctl restart iron-log
sleep 1
systemctl is-active --quiet iron-log || { echo "It didn't start. See: journalctl -u iron-log" >&2; exit 1; }
echo "Iron Log is running on this Pi, port $PORT."

if command -v tailscale >/dev/null; then
  sudo tailscale serve --bg "$PORT"
else
  echo "Next: install Tailscale so your phone can reach it. See README.md, step 2."
fi
