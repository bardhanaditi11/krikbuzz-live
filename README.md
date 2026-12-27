# Krikbuzz Live 2.0

A complete original, mobile-first T20 match centre with real WebSockets, a continuously running demo, persistence, guarded LLM features, Redis cross-instance fan-out, Web Push wicket alerts, offline PWA and voice questions.

**Simulated cricket, not an official cricket feed.** The archive contains runnable source, not a mockup. All requested features have code paths. Actual external-service and browser verification still needs a configured model, Redis service, and browser/HTTPS environment.
## Live Demo

- Application: https://krikbuzzbyaditi.duckdns.org/
- API Health: https://krikbuzzbyaditi.duckdns.org/api/health
- System Status: https://krikbuzzbyaditi.duckdns.org/api/system/status

Deployed on AWS Lightsail using Docker Compose, two Node.js
API instances, Redis Pub/Sub, persistent SQLite storage,
Nginx load balancing and Caddy HTTPS.

## Quick start on Windows (Node 24+)

Extract into a new folder. Open `krikbuzz-live` in VS Code. If upgrading from v1, preserve your existing `.env` and `data/krikbuzz.sqlite`; new tables are created on startup without deleting previous data. Back up the database first. Do not overwrite your old data with an empty directory.

```powershell
node --version
Copy-Item .env.example .env
```

Edit `.env` (replace the example admin password and VAPID contact). Use your actual provider credentials if you have them; do not share your API key or commit the .env file.

```dotenv
PORT=3000
DB_PATH=./data/krikbuzz.sqlite
BALL_INTERVAL_MS=2500
ADMIN_EMAIL=admin@example.com
ADMIN_PASSWORD=replace-with-a-unique-strong-password
LLM_BASE_URL=https://api.groq.com/openai/v1
LLM_API_KEY=your_groq_api_key
LLM_MODEL=openai/gpt-oss-20b
REQUIRE_AI_MODERATION=true
REQUIRE_AI_MODERATION=true
LLM_MAX_ATTEMPTS=2
VAPID_SUBJECT=mailto:your-real-contact@example.com
REDIS_URL=
```

```powershell
npm start
```

Open http://localhost:3000. The fresh demo begins at 0/0 and automatically delivers balls. No npm dependency installation is required for the app. Use sign-up to create a fan, or login with the configured admin credentials to expose the admin delivery buttons.

For initial offline development without an LLM: leave LLM fields blank and set REQUIRE_AI_MODERATION=false. The score feed uses factual fallback; this is **not live AI inference**. In final evaluation, use a capable provider and REQUIRE_AI_MODERATION=true. Moderation fails closed when strict mode is enabled (HTTP 503 for provider failure; HTTP 422 for detected abuse).
## System Architecture

```mermaid
flowchart TB
    USER["Cricket Fans<br/>Mobile / Desktop / PWA"]

    subgraph AWS["AWS Lightsail Instance"]
        CADDY["Caddy<br/>HTTPS / TLS"]

        subgraph DOCKER["Docker Compose"]
            NGINX["Nginx Load Balancer"]

            A["Node.js API — Instance A<br/>REST API + WebSocket Hub"]
            B["Node.js API — Instance B<br/>REST API + WebSocket Hub"]

            REDIS[("Redis 7<br/>Pub/Sub")]
            DB[("Shared SQLite WAL<br/>Persistent Storage")]

            NGINX --> A
            NGINX --> B

            A <-->|Event notifications| REDIS
            B <-->|Event notifications| REDIS

            A <-->|Read / Write| DB
            B <-->|Read / Write| DB
        end

        CADDY --> NGINX
    end

    USER <-->|HTTPS / WSS| CADDY

    A <-->|LLM API| AI
    B <-->|LLM API| AI

    AI["Groq GPT-OSS 20B<br/>Commentary / Q&A<br/>Moderation / Summaries"]

    A -->|Wicket alerts| PUSH
    B -->|Wicket alerts| PUSH

    PUSH["Web Push Service"]
    PUSH -->|Push notifications| USER
```
Architecture highlights
- Horizontal API scaling: Two independent Node.js instances behind Nginx.
- Real-time communication: WebSockets with Redis Pub/Sub and durable event recovery.
- Persistent storage: Shared SQLite WAL database for users, balls, predictions, chat and background jobs.
- Non-blocking AI: Commentary and innings summaries run asynchronously with factual validation.
- Resilience: Sequence-based reconnect recovery, shared transactional simulator clock and factual fallback.
- Deployment: AWS Lightsail, Docker Compose, DuckDNS and Caddy HTTPS.
Design limitation: The current architecture supports multiple API instances on a single host. Future multi-host scaling would require migrating the shared SQLite database to PostgreSQL.

### Provider capacity

A real-time ball every 2.5s creates approximately 24 commentary jobs/minute or 34,560/day, plus Q&A, moderation, summaries and retries. A low-quota free API plan cannot sustain every live ball. Use a model/provider with sufficient capacity, or run a compatible local LLM service on your own hardware and configure its URL/model. A valid model output is required to mark enrichment as AI-generated. Retried jobs use bounded exponential delays; a failed job is visibly tracked, and factual fallback still protects the live feed. Fresh demo deliveries all get durable commentary jobs; with credentials later configured, queued jobs can be enriched.

Run a small real-provider smoke test (uses your provider quota):

```powershell
npm run test:llm
```

## Full two-instance Redis deployment (recommended for evaluation)

Install Docker Desktop on Windows or Docker Engine + Compose on Linux. Stop the single-instance `npm start` server first if it uses port 3000. With the .env configured:

```powershell
docker compose up -d --build
docker compose ps
docker compose logs -f api-a api-b
```

- Main URL: http://localhost:3000 (Nginx load balances both WebSocket/HTTP nodes).
- Direct instance A: http://localhost:3001
- Direct instance B: http://localhost:3002
- Local Redis port for tests: 127.0.0.1:6379
- Diagnostics: http://localhost:3000/api/system/status

The two Node processes share a named local SQLite WAL volume and a real Redis 7 server. Both are eligible to advance the shared simulator clock, but the transactional timestamp and sequence allocation let only one commit each due ball. If either stops, the other continues. Redis Pub/Sub promptly wakes each hub; the durable outbox recovers missed messages even during Redis outages. The second node opens its own database connection and reads authoritative state, not a stale in-memory copy.

**Scope:** same Linux/Docker host and local filesystem. Do not mount SQLite WAL over a distributed network filesystem or deploy these replicas on different hosts with independent SQLite files. For multi-host production, migrate storage and the shared scheduler/outbox to PostgreSQL, keep Redis or a durable broker for event distribution, and isolate workers.

With real Redis running, execute:

```powershell
npm run test:redis
```

The test starts two **independent Node processes** with a temporary shared database, uses real Redis Pub/Sub and exercises fifty WebSocket clients, cross-node auth and prediction locking, chat and reconnect. The default test suite instead includes a TCP RESP protocol harness so it does not require Docker.

If your prior development database is outside Docker, copy/migrate it explicitly; Docker starts a separate named volume. Never run standalone and Compose against two unrelated data directories and expect shared match state.

## Features and verification

| Requirement | Implementation | Evidence |
|---|---|---|
| M1 auth/RBAC | scrypt hashes, opaque SHA-256-hashed expiring tokens, signout revocation, server fan/admin roles | API tests |
| M2 feed | transactional globally sequenced deliveries, legal extras, wickets, strike, overs, run rate | unit/API tests |
| M3 WS | replay high-water + pagination + queued live events; Redis wakeups + outbox polling | 50-client single/multi-process tests |
| M4 predictions | locked at start, unique composite key, exact/adjacent points, atomic settlement; cross-node requests | unit/API/multi-node tests |
| M5 chat | persisted messages, distributed per-user rate check and model classification, fallback/strict mode | API + mock model tests |
| M6 AI | per-ball durable non-blocking generated commentary; grounded intent Q&A; validated outputs | mocked provider integration |
| M7 UX | responsive mobile UI, keyboard navigation, loading/error states, labels, offline status | static checks; optional Chromium smoke |
| G1 | real Redis protocol client + Docker Compose providing two Node instances and Redis | TCP protocol harness; run real Redis test locally |
| G2 | persisted model-generated 3 highlights from completed innings; async enrichment | mocked provider integration |
| Bonus: push | VAPID ES256, RFC 8291 encryption, subscription + worker, actual Push API | cryptographic and sender tests; real endpoint manual |
| Bonus: PWA | install manifest, app shell service worker, offline saved scorecard/cursor | snapshot and service-worker tests; actual offline browser smoke |
| Bonus: voice | Web Speech recognition → question submission, typed fallback | JS implementation and optional browser smoke using synthetic speech |

## How to test

```powershell
npm test
npm run test:load
npm run test:push
npm run test:redis
npm run test:llm
```

Only `test:redis` requires a running Redis service; only `test:llm` requires real credentials. The default suite skips the real Redis test if REDIS_TEST_URL is absent. All recorded local test results are in docs/TEST_RESULTS.txt.

Optional real Chromium/mobile QA (needs package/network on your own machine):
```powershell
npm install --no-save playwright
npx playwright install chromium
npm run test:browser
```
This test starts a fresh API, checks responsive mobile width, score updates in two browsers, signup, predictions, live chat, voice UI with a synthetic speech result, offline scorecard reload and realtime catch-up. Actual microphone recognition and push delivery need separate manual tests.

### Manual wicket push and PWA demo

1. Open localhost:3000 in a supported Chrome/Edge browser (for non-localhost, use HTTPS). On mobile, some platforms require installing the PWA first.
2. Press **Enable wicket alerts**, approve the browser's notification permission, confirm enabled status. Do not manually copy any subscription secret.
3. Close that tab. In another browser/profile, use admin login and click **Wicket** (if the preceding delivery was a no-ball, the next legal simulated delivery is a free hit; try again). Alternatively invoke authenticated POST /simulate with outcome W.
4. The server creates a durable push job; VAPID signs, encrypts and sends the message to that browser's push service. The service worker displays it even with no app tab open. Clicking the notification opens/focuses the match.
5. Verify /api/system/status shows an increase in sent push deliveries. Actual receipt can depend on OS permissions, browser background policy, network and valid contact. The default tests verify encryption, authorization, job creation and service-worker behavior, not a live browser push service.
6. Open Scorecard online then go offline and refresh. The installed worker serves the shell; the latest scorecard is restored from localStorage, labelled as saved/offline. Reconnect to replay every missed ball from the saved sequence.
7. In a compatible browser grant microphone permission and press the microphone within Ask the match. Speak a supported question; the transcript is submitted to the grounded endpoint. Use text if speech recognition is not supported.

## Required REST and WebSocket contracts

| Method | Endpoint | Contract |
|---|---|---|
| GET | /api/health | exactly {"status":"ok"} |
| POST | /api/auth/signup | {email,password,name} → token, user; fan only |
| POST | /api/auth/login | {email,password} → token, user |
| GET | /api/auth/me | Bearer → user |
| POST | /api/auth/logout | Bearer session revocation |
| GET | /api/matches | {matches:[...]} |
| GET | /api/matches/demo/balls?since=0 | {balls:[...],lastSeq} |
| GET | /api/matches/demo | match snapshot + next prediction window + latest summary |
| POST | /api/matches/demo/predictions | Bearer {innings,over,bucket} |
| GET | /api/matches/demo/predictions | Bearer current user's predictions |
| GET | /api/matches/demo/leaderboard | {leaderboard:[...]} |
| GET | /api/matches/demo/chat | latest 100 |
| POST | /api/matches/demo/chat | Bearer {text}, blocked abuse 422, rate limit 429 |
| POST | /api/matches/demo/ask | {question} → {answer,asOfSeq} |
| POST | /api/matches/demo/simulate | admin only; optional {outcome:"W"} |
| GET | /api/matches/demo/summaries | persisted three-highlight innings summaries |
| GET | /api/push/key | public VAPID key |
| POST | /api/push/subscribe | browser PushSubscription JSON |
| POST | /api/push/unsubscribe | {endpoint,auth} |
| GET | /api/system/status | Redis status, job counters, aggregate push counts |
| WS | /ws?matchId=demo&since=0 | seq-monotonic ball JSON plus commentary, summary, leaderboard, chat and ready events |

Every ball has `type:"ball"` and an increasing integer `seq`, regardless of innings or match loop. The accepted prediction window is `predictionTarget: {innings,over}`; innings IDs increase globally and overs are one-based. Before an over starts, the matching pick is accepted; the first delivery (including extras) locks it. Each completed/early-final over is scored including extras. Right bucket earns 10, adjacent 3, other 0. Unplayed predictions void.

## Public HTTPS/WSS deployment

Use an always-on Linux VM that supports Docker and a local persistent volume. Assign a domain to the VM. Copy the project and configure .env server-side, then run Docker Compose. The gateway listens on the VM loopback port 3000. Install Caddy on the host, set PUBLIC_DOMAIN to the domain and use deploy/Caddyfile to reverse-proxy HTTPS to port 3000; Caddy handles WebSocket upgrades and can manage TLS when DNS/firewall are configured. Open ports 80/443 as appropriate. Keep ports 3000/3001/3002/6379 on loopback; do not expose the admin or database credentials. Set a real VAPID contact, sufficient LLM capacity and strict moderation.

Example host Caddy configuration:
```text
your-domain.example {
    reverse_proxy 127.0.0.1:3000
}
```

Run the real Redis test and live LLM test on the VM, validate API health publicly, observe WSS replay and push from a real browser. To test the actual public evaluator endpoint at 50 concurrent sockets, use `npm run test:public -- https://your-domain.example` (read-only load).The application is publicly deployed on AWS Lightsail
and accessible via HTTPS and secure WebSockets (WSS).
## Important limits

- SQLite on a single shared host is adequate for the requested two nodes, not a 100,000-fan distributed production database.
- Browser push and voice depend on platform support and user permission. Web Push cannot be guaranteed if the OS/browser suppresses notifications.
- The model authors sentences using a strict fact-placeholder grammar. Numbers and player names are inserted only from stored facts after validation. Unverified output is never shown as AI. If quota/timeouts prevent valid output, the fallbacks and job counters remain visible.
- The default tests run without an external model, Redis binary, browser or Docker; real external features must be verified in the target environment.
- The scorecard displays the current innings, while full historical ball records and innings summaries are stored. This is a simplified T20 simulator, not live sports data.
- Start fresh for a clean evaluator demo or back up and migrate an existing local database. Never publish .env or SQLite data.
