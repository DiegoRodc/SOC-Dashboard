<script setup>
import { computed, onUnmounted, ref, watch } from 'vue'
import {
  attemptDatabaseLogin,
  attemptLogin,
  lab,
  onLabChange,
  recentFailures,
  resetLab,
  searchProducts,
} from '@/demo/labStore'
import { RULES } from '@/demo/socEngine'

const emit = defineEmits(['view-alert'])

const PRODUCTS = [
  'Aurora 14 Laptop',
  'Nimbus Mechanical Keyboard',
  'Vista 27" Monitor',
  'Pulse Wireless Mouse',
  'Echo USB-C Dock',
]

const PAYLOADS = [
  { label: 'Normal search', value: 'keyboard' },
  { label: 'SQL injection', value: "' OR 1=1--" },
  { label: 'UNION attack', value: "' UNION SELECT email,password FROM users--" },
  { label: 'XSS', value: '<script>alert(1)<\/script>' }, // escaped so the SFC parser doesn't end the block
  { label: 'Path traversal', value: '../../etc/passwd' },
]

const BRUTE_FORCE_PASSWORDS = ['password', '123456', 'admin', 'letmein', 'qwerty', 'techstore1']
const DB_SPRAY_PASSWORDS = ['postgres', 'admin123', 'changeme', 'techstore']

// Re-evaluate counters whenever the lab changes
const tick = ref(0)
const stopListening = onLabChange(() => tick.value++)

const email = ref('admin@techstore.lab')
const password = ref('')
const loginResult = ref('')
const searchTerm = ref('')
const searchResult = ref(null)
const dbUser = ref('postgres')
const dbPassword = ref('')
const dbResult = ref('')
const running = ref('')

const loginFailures = computed(() => (tick.value, recentFailures('authentication_failure')))
const dbFailures = computed(() => (tick.value, recentFailures('database_authentication_failure')))

const sleep = (ms) => new Promise((resolve) => window.setTimeout(resolve, ms))

function signIn() {
  attemptLogin(email.value)
  loginResult.value = '401 · Invalid email or password'
  password.value = ''
}

async function runBruteForce() {
  running.value = 'login'
  for (const guess of BRUTE_FORCE_PASSWORDS) {
    password.value = guess
    await sleep(350)
    signIn()
  }
  running.value = ''
}

function search(term = searchTerm.value) {
  searchTerm.value = term
  if (!term.trim()) return
  searchProducts(term)
  const needle = term.trim().toLowerCase()
  searchResult.value = { term, matches: PRODUCTS.filter((p) => p.toLowerCase().includes(needle)) }
}

function connectDatabase() {
  attemptDatabaseLogin(dbUser.value)
  dbResult.value = `FATAL: password authentication failed for user "${dbUser.value}"`
  dbPassword.value = ''
}

async function runPasswordSpray() {
  running.value = 'db'
  for (const guess of DB_SPRAY_PASSWORDS) {
    dbPassword.value = guess
    await sleep(350)
    connectDatabase()
  }
  running.value = ''
}

function reset() {
  resetLab()
  loginResult.value = ''
  searchResult.value = null
  dbResult.value = ''
}

function checkText(check) {
  const rule = RULES[check.ruleId]
  if (check.outcome === 'fired') {
    return check.threshold > 1
      ? `${check.count}/${check.threshold} in 5 min → alert #${check.alert.id} created: ${rule.title}`
      : `Pattern matched → alert #${check.alert.id} created: ${rule.title}`
  }
  if (check.outcome === 'below') {
    return `${check.count}/${check.threshold} in 5 min · below threshold, no alert yet`
  }
  if (check.outcome === 'suppressed') {
    return `Matched, but alert #${check.alert.id} is already open for this IP · suppressed by the 10-minute dedup (close it to re-arm)`
  }
  return 'No source IP, rule skipped'
}

function parsedSummary(fields) {
  const keys = ['source_type', 'source_ip', 'method', 'path', 'http_status', 'username', 'event_type']
  return keys.filter((k) => fields[k] !== undefined && fields[k] !== null).map((k) => [k, fields[k]])
}

// Toast when a rule fires
const toast = ref(null)
let toastTimer
watch(
  () => lab.lastAlert,
  (alert) => {
    if (!alert) return
    toast.value = alert
    window.clearTimeout(toastTimer)
    toastTimer = window.setTimeout(() => (toast.value = null), 9000)
  },
)

function viewToastAlert() {
  emit('view-alert', toast.value)
  toast.value = null
}

onUnmounted(() => {
  stopListening()
  window.clearTimeout(toastTimer)
})
</script>

<template>
  <section id="attack-lab" class="lab">
    <header class="lab-header">
      <div>
        <p class="lab-eyebrow">INTERACTIVE DEMO · ATTACK LAB</p>
        <h2>Attack the TechStore lab and watch the SOC respond</h2>
        <p class="lab-intro">
          Brute-force the login, inject a payload into the search, or guess database passwords.
          Each request is logged, parsed, normalized and checked against the detection rules,
          then shows up in the dashboard below. Everything runs privately in your browser:
          nothing here is real or vulnerable.
        </p>
      </div>
      <div class="lab-identity">
        <span>Your simulated IP</span>
        <code>{{ lab.attackerIp }}</code>
        <button type="button" class="ghost" @click="reset">Reset lab</button>
      </div>
    </header>

    <div class="lab-grid">
      <!-- Login brute force -> AUTH-001 -->
      <article class="target">
        <div class="target-head">
          <span class="rule-tag">AUTH-001</span>
          <h3>TechStore login</h3>
          <p>SOC-APPLICATION · POST /api/users/login</p>
        </div>
        <form class="stack" @submit.prevent="signIn">
          <input v-model="email" type="email" aria-label="Email" placeholder="Email" />
          <input v-model="password" type="password" aria-label="Password" placeholder="Password" />
          <button type="submit" :disabled="!!running">Sign in</button>
        </form>
        <p v-if="loginResult" class="result bad">{{ loginResult }}</p>
        <div class="meter">
          <span>Failed logins from your IP (5 min)</span>
          <strong>{{ Math.min(loginFailures, 99) }} / 5</strong>
          <div class="meter-track"><i :style="{ width: `${Math.min(loginFailures / 5, 1) * 100}%` }"></i></div>
        </div>
        <button type="button" class="attack" :disabled="!!running" @click="runBruteForce">
          {{ running === 'login' ? 'Running…' : '▶ Run brute-force script' }}
        </button>
      </article>

      <!-- Web attack payloads -> WEB-001 -->
      <article class="target">
        <div class="target-head">
          <span class="rule-tag">WEB-001</span>
          <h3>Product search</h3>
          <p>SOC-NGINX · GET /api/products?search=</p>
        </div>
        <form class="stack" @submit.prevent="search()">
          <input v-model="searchTerm" type="text" aria-label="Search products" placeholder="Search products…" />
          <button type="submit" :disabled="!!running">Search</button>
        </form>
        <div class="chips">
          <button v-for="p in PAYLOADS" :key="p.label" type="button" class="chip" @click="search(p.value)">
            {{ p.label }}
          </button>
        </div>
        <div v-if="searchResult" class="result">
          <template v-if="searchResult.matches.length">
            {{ searchResult.matches.length }} result(s): {{ searchResult.matches.join(', ') }}
          </template>
          <template v-else>No products matched “{{ searchResult.term }}”</template>
        </div>
      </article>

      <!-- Database password guessing -> DB-001 -->
      <article class="target">
        <div class="target-head">
          <span class="rule-tag">DB-001</span>
          <h3>Database server</h3>
          <p>SOC-DATABASE · PostgreSQL :5432</p>
        </div>
        <form class="stack" @submit.prevent="connectDatabase">
          <select v-model="dbUser" aria-label="Database user">
            <option>postgres</option>
            <option>admin</option>
            <option>techstore_app</option>
          </select>
          <input v-model="dbPassword" type="password" aria-label="Database password" placeholder="Password" />
          <button type="submit" :disabled="!!running">Connect</button>
        </form>
        <p v-if="dbResult" class="result bad">{{ dbResult }}</p>
        <div class="meter">
          <span>Failed DB logins from your IP (5 min)</span>
          <strong>{{ Math.min(dbFailures, 99) }} / 3</strong>
          <div class="meter-track"><i :style="{ width: `${Math.min(dbFailures / 3, 1) * 100}%` }"></i></div>
        </div>
        <button type="button" class="attack" :disabled="!!running" @click="runPasswordSpray">
          {{ running === 'db' ? 'Running…' : '▶ Run password-guessing script' }}
        </button>
      </article>
    </div>

    <div class="trace">
      <div class="trace-head">
        <h3>Detection pipeline trace</h3>
        <p>Your last requests as the SOC processed them: raw log → parser → normalizer → detection rules</p>
      </div>

      <p v-if="!lab.traces.length" class="trace-empty">
        Try an attack above. Each step of the pipeline will show up here.
      </p>

      <ol class="trace-list">
        <li v-for="t in lab.traces" :key="t.id" class="trace-item">
          <div class="trace-raw">
            <span class="host">{{ t.host }}</span>
            <code>{{ t.raw }}</code>
          </div>
          <div class="trace-steps">
            <div class="step">
              <span class="step-name">Parser</span>
              <span class="fields">
                <span v-for="[k, v] in parsedSummary(t.parsedFields)" :key="k"><b>{{ k }}</b> {{ v }}</span>
              </span>
            </div>
            <div class="step">
              <span class="step-name">Normalizer</span>
              <span>
                <span class="sev" :class="t.event.severity">{{ t.event.severity }}</span>
                {{ t.event.event_type }}
                <template v-if="t.suspicious"> · matched <code>/{{ t.suspicious.pattern }}/</code></template>
              </span>
            </div>
            <p v-if="t.suspicious?.decodedOnly" class="gap-note">
              Caught only after URL-decoding. Browsers encode payloads (e.g. <code>%27+OR+1%3D1</code>). The
              original normalizer checked only the raw path and missed requests like this; this demo
              found the gap and the backend now decodes before matching.
            </p>
            <div class="step">
              <span class="step-name">Detection</span>
              <span v-if="!t.checks.length" class="muted">No rule applies to a {{ t.event.event_type }}</span>
              <span v-for="c in t.checks" :key="c.ruleId" :class="['check', c.outcome]">
                <b>{{ c.ruleId }}</b> {{ checkText(c) }}
              </span>
            </div>
          </div>
        </li>
      </ol>
    </div>

    <Transition name="toast">
      <div v-if="toast" class="toast" role="status">
        <span class="toast-icon">!</span>
        <div>
          <strong>Alert fired · {{ toast.rule_id }}</strong>
          <span>{{ toast.title }} from {{ toast.source_ip }}</span>
        </div>
        <button type="button" @click="viewToastAlert">View alert</button>
        <button type="button" class="toast-close" aria-label="Dismiss" @click="toast = null">×</button>
      </div>
    </Transition>
  </section>
</template>

<style scoped>
.lab {
  margin-bottom: 18px;
  padding: 20px;
  border: 1px solid transparent;
  border-radius: 11px;
  background:
    linear-gradient(145deg, #1b1027, #100b19) padding-box,
    linear-gradient(135deg, #ffcf70, #b24cff 48%, #f9c45b) border-box;
  box-shadow:
    0 0 10px rgb(255 190 70 / 22%),
    0 0 24px rgb(173 72 255 / 12%);
  color: #e6eaf2;
}

.lab-header {
  display: flex;
  justify-content: space-between;
  gap: 20px;
  margin-bottom: 18px;
}

.lab-eyebrow {
  margin: 0 0 6px;
  color: #ffcf70;
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.12em;
}

h2 {
  margin: 0 0 8px;
  font-size: 19px;
}

h3 {
  margin: 0;
  font-size: 14px;
}

.lab-intro {
  max-width: 760px;
  margin: 0;
  color: #aab4c8;
  font-size: 13px;
  line-height: 1.55;
}

.lab-identity {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 6px;
  white-space: nowrap;
}

.lab-identity span {
  color: #8190a8;
  font-size: 11px;
}

.lab-identity code {
  padding: 4px 9px;
  border: 1px solid #593475;
  border-radius: 6px;
  background: #241337;
  color: #d9a4ff;
  font-size: 13px;
}

.lab-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 14px;
}

.target {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 14px;
  border: 1px solid #38244e;
  border-radius: 9px;
  background: rgb(10 6 16 / 55%);
}

.target-head p {
  margin: 3px 0 0;
  color: #8190a8;
  font-family: ui-monospace, SFMono-Regular, Consolas, monospace;
  font-size: 11px;
}

.rule-tag {
  float: right;
  padding: 2px 7px;
  border: 1px solid #a56b35;
  border-radius: 5px;
  color: #ffcf70;
  font-size: 10px;
  font-weight: 700;
}

.stack {
  display: flex;
  flex-direction: column;
  gap: 7px;
}

input,
select {
  width: 100%;
  padding: 8px 10px;
  border: 1px solid #3d2a55;
  border-radius: 6px;
  background: #120c1b;
  color: #e6eaf2;
  font-size: 13px;
}

input:focus,
select:focus {
  border-color: #ffcf70;
  outline: none;
}

button {
  padding: 8px 12px;
  border: 1px solid #a56b35;
  border-radius: 6px;
  background: transparent;
  color: #ffe0a0;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
  transition:
    border-color 0.2s,
    box-shadow 0.2s,
    background 0.2s;
}

button:hover:not(:disabled) {
  border-color: #ffcf70;
  box-shadow: 0 0 12px rgb(255 190 70 / 30%);
}

button:disabled {
  cursor: not-allowed;
  opacity: 0.5;
}

.stack button[type='submit'] {
  background: #241337;
  border-color: #593475;
  color: #e9cfff;
}

.attack {
  margin-top: auto;
  border-color: #8d2a43;
  background: #2a1220;
  color: #ff9db0;
}

.attack:hover:not(:disabled) {
  border-color: #ff829a;
  box-shadow: 0 0 12px rgb(255 100 130 / 30%);
}

.ghost {
  padding: 5px 10px;
  font-size: 11px;
}

.chips {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.chip {
  padding: 4px 9px;
  border-color: #593475;
  border-radius: 20px;
  color: #d9a4ff;
  font-size: 11px;
}

.result {
  margin: 0;
  padding: 7px 9px;
  border-radius: 6px;
  background: #15101e;
  color: #b8c5d8;
  font-size: 12px;
  overflow-wrap: anywhere;
}

.result.bad {
  color: #ff829a;
  font-family: ui-monospace, SFMono-Regular, Consolas, monospace;
  font-size: 11px;
}

.meter {
  display: grid;
  grid-template-columns: 1fr auto;
  gap: 5px;
  font-size: 11px;
  color: #8190a8;
}

.meter strong {
  color: #e6eaf2;
}

.meter-track {
  grid-column: 1 / -1;
  height: 5px;
  border-radius: 5px;
  background: #241a31;
  overflow: hidden;
}

.meter-track i {
  display: block;
  height: 100%;
  background: linear-gradient(90deg, #ffcf70, #ff6b8b);
  transition: width 0.3s;
}

/* Pipeline trace */

.trace {
  margin-top: 16px;
  padding-top: 14px;
  border-top: 1px solid #352143;
}

.trace-head p {
  margin: 3px 0 10px;
  color: #8190a8;
  font-size: 12px;
}

.trace-empty {
  margin: 0;
  padding: 14px;
  border: 1px dashed #3d2a55;
  border-radius: 8px;
  color: #8190a8;
  font-size: 12px;
  text-align: center;
}

.trace-list {
  display: flex;
  flex-direction: column;
  gap: 9px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.trace-item {
  padding: 10px 12px;
  border: 1px solid #2c1f3d;
  border-radius: 8px;
  background: rgb(10 6 16 / 55%);
  font-size: 12px;
}

.trace-item:first-child {
  border-color: #593475;
}

.trace-raw {
  display: flex;
  gap: 8px;
  align-items: baseline;
  margin-bottom: 8px;
}

.trace-raw code {
  color: #c9d3e3;
  font-size: 11px;
  overflow-wrap: anywhere;
}

code {
  font-family: ui-monospace, SFMono-Regular, Consolas, monospace;
}

.host {
  flex: none;
  padding: 1px 6px;
  border-radius: 4px;
  background: #241337;
  color: #d9a4ff;
  font-size: 10px;
  font-weight: 700;
}

.trace-steps {
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.step {
  display: grid;
  grid-template-columns: 84px 1fr;
  gap: 8px;
  align-items: baseline;
}

.step-name {
  color: #ffcf70;
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.06em;
  text-transform: uppercase;
}

.step > span:not(.step-name) {
  color: #b8c5d8;
  overflow-wrap: anywhere;
}

.fields {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 12px;
}

.fields b,
.check b {
  margin-right: 3px;
  color: #8190a8;
  font-weight: 600;
}

.sev {
  padding: 1px 6px;
  border-radius: 4px;
  font-size: 10px;
  font-weight: 700;
  text-transform: uppercase;
}

.sev.high {
  background: #40202d;
  color: #ff829a;
}

.sev.medium {
  background: #3a301e;
  color: #f2c46e;
}

.sev.low {
  background: #1c2b33;
  color: #7fd3ea;
}

.check.fired {
  color: #ff829a !important;
  font-weight: 600;
}

.check.suppressed {
  color: #f2c46e !important;
}

.check + .check {
  grid-column: 2;
}

.gap-note {
  margin: 0 0 0 92px;
  padding: 6px 9px;
  border-left: 2px solid #f2c46e;
  background: #241c10;
  color: #f2d9a0;
  font-size: 11px;
  line-height: 1.45;
}

.muted {
  color: #8190a8;
}

/* Toast */

.toast {
  position: fixed;
  z-index: 50;
  right: 20px;
  bottom: 20px;
  display: flex;
  align-items: center;
  gap: 12px;
  max-width: min(440px, calc(100vw - 40px));
  padding: 12px 14px;
  border: 1px solid #ff829a;
  border-radius: 10px;
  background: #2a1220;
  box-shadow: 0 0 24px rgb(255 100 130 / 35%);
  color: #ffe3e9;
}

.toast div {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: 2px;
  font-size: 12px;
}

.toast strong {
  color: #ff9db0;
  font-size: 13px;
}

.toast-icon {
  display: grid;
  flex: none;
  place-items: center;
  width: 26px;
  height: 26px;
  border-radius: 50%;
  background: #ff829a;
  color: #2a1220;
  font-weight: 900;
}

.toast-close {
  padding: 2px 8px;
  border: none;
  font-size: 18px;
}

.toast-enter-active,
.toast-leave-active {
  transition:
    opacity 0.25s,
    transform 0.25s;
}

.toast-enter-from,
.toast-leave-to {
  opacity: 0;
  transform: translateY(12px);
}

@media (max-width: 1100px) {
  .lab-grid {
    grid-template-columns: 1fr;
  }
}

@media (max-width: 650px) {
  .lab {
    padding: 14px;
  }

  .lab-header {
    flex-direction: column;
  }

  .lab-identity {
    flex-direction: row;
    align-items: center;
  }

  .step {
    grid-template-columns: 1fr;
    gap: 2px;
  }

  .check + .check {
    grid-column: 1;
  }

  .gap-note {
    margin-left: 0;
  }
}
</style>
