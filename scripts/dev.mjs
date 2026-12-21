import { serve } from './local.mjs'
const server = serve(8787, '.check/dev', 'dist')
server.stderr.pipe(process.stderr)
server.on('exit', (code) => {
  process.exitCode = code || 0
})
