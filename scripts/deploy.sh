#!/bin/bash
# Publish only the service, browser modules and selector. Games and data live separately.
set -euo pipefail
cd "$(dirname "$0")/.."
host=${ARCADE_HOST:?Set ARCADE_HOST to the SSH destination}
: "${ARCADE_ORIGIN:?Set ARCADE_ORIGIN to the HTTPS origin}"
[[ "$host" =~ ^[a-zA-Z0-9_][a-zA-Z0-9_.@-]*$ && "$ARCADE_ORIGIN" =~ ^https://[a-zA-Z0-9.-]+$ ]]
npm test
npm run build
npm run check:multiplayer
npm run check:analytics
release="/opt/3d-games/releases/$(date -u +%Y%m%dT%H%M%SZ)"
remote() { ssh -o BatchMode=yes "$host" "$@"; }
remote "sudo -n mkdir '$release'"
files=(server node_modules/ws dist/3d-games/{assets,index.html,licenses.txt,api})
if [[ -n "${ARCADE_LEGACY_ORIGIN:-}" ]]; then files+=(dist/3d-games/import.html); fi
COPYFILE_DISABLE=1 tar --format ustar -czf - "${files[@]}" |
  remote "sudo -n tar --no-same-owner -xzf - -C '$release'"
remote "sudo -n bash -se -- '$release'" <<'REMOTE'
set -eu
cd /opt/3d-games
previous=$(readlink current || true)
test -s /var/lib/3d-games/.env && test -s /var/lib/3d-games/scores.sqlite || exit 1
chmod -R a+rX "$1"
activate() {
  ln -s "$1" current.next
  mv -Tf current.next current
  systemctl restart 3d-games
}
activate "$1"
for attempt in {1..20}; do
  if curl -fsS --max-time 2 http://127.0.0.1:47888/api/health 2>/dev/null | grep -qx ok; then
    echo "Activated $1"
    exit 0
  fi
  sleep 0.5
done
if test -n "$previous"; then activate "$previous"; fi
exit 1
REMOTE
