// JavaScript port of the SOC processing pipeline for the browser demo.
//
//   parseLog()      <- soc/processing/parser.py
//   normalizeEvent() <- soc/processing/normalizer.py
//   detectEvent()    <- soc/detection/engine.py
//
// The logic, regexes, thresholds and time windows match the Python code.
// One deliberate difference is marked "DEMO FIX": URL-encoded request paths
// are also decoded before the suspicious-pattern check (see matchSuspicious).

// ---------------------------------------------------------------- parser.py

const NGINX_PATTERN =
  /(?<ip>\S+) \S+ \S+ \[(?<timestamp>.*?)\] "(?<method>\S+) (?<path>\S+) [^"]*" (?<status>\d{3}) (?<size>\S+)/

const UVICORN_LOGIN_FAILURE_PATTERN =
  /(?<ip>(?:\d{1,3}\.){3}\d{1,3}|\[[0-9a-fA-F:]+\]):\d+\s+-\s+"POST\s+\/api\/users\/login\/?(?:\?\S*)?\s+HTTP\/[^"]+"\s+(?<status>401|403)\b/i

const IPV4_PATTERN = /(?<![\d.])(\d{1,3}(?:\.\d{1,3}){3})(?![\d.])/
const PG_USER_PATTERN = /password authentication failed for user "([^"]+)"/i

export function parseLog(record) {
  if (record && typeof record === 'object' && !Array.isArray(record)) {
    const message = record.log || record.message || record.msg
    if (typeof message === 'string') {
      return { ...record, ...parseLog(message) }
    }
    return record
  }

  if (typeof record !== 'string') {
    return { message: String(record) }
  }

  // Try JSON first
  try {
    const parsed = JSON.parse(record)
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed
  } catch {
    // not JSON
  }

  // Nginx access log
  let match = NGINX_PATTERN.exec(record)
  if (match) {
    return {
      source_ip: match.groups.ip,
      timestamp: match.groups.timestamp,
      method: match.groups.method,
      path: match.groups.path,
      http_status: Number(match.groups.status),
      message: record,
      source_type: 'nginx',
    }
  }

  // TechStore login failure in the Uvicorn access log
  match = UVICORN_LOGIN_FAILURE_PATTERN.exec(record)
  if (match) {
    const sourceIp = match.groups.ip.replace(/^\[|\]$/g, '')
    const status = Number(match.groups.status)
    return {
      event_type: 'authentication_failure',
      source_ip: sourceIp,
      method: 'POST',
      path: '/api/users/login',
      http_status: status,
      description: `Failed login request from ${sourceIp}: POST /api/users/login (HTTP ${status})`,
      message: record,
      source_type: 'techstore_api',
    }
  }

  // PostgreSQL authentication failure
  if (record.toLowerCase().includes('password authentication failed')) {
    const ip = IPV4_PATTERN.exec(record)
    const user = PG_USER_PATTERN.exec(record)
    return {
      event_type: 'database_authentication_failure',
      source_ip: ip ? ip[1] : null,
      username: user ? user[1] : null,
      description: record,
      message: record,
    }
  }

  return { message: record, description: record }
}

// ------------------------------------------------------------ normalizer.py

export const SUSPICIOUS_PATTERNS = [
  /\.\.\//i,
  /union\s+select/i,
  /<script/i,
  /etc\/passwd/i,
  /or\s+1=1/i,
  /wp-admin/i,
]

function urlDecode(text) {
  try {
    return decodeURIComponent(text.replace(/\+/g, ' '))
  } catch {
    return text
  }
}

// Returns { pattern, decodedOnly } when a suspicious pattern matches, else null.
// DEMO FIX: the Python normalizer only checks the raw path, so payloads sent
// URL-encoded by a browser (e.g. %27+OR+1%3D1) are missed. Here the decoded
// path is checked too, and decodedOnly records when only the fix caught it.
export function matchSuspicious(text) {
  const raw = String(text)
  for (const pattern of SUSPICIOUS_PATTERNS) {
    if (pattern.test(raw)) return { pattern: pattern.source, decodedOnly: false }
  }
  const decoded = urlDecode(raw)
  if (decoded !== raw) {
    for (const pattern of SUSPICIOUS_PATTERNS) {
      if (pattern.test(decoded)) return { pattern: pattern.source, decodedOnly: true }
    }
  }
  return null
}

function describeEvent(data, message, eventType) {
  const { method, path } = data
  const isHttpEvent =
    data.source_type === 'nginx' || ['http_request', 'suspicious_web_request'].includes(eventType)

  if (isHttpEvent && method && path) {
    const status = data.http_status ?? data.status ?? data.status_code
    const source = data.source_ip ? ` from ${data.source_ip}` : ''
    const kind = eventType === 'suspicious_web_request' ? 'Suspicious web request' : 'HTTP request'
    let description = `${kind}${source}: ${method} ${path}`
    if (status !== undefined && status !== null) description += ` (HTTP ${status})`
    return description
  }

  return data.description || message || 'Security event received'
}

function parseTimestamp(value) {
  if (value && /^\d{4}-\d{2}-\d{2}/.test(String(value))) {
    const date = new Date(String(value).replace('Z', '+00:00').replace(' ', 'T'))
    if (!Number.isNaN(date.getTime())) return date.toISOString()
  }
  // Python's fromisoformat() rejects other formats (e.g. Nginx time) -> now
  return new Date().toISOString()
}

export function normalizeEvent(record, defaultSource = null) {
  const data = parseLog(record)
  const message = String(data.description || data.message || data.log || '')
  const lower = message.toLowerCase()

  let eventType = data.event_type
  let suspicious = null

  // Failed authentication attempts
  if (!eventType) {
    if (lower.includes('password authentication failed')) {
      eventType = 'database_authentication_failure'
    } else if (
      lower.includes('failed login') ||
      lower.includes('authentication failure') ||
      lower.includes('invalid password')
    ) {
      eventType = 'authentication_failure'
    }
  }

  // Suspicious HTTP requests
  if (data.path) {
    suspicious = matchSuspicious(data.path)
    if (suspicious) eventType = 'suspicious_web_request'
  }

  // Raw messages
  if (!eventType || eventType === 'unknown') {
    suspicious = matchSuspicious(message)
    if (suspicious) eventType = 'suspicious_web_request'
  }

  if (!eventType) eventType = 'system_event'

  const severity =
    data.severity ||
    {
      authentication_failure: 'medium',
      database_authentication_failure: 'high',
      suspicious_web_request: 'high',
      system_event: 'low',
    }[eventType] ||
    'low'

  return {
    event: {
      event_id: crypto.randomUUID(),
      timestamp: parseTimestamp(data.timestamp),
      source_machine: data.source_machine || defaultSource || 'UNKNOWN',
      event_type: eventType,
      severity,
      source_ip: data.source_ip ?? null,
      destination_ip: data.destination_ip ?? null,
      username: data.username ?? null,
      description: describeEvent(data, message, eventType),
      status: 'new',
      raw_log: data,
    },
    parsed: data,
    suspicious,
  }
}

// ---------------------------------------------------------------- engine.py

const MINUTE = 60 * 1000

export const RULES = {
  'AUTH-001': { eventType: 'authentication_failure', threshold: 5, title: 'Possible Brute Force Attack' },
  'WEB-001': { eventType: 'suspicious_web_request', threshold: 1, title: 'Suspicious Web Request' },
  'DB-001': {
    eventType: 'database_authentication_failure',
    threshold: 3,
    title: 'Repeated Database Authentication Failures',
  },
}

// `db` is the in-memory store: { events: [], alerts: [], nextAlertId }
function createAlert(db, event, ruleId, title, description, severity = 'high') {
  // Prevent repeated duplicate alerts for the same source (10 minutes)
  const cutoff = Date.now() - 10 * MINUTE
  const existing =
    event.source_ip &&
    db.alerts.find(
      (alert) =>
        alert.rule_id === ruleId &&
        alert.source_ip === event.source_ip &&
        new Date(alert.created_at).getTime() >= cutoff &&
        alert.status !== 'closed',
    )

  if (existing) return { created: false, existing }

  const alert = {
    id: db.nextAlertId++,
    rule_id: ruleId,
    title,
    severity,
    description,
    source_machine: event.source_machine,
    source_ip: event.source_ip,
    event_id: event.event_id,
    status: 'new',
    created_at: new Date().toISOString(),
  }
  db.alerts.push(alert)
  return { created: true, alert }
}

function countRecent(db, eventType, sourceIp) {
  const cutoff = Date.now() - 5 * MINUTE
  return db.events.filter(
    (e) =>
      e.event_type === eventType &&
      e.source_ip === sourceIp &&
      new Date(e.timestamp).getTime() >= cutoff,
  ).length
}

// Runs the rules for an event already stored in db.events.
// Returns the alerts created plus a trace of each rule that was checked.
export function detectEvent(db, event) {
  const checks = []
  const created = []

  function check(ruleId, count, description) {
    const rule = RULES[ruleId]
    if (!event.source_ip && rule.threshold > 1) {
      checks.push({ ruleId, outcome: 'skipped', count, threshold: rule.threshold })
      return
    }
    if (count < rule.threshold) {
      checks.push({ ruleId, outcome: 'below', count, threshold: rule.threshold })
      return
    }
    const result = createAlert(db, event, ruleId, rule.title, description)
    if (result.created) {
      created.push(result.alert)
      checks.push({ ruleId, outcome: 'fired', count, threshold: rule.threshold, alert: result.alert })
    } else {
      checks.push({ ruleId, outcome: 'suppressed', count, threshold: rule.threshold, alert: result.existing })
    }
  }

  // RULE 1: Repeated failed logins
  if (event.event_type === 'authentication_failure') {
    const failures = countRecent(db, 'authentication_failure', event.source_ip)
    check(
      'AUTH-001',
      failures,
      `${failures} failed login attempts were detected from ${event.source_ip} within five minutes.`,
    )
  }

  // RULE 2: Suspicious web requests
  if (event.event_type === 'suspicious_web_request') {
    check(
      'WEB-001',
      1,
      `A suspicious web request was detected from ${event.source_ip || 'unknown IP'}. Details: ${event.description}`,
    )
  }

  // RULE 3: Database authentication failures
  if (event.event_type === 'database_authentication_failure') {
    const failures = countRecent(db, 'database_authentication_failure', event.source_ip)
    check('DB-001', failures, `${failures} failed database login attempts were detected from ${event.source_ip}.`)
  }

  return { created, checks }
}
