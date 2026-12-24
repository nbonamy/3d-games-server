import { body, check, fail } from './http.mjs'
import { DatabaseSync } from 'node:sqlite'
import { randomBytes, createHmac, createHash, timingSafeEqual } from 'node:crypto'
import { gzipSync, gunzipSync } from 'node:zlib'
import { isDeepStrictEqual } from 'node:util'

export const games = ['rainline', 'alpenglow', 'rift', 'snooker']
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
const ttl = 900
const where = 'game=? AND board=? AND metric=?'
const order = 'ORDER BY sort,created,id'

function board({ game, board, metric }) {
  check(games.includes(game), 'game')
  check(typeof board === 'string' && /^[a-z0-9][a-z0-9-]{0,63}$/.test(board), 'board')
  check(['time', 'points'].includes(metric), 'metric')
  return [game, board, metric]
}
function validate({ metric, value, name, runId, splits = [], ghost }) {
  check(typeof runId === 'string' && uuid.test(runId), 'runId')
  check(typeof name === 'string' && /^[A-Z0-9]{3}$/.test(name), 'name')
  const time = metric === 'time'
  check(Number.isInteger(value) && (time ? value >= 1000 && value <= 3600000 : value >= 0 && value <= 1e8), 'value')
  check(Array.isArray(splits) && splits.length <= 64 && splits.every((s, i) =>
    Number.isInteger(s) && s > (splits[i-1] ?? 0) && s <= (time ? value : 3600000)), 'splits')
  if (ghost == null) return
  const frames = ghost.frames
  check(ghost.version === 1 && Object.keys(ghost).length === 2 && Array.isArray(frames)
    && frames.length >= 2 && frames.length <= 5000, 'ghost')
  const width = frames[0]?.length
  check(width >= 2 && width <= 16 && frames.every((frame, i) => Array.isArray(frame) && frame.length === width
    && Number.isInteger(frame[0]) && frame[0] > (frames[i-1]?.[0] ?? -1) && frame[0] <= 3600000
    && frame.every(v => Number.isFinite(v) && Math.abs(v) <= 1e7)), 'frames')
}

export function records(file, key) {
  if (!/^[a-f0-9]{64}$/.test(key)) throw Error('Missing or invalid signing key')
  const db = new DatabaseSync(file)
  db.exec(`PRAGMA busy_timeout=5000;
    PRAGMA journal_mode=WAL;
    CREATE TABLE IF NOT EXISTS runs (
      id TEXT PRIMARY KEY, game TEXT NOT NULL, board TEXT NOT NULL, metric TEXT NOT NULL,
      owner TEXT NOT NULL, run_id TEXT NOT NULL, digest TEXT NOT NULL, name TEXT NOT NULL,
      value INTEGER NOT NULL, sort INTEGER NOT NULL, created INTEGER NOT NULL, splits TEXT NOT NULL, ghost BLOB,
      UNIQUE(game,board,metric,owner,run_id)
    );
    CREATE INDEX IF NOT EXISTS personal ON runs(game,board,metric,owner,sort,created,id);
    CREATE INDEX IF NOT EXISTS leaderboard ON runs(game,board,metric,sort,created,id);
    CREATE TABLE IF NOT EXISTS limits (bucket TEXT PRIMARY KEY, expires INTEGER NOT NULL, hits INTEGER NOT NULL)`)
  const statements = new Map()
  function sql(text) {
    if (!statements.has(text)) statements.set(text, db.prepare(text))
    return statements.get(text)
  }
  const mac = text => createHmac('sha256', key).update(text).digest('hex')
  const now = () => Math.floor(Date.now() / 1000)

  function identity(header) {
    if (!header) return null
    const m = /^Bearer ([a-f0-9]{64})\.([0-9]{10})\.([a-f0-9]{64})$/.exec(header)
    if (!m || +m[2] <= now() || !timingSafeEqual(Buffer.from(m[3]), Buffer.from(mac('session:' + m[1] + '.' + m[2])))) {
      fail(401, 'Invalid or expired session')
    }
    return m[1]
  }
  function throttle(ip, action, res) {
    const window = Math.floor(now() / 600)
    const expires = (window + 1) * 600
    const bucket = mac(action + ':' + window + ':' + ip)
    const { hits } = sql(`INSERT INTO limits VALUES (?, ?, 1)
      ON CONFLICT(bucket) DO UPDATE SET hits=hits+1 RETURNING hits`).get(bucket, expires)
    if (hits === 1) sql('DELETE FROM limits WHERE expires<=?').run(now())
    if (hits > 120) {
      res.setHeader('Retry-After', Math.max(1, expires - now()))
      fail(429, 'Please try later')
    }
  }

  function scores(query, owner) {
    const params = board(query)
    const { scope = 'all', limit = '10' } = query
    check(['mine', 'all'].includes(scope), 'scope')
    if (scope === 'mine' && !owner) fail(401, 'Session required')
    check(/^[1-9][0-9]?$/.test(limit) && +limit <= 50, 'limit')
    const filter = scope === 'mine' ? 'owner=?' : `id=(SELECT id FROM runs p WHERE p.game=r.game
      AND p.board=r.board AND p.metric=r.metric AND p.owner=r.owner ${order} LIMIT 1)`
    if (scope === 'mine') params.push(owner)
    const rows = sql(`SELECT id,name,value,created,splits,ghost IS NOT NULL AS hasGhost,owner
      FROM runs r WHERE ${where} AND ${filter} ${order} LIMIT ?`).all(...params, +limit)
    return { scores: rows.map(({ owner: player, splits, hasGhost, ...rest }, i) => ({
      ...rest, rank: i+1, mine: player === owner, splits: JSON.parse(splits), hasGhost: !!hasGhost,
    })) }
  }

  function submit(data, owner, res) {
    const params = [...board(data), owner]
    validate(data)
    const { runId, name, value, ghost } = data
    const sort = data.metric === 'time' ? value : -value
    const splits = JSON.stringify(data.splits ?? [])
    db.exec('BEGIN IMMEDIATE')
    try {
      // The original SQLite driver stored gzipped bytes with TEXT affinity.
      // Compare decoded data so retries survive serializer and zlib changes.
      const old = sql(`SELECT id,name,value,splits,CAST(ghost AS BLOB) AS trail FROM runs
        WHERE ${where} AND owner=? AND run_id=?`).get(...params, runId)
      const id = old?.id ?? randomBytes(16).toString('hex')
      if (old) {
        const previous = old.trail ? JSON.parse(gunzipSync(old.trail)) : null
        if (old.name !== name || old.value !== value || old.splits !== splits ||
          !isDeepStrictEqual(previous, ghost ?? null)) fail(409, 'Run ID already used')
      } else {
        const trail = ghost ? gzipSync(JSON.stringify(ghost), { level: 5 }) : null
        const digest = createHash('sha256').update(name + ':' + sort + ':' + splits + ':').update(trail ?? '').digest('hex')
        const created = Math.floor((performance.timeOrigin + performance.now()) * 1000)
        sql(`INSERT INTO runs (id,game,board,metric,owner,run_id,digest,name,value,sort,created,splits,ghost)
          VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(id, ...params, runId, digest, name, value, sort, created, splits, trail)
        sql(`DELETE FROM runs WHERE id IN (SELECT id FROM runs WHERE ${where} AND owner=?
          ${order} LIMIT -1 OFFSET 20)`).run(...params)
      }
      const top = sql(`SELECT id FROM runs WHERE ${where} AND owner=? ${order}`).all(...params)
      const index = top.findIndex(row => row.id === id)
      const rank = index === 0 ? sql(`SELECT count(DISTINCT owner)+1 AS rank FROM runs WHERE ${where}
        AND owner<>? AND (sort,created,id)<(SELECT sort,created,id FROM runs WHERE id=?)`).get(...params, id).rank : null
      db.exec('COMMIT')
      res.statusCode = old ? 200 : 201
      return { id: index < 0 ? null : id, rank, personalRank: index < 0 ? null : index + 1 }
    } catch (e) {
      db.exec('ROLLBACK')
      throw e
    }
  }

  async function handle(req, res, query, ip) {
    const { action } = query
    if (!['session','submit','scores','ghost'].includes(action)) fail(404, 'Unknown endpoint')
    const method = ['session','submit'].includes(action) ? 'POST' : 'GET'
    if (req.method !== method) {
      res.setHeader('Allow', method)
      fail(405, 'Method not allowed')
    }
    if (action === 'session') {
      throttle(ip, action, res)
      const { playerId } = await body(req, 512)
      check(typeof playerId === 'string' && uuid.test(playerId), 'playerId')
      const payload = mac('player:' + playerId) + '.' + (now() + ttl)
      return { token: payload + '.' + mac('session:' + payload), expiresIn: ttl }
    }
    if (action === 'ghost') {
      check(games.includes(query.game), 'game')
      check(/^[a-f0-9]{32}$/.test(query.id), 'id')
      const row = sql('SELECT CAST(ghost AS BLOB) AS trail FROM runs WHERE game=? AND id=?').get(query.game, query.id)
      if (!row?.trail) fail(404, 'Ghost unavailable')
      return { ghost: JSON.parse(gunzipSync(row.trail)) }
    }
    const owner = identity(req.headers.authorization)
    if (action === 'scores') return scores(query, owner)
    if (!owner) fail(401, 'Session required')
    throttle(ip, action, res)
    return submit(await body(req, 524288), owner, res)
  }
  return { handle, close: () => db.close() }
}
