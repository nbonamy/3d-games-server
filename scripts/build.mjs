import { cp, mkdir, rm, writeFile, readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { createRequire } from 'node:module'

// Build only the selector. Each game owns its own release directory.
const fromEngine = createRequire(resolve('../3d/package.json'))
const { build } = await import(fromEngine.resolve('vite'))
const outDir = resolve('dist/3d-games')
await rm(outDir + '/assets', { recursive: true, force: true })
await build({
  root: resolve('../3d/games'),
  base: './',
  configFile: false,
  build: { outDir, emptyOutDir: false },
})
await mkdir(outDir + '/api/private', { recursive: true })
for (const name of ['client.js', 'v1.php', '.htaccess', 'private/.htaccess']) {
  await cp('public/3d-games/api/' + name, outDir + '/api/' + name)
}
const licenses = await Promise.all(
  [
    '3d/node_modules/three',
    '3d/node_modules/@fontsource/barlow-condensed',
    '3d-race/node_modules/@fontsource/barlow',
    '3d-snow/node_modules/@fontsource-variable/inter',
    '3d-snooker/node_modules/@fontsource-variable/manrope',
    '3d-snooker/node_modules/@fontsource/cormorant-garamond',
  ].map((path) => readFile('../' + path + '/LICENSE', 'utf8')),
)
await writeFile(outDir + '/licenses.txt', licenses.join('\n'))
