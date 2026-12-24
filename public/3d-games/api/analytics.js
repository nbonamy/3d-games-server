// Trackers on the same page share one anonymous visit, independent of records identity.
const visit = globalThis.crypto?.randomUUID?.()

export function analytics(game) {
  const controller = new AbortController()
  const { signal } = controller
  const touch = matchMedia('(pointer: coarse)').matches
  let play, since, timer, paused

  function send(state) {
    const now = performance.now()
    if (since != null) play.ms += Math.max(0, now - since)
    since = state === 'playing' ? now : null
    play.seq++
    fetch('/api/analytics', {
      method: 'POST', credentials: 'omit', keepalive: true, referrerPolicy: 'no-referrer',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...play, state, ms: Math.round(play.ms) }),
    }).catch(() => {})
  }

  function sync() {
    if (!play) return
    const active = !paused && !document.hidden
    if (play.seq && active === (since != null)) return
    clearInterval(timer)
    send(active ? 'playing' : 'paused')
    if (active) timer = setInterval(() => send('playing'), 30000)
  }

  function end(state) {
    if (!play) return
    clearInterval(timer)
    send(state)
    play = null
  }

  document.addEventListener('visibilitychange', sync, { signal })
  window.addEventListener('pagehide', event => { if (!event.persisted) end('quit') }, { signal })
  window.addEventListener('pageshow', sync, { signal })
  return {
    start({ mode = 'standard', multiplayer = false } = {}) {
      if (!visit || signal.aborted) return
      end('quit')
      play = { id: crypto.randomUUID(), game, visit, touch, mode, multiplayer, seq: 0, ms: 0 }
      paused = false
      sync()
    },
    pause() { paused = true; sync() },
    resume() { paused = false; sync() },
    finish() { end('finished') },
    quit() { end('quit') },
    destroy() { end('quit'); controller.abort() },
  }
}
