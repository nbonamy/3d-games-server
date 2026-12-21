// One identity per browser origin. Neither the UUID nor the bearer appears in URLs.
const endpoint = new URL('./v1.php', import.meta.url)
const playerKey = '3d-games.player.v1'
const nameKey = '3d-games.name.v1'
let player, session, pending, lastName

function read(key) {
  try { return localStorage.getItem(key) } catch { return null }
}
function write(key, value) {
  try { localStorage.setItem(key, value) } catch { /* Session-only when storage is disabled. */ }
}

async function request(action, query, body, token) {
  const url = new URL(endpoint)
  url.search = new URLSearchParams({ action, ...query })
  const headers = {}
  if (token) headers.Authorization = 'Bearer ' + token
  if (body) headers['Content-Type'] = 'application/json'
  const response = await fetch(url, {
    method: body ? 'POST' : 'GET',
    headers,
    body: body && JSON.stringify(body),
    cache: 'no-store',
    credentials: 'omit',
    redirect: 'error',
    signal: AbortSignal.timeout(10000),
  })
  const result = await response.json()
  if (!response.ok) throw Object.assign(new Error(result.error), { status: response.status })
  return result
}

async function authorize() {
  if (session && Date.now() < session.until) return session.token
  if (!pending) {
    player ??= read(playerKey)
    if (!/^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/.test(player)) {
      player = crypto.randomUUID()
      write(playerKey, player)
    }
    pending = request('session', {}, { playerId: player })
      .then(({ token, expiresIn }) => {
        session = { token, until: Date.now() + (expiresIn - 15) * 1000 }
        return token
      })
      .finally(() => { pending = undefined })
  }
  return pending
}

async function signed(action, query, body) {
  const token = await authorize()
  try {
    return await request(action, query, body, token)
  } catch (error) {
    if (error.status !== 401) throw error
    session = undefined
    return request(action, query, body, await authorize())
  }
}

export function arcade(game) {
  return {
    get name() { return read(nameKey) || lastName || '' },
    async save({ board, metric, value, name, ghost, splits, runId = crypto.randomUUID() }) {
      name = name.trim().toUpperCase()
      const result = await signed('submit', {}, { game, board, metric, value, name, ghost, splits, runId })
      lastName = name
      write(nameKey, name)
      return result
    },
    list({ board, metric, scope = 'all', limit = 10 }) {
      return signed('scores', { game, board, metric, scope, limit })
    },
    ghost(id) {
      return request('ghost', { game, id })
    },
  }
}
