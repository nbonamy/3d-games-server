import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import WebSocket from 'ws'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { serve } from '../scripts/local.mjs'
import { multiplayer } from '../public/3d-games/api/multiplayer.js'

async function setup(t, grace = 3000) {
  const dir = mkdtempSync(tmpdir() + '/rooms-')
  const origin = 'http://localhost:8787'
  const server = serve(0, dir, undefined, { origin, grace })
  await once(server, 'listening')
  const url = 'ws://127.0.0.1:' + server.address().port + '/api/realtime'
  const sockets = []
  const original = globalThis.WebSocket
  globalThis.WebSocket = class extends WebSocket {
    constructor(url) {
      super(url, { origin })
      sockets.push(this)
    }
  }
  t.after(() => {
    globalThis.WebSocket = original
    server.shutdown()
    rmSync(dir, { recursive: true, force: true })
  })
  return { api: multiplayer('rift', { url }), url, sockets, origin }
}
const next = (room, type) => new Promise(resolve =>
  room.addEventListener(type, e => resolve(e.detail), { once: true }))

test('codes, game isolation, membership, room controls and explicit departures', { timeout: 10000 }, async t => {
  const { api, url } = await setup(t)
  const host = await api.create({ name: 'ace', maxPlayers: 2 })
  t.after(() => host.leave())
  assert.match(host.code, /^[A-Z2-9]{6}$/)
  assert.equal(host.isHost, true)
  assert.equal(host.players[0].name, 'ACE')
  await assert.rejects(multiplayer('snooker', { url }).join(host.code), /not-found/)
  host.lock(true)
  await next(host, 'players')
  await assert.rejects(api.join(host.code), /locked/)
  host.lock(false)
  await next(host, 'players')
  const change = next(host, 'players')
  const guest = await api.join(' ' + host.code.toLowerCase() + ' ', { name: 'max' })
  t.after(() => guest.leave())
  await change
  assert.deepEqual(host.players, guest.players)
  assert.equal(guest.hostId, host.id)
  assert.notEqual(guest.id, host.id)
  assert.deepEqual(Object.keys(guest.players[0]).sort(), ['connected', 'id', 'name'])
  await assert.rejects(api.join(host.code), /full/)
  const left = next(host, 'players')
  await guest.leave()
  await left
  assert.equal(host.players.length, 1)
  const other = await api.join(host.code)
  t.after(() => other.leave())
  const end = next(other, 'close')
  await host.leave()
  assert.equal(await end, 'host-left')
  await assert.rejects(api.join(host.code), /not-found/)
})

test('WebSocket carries ordered inputs, directed messages and latest state', { timeout: 10000 }, async t => {
  const { api } = await setup(t)
  const host = await api.create()
  t.after(() => host.leave())
  const joined = next(host, 'players')
  const a = await api.join(host.code)
  await joined
  t.after(() => a.leave())
  const state = next(a, 'snapshot')
  host.publish({ tick: 40, empty: {} })
  const snap = await state
  assert.deepEqual(snap.data, { tick: 40, empty: {} })
  const b = await api.join(host.code)
  t.after(() => b.leave())
  assert.deepEqual(b.snapshot.data, snap.data)
  const received = [], leaked = []
  b.addEventListener('message', e => leaked.push(e.detail))
  host.addEventListener('message', e => received.push(e.detail))
  const last = new Promise(resolve => host.addEventListener('message', e => {
    if (e.detail.data.i === 19) resolve()
  }))
  for (let i = 0; i < 20; i++) a.send({ i, from: host.id }, host.id)
  await last
  assert.deepEqual(received.map(m => m.data.i), Array.from({ length: 20 }, (_, i) => i))
  assert.ok(received.every(m => m.from === a.id && m.seq > snap.seq))
  const broadcast = next(b, 'message')
  host.send({ start: true })
  assert.deepEqual((await broadcast).data, { start: true })
  assert.equal(leaked.length, 1)
  assert.throws(() => a.publish({}), /host-only/)
  assert.throws(() => a.send('a'.repeat(17000)), /too-large/)
  await Promise.all([a.leave(), b.leave(), host.leave()])
})

test('a guest recovers its seat and snapshot in a locked room', { timeout: 5000 }, async t => {
  const { api, sockets } = await setup(t)
  const host = await api.create({ maxPlayers: 2 })
  const guest = await api.join(host.code)
  const id = guest.id
  host.lock()
  await next(guest, 'players')
  const offline = new Promise(resolve => host.addEventListener('players', () => {
    if (!host.players[1].connected) resolve()
  }))
  const resumed = next(guest, 'reconnected')
  sockets[1].terminate()
  await offline
  assert.equal(host.players[1].connected, false)
  host.publish({ turn: 8 })
  await resumed
  assert.equal(guest.id, id)
  assert.equal(guest.locked, true)
  assert.deepEqual(guest.snapshot.data, { turn: 8 })
  guest.leave()
  host.leave()
})

test('host expiry, sender permissions and handshake boundaries', { timeout: 5000 }, async t => {
  const { api, sockets, url, origin } = await setup(t, 50)
  const foreign = new WebSocket(url, { origin: 'https://other.invalid' })
  assert.match((await once(foreign, 'error'))[0].message, /403/)
  const host = await api.create()
  const guest = await api.join(host.code)
  const denied = next(guest, 'error')
  sockets[1].send(JSON.stringify({ type: 'snapshot', body: { type: 'snapshot', seq: 1 } }))
  assert.equal(await denied, 'host-only')
  const bad = new WebSocket(url, { origin })
  await once(bad, 'open')
  bad.send('x'.repeat(21000))
  assert.equal((await once(bad, 'close'))[0], 1009)
  const end = next(guest, 'close')
  sockets[0].terminate()
  assert.equal(await end, 'host-left')
  host.leave()
  await assert.rejects(api.join(host.code), /not-found/)
})
