# 3D Games server

[Connect a game](INTEGRATION.md) · [Multiplayer](INTEGRATION.md#multiplayer) · [Analytics](#analytics)

The server publishes the game selector and a shared arcade API on the same origin. Players can save three initials, compare their best runs with other browsers and load a replay. Time and points have independent rankings. Each browser retains up to 20 results per event, including their compressed trails. Each all-time board shows the best run from each browser.

Multiplayer lets players create a room and invite friends with a six-character code. WebSockets carry room updates and gameplay, with optional direct WebRTC connections between each guest and the host. Each game controls its own lobby, simulation and rules.

## Local development

Use Node.js 24 or newer. The [homepage](homepage/) and API build from this checkout alone.

```sh
npm ci
npm test
npm run build
npm run dev
```

Open [the local selector](http://127.0.0.1:8787/). The Node.js development server keeps its data under the ignored `.check/dev` folder. It binds to loopback. From a second terminal, install Chromium with `npx playwright install chromium` if needed. Run `npm run check` for records and `npm run check:multiplayer` for a two-player session in independent browser profiles.

To play the games locally, run `npm ci` in the sibling checkouts `3d-race`, `3d-snow`, `3d-snooker` and `3d-mtb`, then run `npm run games` here. The builds stay in this project and share the selector's origin and browser identity. Rebuild one game with `npm run games -- rift`.

With the combined preview running, use `npm run games:test` to check the selector at ten viewport sizes, launch all four games and return via browser Back. Run `node scripts/navigation.mjs` to exercise the game menus with keyboard and touch.

## Analytics

Open the [local console](http://127.0.0.1:8787/console/) after `npm run build` and `npm run dev`. The development server generates a separate password in `.check/dev/.env` (0600) unless you supply `ARCADE_ANALYTICS_PASSWORD`. Run `npm run check:analytics` for an isolated browser test.

Filter by game and a 7, 30 or 90 day window ending on any date. Hover, focus or tap a day for game counts. CSV includes daily counts and active milliseconds for every selected game, including days with zero plays.

- A play is one attempt per playing screen. Restarts count again. Shared-screen multiplayer counts once, online games count once per participating screen. The first snapshot received determines the UTC day. Each game [reports its own starts and finishes](INTEGRATION.md#analytics).
- Visits count distinct page loads with activity in the selection. Reloading creates a new visit. The client sends random visit and attempt IDs, a fixed game and mode, multiplayer status, coarse pointer availability, active time and progress. Touch is an estimate based on the primary pointer. No records identity, player names or room codes are needed.
- Playtime excludes explicit pauses and hidden tabs. Playing now counts active attempts heard from in the last 90 seconds. The console refreshes every 30 seconds. Finish rate divides reported finishes by all plays. Interrupted or offline clients can leave attempts without a terminal event. Browser reports are best effort.
- `POST /api/analytics` accepts JSON snapshots up to 1 KiB and returns 204. The server keeps one row per attempt, ignores duplicate and stale progress and limits ingestion to 300 requests per IP per minute. Reports at `GET /console/report?days=30&game=rift&end=YYYY-MM-DD` require a console session. All filters are optional.

## Multiplayer

The browser connects to `/api/realtime` on the same origin. One Node.js process holds active rooms in memory. Players can reconnect to the same seat for 15 seconds. The host leaving or timing out closes the room. Restarts end active rooms. See [the game integration guide](INTEGRATION.md#multiplayer) for messages, snapshots and connection options.

## Records HTTP API

All requests use `/api/v1?action=…`. POST bodies are JSON. Prefer the [browser client](INTEGRATION.md) for session management, storage, retries on expired sessions and request shapes.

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

## Hosting and releases

Nginx serves the selector and game directories and proxies records, analytics, console and WebSocket traffic to a loopback-only Node.js service. Replace `DOMAIN` in the [systemd unit](deploy/3d-games.service) and [Nginx configuration](deploy/nginx.conf) with the shared hostname. Replace `SERRE_CHE_HOST` in Nginx with the standalone Serre Che hostname, without a scheme or trailing slash. The 308 redirect strips the `/serre-che` prefix and preserves the encoded path and query string. Install Node.js, SQLite CLI, systemd, Nginx with TLS and an SSH account with the required deployment permissions.

- The `games-arcade` system user owns `/var/lib/3d-games/` (0700). Keep `scores.sqlite` and `.env` there with mode 0600. The environment file holds `ARCADE_SECRET`, a private 64-character hexadecimal key. Back up the key and database together using SQLite's online backup. Changing the key breaks ownership of existing records.
- Set a separate, randomly generated `ARCADE_ANALYTICS_PASSWORD` in the same private environment file for `/console/`. Without it, sign-in is disabled. Install the `/console/` and `/api/analytics` locations from the Nginx template and validate with `nginx -t` before reload. Keep `/api/analytics.js` static. Console sessions use an HttpOnly, SameSite=Strict cookie with Secure on the HTTPS service. Sessions expire after eight hours or on service restart. Five failed logins per IP trigger a cooldown of up to ten minutes.
- The service creates `analytics.sqlite` in the private storage directory. Back it up separately using SQLite online backup to retain play history. Gameplay analytics never require changing the signing key or the records database.
- Service releases go in `/opt/3d-games/releases/`. The `current` symlink selects the active release. Games publish independently under `/opt/3d-games/games/<game>/`. Use a relative asset base and link back to `/`.
- Put deployment settings in the shell or the ignored `.env.deploy`. Set `ARCADE_HOST` to the SSH destination and `ARCADE_ORIGIN` to the HTTPS origin. For a site migration, set `ARCADE_LEGACY_ORIGIN` to the comma-separated HTTPS origins allowed to transfer local game data. The build generates the receiving page and separate legacy pages in `dist/redirect/`. The legacy pages expect `play.html` beside each entry point for fallback during DNS propagation.

After `npm ci`, load your settings and run `scripts/deploy.sh` for an approved release. It tests, builds and switches the selector and API, then checks service health. Run `node scripts/check.mjs --live` to check two profiles on a disposable board and verify its removal. Never test writes on player boards.
