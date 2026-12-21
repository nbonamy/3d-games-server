import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import assert from 'node:assert/strict'

const { chromium } = createRequire(resolve('../3d/package.json'))('playwright')
const live = process.argv.includes('--live')
const { ARCADE_ORIGIN: origin, ARCADE_HOST: host } = process.env
if (live) {
  assert.match(origin, /^https:\/\/[a-zA-Z0-9.-]+(:[0-9]+)?$/, 'Set ARCADE_ORIGIN to the HTTPS origin')
  assert.match(host, /^[a-zA-Z0-9_][a-zA-Z0-9_.@-]*$/, 'Set ARCADE_HOST to the SSH destination')
}
const site = (live ? origin : 'http://127.0.0.1:8787') + '/3d-games/'
const board = 'verify-' + randomUUID()
const browser = await chromium.launch()
try {
  const a = await browser.newPage()
  const b = await browser.newPage()
  async function load(page) {
    await page.goto(site)
    await page.waitForSelector('a.rift')
    await page.evaluate(async (board) => {
      const { arcade } = await import('./api/client.js')
      window.records = arcade('rift')
      window.eventKey = { board, metric: 'time' }
    }, board)
  }
  await load(a)
  await load(b)
  const first = await a.evaluate(async () =>
    records.save({
      ...eventKey,
      name: 'ace',
      value: 92030,
      ghost: {
        version: 1,
        frames: [
          [0, 1.1, 2.2],
          [100, 2.3, -4],
        ],
      },
      splits: [11000, 91000],
    }),
  )
  assert.equal(first.rank, 1)
  await b.evaluate(async () => records.save({ ...eventKey, name: 'MAX', value: 91000 }))
  await load(a)
  const result = await a.evaluate(async (id) => {
    const { scores } = await records.list(eventKey)
    const own = await records.list({ ...eventKey, scope: 'mine' })
    const trail = await records.ghost(id)
    return { scores, personal: own.scores, name: records.name, trail, keys: Object.keys(localStorage) }
  }, first.id)
  assert.equal(result.name, 'ACE')
  assert.deepEqual(
    result.scores.map((s) => [s.name, s.rank, s.mine]),
    [
      ['MAX', 1, false],
      ['ACE', 2, true],
    ],
  )
  assert.deepEqual(
    result.personal.map((s) => s.id),
    [first.id],
  )
  assert.deepEqual(result.trail.ghost.frames, [
    [0, 1.1, 2.2],
    [100, 2.3, -4],
  ])
  assert.deepEqual(result.keys.sort(), ['3d-games.name.v1', '3d-games.player.v1'])
  assert.deepEqual(
    await b.evaluate(async () =>
      (await records.list({ ...eventKey, scope: 'mine' })).scores.map((s) => s.name),
    ),
    ['MAX'],
  )
  console.log(
    site,
    'two identities, name persistence, personal and all-time boards and ghost playback data OK',
  )
} finally {
  await browser.close()
  if (live) {
    // Only the randomly generated board for this invocation is removed.
    assert.match(board, /^verify-[a-f0-9-]{36}$/)
    execFileSync('ssh', [
      '-o',
      'BatchMode=yes',
      host,
      "sqlite3 3d-games/api/private/scores.sqlite \"DELETE FROM runs WHERE game='rift' AND board='" +
        board +
        '\';"',
    ])
    const list = await fetch(site + 'api/v1.php?action=scores&game=rift&metric=time&board=' + board)
    assert.deepEqual((await list.json()).scores, [])
    console.log('Temporary live board removed')
  }
}
