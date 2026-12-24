// Each tab gets an independent seat. Credentials stay in memory.
const endpoint = new URL('./realtime', import.meta.url)
endpoint.protocol = endpoint.protocol === 'https:' ? 'wss:' : 'ws:'
const encoder = new TextEncoder()

export function multiplayer(game, { url = endpoint, direct = true, iceServers = [] } = {}) {
  function enter(data) {
    return new Promise((resolve, reject) => {
      session(url, { game, ...data }, direct && typeof RTCPeerConnection !== 'undefined', iceServers, resolve, reject)
    })
  }
  return {
    create({ name = '', maxPlayers = 4 } = {}) {
      return enter({ type: 'create', name: name.trim().toUpperCase(), maxPlayers })
    },
    join(code, { name = '' } = {}) {
      return enter({ type: 'join', code: code.trim().toUpperCase(), name: name.trim().toUpperCase() })
    },
  }
}

function session(url, hello, direct, iceServers, resolve, reject) {
  const room = new EventTarget()
  const emit = (type, detail) => room.dispatchEvent(new CustomEvent(type, { detail }))
  const peers = new Map()
  let ws, id, hostId, isHost, token, timer, ping, sent, disconnectedAt
  let seq = 0, offset = 0, closed = false
  room.directPeers = []
  room.now = () => Date.now() + offset
  function write(packet) {
    if (!room.connected || ws.readyState !== WebSocket.OPEN) throw new Error('disconnected')
    if (ws.bufferedAmount > 262144) throw new Error('backpressure')
    ws.send(JSON.stringify(packet))
  }
  function transmit(to, body) {
    const channel = peers.get(to)?.channel
    if (channel?.readyState === 'open') {
      if (channel.bufferedAmount > 262144) throw new Error('backpressure')
      channel.send(JSON.stringify(body))
    } else write({ type: 'packet', to, body })
  }
  // The host stamps all traffic. Guest input never controls sender or packet type.
  function dispatch(from, data, to) {
    if (to !== undefined && !room.players.some(p => p.id === to && p.connected)) {
      if (from === id) throw new Error('unavailable')
      return
    }
    const packet = { type: 'message', from, time: room.now(), seq: ++seq, data }
    for (const p of room.players) {
      if (p.id === from || (to !== undefined && p.id !== to)) continue
      if (p.id !== id) transmit(p.id, packet)
    }
    if (from !== id && (to === undefined || to === id)) emit('message', packet)
  }
  function receive(from, packet) {
    if (closed || !packet || typeof packet !== 'object') return
    if (isHost) {
      if (packet.type === 'input') dispatch(from, packet.data, packet.to)
    } else if (from === hostId) {
      if (packet.type === 'snapshot' && packet.seq > (room.snapshot?.seq ?? 0)) {
        room.snapshot = packet
        emit('snapshot', packet)
      } else if (packet.type === 'message') emit('message', packet)
    }
  }
  function payload(data) {
    if (!room.connected) throw new Error('disconnected')
    // Games often reuse one mutable input or physics object for every tick.
    const json = JSON.stringify(data)
    if (json === undefined || encoder.encode(json).length > 16000) throw new Error('too-large')
    return JSON.parse(json)
  }
  room.send = (data, to) => {
    if (to !== undefined && !room.players.some(p => p.id === to && p.connected)) throw new Error('unavailable')
    data = payload(data)
    if (isHost) dispatch(id, data, to)
    else transmit(hostId, { type: 'input', data, to })
  }
  room.publish = data => {
    if (!isHost) throw new Error('host-only')
    data = payload(data)
    const checkpoint = { type: 'snapshot', from: id, time: room.now(), seq: ++seq, data }
    room.snapshot = checkpoint
    write({ type: 'snapshot', body: checkpoint, direct: room.directPeers })
    for (const peer of room.directPeers) transmit(peer, checkpoint)
    emit('snapshot', checkpoint)
  }
  room.lock = (value = true) => {
    if (!isHost) throw new Error('host-only')
    write({ type: 'lock', body: !!value })
  }

  function close(reason) {
    closed = true
    room.connected = false
    clearTimeout(timer)
    clearInterval(ping)
    ws.close()
    for (const peer of peers.values()) peer.pc.close()
    peers.clear()
    if (token) emit('close', reason)
    else reject(new Error(reason))
    token = undefined
  }
  room.leave = () => {
    if (closed) return
    if (room.connected && ws.readyState === WebSocket.OPEN) ws.send('{"type":"leave"}')
    close('left')
  }

  function channelsChanged() {
    if (closed) return
    room.directPeers = [...peers].filter(([, p]) => p.channel?.readyState === 'open').map(([key]) => key)
    emit('transport', room.directPeers)
  }

  // One offer per guest. Wait for ICE candidates so each side needs just one
  // signaling message. The WebSocket remains usable throughout negotiation and on failure.
  async function negotiate(remote, description) {
    if (!direct || closed || (isHost ? description?.type !== 'offer' : remote !== hostId)) return
    try {
      if (description?.type === 'answer') {
        await peers.get(remote)?.pc.setRemoteDescription(description)
        return
      }
      if (peers.has(remote) || (!isHost && description)) return
      const pc = new RTCPeerConnection({ iceServers })
      const peer = { pc }
      peers.set(remote, peer)
      pc.onconnectionstatechange = () => {
        if (pc.connectionState === 'failed' || pc.connectionState === 'disconnected') {
          peers.delete(remote)
          pc.close()
          channelsChanged()
        }
      }
      function attach(channel) {
        if (peer.channel || channel.label !== 'game') return channel.close()
        peer.channel = channel
        channel.onopen = () => {
          channelsChanged()
          if (isHost && room.connected && room.snapshot) transmit(remote, room.snapshot)
        }
        channel.onclose = channelsChanged
        channel.onmessage = ({ data }) => {
          if (typeof data !== 'string' || encoder.encode(data).length > 16384 || !peers.has(remote)) return
          try { receive(remote, JSON.parse(data)) } catch { emit('error', 'invalid-packet') }
        }
      }
      if (isHost) {
        pc.ondatachannel = e => attach(e.channel)
        await pc.setRemoteDescription(description)
      } else attach(pc.createDataChannel('game'))
      await pc.setLocalDescription()
      if (pc.iceGatheringState !== 'complete') await new Promise(resolve => {
        const limit = setTimeout(resolve, 2000)
        pc.onicegatheringstatechange = () => {
          if (pc.iceGatheringState === 'complete') {
            clearTimeout(limit)
            resolve()
          }
        }
      })
      if (!closed && peers.get(remote) === peer) write({ to: remote, type: 'signal', body: pc.localDescription.toJSON() })
    } catch {
      peers.get(remote)?.pc.close()
      peers.delete(remote)
      channelsChanged()
    }
  }

  function roster(msg) {
    room.locked = msg.locked
    room.players = msg.players
    for (const [key, peer] of peers) {
      if (!room.players.some(p => p.id === key && p.connected)) {
        peers.delete(key)
        peer.pc.close()
        channelsChanged()
      }
    }
  }
  function onMessage({ data }) {
    if (closed) return
    const msg = JSON.parse(data)
    if (msg.type === 'error') {
      if (!room.connected) close(msg.error)
      else emit('error', msg.error)
    } else if (msg.type === 'welcome') {
      clearTimeout(timer)
      const resumed = !!token
      token = msg.token
      id = msg.id
      hostId = msg.hostId
      isHost = id === hostId
      disconnectedAt = undefined
      offset = msg.time - Date.now()
      Object.assign(room, { id, hostId, isHost, code: msg.code, maxPlayers: msg.maxPlayers,
        snapshot: msg.snapshot, connected: true })
      roster(msg)
      const measure = () => {
        if (sent && Date.now() - sent >= 10000) return timeout()
        if (sent || ws.readyState !== WebSocket.OPEN) return
        sent = Date.now()
        ws.send('{"type":"ping"}')
      }
      ping = setInterval(measure, 5000)
      measure()
      if (!isHost) negotiate(hostId)
      if (resumed) emit('reconnected')
      else resolve(room)
    } else if (msg.type === 'players') {
      roster(msg)
      emit('players', room.players)
      if (!isHost && room.players.some(p => p.id === hostId && p.connected) && !peers.has(hostId)) negotiate(hostId)
    } else if (msg.type === 'pong') {
      room.rtt = Date.now() - sent
      offset = msg.time + room.rtt / 2 - Date.now()
      sent = undefined
    } else if (msg.type === 'signal') negotiate(msg.from, msg.body)
    else if (msg.type === 'snapshot') receive(hostId, msg)
    else if (msg.type === 'packet') {
      try { receive(msg.from, msg.body) } catch { emit('error', 'invalid-packet') }
    }
  }
  function disconnected({ code, reason }) {
    if (closed) return
    clearTimeout(timer)
    clearInterval(ping)
    sent = undefined
    room.connected = false
    for (const peer of peers.values()) peer.pc.close()
    peers.clear()
    room.directPeers = []
    if (!token || [1000, 1003, 1007, 1008, 1009, 4000].includes(code)) return close(reason || 'connection-failed')
    if (!disconnectedAt) {
      disconnectedAt = Date.now()
      emit('reconnecting')
    }
    const elapsed = Date.now() - disconnectedAt
    if (elapsed >= 15000) return close('timeout')
    if (!closed) timer = setTimeout(open, Math.min(2000, 250 + elapsed))
  }
  function timeout() {
    ws.onclose = ws.onmessage = ws.onopen = null
    ws.close()
    disconnected({ code: 1006 })
  }
  function open() {
    ws = new WebSocket(url)
    timer = setTimeout(timeout, 5000)
    ws.onmessage = onMessage
    ws.onclose = disconnected
    ws.onopen = () => ws.send(JSON.stringify(token
      ? { type: 'resume', game: hello.game, code: room.code, token }
      : hello))
  }
  open()
}
