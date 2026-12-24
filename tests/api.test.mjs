import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { createHmac } from 'node:crypto'
import { tmpdir } from 'node:os'
import { once } from 'node:events'
import { serve } from '../scripts/local.mjs'

test('arcade records, authentication, browser ownership and trails', async (t) => {
  const dir = mkdtempSync(tmpdir() + '/arcade-')
  const server = serve(0, dir)
  await once(server, 'listening')
  const n = server.address().port
  t.after(() => {
    server.shutdown()
    rmSync(dir, { recursive: true, force: true })
  })
  const base = 'http://127.0.0.1:' + n + '/api/v1?'
  async function api(action, query = {}, token, body, status = 200) {
    const headers = {}
    if (token) headers.Authorization = 'Bearer ' + token
    if (body) headers['Content-Type'] = 'application/json'
    const res = await fetch(base + new URLSearchParams({ action, ...query }), {
      method: body ? 'POST' : 'GET',
      body: body ? JSON.stringify(body) : undefined,
      headers,
    })
    const text = await res.text()
    assert.equal(res.status, status, action + ': ' + text.slice(0, 200))
    assert.equal(res.headers.get('cache-control'), 'no-store')
    return JSON.parse(text)
  }
  const session = async (playerId) => (await api('session', {}, null, { playerId })).token
  const player = crypto.randomUUID(),
    me = await session(player),
    other = await session(crypto.randomUUID())
  const race = { game: 'rainline', board: 'brume-gt-rain', metric: 'time' }
  const ghost = {
    version: 1,
    frames: [
      [0, 1, -2.35],
      [100, 2.4, 3],
    ],
  }
  const run = { ...race, value: 84000, name: 'ACE', ghost, splits: [1000, 84000], runId: crypto.randomUUID() }
  const save = (changes, token = me, status = 201) =>
    api('submit', {}, token, { ...run, runId: crypto.randomUUID(), ...changes }, status)
  assert.equal((await fetch(base + 'action=session')).status, 405)
  assert.equal((await fetch(base + 'action=session', { method: 'POST', body: '{}' })).status, 415)
  assert.equal((await fetch(base + 'action=unknown')).status, 404)
  assert.equal((await fetch(new URL('./private/.env', base))).status, 404)
  await api('session', {}, null, { playerId: 'bad' }, 400)
  await api('scores', { ...race, scope: 'friends' }, me, null, 400)
  await api('scores', { ...race, limit: 51 }, me, null, 400)
  await api('scores', { ...race, scope: 'mine' }, null, null, 401)
  await save({}, null, 401)
  await save({}, me + 'a', 401)
  const first = await save(run)
  assert.equal(first.rank, 1)
  assert.equal((await save(run, me, 200)).id, first.id)
  await save({ ...run, value: 85000 }, me, 409)
  await save({ value: 90000 })
  await save({ value: 84000, name: 'MAX' }, other)
  const best = await save({ value: 82000, name: 'MAX', splits: undefined }, other)
  const all = await api('scores', race, me)
  assert.equal(all.scores.length, 2)
  assert.deepEqual(
    all.scores.map((s) => [s.value, s.rank, s.mine]),
    [
      [82000, 1, false],
      [84000, 2, true],
    ],
  )
  assert.equal(all.scores[1].hasGhost, true)
  assert.deepEqual(all.scores[1].splits, run.splits)
  assert.equal(JSON.stringify(all).includes(player), false)
  assert.equal(JSON.stringify(all).includes('frames'), false)
  assert.equal(
    (await api('scores', race)).scores.some((s) => s.mine),
    false,
  )
  const mine = await api('scores', { ...race, scope: 'mine' }, await session(player))
  assert.deepEqual(
    mine.scores.map((s) => s.value),
    [84000, 90000],
  )
  assert.equal((await api('scores', { ...race, limit: 1 })).scores.length, 1)
  assert.deepEqual((await api('ghost', { id: first.id, game: race.game })).ghost, ghost)
  await api('ghost', { id: first.id, game: 'rift' }, null, null, 404)
  assert.equal((await api('scores', { ...race, board: 'monza-gt-rain' })).scores.length, 0)
  const style = { game: 'rift', board: 'copper-ridge-v4', metric: 'points' }
  await save({ ...style, value: 200, ghost: undefined, splits: undefined })
  await save({ ...style, value: 300, ghost: undefined, splits: undefined })
  assert.equal((await api('scores', style)).scores[0].value, 300)
  assert.equal((await api('scores', { ...style, metric: 'time' })).scores.length, 0)
  await save({ game: 'alpenglow', board: 'ambre-race-skis' })
  await save({
    game: 'snooker',
    board: 'practice-line',
    metric: 'points',
    value: 95,
    splits: undefined,
    ghost: undefined,
  })
  for (const bad of [
    { game: 'other' },
    { board: '../bad' },
    { metric: 'other' },
    { name: '<x>' },
    { value: -2 },
    { value: 1.2 },
    { splits: [2000, 1] },
    {
      ghost: {
        version: 1,
        frames: [
          [0, 1],
          [0, 2],
        ],
      },
    },
    { ghost: { version: 1, frames: [[0, 'x']] } },
    {
      ghost: {
        version: 1,
        frames: [
          [10, 1],
          [20, 1, 1],
        ],
      },
    },
    { runId: 'abc' },
  ])
    await save(bad, me, 400)
  await save({ ghost: 'x'.repeat(530000) }, me, 413)
  assert.equal((await api('scores', race)).scores[0].id, best.id)
  // Large trails are compressed and read back only on request.
  const trail = { version: 1, frames: Array.from({ length: 5000 }, (_, i) => [i * 100, i, i / 10, 0]) }
  const large = await save({ board: 'monaco-gt-rain', value: 500000, ghost: trail })
  assert.deepEqual((await api('ghost', { id: large.id, game: race.game })).ghost, trail)
  const tie = await save({ value: 82000, splits: [] })
  assert.equal(tie.rank, 2)
  assert.equal(tie.personalRank, 1)
  for (let n = 0; n < 20; n++) await save({ value: 80000 + n, splits: [] })
  const kept = (await api('scores', { ...race, scope: 'mine', limit: 50 }, me)).scores
  assert.equal(kept.length, 20)
  assert.equal(kept.at(-1).value, 80019)
  assert.equal((await save({ value: 90000 })).id, null)
  await api('ghost', { id: first.id, game: race.game }, null, null, 404)
  // The old database stores compressed bytes as SQLite TEXT. Ownership and
  // retry checks must still work with the original key and the same browser ID.
  const legacy = new DatabaseSync(dir + '/scores.sqlite')
  try {
    const key = readFileSync(dir + '/.secret', 'utf8')
    const owner = createHmac('sha256', key).update('player:' + player).digest('hex')
    const row = legacy.prepare('SELECT owner,run_id FROM runs WHERE id=?').get(large.id)
    assert.equal(row.owner, owner)
    legacy.prepare('UPDATE runs SET ghost=CAST(ghost AS TEXT) WHERE id=?').run(large.id)
    const recovered = await session(player)
    const retry = await save({ board: 'monaco-gt-rain', value: 500000, ghost: trail, runId: row.run_id }, recovered, 200)
    assert.equal(retry.id, large.id)
    assert.deepEqual((await api('ghost', { id: large.id, game: race.game })).ghost, trail)
  } finally {
    legacy.close()
  }
  // Requests from different browser IDs still share the IP write budget.
  let status
  for (let i = 0; i < 121; i++) {
    const res = await fetch(base + 'action=session', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ playerId: crypto.randomUUID() }),
    })
    status = res.status
    await res.text()
    if (status === 429) {
      assert.ok(Number(res.headers.get('retry-after')) > 0)
      break
    }
  }
  assert.equal(status, 429)
})
