import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { serve } from '../scripts/local.mjs'

async function setup(t, options = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'analytics-'))
  let time = Date.parse('2026-12-19T23:59:50Z')
  const password = randomUUID()
  const server = serve(0, dir, undefined, { password, now: () => time, ...options })
  await new Promise(resolve => server.once('listening', resolve))
  t.after(async () => {
    await new Promise(resolve => { server.once('close', resolve); server.shutdown() })
    rmSync(dir, { recursive: true })
  })
  const base = 'http://127.0.0.1:' + server.address().port
  const get = (path, cookie = '') => fetch(base + path, { headers: { cookie } })
  const post = (path, data, headers = {}) => fetch(base + path, { method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(data) })
  const login = () => post('/console/login', { password })
  const track = data => post('/api/analytics', data)
  return { get, post, track, login, advance: ms => { time += ms } }
}

const play = () => ({ game: 'rift', mode: 'trail', id: randomUUID(), visit: randomUUID(),
  multiplayer: false, touch: true, state: 'playing', seq: 1, ms: 0 })

test('console gates reports, expires and revokes sessions, and limits failed logins', async t => {
  const { get, post, login, advance } = await setup(t, { origin: 'https://example.org' })
  assert.equal((await get('/console/report')).status, 401)
  assert.equal((await post('/console/login', {}, { Origin: 'https://other.invalid' })).status, 403)
  const response = await login()
  assert.equal(response.status, 204)
  const header = response.headers.get('set-cookie')
  for (const attr of ['HttpOnly','Secure','SameSite=Strict']) assert.ok(header.includes(attr))
  const cookie = header.split(';')[0]
  assert.equal((await get('/console/report', cookie)).status, 200)
  assert.equal((await post('/console/logout', {}, { cookie })).status, 204)
  assert.equal((await get('/console/report', cookie)).status, 401)
  const next = (await login()).headers.get('set-cookie').split(';')[0]
  advance(86400000)
  assert.equal((await get('/console/report', next)).status, 401)
  for (let i = 0; i < 5; i++) assert.equal((await post('/console/login', { password: 'wrong' })).status, 401)
  assert.equal((await login()).status, 429)
  advance(601000)
  assert.equal((await login()).status, 204)
})

test('missing password disables console without preventing game events', async t => {
  const { get, track, login } = await setup(t, { password: undefined })
  assert.equal((await login()).status, 503)
  assert.equal((await get('/console/report')).status, 401)
  assert.equal((await track(play())).status, 204)
})

test('counts each play once on its UTC start day across retries, midnight and late events', async t => {
  const { get, track, login, advance } = await setup(t)
  const cookie = (await login()).headers.get('set-cookie').split(';')[0]
  const report = async (q = '') => (await get('/console/report?days=7' + q, cookie)).json()
  const a = play()
  for (const entry of [a, a, { ...a, id: randomUUID(), state: 'quit' }]) assert.equal((await track(entry)).status, 204)
  assert.equal((await report()).live, 1)
  advance(15000)
  await track({ ...a, seq: 3, state: 'finished', ms: 14000 })
  await track({ ...a, seq: 2, state: 'paused', ms: 6000 })
  await track({ ...a, seq: 4, ms: 15000 })
  await track({ ...play(), game: 'serre-che', mode: 'race', multiplayer: true, touch: false })
  const data = await report()
  assert.equal(data.total.plays, 3)
  assert.equal(data.total.finished, 1)
  assert.equal(data.total.quit, 1)
  assert.equal(data.total.ms, 14000)
  assert.equal(data.total.visits, 2)
  assert.equal(data.total.multiplayer, 1)
  assert.equal(data.total.touch, 2)
  assert.deepEqual(data.daily.map(r => [r.day, r.game, r.plays]),
    [['2026-12-19','rift',2], ['2026-12-20','serre-che',1]])
  assert.equal(data.modes[0].mode, 'trail')
  assert.ok(!JSON.stringify(data).includes(a.visit))
  assert.ok(!JSON.stringify(data).includes(a.id))
  assert.equal((await report('&game=rift')).total.plays, 2)
  assert.equal((await report('&end=2026-12-19')).total.plays, 2)
  advance(91000)
  assert.equal((await report()).live, 0)
  assert.equal((await get('/console/report?end=2026-02-31', cookie)).status, 400)
  assert.equal((await get('/console/report?days=99999', cookie)).status, 400)
})

test('ingestion rejects unknown fields, oversized bodies and invalid identifiers', async t => {
  const { post, track } = await setup(t)
  for (const fields of [{ name: 'ABC' }, { game: 'bogus' }, { seq: 0 }, { ms: -1 }, { id: 'bad' },
    { mode: '<script>' }, { touch: 1 }, { state: 'unknown' }]) {
    assert.equal((await track({ ...play(), ...fields })).status, 400)
  }
  assert.equal((await post('/api/analytics', play(), { 'Content-Type': 'text/plain' })).status, 415)
  assert.equal((await track({ ...play(), mode: 'a'.repeat(2048) })).status, 413)
})
