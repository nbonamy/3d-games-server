import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createApp } from '../server/app.mjs'

export function serve(port, dir, root = 'public/3d-games', options = {}) {
  mkdirSync(dir, { recursive: true })
  const secret = join(dir, '.secret')
  if (!existsSync(secret)) writeFileSync(secret, randomBytes(32).toString('hex'), { mode: 0o600, flag: 'wx' })
  const app = createApp({ dir, key: readFileSync(secret, 'utf8'), root, ...options })
  return app.listen(port, '127.0.0.1')
}
