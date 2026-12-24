import { mkdir, writeFile } from 'node:fs/promises'

// The old origin can send only known game storage keys. No UUID in navigation,
// server logs or referrers. Never overwrite progress on the destination.
function allowed(key) {
  return /^(3d-games\.(player|name)\.v1$|rainline:|sillage:brume:|alpenglow\.best\.|rift\.4(\.style)?$|snooker\.)/.test(key)
}
function receive(origins) {
  if (parent === window) return
  addEventListener('message', e => {
    if (e.source !== parent || !origins.includes(e.origin) || e.data?.type !== 'import') return
    try {
      for (const [key, value] of e.data.entries) {
        if (!allowed(key) || typeof value !== 'string' || localStorage.getItem(key) !== null) continue
        if (key === '3d-games.player.v1' && !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(value)) continue
        if (key === '3d-games.name.v1' && !/^[A-Z0-9]{3}$/.test(value)) continue
        localStorage.setItem(key, value)
      }
    } finally { parent.postMessage('done', e.origin) }
  })
  for (const origin of origins) parent.postMessage('ready', origin)
}
function redirect(origin, path) {
  const destination = origin + path + location.search + location.hash
  const link = document.querySelector('a')
  link.href = destination
  const frame = document.createElement('iframe')
  frame.hidden = true
  const entries = []
  try {
    for (const key of Object.keys(localStorage)) {
      if (allowed(key)) entries.push([key, localStorage.getItem(key)])
    }
  } catch { /* Storage is disabled. */ }
  addEventListener('message', e => {
    if (e.origin !== origin || e.source !== frame.contentWindow) return
    if (e.data === 'ready') frame.contentWindow.postMessage({ type: 'import', entries }, origin)
    if (e.data === 'done') location.replace(destination)
  })
  frame.src = origin + '/import.html'
  document.body.append(frame)
  // During DNS propagation, keep the previous static game playable offline.
  setTimeout(() => location.replace((path.endsWith('.html') ? 'terrain-local.html' : 'play.html') + location.search + location.hash), 4000)
}

export async function buildTransfer(root, oldOrigin, origin) {
  const origins = oldOrigin.split(',')
  for (const site of [...origins, origin]) {
    if (new URL(site).origin !== site || !/^https:\/\/[a-zA-Z0-9.-]+$/.test(site)) throw Error('Expected HTTPS origins')
  }
  await writeFile(root + '/import.html', `<!doctype html><meta charset="utf-8"><script>
${allowed}
(${receive})(${JSON.stringify(origins)})</script>`)
  for (const game of ['', 'rainline', 'alpenglow', 'rift', 'snooker', 'alpenglow/terrain.html']) {
    const path = game.endsWith('.html') ? '/' + game : game ? '/' + game + '/' : '/'
    const dir = 'dist/redirect' + path.slice(0, path.lastIndexOf('/') + 1)
    await mkdir(dir, { recursive: true })
    await writeFile('dist/redirect' + path + (path.endsWith('/') ? 'index.html' : ''), `<!doctype html><html lang="en"><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><meta name="referrer" content="no-referrer">
<title>3D Games</title><style>body{background:#101829;color:white;font:18px system-ui;display:grid;place-items:center;min-height:90vh}a{color:inherit}</style>
<body><a href="${origin + path}">Continue to 3D Games</a>
<script>${allowed}
(${redirect})(${JSON.stringify(origin)},${JSON.stringify(path)})</script></body></html>`)
  }
}
