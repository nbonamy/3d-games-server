import { adaptPaths } from './paths.mjs'
// Optional local game builds share a browser origin, without changing any game's own dist.
import { execFileSync } from 'node:child_process'
import { resolve } from 'node:path'

const games = { rainline: '3d-race', alpenglow: '3d-snow', snooker: '3d-snooker', rift: '3d-mtb' }
const requested = process.argv.slice(2)
for (const name of requested.length ? requested : Object.keys(games)) {
  if (!Object.hasOwn(games, name)) throw Error('Unknown game: ' + name)
  execFileSync(
    'npm',
    ['run', 'build', '--', '--base=./', '--outDir', resolve('dist/3d-games', name), '--emptyOutDir'],
    {
      cwd: resolve('..', games[name]),
      stdio: 'inherit',
    },
  )
  await adaptPaths(resolve('dist/3d-games', name))
}
