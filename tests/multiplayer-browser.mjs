import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { serve } from '../scripts/local.mjs'

const browser = await chromium.launch()
const dir = mkdtempSync(tmpdir() + '/multiplayer-')
const server = serve(0, dir, 'dist/3d-games')
try {
  await once(server, 'listening')
  const port = server.address().port
  for (const direct of [true, false]) {
    const host = await browser.newPage()
    const guest = await browser.newPage()
    const errors = []
    for (const page of [host, guest]) {
      page.on('pageerror', e => errors.push(e.message))
      await page.goto('http://127.0.0.1:' + port + '/')
      await page.evaluate(async direct => {
        if (direct) {
          window.RTCPeerConnection = class extends RTCPeerConnection {
            createDataChannel(...args) {
              window.channel = super.createDataChannel(...args)
              return window.channel
            }
          }
        }
        const { multiplayer } = await import('./api/multiplayer.js')
        window.api = multiplayer('rainline', { direct })
      }, direct)
    }
    const code = await host.evaluate(async () => {
      window.room = await api.create({ name: 'ACE', maxPlayers: 2 })
      let x = 0
      room.publish({ x })
      room.addEventListener('message', ({ detail: { data } }) => {
        x += data.dx
        room.publish({ x, sent: data.sent })
      })
      return room.code
    })
    await guest.evaluate(async code => {
      window.room = await api.join(code, { name: 'MAX' })
      window.positions = []
      window.latencies = []
      room.addEventListener('snapshot', ({ detail: { data } }) => {
        if (data.sent) {
          positions.push(data.x)
          latencies.push(performance.now() - data.sent)
        }
      })
      room.addEventListener('close', e => { window.reason = e.detail })
    }, code)
    await guest.waitForFunction(() => room.snapshot?.data.x === 0)
    if (direct) {
      for (const page of [host, guest]) await page.waitForFunction(() => room.directPeers.length === 1, null, { timeout: 8000 })
    }
    await guest.evaluate(async () => {
      for (let i = 0; i < 30; i++) {
        room.send({ dx: 1, sent: performance.now() }, room.hostId)
        await new Promise(resolve => setTimeout(resolve, 33))
      }
    })
    await guest.waitForFunction(() => room.snapshot?.data.x === 30, null, { timeout: 5000 })
    const { positions, latencies } = await guest.evaluate(() => ({ positions, latencies }))
    assert.deepEqual(positions, Array.from({ length: 30 }, (_, i) => i + 1))
    assert.ok(positions.every((p, i) => i === 0 || p > positions[i - 1]))
    for (const page of [host, guest]) {
      assert.deepEqual(await page.evaluate(() => ({
        players: room.players.map(p => p.name),
        state: room.snapshot.data.x,
        clock: Number.isFinite(room.rtt),
        storage: Object.keys(localStorage),
      })), { players: ['ACE', 'MAX'], state: 30, clock: true, storage: [] })
    }
    const final = latencies.at(-1)
    latencies.sort((a, b) => a - b)
    console.log(direct ? 'WebRTC' : 'WebSocket', '30 inputs,', positions.length, 'snapshots,',
      'latest input to snapshot (ms)', { median: latencies[Math.floor(latencies.length/2)], final })
    if (direct) {
      await guest.evaluate(() => window.channel.close())
      for (const page of [host, guest]) await page.waitForFunction(() => room.directPeers.length === 0)
      await guest.evaluate(() => room.send({ dx: 1, sent: performance.now() }, room.hostId))
      await guest.waitForFunction(() => room.snapshot?.data.x === 31, null, { timeout: 5000 })
      console.log('Same room continued over WebSocket after data channel closed')
    }
    await host.evaluate(() => room.leave())
    await guest.waitForFunction(() => window.reason === 'host-left')
    assert.deepEqual(errors, [])
    await host.close()
    await guest.close()
  }
} finally {
  await browser.close()
  server.shutdown()
  rmSync(dir, { recursive: true, force: true })
}
