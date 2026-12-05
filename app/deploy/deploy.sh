#!/usr/bin/env bash
# Deploys the Dream demo to https://apps.ericzou.dev/dream/
#   web files -> /srv/apps/dream (nginx serves them)
#   API       -> ~/apps/dream/server, user service "dream" on 127.0.0.1:8806
#                (with a copy of web/ beside it, because the API uses web/sound.js)
# Keys stay in /home/ubuntu/data/dream/secrets.env, outside the repo.
# nginx needs the locations in nginx-dream.conf once; this script does not edit nginx.
# Run: app/deploy/deploy.sh
set -euo pipefail
APP="$(cd "$(dirname "$0")/.." && pwd)"
WEB=/srv/apps/dream
API="$HOME/apps/dream/server"
SITE=https://apps.ericzou.dev

mkdir -p "$WEB" "$API" "$HOME/apps/dream/web" "$HOME/data/dream"
rsync -a --delete "$APP/web/" "$WEB/"
rsync -a --delete "$APP/web/" "$HOME/apps/dream/web/"
rsync -a --delete --exclude node_modules "$APP/server/" "$API/"
(cd "$API" && npm ci --omit=dev --no-audit --no-fund --silent)
install -D -m 644 "$APP/deploy/dream.service" "$HOME/.config/systemd/user/dream.service"
systemctl --user daemon-reload
systemctl --user enable --quiet dream
systemctl --user restart dream

if ! grep -q 'location \^~ /dream/api/' /etc/nginx/sites-available/apps.ericzou.dev; then
  echo "nginx has no /dream/ locations. Add app/deploy/nginx-dream.conf to the apps.ericzou.dev site, then: sudo nginx -t && sudo systemctl reload nginx" >&2
  exit 1
fi

for path in dream/ dream/app.js dream/api/health; do
  code=000
  for _ in 1 2 3 4 5 6 7 8 9 10; do
    code=$(curl -s -o /dev/null -w '%{http_code}' "$SITE/$path") || true
    [ "$code" = 200 ] && break
    sleep 0.5
  done
  echo "$code $SITE/$path"
  [ "$code" = 200 ] || exit 1
done
journalctl --user -u dream -n 1 --no-pager -o cat
