import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import { once } from 'node:events'
import { mkdtempSync, rmSync, readFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { chromium } from 'playwright'
import { serve } from '../scripts/local.mjs'

const password = randomUUID()
const dir = mkdtempSync(tmpdir() + '/analytics-')
const browser = await chromium.launch()
let now = Date.parse('2026-12-01T10:00:00Z')
const server = serve(0, dir, 'dist/3d-games', { password, now: () => now })
try {
  await once(server, 'listening')
  const site = 'http://127.0.0.1:' + server.address().port
  const page = await browser.newPage({ viewport: { width: 1300, height: 1080 } })
  page.setDefaultTimeout(5000)
  const errors = []
  page.on('pageerror', e => errors.push(e.message))
  page.on('console', m => { if (m.text().includes('Content Security Policy')) errors.push(m.text()) })
  await page.goto(site + '/console')
  const screenshot = async name => {
    if (process.env.SCREENSHOTS) await page.screenshot({ path: process.env.SCREENSHOTS + '/' + name + '.png', fullPage: true })
  }
  await screenshot('login')
  await page.fill('input', password)
  await page.click('form button')
  await page.waitForSelector('#chart p')
  const game = await browser.newPage()
  await game.clock.install()
  await game.goto(site)
  const events = []
  game.on('response', r => { if (r.url().endsWith('/api/analytics')) events.push(r.request().postDataJSON()) })
  async function waitForEvents(count) {
    for (let i = 0; i < 100 && events.length < count; i++) await delay(20)
    assert.equal(events.length, count)
  }
  await game.evaluate(async () => {
    const { analytics } = await import('/api/analytics.js')
    window.tracker = analytics('rift')
    tracker.start({ mode: 'trail' })
  })
  await game.clock.runFor(31000)
  await game.evaluate(() => tracker.pause())
  await game.clock.runFor(50000)
  await game.evaluate(() => { tracker.resume(); tracker.finish(); tracker.finish(); tracker.start(); tracker.start(); tracker.quit() })
  await waitForEvents(9)
  const finish = events.find(e => e.state === 'finished')
  assert.ok(finish.ms >= 31000 && finish.ms < 32000)
  assert.equal(new Set(events.map(e => e.visit)).size, 1)
  await page.reload()
  await page.waitForSelector('#bars')
  assert.equal(await page.locator('#metrics strong').first().innerText(), '3')
  await game.evaluate(async () => {
    const { analytics } = await import('/api/analytics.js')
    tracker.start({ mode: 'frame' })
    tracker.pause()
    const drill = analytics('rift')
    drill.start({ mode: 'drill' })
    drill.finish()
    drill.destroy()
    tracker.resume()
    tracker.finish()
  })
  await waitForEvents(15)
  assert.equal(new Set(events.map(e => e.visit)).size, 1)
  assert.equal(new Set(events.map(e => e.id)).size, 5)
  assert.equal(events.filter(e => e.state === 'finished').length, 3)
  // Seed the isolated server with enough varied traffic to exercise the chart and filters.
  for (let d = 0; d < 14; d++) {
    now += 86400000
    for (let i = 0; i < (d * 13) % 25 + 4; i++) {
      const [game, mode] = [['rainline','race'],['alpenglow','slalom'],['rift','trail'],
        ['snooker','frame'],['serre-che','downhill']][(i * i + d + i * d) % 5]
      const res = await fetch(site + '/api/analytics', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...finish, id: randomUUID(), visit: randomUUID(), game, mode,
          touch: i % 4 === 0, multiplayer: i % 3 === 0, state: i % 7 ? 'finished' : 'quit' }) })
      assert.equal(res.status, 204)
    }
  }
  await page.reload()
  await page.waitForSelector('form')
  await page.fill('input', password)
  await page.click('form button')
  await page.waitForSelector('#bars')
  await screenshot('desktop')
  await page.setViewportSize({ width: 375, height: 812 })
  await screenshot('mobile')
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 375)
  await page.selectOption('#game', 'rift')
  await page.waitForFunction(() => document.querySelectorAll('#games tr').length === 1)
  await page.selectOption('#days', '7')
  await page.waitForFunction(() => document.querySelectorAll('#bars button').length === 7)
  await page.locator('#bars button').last().click()
  assert.match(await page.innerText('#tip'), /Dec 15/)
  const [download] = await Promise.all([page.waitForEvent('download'), page.click('#export')])
  const csv = readFileSync(await download.path(), 'utf8').trim().split('\r\n')
  assert.equal(csv.length, 8)
  assert.ok(csv.slice(1).every(row => row.includes(',rift,')))
  await page.click('#logout')
  await page.waitForSelector('form')
  assert.equal((await page.request.get(site + '/console/report')).status(), 401)
  assert.deepEqual(errors, [])
  console.log('Analytics lifecycle, console, filters, CSV and sign out passed')
} finally {
  await browser.close()
  server.shutdown()
  await once(server, 'close')
  rmSync(dir, { recursive: true })
}
