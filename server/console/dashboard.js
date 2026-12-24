const $ = id => document.getElementById(id)
const names = { rainline: 'Rainline', alpenglow: 'Alpenglow', rift: 'RIFT', snooker: 'Snooker',
  'serre-che': 'Serre Che', sundive: 'Sundive', 'rally-bay': 'Rally Bay' }
const number = n => n.toLocaleString('en-US')
const date = day => new Date(day).toLocaleDateString('en-US', { timeZone: 'UTC', month: 'short', day: 'numeric' })
const percent = (n, total) => total ? Math.round(100 * n / total) + '%' : '—'
const marker = game => `<i class="dot ${game}"></i>`
let request, result, rows

function duration(ms) {
  const s = Math.round(ms / 1000)
  if (s >= 3600) return Math.floor(s / 3600) + 'h ' + Math.floor(s % 3600 / 60) + 'm'
  if (s >= 60) return Math.floor(s / 60) + 'm ' + s % 60 + 's'
  return s + 's'
}

function metrics({ plays, visits, ms, finished, quit, multiplayer, touch }) {
  const cards = [
    ['Plays', number(plays), number(visits) + (visits === 1 ? ' visit' : ' visits')],
    ['Playtime', duration(ms), plays ? duration(ms / plays) + ' per play' : 'No activity'],
    ['Finish rate', percent(finished, plays), number(finished) + ' finished · ' + number(quit) + ' quit'],
    ['Multiplayer', number(multiplayer), number(plays - multiplayer) + ' solo'],
    ['Touch devices', percent(touch, plays), number(touch) + ' plays'],
  ]
  $('metrics').innerHTML = cards.map(([label, value, note]) =>
    `<div>${label}<strong>${value}</strong><small>${note}</small></div>`).join('')
}

function chart(days, games) {
  const peak = Math.max(...days.map(d => d.plays))
  const unit = 10 ** Math.floor(Math.log10(peak / 4))
  const step = Math.max(1, Math.ceil(peak / 4 / unit) * unit)
  const ticks = Array.from({ length: 5 }, (_, i) =>
    `<div class="tick"><span>${number((4 - i) * step)}</span></div>`).join('')
  $('chart').innerHTML = '<div class="grid">' + ticks + '</div><div id="bars"></div><div id="tip" hidden></div>'
  const tip = $('tip')
  for (const [i, { day, counts, plays }] of days.entries()) {
    const bar = document.createElement('button')
    const values = games.filter(g => counts[g])
    bar.setAttribute('aria-label', [date(day), plays + ' plays', ...values.map(g => names[g] + ' ' + counts[g])].join(', '))
    for (const g of values) {
      const part = document.createElement('i')
      part.className = g
      part.style.height = 100 * counts[g] / (4 * step) + '%'
      bar.append(part)
    }
    const interval = days.length === 7 ? 1 : days.length / 6
    if (i % interval === 0 || i === days.length - 1) {
      const label = document.createElement('span')
      if (i !== days.length - 1 && (i / interval) % 2) label.className = 'minor'
      label.textContent = date(day)
      bar.append(label)
    }
    bar.onmouseenter = bar.onfocus = bar.onclick = () => {
      tip.innerHTML = `<b>${date(day)}<strong>${number(plays)}</strong></b>` +
        values.map(g => `<div>${marker(g)}${names[g]}<strong>${number(counts[g])}</strong></div>`).join('')
      tip.hidden = false
      tip.style.left = Math.max(0, Math.min($('chart').clientWidth - tip.offsetWidth,
        $('bars').offsetLeft + bar.offsetLeft + bar.offsetWidth / 2 - tip.offsetWidth / 2)) + 'px'
    }
    bar.onmouseleave = bar.onblur = () => { tip.hidden = true }
    $('bars').append(bar)
  }
}

function render(data, game) {
  result = data
  $('end').max = data.today
  $('end').value = data.end
  if ($('game').options.length === 1) {
    for (const g of data.games) $('game').add(new Option(names[g], g))
  }
  $('live').textContent = number(data.live) + ' playing now'
  $('range').textContent = date(data.start) + ' – ' + date(data.end) + ' · UTC'
  metrics(data.total)
  const totals = {}
  const days = new Map()
  for (let t = Date.parse(data.start); t <= Date.parse(data.end); t += 86400000) {
    const day = new Date(t).toISOString().slice(0, 10)
    days.set(day, { day, counts: {}, plays: 0 })
  }
  rows = [['day','game','plays','finished','quit','active_ms','multiplayer','touch']]
  const lookup = new Map(data.daily.map(r => [r.day + r.game, r]))
  for (const d of days.values()) {
    for (const g of game ? [game] : data.games) {
      const { plays = 0, finished = 0, quit = 0, ms = 0, multiplayer = 0, touch = 0 } = lookup.get(d.day + g) || {}
      rows.push([d.day, g, plays, finished, quit, ms, multiplayer, touch])
      d.counts[g] = plays
      d.plays += plays
      const sum = totals[g] ??= { plays: 0, finished: 0, ms: 0, multiplayer: 0 }
      sum.plays += plays
      sum.finished += finished
      sum.ms += ms
      sum.multiplayer += multiplayer
    }
  }
  const games = Object.keys(totals).sort((a, b) => totals[b].plays - totals[a].plays)
  if (data.total.plays) chart([...days.values()], games)
  else $('chart').innerHTML = '<p>No plays recorded in this period.</p>'
  $('legend').innerHTML = games.filter(g => totals[g].plays).map(g =>
    `<span>${marker(g)}${names[g]}</span>`).join('')
  $('games').innerHTML = games.map(g => {
    const { plays, finished, ms, multiplayer } = totals[g]
    return `<tr><th>${marker(g)}${names[g]}</th><td>${number(plays)}</td>
      <td>${percent(finished, plays)}</td><td>${plays ? duration(ms / plays) : '—'}</td><td>${number(multiplayer)}</td></tr>`
  }).join('')
  $('modes').innerHTML = data.modes.map(({ game, mode, plays }) =>
    `<div>${marker(game)}<span>${names[game]}</span> ${mode.replaceAll('-', ' ')}<b>${number(plays)}</b></div>`
  ).join('') || '<p>No modes recorded.</p>'
  $('report').hidden = false
  $('export').disabled = false
  $('status').textContent = ''
}

async function load() {
  request?.abort()
  request = new AbortController()
  const game = $('game').value
  const query = new URLSearchParams({ days: $('days').value, game })
  const end = $('end').value
  if (end && end !== result?.today) query.set('end', end)
  $('export').disabled = true
  try {
    const res = await fetch('/console/report?' + query, { signal: request.signal })
    if (res.status === 401) return location.reload()
    if (!res.ok) throw Error()
    render(await res.json(), game)
  } catch (error) {
    if (error.name === 'AbortError') return
    $('report').hidden = true
    $('status').textContent = 'Could not load analytics. Check the date or refresh to try again.'
  }
}

$('export').onclick = () => {
  const link = document.createElement('a')
  link.download = `plays-${result.start}-${result.end}.csv`
  link.href = URL.createObjectURL(new Blob([rows.map(row => row.join(',')).join('\r\n')], { type: 'text/csv' }))
  link.click()
  setTimeout(() => URL.revokeObjectURL(link.href), 1000)
}
$('logout').onclick = async () => {
  try {
    const res = await fetch('/console/logout', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })
    if (!res.ok) throw Error()
    location.reload()
  } catch {
    $('status').textContent = 'Could not sign out. Try again.'
  }
}
for (const id of ['game', 'days', 'end']) $(id).onchange = load
window.addEventListener('pageshow', event => { if (event.persisted) location.reload() })
document.addEventListener('visibilitychange', () => { if (!document.hidden) load() })
setInterval(() => { if (!document.hidden && !document.activeElement.closest('#chart')) load() }, 30000)
load()
