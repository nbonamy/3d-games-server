# Game integration

## Records

Serve the homepage, games and API from the same origin. Load the small client on demand. It is independent of the rendering engine. The server owns the signing key. Never add keys, tokens or .env files to a game.

For local development, add the following Vite server option alongside existing settings. Vite preview inherits it. Start the server in the sibling checkout with `npm run build && npm run dev`. Keep automated tests on a local instance or intercept the API.

```js
proxy: { '/api': { target: 'http://127.0.0.1:8787', ws: true } }
```

```js
const url = '/api/client.js'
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

## Analytics

Import the shared module once per game page. Start loading early and queue lifecycle calls on the promise so a slow request cannot block play or drop the first attempt. Use the same `/api` proxy as records.

```js
const url = '/api/analytics.js'
const tracking = import(/* @vite-ignore */ url)
  .then(({ analytics }) => analytics('rift'))
  .catch(() => null)

// At gameplay boundaries, never in the render loop
tracking.then(t => t?.start({ mode: 'trail', multiplayer: false }))
tracking.then(t => t?.pause())
tracking.then(t => t?.resume())
tracking.then(t => t?.finish()) // or t?.quit() on abandonment
```

- **Game IDs** are `rainline`, `alpenglow`, `rift`, `snooker`, `serre-che`, `sundive` and `rally-bay`. Analytics registration is independent of records and multiplayer.
- Call `start` once per playing screen when the player begins a real run, frame, match or drill. Include retries. Exclude menus, countdowns that can still be cancelled, passive replays, spectators, bots and ghost playback. A new start closes any unfinished attempt as a quit. A reconnect to the same attempt resumes it.
- Use a small, fixed set of mode slugs (lowercase letters, digits and hyphens, 1–32 characters, starting with a letter or digit, default `standard`). Use `multiplayer: true` for local or online multiplayer. Two players sharing one screen count as one play. Use a distinct mode such as `shared` for local multiplayer. Each network participant counts on their own screen. Never include player, room, record or URL data.
- Use `pause` and `resume` for explicit pauses. The client handles hidden tabs. Call `finish` on a natural end, win or loss, independently of score saving. Call `quit` for a voluntary exit to menus. Repeated terminal calls are harmless.
- To suspend one attempt while playing another, pause its tracker and create a second tracker for the temporary activity. Call `destroy()` to release the temporary tracker after finishing or abandoning it. Resume the original tracker when play returns. Both share the same page visit.
- The module posts snapshots to `/api/analytics` at transitions and every 30 seconds of active play. Transport is best effort. Test with a local server or stub both API routes. Verify a missing module and failed requests leave gameplay working.

## Multiplayer

Load the module when a player chooses multiplayer. The creator hosts the game and shares `room.code`. Guests enter the code in the same game. Each tab gets its own seat, independent of records identity. Initials are optional.

```js
const url = '/api/multiplayer.js'
const { multiplayer } = await import(/* @vite-ignore */ url)
const sessions = multiplayer('rift')
const room = inviteCode
  ? await sessions.join(inviteCode, { name: 'MAX' })
  : await sessions.create({ name: 'ACE', maxPlayers: 4 })

showLobby(room.code, room.players)
room.addEventListener('players', () => showLobby(room.code, room.players))
if (room.isHost) {
  room.addEventListener('message', ({ detail: { from, data } }) => {
    if (validInput(from, data)) applyInput(from, data)
  })
  // Call from the game's simulation loop at a fixed network rate.
  onNetworkTick(() => {
    if (room.connected) room.publish(serializeState())
  })
} else {
  if (room.snapshot) restoreState(room.snapshot.data)
  room.addEventListener('snapshot', ({ detail }) => bufferState(detail.time, detail.data))
  onInput(input => {
    if (room.connected) room.send(input, room.hostId)
  })
}
room.addEventListener('reconnecting', pauseGame)
room.addEventListener('reconnected', () => {
  if (room.snapshot) restoreState(room.snapshot.data)
  resumeGame()
})
room.addEventListener('close', ({ detail }) => returnToMenu(detail))
// On exit, stop the game's network callbacks and call room.leave().
```

The host owns simulation, validation, start conditions and scoring. Guests can interpolate between snapshots or predict locally. For a turn-based game, publish a full snapshot after each accepted move. For continuous play, start around 10–20 snapshots per second. Use `room.now()` for shared countdowns. It estimates the server's Unix time in milliseconds. `room.rtt` reports round-trip milliseconds to the WebSocket server after the first ping.

| Room API | Behavior |
| --- | --- |
| `id`, `hostId`, `isHost`, `code` | Server-assigned seat and host, role and six-character invite code. |
| `players`, `maxPlayers`, `locked` | Each player has `{ id, name, connected }`. Capacity includes the host, defaults to 4 and ranges from 2 to 16. The `players` event signals membership or lock changes. |
| `lock(true)`, `lock(false)` | Host closes or reopens admission. Returning seats can still reconnect. |
| `send(data, to?)` | Send a transient JSON message to one seat or all other connected players. Listen for `message`. |
| `publish(data)` | Host replaces the shared state. Everyone including the host receives `snapshot`. Read `room.snapshot` on entry and recovery, or `null` before the first update. |
| `connected`, `leave()` | Sending pauses during reconnect. Leaving releases the seat immediately when connected. The host leaving ends the room. |

`message` and `snapshot` carry `event.detail` with `{ type, from, seq, time, data }`. The host assigns the sender from the connection, a room sequence number and the estimated server time. All guest messages pass through the host, including messages targeted at another guest. Private messages can cause gaps in sequence numbers. Inputs and events are ephemeral. Late joiners get the latest saved snapshot, then live updates. Keep private information out of shared state. Anyone with the code can join an unlocked room. Validate incoming game data before using it.

- A connection drop reserves the seat for 15 seconds. The client retries automatically with an in-memory token. On `reconnected`, read the refreshed roster and snapshot. Reloading the page loses the token. If the host times out, everybody leaves.
- Creation and joining reject with errors such as `not-found`, `full` or `locked`. Handle network failures too. Listen for `close` for terminal reasons such as `host-left`.
- Send plain JSON up to 16,000 UTF-8 bytes per payload. Sending can throw `disconnected`, `too-large`, `host-only`, `unavailable` or `backpressure`. Skip stale frames when congested.

### Connection options

The module opens a same-origin WebSocket at `/api/realtime` for room membership, messaging and recovery. Each guest also attempts an ordered WebRTC data channel to the host. WebSockets carry gameplay until a direct channel opens and take over if it closes. The host checkpoints the latest snapshot on the server for late arrivals. Include game ticks or turn numbers to discard stale inputs if the transport changes. Use the same Vite proxy as records.

`room.directPeers` lists the seats connected by data channel. Listen for `transport` changes. Use `multiplayer(game, { direct: false })` for WebSocket-only play. Keep packets below 16,000 bytes and average traffic below 90 packets per second per socket, including any messages the host forwards.

By default, the browser uses local ICE candidates and contacts no third-party service. Players on different networks may need STUN for address discovery or TURN for relaying. Supply `multiplayer(game, { iceServers })` with an RTCIceServer array on both ends. Use short-lived credentials for TURN. WebRTC peers may learn each other's network addresses.
