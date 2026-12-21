# Game integration

Serve the homepage, games and API from the same origin. Load the small client on demand. It is independent of the rendering engine. The server owns the signing key. Never add keys, tokens or .env files to a game.

For local development, add the following Vite server option alongside existing settings. Vite preview inherits it. Start the server in the sibling checkout with `npm run build && npm run dev`. Keep automated tests on a local instance or intercept the API.

```js
proxy: { '/3d-games/api': 'http://127.0.0.1:8787' }
```

```js
const url = '/3d-games/api/client.js'
const { arcade } = await import(/* @vite-ignore */ url)
const records = arcade('rift')
const event = { board: 'copper-ridge-v4', metric: 'time' }
const suggestedName = records.name
const runId = crypto.randomUUID() // once per finish, reuse on retry
const result = await records.save({
  ...event, name: 'ACE', value: 92010, runId,
  splits: [19300, 41700, 65000, 92010],
  ghost: { version: 1, frames: [[0, 0, 0], [100, 1.2, 0.3]] }
})
const { scores } = await records.list({ ...event, scope: 'all', limit: 10 })
const mine = await records.list({ ...event, scope: 'mine' })
if (scores[0]?.hasGhost) {
  const { ghost } = await records.ghost(scores[0].id)
}
```

- Offer three arcade initials (A–Z, 0–9) before saving. Prefill `records.name` after the first save. Allow skip and retry. Make clear that the initials, result and replay are public. Use the browser's own UUID for personal records, never the name. The client manages this automatically across games, with session-only fallback if storage is unavailable. Clearing site data or changing origin creates a new identity.
- Keep gameplay, offline personal records and restart independent of network success. The API can time out or return errors. Read names with textContent and validate the shape and range of any ghost before playback. Do not execute replay data.
- `time` uses integer milliseconds, lower wins, 1,000 to 3,600,000. Include scoring penalties. `points` uses nonnegative integers up to 100,000,000, higher wins. Use elapsed milliseconds in optional `splits` (up to 64 strictly increasing values).
- Use a separate board per comparable event. Lowercase ASCII letters, numbers and hyphens, up to 64 characters. Version boards when rules, course or replay coordinates change.

| Game | Board | Metric |
| --- | --- | --- |
| rainline | circuit-car-weather, e.g. brume-gt-rain, monza-formula-sunny | time |
| alpenglow | slope-mode-ride, e.g. ambre-race-board, cape-freestyle-skis | time or points for freestyle |
| rift | copper-ridge-v4 | time and points for style |
| snooker | practice-drill, e.g. practice-line | points |

- `save` returns `{id, rank, personalRank}`. Ranks start at 1. Only a new personal best has an all-time rank. A result below the top 20 on this browser returns null for all three fields. Use the same runId for the same finish when retrying, including when saving both metrics.
- `list` returns `{scores:[{id,name,value,created,splits,hasGhost,rank,mine}]}`. The rank is within the requested scope. The default `all` scope returns the best per browser, `mine` returns the best 20 runs of this browser. Limit defaults to 10, maximum 50. Ties go to the earlier submission. Created is Unix time in microseconds.
- A ghost is optional. Send `{version:1,frames:[[elapsedMs,...numbers],...]}`. Use a fixed width of 2–16 numbers, 2–5000 frames with strictly increasing integer timestamps from 0 to 3,600,000 ms and finite coordinates within ±10,000,000. Sample around 10 Hz, round values, and stay under 512 KiB for the entire JSON request. Keep the coordinate convention game-specific. Store no personal details in trails. No ghost bytes are downloaded when listing scores. Fetch a trail on demand. Old trails disappear as their records leave the top 20.
