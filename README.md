# SOC Dashboard

A small **Security Operations Center (SOC)** built across a four-VM lab environment. It collects logs from a web server, an application and a database, normalizes them into a common event format, runs detection rules, and shows events, alerts and host health in a live web dashboard.

The lab simulates a fictional online store, **TechStore**. Attacks run in a controlled way (brute-force logins, suspicious web requests, database authentication failures) are detected and shown as alerts on the dashboard within seconds.

> Built as a team project. See [My contributions](#my-contributions) and [Team](#team).

**▶ Live interactive demo: [soc.diego-orozco.com](https://soc.diego-orozco.com)**: attack a simulated TechStore and watch the detection rules fire in real time.

---

## Architecture

```mermaid
flowchart LR
    U[Browser] --> N
    subgraph TS[Tailscale private network]
        N["VM1 · SOC-NGINX<br/>Nginx reverse proxy"] --> A["VM3 · SOC-APPLICATION<br/>TechStore API · Juice Shop"]
        A --> D["VM2 · SOC-DATABASE<br/>PostgreSQL + SOC agent"]
        N -- logs + heartbeat --> I
        A -- logs + heartbeat --> I
        D -- logs + metrics --> I
        subgraph C["VM4 · SOC-CORE"]
            I["FastAPI /api/ingest"] --> P["Parser → Normalizer"] --> E[Detection engine] --> S[(soc_db)]
            S --> V[Vue 3 dashboard]
        end
    end
```

| VM | Role | Key components |
|---|---|---|
| **VM1 – SOC-NGINX** | Public entry point | Nginx reverse proxy, JSON access logs |
| **VM2 – SOC-DATABASE** | Company data | PostgreSQL with least-privilege roles, JSON logging, monitoring agent |
| **VM3 – SOC-APPLICATION** | Business apps | TechStore API, OWASP Juice Shop (intentionally vulnerable, lab only) |
| **VM4 – SOC-CORE** | Security monitoring | FastAPI backend, detection engine, SOC database, Vue dashboard |

All VMs talk to each other only over a private **Tailscale** network.

---

## Features

- **Log ingestion API**: authenticated `POST /api/ingest` endpoint that accepts raw or structured logs from every VM.
- **Parsing and normalization**: recognizes Nginx, PostgreSQL, TechStore/Uvicorn and Linux logs and converts them into one schema (`timestamp`, `source_machine`, `event_type`, `severity`, `source_ip`, `description`, `status`).
- **Detection engine**: time-windowed rules grouped by source IP, with duplicate alert suppression.
- **Alert workflow**: alerts can be moved through `open → investigating → resolved`. Counts include only unresolved alerts.
- **Live host inventory**: lightweight heartbeat agents (systemd timers) report each VM's status. The dashboard marks a host online or offline automatically.
- **Real-time dashboard**: Vue 3 SPA that refreshes every 30 seconds and shows hosts, recent events, alerts, severity stats and event details.
- **Hardened database VM**: scram-sha-256 auth, `pg_hba` allow-lists, `ufw` limited to Tailscale, `PUBLIC` privileges revoked, and separate roles for the app, the monitor and a read-only intern.
- **Attack simulation**: repeatable lab-only scripts that generate brute-force and database-auth-failure events to verify detections end to end.

### Detection rules

| ID | Detects | Condition | Severity |
|---|---|---|---|
| **AUTH-001** | Possible brute-force login | ≥ 5 failed logins from one source IP in 5 min | High |
| **WEB-001** | Suspicious web request | SQL injection, directory traversal or script injection patterns | High |
| **DB-001** | Database auth failures | ≥ 3 failed DB logins from one source IP in 5 min | High |

---

## Interactive demo

The real lab runs on four VMs inside a private Tailscale network and includes an intentionally vulnerable app, so it is never exposed to the internet. The public demo at **[soc.diego-orozco.com](https://soc.diego-orozco.com)** instead runs the same dashboard with the processing pipeline ported to JavaScript, entirely in the visitor's browser:

- **Attack lab**: brute-force the TechStore login (AUTH-001), send SQL injection, XSS or path-traversal payloads to the product search (WEB-001), or guess PostgreSQL passwords (DB-001).
- Each request produces a realistic Uvicorn, Nginx or PostgreSQL log line that goes through the **parser → normalizer → detection rules**, using the same regexes, thresholds, 5-minute windows and 10-minute alert dedup as the Python backend.
- A **pipeline trace** shows how each log was parsed and classified and why a rule fired, stayed below threshold, or was suppressed.
- Alerts appear on the dashboard immediately and can be triaged (new → investigating → resolved/closed). Closing an alert re-arms its rule.
- Every visitor gets a private lab. Nothing is sent to a server, and nothing in it is actually vulnerable.

**The demo found a detection gap.** Browsers URL-encode attack payloads (`' OR 1=1` arrives in the Nginx log as `%27+OR+1%3D1`), but the normalizer matched suspicious patterns only against the raw path, so WEB-001 missed every browser-sent SQL injection, XSS and path-traversal attempt. `is_suspicious()` in `soc/processing/normalizer.py` now also checks the URL-decoded text (two rounds, for double encoding), with tests in `soc/processing/test_normalizer.py`. The demo's pipeline trace marks requests that only the decoding catches.

| Path | Purpose |
|---|---|
| `frontend/src/demo/socEngine.js` | JavaScript port of `parser.py`, `normalizer.py` and `engine.py` |
| `frontend/src/demo/labStore.js` | In-browser stand-in for the FastAPI endpoints, seed data and simulated traffic |
| `frontend/src/components/AttackLab.vue` | Attack lab and pipeline trace |

Run it locally with `cd frontend && npm install && npm run dev:demo`. It is built with `npm run build:demo` and hosted on Cloudflare Workers (`frontend/wrangler.jsonc`).

## Tech stack

**Backend:** Python, FastAPI, SQLAlchemy, Pydantic, PostgreSQL
**Frontend:** Vue 3, Vue Router, Vite
**Infrastructure:** Ubuntu, Nginx, PostgreSQL, Fluent Bit, systemd, ufw, Tailscale
**Security tooling:** OWASP Juice Shop, pgaudit, custom attack-simulation scripts

---

## Repository layout

```
soc/
  backend/        FastAPI app: ingest, events, alerts, hosts, stats endpoints
  processing/     parser.py + normalizer.py: raw logs → common event schema
  detection/      engine.py + rule definitions
  collection/     Fluent Bit config for shipping logs to SOC-CORE
  database/       SOC database schema (events, alerts, hosts)
frontend/         Vue 3 dashboard
infrastructure/
  nginx/          Nginx site config and JSON log format (VM1)
  postgres/       TechStore DB roles, schema, seed data, agent, install + attack scripts (VM2)
  agent/heartbeat/ Host heartbeat agent + systemd service/timer
docs/
  DEMO_RUNBOOK.md Step-by-step demo walkthrough
```

---

## API

| Method | Endpoint | Description |
|---|---|---|
| `POST` | `/api/ingest` | Ingest log records (requires `X-Ingest-Token`) |
| `POST` | `/api/hosts/heartbeat` | Host heartbeat (requires `X-Ingest-Token`) |
| `GET` | `/api/hosts` | Monitored hosts and online/offline status |
| `GET` | `/api/events` | Recent normalized events |
| `GET` | `/api/alerts` | Alerts |
| `GET` | `/api/alerts/{id}` | Alert details |
| `PATCH` | `/api/alerts/{id}` | Update alert status |
| `GET` | `/api/stats` | Dashboard statistics |
| `GET` | `/health` | Health check |

Interactive docs are available at `http://<SOC-CORE>:8000/docs` when the backend is running.

---

## Running it locally

### Backend

```bash
python -m venv .venv
source .venv/bin/activate          # Windows: .venv\Scripts\activate
pip install -r soc/backend/requirements.txt
cp .env.example .env               # set DATABASE_URL and INGEST_TOKEN
psql -f soc/database/schema.sql    # create the SOC tables
uvicorn soc.backend.main:app --host 0.0.0.0 --port 8000
```

### Frontend

```bash
cd frontend
npm install
npm run dev                        # http://localhost:5173
```

### Send a test event

```bash
curl -X POST http://localhost:8000/api/ingest \
  -H "Content-Type: application/json" \
  -H "X-Ingest-Token: <your token>" \
  -d '{"source_machine": "SOC-APPLICATION", "log": "Failed login for user admin from 10.0.0.5"}'
```

For the full four-VM deployment, see [`infrastructure/postgres/docs/setup.md`](infrastructure/postgres/docs/setup.md), [`infrastructure/nginx/README.md`](infrastructure/nginx/README.md) and [`docs/DEMO_RUNBOOK.md`](docs/DEMO_RUNBOOK.md).

---

## My contributions

I ([@DiegoRodc](https://github.com/DiegoRodc)) owned the **SOC-CORE backend and detection pipeline**:

- Designed the backend structure and built the **FastAPI service** (ingest, events, alerts, stats and hosts endpoints) with SQLAlchemy models on PostgreSQL.
- Wrote the **log parser and normalizer** that turn Nginx, PostgreSQL, Uvicorn/TechStore and Linux logs into a single event schema.
- Built the **detection engine** (AUTH-001, WEB-001, DB-001) with time-windowed thresholds, source-IP grouping and duplicate alert suppression.
- Added **live host inventory**: a heartbeat agent with systemd units, a heartbeat endpoint, and automatic online/offline status on the dashboard.
- **Correlated TechStore login failures with source IPs** so brute-force attempts against the app raise AUTH-001 alerts.
- Improved dashboard data refresh and the event details view.

---

## Team

- **Diego Orozco** ([@DiegoRodc](https://github.com/DiegoRodc)): SOC backend, log processing, detection engine, host monitoring
- **Jenifer** ([@jenjv](https://github.com/jenjv)): Vue dashboard, UI design, alert status workflow
- **Gabriel Ruegner**: SOC-DATABASE (PostgreSQL hardening, TechStore schema, monitoring agent, attack simulations)
- **Sam Russell** ([@sam-russell2611](https://github.com/sam-russell2611)): SOC-NGINX reverse proxy and access logging

Original team repository: [jenjv/SOC-Dashboard](https://github.com/jenjv/SOC-Dashboard)

---

## Safety note

This is a **lab environment**. Juice Shop is intentionally vulnerable and every attack simulation is meant only for these private, Tailscale-isolated VMs. Never expose them to the public internet. Never commit real passwords, ingestion tokens or keys.
