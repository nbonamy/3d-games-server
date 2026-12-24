import { randomBytes, randomInt } from 'node:crypto'
import { WebSocket, WebSocketServer } from 'ws'
import { games } from './records.mjs'

const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
const code = () => Array.from({ length: 6 }, () => alphabet[randomInt(32)]).join('')
const send = (ws, packet) => {
  if (ws?.readyState !== WebSocket.OPEN) return
  if (ws.bufferedAmount > 262144) return ws.terminate()
  ws.send(JSON.stringify(packet))
}
const roster = room => ({
  type: 'players', locked: room.locked,
  players: Array.from(room.players.values(), ({ id, name, ws }) => ({ id, name, connected: !!ws })),
})
function broadcast(room, packet, except) {
  for (const p of room.players.values()) if (p !== except) send(p.ws, packet)
}
export function attachRooms(server, { origin, grace = 15000 }) {
  const rooms = new Map()
  const wss = new WebSocketServer({ noServer: true, maxPayload: 20480, perMessageDeflate: false })
  server.on('upgrade', (req, socket, head) => {
    const allowed = origin ? req.headers.origin === origin : /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(req.headers.origin)
    if (req.url !== '/api/realtime' || !allowed || wss.clients.size >= 1024) {
      return socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n')
    }
    wss.handleUpgrade(req, socket, head, ws => wss.emit('connection', ws))
  })

  function end(room, reason) {
    rooms.delete(room.code)
    for (const p of room.players.values()) {
      clearTimeout(p.timer)
      p.ws?.close(4000, reason)
    }
    room.players.clear()
  }
  function remove(room, player) {
    if (player.id === room.hostId) return end(room, 'host-left')
    room.players.delete(player.id)
    broadcast(room, roster(room))
  }

  wss.on('connection', ws => {
    let room, player
    const deadline = setTimeout(() => ws.close(1008, 'timeout'), 5000)
    const error = error => send(ws, { type: 'error', error })
    function enter({ type, game, code: invite, name = '', maxPlayers = 4, token }) {
      if (!games.includes(game) || !['create','join','resume'].includes(type) ||
          typeof name !== 'string' || (name && !/^[A-Z0-9]{3}$/.test(name))) return error('invalid')
      if (type === 'create') {
        if (!Number.isInteger(maxPlayers) || maxPlayers < 2 || maxPlayers > 16) return error('invalid')
        if (rooms.size >= 512) return error('busy')
        do { invite = code() } while (rooms.has(invite))
        room = { game, code: invite, maxPlayers, hostId: 'p1', players: new Map(),
          locked: false, next: 1, snapshot: null }
        rooms.set(invite, room)
      } else {
        room = rooms.get(invite)
        if (!room || room.game !== game) return error('not-found')
      }
      if (type === 'resume') {
        player = [...room.players.values()].find(p => p.token === token)
        if (!player) return error('not-found')
        clearTimeout(player.timer)
        player.ws?.close(4000, 'replaced')
      } else {
        if (room.locked) return error('locked')
        if (room.players.size >= room.maxPlayers) return error('full')
        player = { id: 'p' + room.next++, name, token: randomBytes(24).toString('hex') }
        room.players.set(player.id, player)
      }
      player.ws = ws
      clearTimeout(deadline)
      const members = roster(room)
      send(ws, { ...members, type: 'welcome', code: invite, id: player.id, token: player.token,
        hostId: room.hostId, maxPlayers: room.maxPlayers, snapshot: room.snapshot, time: Date.now() })
      broadcast(room, members, player)
    }

    let budget = 180, last = Date.now()
    ws.on('message', (raw, binary) => {
      if (ws.readyState !== WebSocket.OPEN) return
      const time = Date.now()
      budget = Math.min(180, budget + (time - last) * 0.09) - 1
      last = time
      if (binary || budget < 0) return ws.close(1008, 'invalid-or-rate-limited')
      try {
        const msg = JSON.parse(raw)
        if (!player) {
          enter(msg)
          if (!player) ws.close(1008, 'rejected')
          return
        }
        if (player.ws !== ws) return
        const { type, to, body } = msg
        if (type === 'ping') return send(ws, { type: 'pong', time })
        if (type === 'leave') {
          player.ws = null
          remove(room, player)
          return ws.close(1000)
        }
        const host = player.id === room.hostId
        if (type === 'lock' || type === 'snapshot') {
          if (!host) return error('host-only')
          if (type === 'lock') {
            if (typeof body !== 'boolean') return error('invalid')
            room.locked = body
            return broadcast(room, roster(room))
          }
          if (body?.type !== 'snapshot' || !Number.isSafeInteger(body.seq)) return error('invalid')
          const state = { type, from: room.hostId, seq: body.seq, time, data: body.data }
          // Check serialization before retaining untrusted data for future joins.
          JSON.stringify({ snapshot: state })
          room.snapshot = state
          for (const p of room.players.values()) {
            if (p !== player && !(Array.isArray(msg.direct) && msg.direct.includes(p.id))) send(p.ws, state)
          }
          return
        }
        if (!['packet','signal'].includes(type) || !body || typeof body !== 'object') return error('invalid')
        if (!host && to !== room.hostId) return error('host-only')
        const peer = room.players.get(to)
        if (!peer?.ws || peer === player) return error('unavailable')
        send(peer.ws, { type, from: player.id, body })
      } catch {
        ws.close(1007, 'invalid-packet')
      }
    })
    ws.on('error', () => ws.terminate())
    ws.on('pong', () => { ws.alive = true })
    ws.on('close', () => {
      clearTimeout(deadline)
      if (!player || player.ws !== ws || !room.players.has(player.id)) return
      player.ws = null
      player.timer = setTimeout(() => remove(room, player), grace)
      player.timer.unref()
      broadcast(room, roster(room))
    })
  })

  const timer = setInterval(() => {
    for (const ws of wss.clients) {
      if (ws.alive === false) ws.terminate()
      else {
        ws.alive = false
        ws.ping()
      }
    }
  }, 10000)
  timer.unref()
  return () => {
    clearInterval(timer)
    for (const room of rooms.values()) end(room, 'shutdown')
    for (const ws of wss.clients) ws.terminate()
    wss.close()
  }
}
