import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { parseEnv } from 'node:util'
import { serve } from './local.mjs'

const dir = '.check/dev'
const file = dir + '/.env'
mkdirSync(dir, { recursive: true })
let password = process.env.ARCADE_ANALYTICS_PASSWORD
if (!password) {
  if (!existsSync(file)) {
    const generated = randomBytes(18).toString('base64url')
    writeFileSync(file, `ARCADE_ANALYTICS_PASSWORD=${generated}\n`, { mode: 0o600, flag: 'wx' })
  }
  password = parseEnv(readFileSync(file, 'utf8')).ARCADE_ANALYTICS_PASSWORD
  if (!password) throw Error('Set ARCADE_ANALYTICS_PASSWORD in ' + file)
  console.log('Local console password stored in ' + file)
}
const server = serve(Number(process.env.ARCADE_PORT || 8787), dir, 'dist/3d-games', { password })
server.once('listening', () => console.log('http://127.0.0.1:' + server.address().port + '/'))
