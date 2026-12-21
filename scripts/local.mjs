import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'

export function serve(port, dir, root = 'public') {
  const local = '.check/php/sapi/cli/php'
  const php = process.env.PHP || (existsSync(local) ? local : 'php')
  mkdirSync(dir, { recursive: true })
  const secret = resolve(dir, '.secret')
  if (!existsSync(secret)) writeFileSync(secret, randomBytes(32).toString('hex'), { mode: 0o600, flag: 'wx' })
  return spawn(php, ['-S', '127.0.0.1:' + port, '-t', root, 'scripts/router.php'], {
    env: { ...process.env, ARCADE_STORAGE: resolve(dir), ARCADE_SECRET: readFileSync(secret, 'utf8') },
    stdio: ['ignore', 'inherit', 'pipe'],
  })
}
