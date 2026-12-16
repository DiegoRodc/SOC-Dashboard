<script setup>
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { getEvents, getStats, getAlerts, getHosts, getAlert, updateAlertStatus, isDemo } from '@/services/api'
import AttackLab from '@/components/AttackLab.vue'
import { onLabChange, startLab } from '@/demo/labStore'

const search = ref('')
const severityFilter = ref('All')
const selectedEvent = ref(null)
const apiConnected = ref(false)
const apiError = ref('')
const stats = ref(null)
const alerts = ref([])

const hosts = ref([])

const events = ref([])

function displayLabel(value) {
  if (!value) return 'Unknown'
  return value.replaceAll('_', ' ').replace(/\b\w/g, (letter) => letter.toUpperCase())
}

function formatTime(value) {
  if (!value) return 'Unknown'
  const date = new Date(value)
  return Number.isNaN(date.getTime())
    ? value
    : date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
}

function formatDateTime(value) {
  if (!value) return '—'

  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return '—'

  return date.toLocaleString(undefined, {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  })
}

function mapApiEvent(event) {
  return {
    id: event.event_id || `EVT-${event.id}`,
    severity: displayLabel(event.severity),
    name: displayLabel(event.event_type),
    host: event.source_machine || 'Unknown host',
    time: formatDateTime(event.timestamp),
    status: displayLabel(event.status),
    sourceIp: event.source_ip || '—',
    destinationIp: event.destination_ip || '—',
    username: event.username || '—',
    details: event.description || 'No description provided.',
  }
}

async function openAlertDetails(alert) {
  try {
    const apiAlert = await getAlert(alert.id)

    selectedEvent.value = {
      id: `ALERT-${apiAlert.id}`,
      severity: displayLabel(apiAlert.severity),
      name: apiAlert.title,
      host: apiAlert.source_machine,
      time: formatTime(apiAlert.created_at),
      status: displayLabel(apiAlert.status),
      details: apiAlert.description || 'No description provided.',
      alertId: apiAlert.id,
      alertStatus: apiAlert.status,
      ruleId: apiAlert.rule_id || '—',
      sourceIp: apiAlert.source_ip || '—',
      relatedEventId: apiAlert.event_id || '—',
    }
  } catch (error) {
    apiError.value = error instanceof Error ? error.message : String(error)
  }
}

async function changeAlertStatus(status) {
  const alertId = selectedEvent.value?.alertId
  if (!alertId) return

  try {
    const updatedAlert = await updateAlertStatus(alertId, status)
    selectedEvent.value.alertStatus = updatedAlert.status
    selectedEvent.value.status = displayLabel(updatedAlert.status)
    alerts.value = await getAlerts()
    stats.value = await getStats()
  } catch (error) {
    apiError.value = error instanceof Error ? error.message : String(error)
  }
}

let dashboardRefreshTimer
let refreshInProgress = false

async function refreshDashboard() {
  if (refreshInProgress) return
  refreshInProgress = true

  try {
    const [apiEvents, apiStats, apiAlerts, apiHosts] = await Promise.all([
      getEvents(),
      getStats(),
      getAlerts(),
      getHosts(),
    ])

    if (!Array.isArray(apiEvents) || !Array.isArray(apiAlerts) || !Array.isArray(apiHosts)) {
      throw new Error('Unexpected API response')
    }

    events.value = apiEvents.map(mapApiEvent)
    hosts.value = apiHosts
    stats.value = apiStats
    alerts.value = apiAlerts
    apiConnected.value = true
    apiError.value = ''
  } catch (error) {
    apiError.value = error instanceof Error ? error.message : String(error)
  } finally {
    refreshInProgress = false
  }
}

// Demo build: refresh as soon as the in-browser lab records something
let stopLabListener
let labRefreshTimer

onMounted(() => {
  if (isDemo) {
    startLab()
    stopLabListener = onLabChange(() => {
      window.clearTimeout(labRefreshTimer)
      labRefreshTimer = window.setTimeout(() => void refreshDashboard(), 60)
    })
  }

  void refreshDashboard()
  dashboardRefreshTimer = window.setInterval(() => {
    void refreshDashboard()
  }, 30_000)
})

onUnmounted(() => {
  window.clearInterval(dashboardRefreshTimer)
  window.clearTimeout(labRefreshTimer)
  stopLabListener?.()
})

const filteredEvents = computed(() => {
  const query = search.value.trim().toLowerCase()

  return events.value.filter((event) => {
    const matchesSeverity =
      severityFilter.value === 'All' || event.severity === severityFilter.value
    const matchesSearch =
      !query ||
      `${event.id} ${event.name} ${event.host} ${event.status}`.toLowerCase().includes(query)

    return matchesSeverity && matchesSearch
  })
})

const highSeverityCount = computed(() => {
  return alerts.value.filter((alert) => {
    const status = String(alert.status ?? '').trim().toLowerCase()
    const severity = String(alert.severity ?? '').trim().toLowerCase()

    return (
      !['resolved', 'closed'].includes(status) &&
      ['high', 'critical'].includes(severity)
    )
  }).length
})

const openEventCount = computed(() => {
  if (stats.value) return stats.value.new_alerts ?? 0

  return events.value.filter((event) => !['Closed', 'Resolved'].includes(event.status)).length
})

const totalEvents = computed(() => stats.value?.total_events ?? events.value.length)
const onlineHostCount = computed(() => hosts.value.filter((host) => host.status === 'online').length)

const severityBreakdown = computed(() => {
  const levels = ['critical', 'high', 'medium', 'low']
  const unresolvedAlerts = alerts.value.filter((alert) => {
    const status = String(alert.status ?? '').trim().toLowerCase()
    return !['resolved', 'closed'].includes(status)
  })
  const total = unresolvedAlerts.length

  return levels.map((level) => {
    const count = unresolvedAlerts.filter(
      (alert) => String(alert.severity ?? '').trim().toLowerCase() === level,
    ).length

    return {
      key: level,
      label: displayLabel(level),
      count,
      percent: total ? Math.round((count / total) * 100) : 0,
    }
  })
})

</script>

<template>
  <div class="dashboard">
    <aside class="sidebar">
      <div class="brand">
        <div class="brand-mark">S</div>
        <div>
          <strong>Sentinel</strong>
          <span>SOC DASHBOARD</span>
        </div>
      </div>

      <p class="nav-label">WORKSPACE</p>
      <nav>
        <a class="nav-link active" href="#overview"><span>◫</span> Overview</a>
        <a v-if="isDemo" class="nav-link" href="#attack-lab"><span>⚔</span> Attack lab</a>
        <a class="nav-link" href="#events"><span>▤</span> Events &amp; alerts</a>
        <a class="nav-link" href="#hosts"><span>◉</span> Hosts</a>
      </nav>

      <div class="reactor-display" aria-hidden="true">
  <svg viewBox="0 0 180 180">
    <circle class="reactor-ring reactor-ring-outer" cx="90" cy="90" r="72" />
    <circle class="reactor-ring reactor-ring-middle" cx="90" cy="90" r="56" />
    <circle class="reactor-ring reactor-ring-inner" cx="90" cy="90" r="39" />

    <line class="reactor-spoke" x1="90" y1="24" x2="90" y2="60" />
    <line class="reactor-spoke" x1="156" y1="90" x2="120" y2="90" />
    <line class="reactor-spoke" x1="90" y1="156" x2="90" y2="120" />
    <line class="reactor-spoke" x1="24" y1="90" x2="60" y2="90" />

    <polygon class="reactor-core" points="90,68 110,90 90,112 70,90" />
    <circle class="reactor-center" cx="90" cy="90" r="7" />
    <circle class="reactor-node" cx="90" cy="24" r="4" />
    <circle class="reactor-node" cx="156" cy="90" r="4" />
  </svg>
  <span>LAB NETWORK</span>
</div>

      <div class="sidebar-bottom">
        <span class="status-dot"></span>
        <div><strong>Lab status</strong><small>{{ isDemo ? 'Simulated in your browser' : apiConnected ? 'Live SOC telemetry' : 'API not connected' }}</small></div>
      </div>
    </aside>

    <div class="main-area">
      <header class="topbar">
  <span>Security Operations <span class="muted">/ Dashboard</span></span>

  <div class="topbar-actions">
    <a
      v-if="isDemo"
      class="refresh-button source-link"
      href="https://github.com/DiegoRodc/SOC-Dashboard"
      target="_blank"
      rel="noopener noreferrer"
    >Source code ↗</a>
    <button class="refresh-button" type="button" @click="refreshDashboard">
      <span aria-hidden="true">⟳</span>
      Refresh
    </button>

    <span class="demo-label">
      <i></i>
      {{ isDemo ? 'INTERACTIVE DEMO' : apiConnected ? 'API CONNECTED' : 'DEMO DATA' }}
    </span>
  </div>
</header>

      <main id="overview" class="content">
        <div class="globe-backdrop" aria-hidden="true">
  <svg viewBox="0 0 600 600" role="presentation">
    <defs>
      <radialGradient id="globeFill" cx="35%" cy="30%">
        <stop offset="0%" stop-color="#8e42bd" stop-opacity=".5" />
        <stop offset="75%" stop-color="#241333" stop-opacity=".7" />
        <stop offset="100%" stop-color="#100a18" stop-opacity=".2" />
      </radialGradient>
      <pattern id="globeDots" width="8" height="8" patternUnits="userSpaceOnUse">
        <circle cx="2" cy="2" r="1.3" fill="#d7a0ff" />
      </pattern>
      <clipPath id="globeClip">
        <circle cx="300" cy="300" r="218" />
      </clipPath>
    </defs>

    <circle cx="300" cy="300" r="218" fill="url(#globeFill)" stroke="#b765ff" stroke-opacity=".7" stroke-width="2" />

    <g clip-path="url(#globeClip)" fill="none">
      <ellipse cx="300" cy="300" rx="218" ry="78" stroke="#bd75ff" stroke-opacity=".45" />
      <ellipse cx="300" cy="300" rx="218" ry="145" stroke="#bd75ff" stroke-opacity=".3" />
      <ellipse cx="300" cy="300" rx="92" ry="218" stroke="#bd75ff" stroke-opacity=".38" />
      <ellipse cx="300" cy="300" rx="160" ry="218" stroke="#bd75ff" stroke-opacity=".25" />

      <g fill="url(#globeDots)" stroke="#d7a0ff" stroke-opacity=".35">
        <path d="M145 170 183 140 224 150 246 180 232 207 250 225 225 251 201 239 190 216 165 211 151 192Z" />
        <path d="M230 270 260 281 276 310 264 341 269 365 250 410 236 386 239 359 220 333 216 305Z" />
        <path d="M315 179 350 163 384 175 402 198 379 212 351 204 336 222 315 207Z" />
        <path d="M345 221 378 220 397 247 386 278 371 311 351 286 337 255Z" />
        <path d="M394 185 438 170 468 193 458 220 431 230 407 214Z" />
      </g>

      <g stroke="#f5bf59" stroke-opacity=".75" stroke-width="1.5">
        <path d="M166 225 225 250 300 185 352 220 420 245" />
        <path d="M225 250 264 330 351 286 420 245" />
        <path d="M300 185 310 300 264 330" />
      </g>
      <g fill="#ffd477">
        <circle cx="166" cy="225" r="4" />
        <circle cx="225" cy="250" r="4" />
        <circle cx="300" cy="185" r="4" />
        <circle cx="352" cy="220" r="4" />
        <circle cx="420" cy="245" r="4" />
        <circle cx="264" cy="330" r="4" />
        <circle cx="351" cy="286" r="4" />
      </g>
    </g>

    <circle cx="300" cy="300" r="236" fill="none" stroke="#ffc857" stroke-opacity=".6" stroke-dasharray="3 12" />
  </svg>
</div>

        <section class="page-heading">
          <div>
            <p class="eyebrow">MONITORING</p>
            <h1>Security overview</h1>
            <p class="subheading">
              {{
                isDemo
                  ? 'A simulation of the four-VM TechStore lab, running the same detection rules in your browser.'
                  : 'Live host heartbeats and security events from the lab.'
              }}
            </p>
          </div>
          
        </section>

        <section class="metrics">
          <article class="metric-card">
            <span class="metric-icon blue">◉</span>
            <p>Connected hosts</p>
            <strong>{{ onlineHostCount }}</strong>
            <small>Recent agent data within 150 seconds</small>
          </article>

          <article class="metric-card">
            <span class="metric-icon red">!</span>
            <p>High + critical alerts</p>
            <strong>{{ highSeverityCount }}</strong>
            <small>{{ stats ? 'Count from SOC API' : 'Sample count' }}</small>
          </article>

          <article class="metric-card">
            <span class="metric-icon amber">⌁</span>
            <p>New alerts</p>
            <strong>{{ openEventCount }}</strong>
            <small>{{ stats ? 'Alerts with status new' : 'Sample count' }}</small>
          </article>

          <article class="metric-card">
            <span class="metric-icon green">▤</span>
            <p>Total events</p>
            <strong>{{ totalEvents }}</strong>
            <small>{{ stats ? 'All stored events' : 'Sample count' }}</small>
          </article>
        </section>

        <AttackLab v-if="isDemo" @view-alert="openAlertDetails" />

        <section class="insights-grid">
  <section class="panel severity-panel">
    <div class="panel-heading">
      <div>
        <h2>Alerts by severity</h2>
        <p>Counts from the SOC API</p>
      </div>
    </div>

    <div class="severity-breakdown">
      <div
        v-for="item in severityBreakdown"
        :key="item.key"
        class="severity-summary-row"
      >
        <span class="severity-summary-label">{{ item.label }}</span>
        <div class="severity-summary-track">
          <span
            class="severity-summary-fill"
            :class="`fill-${item.key}`"
            :style="{ width: `${item.percent}%` }"
          ></span>
        </div>
        <strong>{{ item.count }}</strong>
      </div>
    </div>
  </section>

  <section id="hosts" class="panel hosts-panel">
          <div class="panel-heading">
            <div>
              <h2>Monitored hosts</h2>
              <p>Live status from recent agent data</p>
            </div>
          </div>
          <div class="host-list">
            <article v-for="host in hosts" :key="host.name" class="host-card">
              <div class="host-symbol">⌘</div>
              <div class="host-info">
                <strong>{{ host.name }}</strong>
                <span>{{ host.role }} · {{ host.address }} · Last seen {{ host.last_seen ? formatTime(host.last_seen) : 'Never' }}</span>
              </div>
              <span class="host-status" :class="`status-${host.status}`"><i></i>{{ displayLabel(host.status) }}</span>
            </article>
          </div>
        </section>
</section>

<section id="alerts" class="panel">
          <div class="panel-heading">
            <div>
              <h2>Recent alerts</h2>
              <p>Alerts generated by backend detection rules</p>
            </div>
          </div>

          <div class="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>SEVERITY</th>
                  <th>ALERT</th>
                  <th>HOST</th>
                  <th>CREATED</th>
                  <th>STATUS</th>
                  <th>RELATED EVENT</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="alert in alerts" :key="alert.id">
                  <td>
                    <span class="severity" :class="String(alert.severity).toLowerCase()">
                      {{ displayLabel(alert.severity) }}
                    </span>
                  </td>
                  <td>
                    <strong class="event-name">{{ alert.title }}</strong>
                    <small class="event-id">{{ alert.rule_id }}</small>
                  </td>
                  <td>{{ alert.source_machine }}</td>
                  <td>{{ formatTime(alert.created_at) }}</td>
                  <td>
                    <span class="event-status">{{ displayLabel(alert.status) }}</span>
                  </td>
                  <td>{{ alert.event_id || '—' }}</td>
                  <td>
                    <button class="details-button" @click="openAlertDetails(alert)">Details</button>
                  </td>
                </tr>
                <tr v-if="alerts.length === 0">
                  <td colspan="7" class="empty-state">No alerts from the API yet.</td>
                </tr>
              </tbody>
            </table>
          </div>
        </section>

        <section id="events" class="panel">
          <div class="panel-heading">
            <div>
              <h2>Recent security events</h2>
              <p>Events from the SOC backend · refreshes every 30 seconds</p>
            </div>
            <div class="filters">
              <input v-model="search" type="search" placeholder="Search events..." />
              <select v-model="severityFilter" aria-label="Filter by severity">
                <option>All</option>
                <option>Critical</option>
                <option>High</option>
                <option>Medium</option>
                <option>Low</option>
              </select>
            </div>
          </div>

          <div class="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>SEVERITY</th>
                  <th>EVENT</th>
                  <th>HOST</th>
                  <th>TIME</th>
                  <th>STATUS</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="event in filteredEvents" :key="event.id">
                  <td>
                    <span class="severity" :class="event.severity.toLowerCase()">
                      {{ event.severity }}
                    </span>
                  </td>
                  <td>
                    <strong class="event-name">{{ event.name }}</strong>
                    <small class="event-id">{{ event.id }}</small>
                  </td>
                  <td>{{ event.host }}</td>
                  <td>{{ event.time }}</td>
                  <td>
                    <span class="event-status">{{ event.status }}</span>
                  </td>
                  <td>
                    <button class="details-button" @click="selectedEvent = event">Details</button>
                  </td>
                </tr>
                <tr v-if="filteredEvents.length === 0">
                  <td colspan="6" class="empty-state">No matching events.</td>
                </tr>
              </tbody>
            </table>
          </div>
        </section>


        <p class="disclaimer">
          {{
            isDemo
              ? 'Interactive demo: events, alerts and hosts are simulated in your browser and reset when you reload. Nothing is sent to a server.'
              : apiConnected
              ? 'Events and recent host status are loaded from SOC-Core.'
              : 'Showing sample events because the SOC API could not be reached.'
          }}
          <span v-if="apiError">({{ apiError }})</span>
        </p>
      </main>
    </div>

    <div v-if="selectedEvent" class="modal-backdrop" @click.self="selectedEvent = null">
      <section class="details-modal" role="dialog" aria-modal="true" aria-label="Event details">
        <button class="close-button" aria-label="Close details" @click="selectedEvent = null">
          ×
        </button>
        <p class="eyebrow">
          {{ selectedEvent.alertId ? 'ALERT DETAILS' : 'EVENT DETAILS' }} · {{ selectedEvent.id }}
        </p>
        <h2>{{ selectedEvent.name }}</h2>
        <p class="modal-description">{{ selectedEvent.details }}</p>
        <dl>
          <div>
            <dt>Severity</dt>
            <dd>{{ selectedEvent.severity }}</dd>
          </div>
          <div>
            <dt>Host</dt>
            <dd>{{ selectedEvent.host }}</dd>
          </div>
          <div v-if="!selectedEvent.alertId">
            <dt>Source IP</dt>
            <dd>{{ selectedEvent.sourceIp }}</dd>
          </div>
          <div v-if="!selectedEvent.alertId">
            <dt>Destination IP</dt>
            <dd>{{ selectedEvent.destinationIp }}</dd>
          </div>
          <div v-if="!selectedEvent.alertId">
            <dt>Username</dt>
            <dd>{{ selectedEvent.username }}</dd>
          </div>
          <div v-if="selectedEvent.alertId">
            <dt>Rule ID</dt>
            <dd>{{ selectedEvent.ruleId }}</dd>
          </div>
          <div v-if="selectedEvent.alertId">
            <dt>Source IP</dt>
            <dd>{{ selectedEvent.sourceIp }}</dd>
          </div>
          <div v-if="selectedEvent.alertId">
            <dt>Related event</dt>
            <dd>{{ selectedEvent.relatedEventId }}</dd>
          </div>
          <div>
            <dt>Time</dt>
            <dd>{{ selectedEvent.time }}</dd>
          </div>
          <div>
            <dt>Status</dt>
            <dd v-if="!selectedEvent.alertId">{{ selectedEvent.status }}</dd>
            <dd v-else>
              <select
                :value="selectedEvent.alertStatus"
                aria-label="Update alert status"
                @change="changeAlertStatus($event.target.value)"
              >
                <option value="new">New</option>
                <option value="investigating">Investigating</option>
                <option value="resolved">Resolved</option>
                <option value="closed">Closed</option>
              </select>
            </dd>
          </div>
        </dl>
      </section>
    </div>
  </div>
</template>

<style scoped>
.dashboard {
  min-height: 100vh;
  background: #111113;
  color: #e6eaf2;
  font-family:
    Inter,
    ui-sans-serif,
    system-ui,
    -apple-system,
    BlinkMacSystemFont,
    'Segoe UI',
    sans-serif;
  font-size: 14px;
}

.sidebar {
  position: fixed;
  inset: 0 auto 0 0;
  display: flex;
  flex-direction: column;
  width: 238px;
  padding: 24px 16px;
  background: #1b1a20;
  border-right: 1px solid #222c40;
}

.brand {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 0 8px 32px;
}
.brand-mark {
  display: grid;
  place-items: center;
  width: 38px;
  height: 38px;
  border-radius: 11px;
  background: #173c39;
  color: #ff607d;
  font-weight: 800;
  font-size: 20px;
}
.brand strong,
.brand span,
.sidebar-bottom strong,
.sidebar-bottom small {
  display: block;
}
.brand strong {
  font-size: 16px;
  letter-spacing: 0.2px;
}
.brand span {
  margin-top: 3px;
  color: #8290a6;
  font-size: 9px;
  letter-spacing: 1.4px;
}
.nav-label,
.eyebrow {
  color: #8190a8;
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 1.4px;
}
.nav-label {
  padding: 0 10px;
  margin: 0 0 10px;
}
.sidebar nav {
  display: grid;
  gap: 6px;
}
.nav-link {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 11px 12px;
  border-radius: 8px;
  color: #9ba8bc;
  text-decoration: none;
}
.nav-link span {
  width: 18px;
  color: #8795aa;
  font-size: 16px;
  text-align: center;
}
.nav-link:hover,
.nav-link.active {
  background: #2b1748;
  color: #e8eef8;
}
.nav-link.active span {
  color: #55e0b2;
}
.sidebar-bottom {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-top: auto;
  padding: 14px 10px;
  border-top: 1px solid #222c40;
}
.sidebar-bottom strong {
  font-size: 12px;
}
.sidebar-bottom small {
  margin-top: 3px;
  color: #8290a6;
  font-size: 10px;
}
.status-dot,
.demo-label i,
.host-status i {
  display: inline-block;
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: #4bd6a5;
}
.main-area {
  min-height: 100vh;
  margin-left: 238px;
}
.topbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  height: 62px;
  padding: 0 34px;
  border-bottom: 1px solid #202a3d;
  color: #d6ddeb;
  font-size: 12px;
}
.muted {
  color: #7e8ba0;
}
.demo-label {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 6px 9px;
  border: 1px solid #25463f;
  border-radius: 20px;
  color: #72ddb5;
  font-size: 9px;
  font-weight: 700;
  letter-spacing: 1px;
}
.demo-label i {
  width: 6px;
  height: 6px;
}
.content {
  max-width: 1280px;
  margin: 0 auto;
  padding: 34px;
}
.page-heading {
  display: flex;
  align-items: end;
  justify-content: space-between;
  margin-bottom: 24px;
}
.eyebrow {
  margin: 0 0 9px;
}
h1 {
  margin: 0;
  font-size: 27px;
  letter-spacing: -0.6px;
}
.subheading,
.panel-heading p {
  margin: 7px 0 0;
  color: #8491a6;
  font-size: 12px;
}
.time-range {
  padding: 9px 12px;
  border: 1px solid #2a3549;
  border-radius: 7px;
  color: #b8c2d2;
  font-size: 11px;
}
.metrics {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: 14px;
  margin-bottom: 20px;
}
.metric-card,
.panel {
  border: 1px solid #222c40;
  border-radius: 11px;
  background: #19191f;
}
.metric-card {
  position: relative;
  min-height: 128px;
  padding: 17px;
}
.metric-icon {
  display: grid;
  place-items: center;
  width: 29px;
  height: 29px;
  border-radius: 8px;
  font-weight: 700;
}
.metric-icon.blue {
  background: #152e48;
  color: #6bbcff;
}
.metric-icon.red {
  background: #3d202b;
  color: #ff7894;
}
.metric-icon.amber {
  background: #392f1c;
  color: #f4c56b;
}
.metric-icon.green {
  background: #17352f;
  color: #58d9ad;
}
.metric-card p {
  margin: 14px 0 3px;
  color: #9aa7ba;
  font-size: 11px;
}
.metric-card strong {
  font-size: 23px;
}
.metric-card small {
  margin-left: 9px;
  color: #75839a;
  font-size: 9px;
}
.panel {
  margin-bottom: 18px;
  overflow: hidden;
}
.panel-heading {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  padding: 18px 20px;
  border-bottom: 1px solid #222c40;
}
.panel-heading h2 {
  margin: 0;
  font-size: 14px;
}
.filters {
  display: flex;
  gap: 8px;
}
.filters input,
.filters select {
  height: 34px;
  padding: 0 10px;
  border: 1px solid #2a3549;
  border-radius: 6px;
  outline: none;
  background: #0d1525;
  color: #dce4ef;
  font-size: 11px;
}
.filters input {
  width: 180px;
}
.table-wrap {
  overflow-x: auto;
}
table {
  width: 100%;
  border-collapse: collapse;
  text-align: left;
  white-space: nowrap;
}
th {
  padding: 12px 16px;
  color: #718097;
  font-size: 9px;
  font-weight: 700;
  letter-spacing: 1px;
}
td {
  padding: 13px 16px;
  border-top: 1px solid #202a3d;
  color: #aab5c6;
  font-size: 11px;
}
.event-name,
.event-id {
  display: block;
}
.event-name {
  color: #e0e6ef;
  font-size: 11px;
  font-weight: 600;
}
.event-id {
  margin-top: 4px;
  color: #718097;
  font-size: 9px;
}
.severity {
  display: inline-block;
  min-width: 55px;
  padding: 5px 7px;
  border-radius: 5px;
  text-align: center;
  font-size: 9px;
  font-weight: 700;
}
.severity.high {
  background: #40202d;
  color: #ff829a;
}
.severity.medium {
  background: #3a301e;
  color: #f2c46e;
}
.severity.low {
  background: #19342f;
  color: #69dcb4;
}
.event-status {
  color: #aab5c6;
}
.details-button {
  padding: 6px 9px;
  border: 1px solid #2d3a50;
  border-radius: 5px;
  background: transparent;
  color: #b8c5d8;
  font-size: 10px;
  cursor: pointer;
}
.details-button:hover {
  border-color: #55cfa8;
  color: #75e1ba;
}
.empty-state {
  padding: 28px;
  color: #8794a8;
  text-align: center;
}
.host-list {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 12px;
  padding: 16px;
}
.host-card {
  display: flex;
  align-items: center;
  gap: 11px;
  padding: 13px;
  border: 1px solid #273247;
  border-radius: 8px;
  background: #0d1525;
}
.host-symbol {
  display: grid;
  place-items: center;
  width: 32px;
  height: 32px;
  border-radius: 8px;
  background: #1a2940;
  color: #83b9ec;
}
.host-info {
  min-width: 0;
  flex: 1;
}
.host-info strong,
.host-info span {
  display: block;
}
.host-info strong {
  font-size: 10px;
}
.host-info span {
  margin-top: 4px;
  color: #7e8ba0;
  font-size: 9px;
}
.host-status {
  display: flex;
  align-items: center;
  gap: 5px;
  color: #6bd8af;
  font-size: 9px;
}
.host-status i {
  width: 6px;
  height: 6px;
}
.host-status.status-stale {
  color: #f2c46e;
}
.host-status.status-stale i {
  background: #f2c46e;
}
.host-status.status-unknown {
  color: #8491a6;
}
.host-status.status-unknown i {
  background: #8491a6;
}
.disclaimer {
  margin: 4px 0 0;
  color: #748198;
  font-size: 10px;
}
.modal-backdrop {
  position: fixed;
  inset: 0;
  z-index: 5;
  display: grid;
  place-items: center;
  padding: 20px;
  background: #050914bb;
}
.details-modal {
  position: relative;
  width: min(100%, 480px);
  padding: 26px;
  border: 1px solid #2b3850;
  border-radius: 12px;
  background: #121c2e;
  box-shadow: 0 18px 60px #0008;
}
.details-modal h2 {
  margin: 0;
  font-size: 18px;
}
.modal-description {
  color: #a6b2c4;
  line-height: 1.6;
}
.details-modal dl {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 14px;
  margin-top: 22px;
}
.details-modal dt {
  color: #7e8ba0;
  font-size: 10px;
}
.details-modal dd {
  margin: 5px 0 0;
  color: #e3e9f2;
  font-size: 12px;
}
.close-button {
  position: absolute;
  top: 14px;
  right: 16px;
  border: 0;
  background: none;
  color: #9ba8bc;
  font-size: 24px;
  cursor: pointer;
}
@media (max-width: 900px) {
  .metrics {
    grid-template-columns: repeat(2, 1fr);
  }
  .host-list {
    grid-template-columns: 1fr;
  }
}
@media (max-width: 650px) {
  .sidebar {
    position: static;
    width: 100%;
    padding: 14px;
  }
  .brand {
    padding-bottom: 14px;
  }
  .sidebar nav {
    grid-template-columns: repeat(3, 1fr);
  }
  .nav-label,
  .sidebar-bottom {
    display: none;
  }
  .nav-link {
    justify-content: center;
    padding: 9px 4px;
    font-size: 10px;
  }
  .main-area {
    margin-left: 0;
  }
  .topbar {
    padding: 0 16px;
  }
  .content {
    padding: 22px 14px;
  }
  .metrics {
    gap: 9px;
  }
  .metric-card {
    padding: 13px;
  }
  .metric-card small {
    display: block;
    margin: 5px 0 0;
  }
  .page-heading {
    align-items: start;
    flex-direction: column;
    gap: 12px;
  }
  .panel-heading {
    align-items: start;
    flex-direction: column;
  }
  .filters {
    width: 100%;
  }
  .filters input {
    flex: 1;
    min-width: 0;
  }
}
.details-modal select {
  color-scheme: dark;
  min-width: 150px;
  padding: 9px 12px;
  color: #e2e8f0;
  background: #0d1729;
  border: 1px solid #2b3952;
  border-radius: 8px;
  font: inherit;
  cursor: pointer;
}

.details-modal select:focus-visible {
  outline: 2px solid #4fd1b5;
  outline-offset: 2px;
}

.insights-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 16px;
  margin-bottom: 18px;
}

.insights-grid .panel {
  min-width: 0;
  margin-bottom: 0;
  border-color: #343044;
  box-shadow: 0 0 18px #692cff12;
}

.severity-breakdown {
  display: grid;
  gap: 16px;
  padding: 20px;
}

.severity-summary-row {
  display: grid;
  grid-template-columns: 82px minmax(0, 1fr) 32px;
  align-items: center;
  gap: 12px;
  color: #dce4ef;
  font-size: 11px;
}

.severity-summary-track {
  height: 8px;
  overflow: hidden;
  border: 1px solid #30384a;
  border-radius: 999px;
  background: #0d1525;
}

.severity-summary-fill {
  display: block;
  height: 100%;
  min-width: 2px;
  border-radius: inherit;
  box-shadow: 0 0 10px currentColor;
}

.fill-critical {
  background: #ff5364;
  color: #ff5364;
}

.fill-high {
  background: #ff8a5b;
  color: #ff8a5b;
}

.fill-medium {
  background: #f2c45e;
  color: #f2c45e;
}

.fill-low {
  background: #58d9ad;
  color: #58d9ad;
}

.severity-summary-row strong {
  text-align: right;
}

.hosts-panel .host-list {
  grid-template-columns: 1fr;
}

.hosts-panel .host-card {
  border-color: #30384a;
  background: #101722;
}

@media (max-width: 900px) {
  .insights-grid {
    grid-template-columns: 1fr;
  }
}

.topbar-actions {
  display: flex;
  align-items: center;
  gap: 10px;
}

.refresh-button {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  padding: 7px 11px;
  border: 1px solid #3a4260;
  border-radius: 7px;
  background: #121827;
  color: #9de9ff;
  font-size: 11px;
  cursor: pointer;
}

.refresh-button:hover {
  border-color: #54dfff;
  box-shadow: 0 0 12px #35cfff33;
}

.dashboard {
  background: #070b12;
  color: #dce8f2;
}

.sidebar {
  background: #0a111a;
  border-right-color: #203541;
}

.brand-mark {
  background: #102735;
  color: #5de5ff;
}

.nav-link:hover,
.nav-link.active {
  background: #112535;
  color: #f0f7ff;
}

.nav-link.active span,
.metric-icon.blue {
  color: #5de5ff;
}

.topbar {
  border-bottom-color: #203541;
}

.demo-label {
  border-color: #225364;
  color: #75e8ff;
}

.metric-card,
.panel {
  border-color: #1d3d50;
  background: linear-gradient(145deg, #101c2a, #0b111a);
}

.panel-heading {
  border-bottom-color: #1d3d50;
}

.filters input,
.filters select {
  border-color: #294557;
  background: #0b1520;
}

.time-range {
  border-color: #294557;
  background: #0d1722;
}

.details-button:hover,
.refresh-button:hover {
  border-color: #54dfff;
  color: #9de9ff;
  box-shadow: 0 0 12px #35cfff33;
}

.page-heading {
  position: relative;
  min-height: 150px;
  align-items: center;
}

.page-heading > div,
.page-heading > .time-range {
  position: relative;
  z-index: 1;
}

.reactor-display {
  position: absolute;
  top: 50%;
  right: 145px;
  width: 140px;
  display: grid;
  justify-items: center;
  gap: 2px;
  transform: translateY(-50%);
  pointer-events: none;
}

.reactor-display svg {
  width: 100%;
  overflow: visible;
  filter: drop-shadow(0 0 10px #42dfff55);
}

.reactor-ring {
  fill: none;
  stroke-width: 1.5;
  transform-origin: center;
}

.reactor-ring-outer {
  stroke: #54dfff;
  stroke-dasharray: 4 7;
  animation: reactor-spin 32s linear infinite;
}

.reactor-ring-middle {
  stroke: #8b6bff;
  stroke-dasharray: 2 6;
  animation: reactor-spin 24s linear reverse infinite;
}

.reactor-ring-inner {
  stroke: #f2b85e;
  opacity: 0.85;
}

.reactor-spoke {
  stroke: #398ba6;
  stroke-width: 1;
}

.reactor-core {
  fill: #102735;
  stroke: #54dfff;
  stroke-width: 2;
}

.reactor-center {
  fill: #ff685f;
  filter: drop-shadow(0 0 6px #ff685f);
}

.reactor-node {
  fill: #f2b85e;
  filter: drop-shadow(0 0 5px #f2b85e);
}

.reactor-display span {
  color: #9de9ff;
  font-size: 8px;
  font-weight: 700;
  letter-spacing: 1.5px;
}

@keyframes reactor-spin {
  to {
    transform: rotate(360deg);
  }
}

@media (max-width: 900px) {
  .reactor-display {
    right: 120px;
    width: 112px;
  }
}

@media (max-width: 650px) {
  .page-heading {
    min-height: auto;
  }

  .reactor-display {
    position: relative;
    top: auto;
    right: auto;
    align-self: center;
    width: 104px;
    margin: 0;
    transform: none;
  }
}

@media (prefers-reduced-motion: reduce) {
  .reactor-ring-outer,
  .reactor-ring-middle {
    animation: none;
  }
}

/* Wakanda-inspired vibranium palette */
.dashboard {
  background: #0a0712;
  color: #f3edff;
}

.sidebar {
  background: #100a1a;
  border-color: #352143;
}

.nav-link:hover,
.nav-link.active {
  background: #241337;
  color: #fff;
}

.nav-link.active span,
.brand-mark {
  color: #d18aff;
}

.brand-mark {
  background: #28133c;
}

.topbar,
.sidebar-bottom {
  border-color: #352143;
}

.metric-card,
.panel {
  border-color: #38244e;
  background: linear-gradient(145deg, #171022, #100c19);
  box-shadow: 0 0 22px rgb(151 64 255 / 7%);
}

.metric-icon.blue {
  background: #28133c;
  color: #d18aff;
}

.demo-label {
  border-color: #593475;
  color: #d9a4ff;
}

/* Give the reactor a violet glow */
.reactor-display {
  filter: drop-shadow(0 0 16px rgb(168 85 247 / 45%));
}

/* Vibranium and gold glow borders */
.metric-card,
.panel {
  border: 1px solid transparent;
  background:
    linear-gradient(145deg, #1b1027, #100b19) padding-box,
    linear-gradient(135deg, #ffcf70, #b24cff 48%, #f9c45b) border-box;
  box-shadow:
    0 0 10px rgb(255 190 70 / 22%),
    0 0 24px rgb(173 72 255 / 12%);
}

.nav-link.active {
  border: 1px solid #ffcf70;
  box-shadow: 0 0 14px rgb(255 190 70 / 20%);
}

.details-button,
.time-range,
.filters input,
.filters select {
  border-color: #a56b35;
}

.details-button:hover {
  border-color: #ffcf70;
  color: #ffe0a0;
  box-shadow: 0 0 12px rgb(255 190 70 / 30%);
}

.globe-backdrop {
  position: absolute;
  z-index: 0;
  top: -110px;
  right: 12%;
  width: min(52vw, 610px);
  opacity: 0.4;
  pointer-events: none;
  filter: drop-shadow(0 0 30px rgb(174 76 255 / 45%));
}

.globe-backdrop svg {
  display: block;
  width: 100%;
  height: auto;
}

/* Keep the dashboard content in front of the globe */
.content > :not(.globe-backdrop) {
  position: relative;
  z-index: 1;
}

@media (max-width: 650px) {
  .globe-backdrop {
    top: -40px;
    right: -20%;
    width: 95vw;
    opacity: 0.24;
  }
}

.sidebar .reactor-display {
  position: static;
  inset: auto;
  width: 115px;
  margin: auto auto 12px;
  transform: none;
}

.sidebar .reactor-display svg {
  width: 100%;
  height: auto;
}

.source-link {
  text-decoration: none;
}
</style>
