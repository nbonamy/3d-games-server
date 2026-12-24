import { DatabaseSync } from 'node:sqlite'
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { body, check, fail } from './http.mjs'

const games = ['rainline', 'alpenglow', 'rift', 'snooker', 'serre-che', 'sundive', 'rally-bay']
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
const dayMs = 86400000
const day = time => new Date(time).toISOString().slice(0, 10)
const digest = value => createHash('sha256').update(value).digest()
const sessionSeconds = 8 * 3600

function validate(data) {
  const { id, visit, game, mode, multiplayer, touch, state, ms, seq } = data
  check(Object.keys(data).length === 9 && games.includes(game), 'event')
  check(typeof id === 'string' && uuid.test(id) && typeof visit === 'string' && uuid.test(visit), 'id')
  check(typeof mode === 'string' && /^[a-z0-9][a-z0-9-]{0,31}$/.test(mode), 'mode')
  check(typeof multiplayer === 'boolean' && typeof touch === 'boolean', 'flags')
  check(['playing', 'paused', 'finished', 'quit'].includes(state), 'state')
  check(Number.isSafeInteger(seq) && seq > 0 && Number.isSafeInteger(ms) && ms >= 0, 'progress')
}

function storage(file) {
  const db = new DatabaseSync(file)
  db.exec(`PRAGMA journal_mode=WAL;
    PRAGMA synchronous=NORMAL;
    CREATE TABLE IF NOT EXISTS plays (
      id TEXT PRIMARY KEY, visit TEXT NOT NULL, game TEXT NOT NULL, mode TEXT NOT NULL,
      multiplayer INTEGER NOT NULL, touch INTEGER NOT NULL, day TEXT NOT NULL,
      started INTEGER NOT NULL, seen INTEGER NOT NULL, state TEXT NOT NULL, ms INTEGER NOT NULL, seq INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS plays_day ON plays(day, game);
    CREATE INDEX IF NOT EXISTS playing ON plays(seen) WHERE state='playing'`)
  // Every heartbeat is a complete snapshot. A lost start or a late retry must not duplicate a play.
  const upsert = db.prepare(`INSERT INTO plays VALUES (?,?,?,?,?,?,?,?,?,?,min(?,30000),?)
    ON CONFLICT(id) DO UPDATE SET seen=excluded.seen, state=excluded.state, seq=excluded.seq,
      ms=max(ms, min(?, excluded.seen-started+30000))
    WHERE excluded.seq>seq AND state IN ('playing','paused') AND excluded.visit=visit AND excluded.game=game`)
  function ingest(data, time) {
    validate(data)
    const { id, visit, game, mode, multiplayer, touch, state, ms, seq } = data
    upsert.run(id, visit, game, mode, +multiplayer, +touch, day(time), time, time, state, ms, seq, ms)
  }

  const metrics = `count(*) plays, coalesce(sum(ms),0) ms, count(*) FILTER(WHERE state='finished') finished,
    count(*) FILTER(WHERE state='quit') quit, coalesce(sum(multiplayer),0) multiplayer, coalesce(sum(touch),0) touch`
  const filter = "WHERE day BETWEEN ? AND ? AND (?='' OR game=?)"
  const total = db.prepare(`SELECT ${metrics}, count(DISTINCT visit) visits FROM plays ${filter}`)
  const daily = db.prepare(`SELECT day,game,${metrics} FROM plays ${filter} GROUP BY day,game ORDER BY day,game`)
  const modes = db.prepare(`SELECT game,mode,count(*) plays FROM plays ${filter}
    GROUP BY game,mode ORDER BY plays DESC,game,mode LIMIT 8`)
  const live = db.prepare("SELECT count(*) n FROM plays WHERE state='playing' AND seen>? AND (?='' OR game=?)")
  function report(query, time) {
    const days = Number(query.get('days') ?? 30)
    const game = query.get('game') ?? ''
    const end = query.get('end') ?? day(time)
    check([7, 30, 90].includes(days) && (!game || games.includes(game)), 'filters')
    const last = Date.parse(end)
    check(/^20\d\d-\d\d-\d\d$/.test(end) && Number.isFinite(last) && day(last) === end && last <= time, 'end date')
    const start = day(last - (days - 1) * dayMs)
    const range = [start, end, game, game]
    return { start, end, today: day(time), games, live: live.get(time - 90000, game, game).n,
      total: total.get(...range), daily: daily.all(...range), modes: modes.all(...range) }
  }
  return { ingest, report, close: () => db.close() }
}

export function analytics(file, { origin, password, now = Date.now }) {
  const db = storage(file)
  const expected = password && digest(password)
  const sessions = new Map()
  const attempts = new Map()
  const events = new Map()
  const cookie = origin ? '__Host-arcadeConsole' : 'arcadeConsole'
  function setCookie(res, token) {
    res.setHeader('Set-Cookie', `${cookie}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${token ? sessionSeconds : 0}${origin ? '; Secure' : ''}`)
  }
  // Bounded, process-local counters. No address is written to the analytics database.
  function limit(map, ip, max, window, res) {
    const key = digest(ip).toString('hex')
    const time = now()
    let item = map.get(key)
    if (!item || item.until <= time) {
      if (map.size >= 10000) map.delete(map.keys().next().value)
      item = { until: time + window, count: 0 }
      map.set(key, item)
    }
    if (++item.count > max) {
      res.setHeader('Retry-After', Math.ceil((item.until - time) / 1000))
      fail(429, 'Please try later')
    }
    return key
  }

  async function handle(req, res, path, query, ip) {
    const token = (req.headers.cookie || '').split(/;\s*/).find(c => c.startsWith(cookie + '='))?.slice(cookie.length + 1)
    const signedIn = sessions.get(token) > now()
    res.setHeader('Content-Security-Policy', "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'; object-src 'none'")
    res.setHeader('Referrer-Policy', 'no-referrer')
    if (origin && req.headers.origin && req.headers.origin !== origin) fail(403, 'Wrong origin')
    if (req.method === 'POST') {
      if (path === '/api/analytics') {
        limit(events, ip, 300, 60000, res)
        db.ingest(await body(req, 1024), now())
      } else if (path === '/console/login') {
        if (!expected) fail(503, 'Console disabled')
        const { password } = await body(req, 1024)
        const key = limit(attempts, ip, 5, 600000, res)
        if (typeof password !== 'string' || !timingSafeEqual(expected, digest(password))) fail(401, 'Invalid password')
        attempts.delete(key)
        sessions.delete(token)
        if (sessions.size >= 64) sessions.delete(sessions.keys().next().value)
        const next = randomBytes(32).toString('hex')
        sessions.set(next, now() + sessionSeconds * 1000)
        setCookie(res, next)
      } else if (path === '/console/logout') {
        await body(req, 1024)
        sessions.delete(token)
        setCookie(res, '')
      } else fail(404, 'Unknown endpoint')
      return res.writeHead(204).end()
    }
    if (req.method !== 'GET') fail(405, 'Method not allowed')
    if (path === '/console/report') {
      if (!signedIn) fail(401, 'Sign in required')
      return res.end(JSON.stringify(db.report(query, now())))
    }
    if (path === '/console') return res.writeHead(302, { Location: '/console/' }).end()
    const files = {
      '/console/': [signedIn ? 'index.html' : 'login.html', 'text/html'],
      '/console/style.css': ['style.css', 'text/css'],
      '/console/login.js': ['login.js', 'text/javascript'],
      '/console/dashboard.js': signedIn && ['dashboard.js', 'text/javascript'],
    }
    if (!files[path]) fail(404, 'Unknown endpoint')
    const [file, type] = files[path]
    const content = await readFile(new URL('./console/' + file, import.meta.url))
    res.setHeader('Content-Type', type + '; charset=utf-8')
    res.end(content)
  }
  return { handle, close: db.close }
}
