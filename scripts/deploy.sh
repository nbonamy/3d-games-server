#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
host=${ARCADE_HOST:?Set ARCADE_HOST to the SSH destination}
origin=${ARCADE_ORIGIN:?Set ARCADE_ORIGIN to the HTTPS origin}
php=${ARCADE_PHP:-php}
[[ "$host" =~ ^[a-zA-Z0-9_][a-zA-Z0-9_.@-]*$ && "$origin" =~ ^https://[a-zA-Z0-9.-]+(:[0-9]+)?$ && "$php" =~ ^[a-zA-Z0-9_/][a-zA-Z0-9_./-]*$ ]] || {
  echo "Invalid SSH destination, HTTPS origin or remote PHP executable" >&2
  exit 1
}
base=$origin/3d-games
root=dist/3d-games
npm test
npm run build
socket=$(mktemp -d /tmp/arcade-ssh.XXXXXX)
export RSYNC_RSH="ssh -o BatchMode=yes -S $socket/control"
ssh -o BatchMode=yes -M -S "$socket/control" -fN "$host"
trap 'ssh -S "$socket/control" -O exit "$host"; rmdir "$socket"' EXIT
remote() { ssh -S "$socket/control" "$host" "$@"; }
remote 'set -e; test -d 3d-games; mkdir -p 3d-games/api/private'
upload() {
  rsync -rci --chmod=Du=rwx,Dgo=rx,Fu=rw,Fgo=r "$root/$1" "$host:3d-games/$1"
}
verify() {
  curl -fsSL --max-time 30 "$base/$1" | cmp - "$root/$1"
}
upload api/.htaccess
upload api/private/.htaccess
# Check the access rule on an innocuous file before creating any private data.
remote 'echo private > 3d-games/api/private/access-check.txt'
test "$(curl -sS -o /dev/null -w '%{http_code}' "$base/api/private/access-check.txt")" = 403
remote 'set -e; cd 3d-games/api/private; rm -f access-check.txt; umask 077
if ! test -e .env; then
  '"$php"' -r '\''file_put_contents(".env", "ARCADE_SECRET=".bin2hex(random_bytes(32)).PHP_EOL);'\''
fi
chmod 600 .env'
upload api/v1.php
curl -fsS "$base/api/v1.php?action=scores&game=rift&board=copper-ridge-v4&metric=time" | node -e 'if(!Array.isArray(JSON.parse(require("fs").readFileSync(0)).scores))process.exit(1)'
for file in .env scores.sqlite; do
  test "$(curl -sS -o /dev/null -w '%{http_code}' "$base/api/private/$file")" = 403
done
upload api/client.js
verify api/client.js
upload assets/
upload licenses.txt
upload index.html
verify index.html
echo "Published $base/ and the shared records API"
