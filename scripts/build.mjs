import { cp, mkdir, rm, writeFile, readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { build } from 'vite'

// Build only the selector. Each game owns its own release directory.
const outDir = resolve('dist/3d-games')
await rm(outDir + '/assets', { recursive: true, force: true })
await build({
  root: resolve('homepage'),
  base: './',
  configFile: false,
  build: { outDir, emptyOutDir: false },
})
await rm(outDir + '/api', { recursive: true, force: true })
await mkdir(outDir + '/api', { recursive: true })
for (const name of ['client.js', 'multiplayer.js', 'analytics.js']) {
  await cp('public/3d-games/api/' + name, outDir + '/api/' + name)
}
await cp('node_modules/@fontsource-variable/inter/files/inter-latin-wght-normal.woff2', outDir + '/assets/console.woff2')
// The shared notices cover the selector and all four separately published games.
const licenses = await Promise.all(
  [
    'three',
    '@fontsource/barlow-condensed',
    '@fontsource/barlow',
    '@fontsource-variable/inter',
    '@fontsource-variable/manrope',
    '@fontsource/cormorant-garamond',
  ].map((name) => readFile('node_modules/' + name + '/LICENSE', 'utf8')),
)
await writeFile(outDir + '/licenses.txt', licenses.join('\n'))

if (process.env.ARCADE_LEGACY_ORIGIN) {
  const { buildTransfer } = await import('./transfer.mjs')
  await buildTransfer(outDir, process.env.ARCADE_LEGACY_ORIGIN, process.env.ARCADE_ORIGIN)
}
