// In-browser stand-in for the SOC backend (soc/backend/main.py) used by the
// public demo. Each visitor gets a private lab in their own tab: nothing is
// sent to a server, and nothing here is actually vulnerable.

import { reactive } from 'vue'
import { detectEvent, normalizeEvent } from './socEngine'

const MINUTE = 60 * 1000
const MAX_EVENTS = 1000
const HOST_ONLINE_WINDOW = 150 * 1000

// Same hosts as the lab, with documentation-style private addresses
export const HOST_INVENTORY = [
  { name: 'SOC-NGINX', role: 'Web server', address: '10.10.0.10' },
  { name: 'SOC-DATABASE', role: 'Database server', address: '10.10.0.30' },
  { name: 'SOC-APPLICATION', role: 'Application server', address: '10.10.0.20' },
]

const BENIGN_IPS = ['198.51.100.14', '198.51.100.23', '192.0.2.41', '192.0.2.88', '198.51.100.140']
const BENIGN_PATHS = [
  ['GET', '/', 200],
  ['GET', '/products', 200],
  ['GET', '/api/products', 200],
  ['GET', '/api/products?category=laptops', 200],
  ['GET', '/api/products?search=keyboard', 200],
  ['GET', '/api/products/12', 200],
  ['GET', '/assets/app.js', 304],
  ['GET', '/cart', 200],
  ['POST', '/api/orders', 201],
  ['GET', '/robots.txt', 404],
]

const db = { events: [], alerts: [], nextAlertId: 1, heartbeats: {} }
const listeners = new Set()
let timers = []

// Reactive state the Attack Lab panel renders
export const lab = reactive({
  attackerIp: randomAttackerIp(),
  traces: [],
  lastAlert: null,
})

function randomAttackerIp() {
  return `203.0.113.${20 + Math.floor(Math.random() * 200)}`
}

function pick(list) {
  return list[Math.floor(Math.random() * list.length)]
}

function nginxTime(date = new Date()) {
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
  const pad = (n) => String(n).padStart(2, '0')
  return `${pad(date.getUTCDate())}/${months[date.getUTCMonth()]}/${date.getUTCFullYear()}:${pad(
    date.getUTCHours(),
  )}:${pad(date.getUTCMinutes())}:${pad(date.getUTCSeconds())} +0000`
}

function notify() {
  for (const listener of listeners) listener()
}

export function onLabChange(listener) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

// ------------------------------------------------------------ ingestion

// Equivalent of POST /api/ingest for one record (the agents' payload)
function ingest(record, { traced = false } = {}) {
  const { event, parsed, suspicious } = normalizeEvent(record)
  db.events.push(event)
  if (db.events.length > MAX_EVENTS) db.events.splice(0, db.events.length - MAX_EVENTS)

  const detection = detectEvent(db, event)

  if (traced) {
    const { log, message, ...fields } = parsed
    lab.traces.unshift({
      id: event.event_id,
      raw: typeof record === 'object' ? record.log : String(record),
      host: event.source_machine,
      parsedFields: fields,
      event,
      suspicious,
      checks: detection.checks,
    })
    lab.traces.splice(8)
  }

  if (detection.created.length) lab.lastAlert = detection.created.at(-1)
  return { event, detection }
}

function recordHeartbeats() {
  const now = new Date().toISOString()
  for (const host of HOST_INVENTORY) db.heartbeats[host.name] = now
}

// ------------------------------------------------------------ seed + traffic

function benignRequest(at) {
  const [method, path, status] = pick(BENIGN_PATHS)
  return {
    source_machine: 'SOC-NGINX',
    source_type: 'nginx',
    source_ip: pick(BENIGN_IPS),
    method,
    path,
    http_status: status,
    timestamp: at.toISOString(),
  }
}

function seed() {
  const now = Date.now()

  // 90 minutes of normal history
  for (let i = 0; i < 36; i++) {
    const at = new Date(now - (90 - i * 2.4) * MINUTE)
    ingest(benignRequest(at))
    if (i % 9 === 4) {
      ingest({
        source_machine: 'SOC-DATABASE',
        timestamp: at.toISOString(),
        description: 'PostgreSQL connection authorized: user=techstore_app database=techstore',
      })
    }
    if (i % 12 === 7) {
      ingest({
        source_machine: 'SOC-APPLICATION',
        timestamp: at.toISOString(),
        description: `TechStore order created (order #${1040 + i})`,
      })
    }
  }

  // An earlier incident an analyst already resolved
  const incidentAt = new Date(now - 72 * MINUTE)
  const { detection } = ingest({
    source_machine: 'SOC-NGINX',
    source_type: 'nginx',
    source_ip: '198.51.100.77',
    method: 'GET',
    path: '/static/../../etc/passwd',
    http_status: 400,
    timestamp: incidentAt.toISOString(),
  })
  for (const alert of detection.created) {
    alert.created_at = incidentAt.toISOString()
    alert.status = 'resolved'
  }
  lab.lastAlert = null
  recordHeartbeats()
}

export function startLab() {
  if (timers.length) return
  seed()

  // Agents send heartbeats every 30 seconds
  timers.push(window.setInterval(() => {
    recordHeartbeats()
    notify()
  }, 30_000))

  // Normal customer traffic every few seconds while the tab is visible
  const tick = () => {
    if (!document.hidden) {
      ingest(benignRequest(new Date()))
      notify()
    }
    timers.push(window.setTimeout(tick, 4000 + Math.random() * 5000))
  }
  timers.push(window.setTimeout(tick, 3000))
  notify()
}

export function resetLab() {
  db.events.length = 0
  db.alerts.length = 0
  db.nextAlertId = 1
  lab.traces.splice(0)
  lab.lastAlert = null
  lab.attackerIp = randomAttackerIp()
  seed()
  notify()
}

// ------------------------------------------------------------ attack actions

let clientPort = 50000 + Math.floor(Math.random() * 10000)

export function attemptLogin(email) {
  const ip = lab.attackerIp
  clientPort += 1
  // Uvicorn access log line from the TechStore API
  ingest(
    {
      source_machine: 'SOC-APPLICATION',
      log: `INFO:     ${ip}:${clientPort} - "POST /api/users/login HTTP/1.1" 401 Unauthorized`,
      username: email || null,
    },
    { traced: true },
  )
  notify()
}

export function searchProducts(term) {
  const query = new URLSearchParams({ search: term }).toString()
  const status = 200
  // Nginx access log line; the request URI is logged URL-encoded
  ingest(
    {
      source_machine: 'SOC-NGINX',
      log: `${lab.attackerIp} - - [${nginxTime()}] "GET /api/products?${query} HTTP/1.1" ${status} 512 "-" "Mozilla/5.0"`,
    },
    { traced: true },
  )
  notify()
}

export function attemptDatabaseLogin(user) {
  const pid = 4000 + Math.floor(Math.random() * 5000)
  const now = new Date().toISOString().replace('T', ' ').replace('Z', ' UTC')
  // PostgreSQL log with log_line_prefix = '%m [%p] %q%u@%d from %h app=%a '
  ingest(
    {
      source_machine: 'SOC-DATABASE',
      log: `${now} [${pid}] ${user}@techstore from ${lab.attackerIp} app=[unknown] FATAL:  password authentication failed for user "${user}"`,
    },
    { traced: true },
  )
  notify()
}

export function recentFailures(eventType) {
  const cutoff = Date.now() - 5 * MINUTE
  return db.events.filter(
    (e) =>
      e.event_type === eventType &&
      e.source_ip === lab.attackerIp &&
      new Date(e.timestamp).getTime() >= cutoff,
  ).length
}

// ------------------------------------------------------------ API endpoints

const clone = (value) => JSON.parse(JSON.stringify(value))

function apiError(status, detail) {
  const error = new Error(`API request failed: ${status}`)
  error.detail = detail
  throw error
}

function getHosts() {
  const now = Date.now()
  return HOST_INVENTORY.map((host) => {
    const lastSeen = db.heartbeats[host.name] || null
    let status = 'unknown'
    if (lastSeen) status = now - new Date(lastSeen).getTime() <= HOST_ONLINE_WINDOW ? 'online' : 'stale'
    return { ...host, status, last_seen: lastSeen }
  })
}

const byNewest = (key) => (a, b) => new Date(b[key]) - new Date(a[key])

function getStats() {
  const severity_counts = {}
  for (const level of ['critical', 'high', 'medium', 'low']) {
    severity_counts[level] = db.alerts.filter((a) => a.severity === level).length
  }
  return {
    total_events: db.events.length,
    total_alerts: db.alerts.length,
    severity_counts,
    new_alerts: db.alerts.filter((a) => a.status === 'new').length,
    recent_events: [...db.events].sort(byNewest('timestamp')).slice(0, 5),
  }
}

// Mirrors the FastAPI routes the dashboard calls
export async function handleRequest(path, options = {}) {
  const method = (options.method || 'GET').toUpperCase()
  const [route] = path.split('?')

  if (method === 'GET' && route === '/stats') return clone(getStats())
  if (method === 'GET' && route === '/hosts') return clone(getHosts())
  if (method === 'GET' && route === '/events')
    return clone([...db.events].sort(byNewest('timestamp')).slice(0, 100))
  if (method === 'GET' && route === '/alerts')
    return clone([...db.alerts].sort(byNewest('created_at')).slice(0, 100))

  const alertMatch = route.match(/^\/alerts\/(\d+)$/)
  if (alertMatch) {
    const alert = db.alerts.find((a) => a.id === Number(alertMatch[1]))
    if (!alert) apiError(404, 'Alert not found')
    if (method === 'GET') return clone(alert)
    if (method === 'PATCH') {
      const { status } = JSON.parse(options.body || '{}')
      if (!['new', 'investigating', 'resolved', 'closed'].includes(status)) {
        apiError(400, 'Invalid alert status')
      }
      alert.status = status
      notify()
      return clone(alert)
    }
  }

  apiError(404, 'Not found')
}
