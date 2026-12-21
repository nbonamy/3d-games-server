# 3D Games server

[Connect a game](INTEGRATION.md)

The server publishes the game selector and a shared arcade API on the same origin. Players can save three initials, compare their best runs with other browsers and load a replay. Time and points have independent rankings. Each browser retains up to 20 results per event, including their compressed trails. Each all-time board shows the best run from each browser.

## Local development

Use Node.js 22.12 or newer and PHP 8.2+ with PDO SQLite (SQLite 3.35+) and zlib. Set `PHP` to the CLI executable if needed. The [homepage](homepage/) and API build from this checkout alone.

```sh
npm ci
npm test
npm run build
npm run dev
```

Open [the local selector](http://127.0.0.1:8787/3d-games/). The PHP development server binds to loopback and keeps its data under the ignored `.check/dev` folder. From a second terminal, install Chromium with `npx playwright install chromium` if needed and run `npm run check` to verify the API with two independent browser profiles.

To play the games locally, run `npm ci` in the sibling checkouts `3d-race`, `3d-snow`, `3d-snooker` and `3d-mtb`, then run `npm run games` here. The builds stay in this project and share the selector's origin and browser identity. Rebuild one game with `npm run games -- rift`.

With the combined preview running, use `npm run games:test` to check the selector at ten viewport sizes, launch all four games and return via browser Back. Run `node scripts/navigation.mjs` to exercise the game menus with keyboard and touch.

## HTTP API

All requests use `/3d-games/api/v1.php?action=…`. POST bodies are JSON. Prefer the [browser client](INTEGRATION.md) for session management, storage, retries on expired sessions and request shapes.

| Method | Action | Parameters | Result |
| --- | --- | --- | --- |
| POST | session | playerId, a random v4 UUID | token, expiresIn (seconds) |
| POST | submit | Bearer token and run data | id, personalRank, rank |
| GET | scores | game, board, metric, scope, limit | scores with ranks and ghost availability |
| GET | ghost | game, id | ghost with version and frames |

Use `Authorization: Bearer <token>` for submissions and personal reads. The all-time list and individual ghosts are public. A new run returns 201. Retrying the same payload and runId returns 200. Reusing the ID with different data returns 409. Errors contain an `error` string. Requests above 512 KiB return 413. Session requests and submissions are each limited to 120 per ten-minute window per IP. A 429 includes Retry-After.

## Privacy and trust

The client keeps the UUID and last used initials in localStorage. It holds the 15-minute bearer token in memory. Treat the UUID as private. Resetting site data loses the link to past scores. The database stores a keyed pseudonym instead of the UUID. Request limits use short-lived keyed address digests. The API does not include player identifiers in public responses. Ghost data is public and must contain gameplay samples only.

Scores are browser-reported. The API checks inputs, limits writes and isolates personal history. It cannot certify that a run was played honestly. Do not rely on these boards for prize decisions. See [OWASP REST security guidance](https://cheatsheetseries.owasp.org/cheatsheets/REST_Security_Cheat_Sheet.html#api-keys).

## Release

Use an Apache site with PHP, SSH, rsync and the SQLite CLI. The SSH account should have a `3d-games/` directory in its home directory served at `/3d-games/`. Keep deployment settings in the shell or an ignored `.env.deploy` file. Use SSH keys through your SSH agent.

```sh
export ARCADE_HOST=example.org
export ARCADE_ORIGIN=https://example.org
export ARCADE_PHP=php  # remote CLI executable
```

Run `npm ci` and load the settings with `. ./.env.deploy` if saved locally, then run `scripts/deploy.sh`. The script runs the tests, builds the selector from `homepage/`, checks that Apache blocks the private directory, initializes the production secret on first use, then uploads only the API and selector. Each game is published separately. The Apache handler must execute PHP, support SetEnvIf for Authorization forwarding and honor the directory access rules.

After deployment, `node scripts/check.mjs --live` exercises two browser profiles on a unique test board, deletes just that board by SSH and verifies cleanup. Never use real player boards for test writes.

The production secret and database are generated on the host in the access-denied `3d-games/api/private/` directory, with mode 0600. The package uses an explicit deployment file list. Never copy the private directory into a repo. Protect the database and signing key together when backing up. Use SQLite's online backup API for a consistent snapshot. Changing the signing key also changes the pseudonyms used to find personal scores.
