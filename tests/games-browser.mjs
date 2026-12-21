import assert from 'node:assert/strict'
import { chromium } from 'playwright'

const site = process.env.SITE ?? 'http://127.0.0.1:8787/3d-games/'
const browser = await chromium.launch({
  args: process.platform === 'darwin'
    ? ['--use-gl=angle', '--use-angle=metal', '--enable-gpu']
    : ['--enable-unsafe-swiftshader'],
})
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
  const errors = []
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text())
  })
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('response', (r) => {
    if (r.status() >= 400) errors.push(r.status() + ' ' + r.url())
  })
  await page.goto(site)
  await page.evaluate(() => document.fonts.ready)
  const links = page.locator('main a')
  assert.deepEqual(await links.allTextContents().then((texts) => texts.map((s) => s.trim())), [
    'Rainline',
    'Alpenglow',
    'Snooker',
    'Rift',
  ])
  assert.deepEqual(
    await page.evaluate(() =>
      performance
        .getEntriesByType('resource')
        .filter((r) => r.initiatorType === 'script')
        .map((r) => r.name),
    ),
    [],
  )
  for (const [width, height] of [
    [1440, 900],
    [844, 390],
    [390, 844],
    [320, 568],
    [768, 1024],
    [1024, 768],
    [768, 768],
    [568, 320],
    [390, 390],
    [1920, 800],
  ]) {
    await page.setViewportSize({ width, height })
    const layout = await page.evaluate(() => {
      const { scrollHeight, scrollWidth } = document.documentElement
      const { innerWidth: w, innerHeight: h } = window
      const card = (x, y) => document.elementFromPoint(w * x, h * y)?.closest('a')?.className
      const quadrants = [card(0.25, 0.25), card(0.75, 0.25), card(0.25, 0.75), card(0.75, 0.75)]
      const divider = [card(0.5, 0.25), card(0.5, 0.75)]
      const valid = [...document.querySelectorAll('a')].every((a) => {
        const img = a.querySelector('img')
        const play = a.querySelector('.play').getBoundingClientRect()
        const mark = a.querySelector('.mark').getBoundingClientRect()
        const hit = (x, y) => document.elementFromPoint(x, y)?.closest('a') === a
        return (
          img.naturalWidth > 0 &&
          a.scrollWidth <= a.clientWidth + 1 &&
          hit(mark.left + 1, mark.top + mark.height / 2) &&
          hit(play.right - 1, play.top + play.height / 2)
        )
      })
      return { scrollHeight, scrollWidth, valid, quadrants, divider }
    })
    assert.deepEqual(layout, {
      scrollHeight: height,
      scrollWidth: width,
      valid: true,
      quadrants: ['rainline', 'alpenglow', 'snooker', 'rift'],
      divider: ['rainline', 'rift'],
    })
  }
  await page.keyboard.press('Tab')
  await page.keyboard.press('Enter')
  await page.waitForURL(new URL('rainline/', site).href)
  await page.getByRole('button', { name: /start race/i }).click()
  await page.waitForSelector('#loading', { state: 'detached' })
  await page.keyboard.down('ArrowUp')
  await page.waitForFunction(() => Number(document.querySelector('#speed').textContent) > 25)
  await page.keyboard.up('ArrowUp')
  await page.goBack()
  await page.waitForURL(site)
  await page.setViewportSize({ width: 390, height: 844 })
  await links.nth(1).click()
  await page.waitForURL(new URL('alpenglow/', site).href)
  await page.getByRole('button', { name: /drop in/i }).click()
  await page.waitForSelector('body[data-state=riding]')
  await page.waitForFunction(
    () => parseFloat(document.querySelector('#progress').style.transform.slice(7)) > 0,
  )
  await page.goBack()
  await page.waitForURL(site)
  await page.setViewportSize({ width: 1280, height: 800 })
  await page.getByRole('link', { name: 'Play Snooker' }).click()
  await page.waitForURL(new URL('snooker/', site).href)
  await page.click('#shoot')
  await page.waitForSelector('#shoot:disabled')
  await page.waitForSelector('#shoot:enabled')
  await page.goBack()
  await page.waitForURL(site)
  await page.setViewportSize({ width: 390, height: 844 })
  await page.getByRole('link', { name: 'Play Rift' }).click()
  await page.waitForURL(new URL('rift/', site).href)
  await page.getByRole('button', { name: /drop in/i }).click()
  await page.waitForSelector('body[data-state=ride]')
  await page.waitForFunction(() => Number(document.querySelector('#kmh').textContent) > 20)
  await page.goBack()
  await page.waitForURL(site)
  assert.deepEqual(errors, [])
  console.log(
    '✓ selector loads without game scripts, fits ten sizes, launches all four games and returns via Back',
  )
} finally {
  await browser.close()
}
