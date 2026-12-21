import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import assert from 'node:assert/strict'

const { chromium } = createRequire(resolve('../3d/package.json'))('playwright')
const site = 'http://127.0.0.1:8787/3d-games/'
const selected = process.argv.slice(2)
const browser = await chromium.launch({
  args: process.platform === 'darwin' ? ['--use-angle=metal', '--enable-gpu'] : [],
})
try {
  for (const touch of [false, true]) {
    const page = await browser.newPage({
      viewport: touch ? { width: 844, height: 390 } : { width: 1366, height: 768 },
      isMobile: touch,
      hasTouch: touch,
    })
    const errors = []
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('response', (r) => {
      if (r.status() >= 400) errors.push([r.status(), r.url()])
    })
    page.setDefaultTimeout(15000)
    const activate = (locator) => (touch ? locator.tap() : locator.press('Enter'))
    await page.goto(site)
    for (const game of selected.length ? selected : ['rainline', 'alpenglow', 'snooker', 'rift']) {
      await activate(page.locator('a.' + game))
      await page.waitForURL(site + game + '/')
      if (game === 'snooker') {
        await page.waitForSelector('#shoot:enabled')
        await page.locator('#menu')[touch ? 'tap' : 'click']()
      } else {
        await page.locator('#start')[touch ? 'tap' : 'click']()
        if (game === 'rainline') await page.waitForSelector('#loading', { state: 'detached' })
        else await page.waitForSelector(game === 'rift' ? 'body[data-state=ride]' : 'body[data-state=riding]')
        await page.locator('#pause')[touch ? 'tap' : 'click']()
      }
      const back = page.getByRole('link', { name: /back to game selection/i })
      await back.waitFor({ state: 'visible' })
      await activate(back)
      await page.waitForURL(site)
      await page.waitForSelector('a.' + game)
      assert.equal(page.context().pages().length, 1)
      assert.deepEqual(errors, [])
      console.log(touch ? 'touch' : 'keyboard', game, '→ menu')
    }
    await page.close()
  }
} finally {
  await browser.close()
}
