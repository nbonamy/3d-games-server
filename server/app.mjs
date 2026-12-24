import { createServer } from 'node:http'
import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import { join, extname } from 'node:path'
import { analytics } from './analytics.mjs'
import { records } from './records.mjs'
import { attachRooms } from './rooms.mjs'

const types = { '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html', '.svg': 'image/svg+xml',
  '.json': 'application/json', '.webp': 'image/webp', '.png': 'image/png', '.woff': 'font/woff', '.woff2': 'font/woff2' }

// Local preview only. Production static assets are served directly by the reverse proxy.
async function preview(root, pathname, res) {
  if (!/^\/[a-zA-Z0-9_./-]*$/.test(pathname) || pathname.includes('/.')) throw Error()
  const file = join(root, pathname, pathname.endsWith('/') ? 'index.html' : '')
  if (!(await stat(file)).isFile()) throw Error()
  res.setHeader('Content-Type', types[extname(file)] || 'application/octet-stream')
  createReadStream(file).on('error', () => res.destroy()).pipe(res)
}

export function createApp({ dir, key, root, origin, grace, password, now }) {
  const store = records(join(dir, 'scores.sqlite'), key)
  const stats = analytics(join(dir, 'analytics.sqlite'), { origin, password, now })
  const app = createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    let url
    try { url = new URL(req.url, 'http://localhost') } catch { return res.writeHead(400).end() }
    const path = url.pathname.replace(/^\/3d-games\//, '/')
    if (path === '/api/health') return res.end('ok')
    const consoleRoute = path === '/console' || path.startsWith('/console/') || path === '/api/analytics'
    if (!consoleRoute && path !== '/api/v1') {
      if (root) {
        try { return await preview(root, path, res) } catch { /* missing asset */ }
      }
      return res.writeHead(404).end()
    }
    res.setHeader('Content-Type', 'application/json; charset=utf-8')
    try {
      const ip = (origin && req.headers['x-real-ip']) || req.socket.remoteAddress
      if (consoleRoute) return await stats.handle(req, res, path, url.searchParams, ip)
      const data = await store.handle(req, res, Object.fromEntries(url.searchParams), ip)
      res.end(JSON.stringify(data))
    } catch (e) {
      if (!e.status) console.error('API error', e.code || e.name)
      res.writeHead(e.status || 503).end(JSON.stringify({ error: e.status ? e.message : 'Service unavailable' }))
    }
  })
  const closeRooms = attachRooms(app, { origin, grace })
  app.on('close', store.close)
  app.on('close', stats.close)
  app.shutdown = () => {
    closeRooms()
    app.close()
  }
  return app
}
