# Krikbuzz Live 2.0 — evaluation walkthrough

## Before recording

- Configure real LLM credentials (provider capacity at least 24 calls/min plus Q&A, moderation and summaries) and a valid VAPID contact. Set REQUIRE_AI_MODERATION=true. Run npm run test:llm. Do not expose the key.
- Run Docker Compose. Open http://localhost:3000, and separate tabs/direct nodes at ports 3001 and 3002. Check /api/system/status on both: realtime.connected should be true. Run npm run test:redis.
- Use a supported browser (Chrome/Edge on desktop; HTTPS for remote). Run the optional browser smoke test; manually test actual microphone and push notifications.
- Deploy to an always-on host with TLS for a public evaluator link. Run test:public against that domain. Local/protocol tests are not proof of WAN latency.

## Suggested 8-minute demo

1. Open both instance URLs side by side; identify the same match sequence and score. The automatic simulator creates deliveries every ~2.5s. Open devtools Network → WS: increasing seq, legal balls only, score state.
2. Signup a fan on A, authenticate on B, submit the same over prediction twice (second request returns 409). Choose a bucket, wait for settlement and show leaderboard updated across both tabs. Try a fan /simulate call (403), then admin /simulate (200).
3. Send chat across A/B, block abusive message (422), show 5 attempts in 10 seconds and next request 429. With strict AI moderation, non-abusive messages are rejected with 503 if the provider is unavailable, not erroneously accepted.
4. Ask for top scorer/run rate and a question that cannot be answered. Show asOfSeq and the source label in commentary. Explain that fallback is immediate and validated model-generated sentences arrive later. Complete an innings by using the admin Wicket button until 10 wickets (no wicket on the immediate legal free hit after a no-ball). Show the 3-highlight section, refresh and confirm it persists. With a live model, its source becomes AI verified.
5. Disconnect a WebSocket client at a known seq, wait for 3–5 deliveries, reconnect against the *other* instance with /ws?matchId=demo&since=<lastSeq>. Show sequential replay followed by live events and ready.
6. Enable wicket alerts in one browser, close its app tab, then trigger a wicket from an admin window. Show the OS notification and click it to reopen the match. check system status sent count. Install PWA and perform offline refresh on scorecard; reconnect to see latest sequence. Press the microphone, speak a question and show answer.
7. Run npm test, npm run test:redis, and (on deployment) npm run test:public -- https://your-domain. Explain high-water replay and 100,000-fan limits. Show commit history using source-history.bundle.

## Architecture (two instances)

```mermaid
flowchart TD
  UI[Browser / PWA] <-->|HTTP + WebSocket| GW[Nginx gateway / TLS]
  GW <--> A[Node instance A]
  GW <--> B[Node instance B]
  A <--> DB[(Shared local SQLite WAL)]
  B <--> DB
  A <-->|Publish / Subscribe| R[(Redis Pub/Sub)]
  B <-->|Publish / Subscribe| R
  DB --> O[Transactional outbox + durable jobs]
  O --> A
  O --> B
  O --> W[Claimed AI and push jobs]
  W --> L[OpenAI-compatible model]
  W --> P[Browser push services]
  P --> SW[Service Worker notification]
```

### How reconnecting clients get every ball

The shared transaction allocates the monotonic sequence, inserts immutable delivery data, updates prediction settlements and appends events to the outbox before commit. Redis publishes a wake-up notification after commit. Each node drains durable outbox events by ID in order; it polls every 100 ms as a fallback if a notification is dropped or Redis is temporarily unavailable.

At WebSocket upgrade the server reads a high-water ball sequence S, registers the client and queries paginated history (since,S]. During replay the per-client live event queue buffers new deliveries, and its watermark suppresses duplicates from already-replayed outbox events. It sends all replay pages, drains the queue, marks live and sends ready. The client ignores duplicate sequences, closes/reconnects on a gap, and stores its last processed sequence and scorecard for offline reload. Since all nodes share persistent state, reconnect can go to either node.

### Why the model cannot invent statistics

Every delivery is immediately broadcast with deterministic factual commentary. A durable background job sends ball facts only and asks the model to author a sentence from an outcome-specific grammar with fact placeholders. The program rejects any unrecognized syntax or new claims, then substitutes exact batter/bowler/runs. Invalid output keeps fallback and is retried with bounded attempts. Q&A permits a bounded set of read-only intent queries over the captured innings state and prior innings, renders figures from database-backed snapshots, and refuses unsupported scopes. The AI never writes runs, wickets, stats, sequences or leaderboard points. Summary generation is three controlled-language lines from final score, top batter and final run rate; output is validated and persisted.

### What breaks first at 100,000 fans?

Average 40,000 socket sends per second at one ball/2.5s, with larger bursts at simultaneous events/reconnect. Single-worker memory, file descriptors, send buffers, payload bandwidth, event-loop stalls, SQLite write serialization, replay volume and model quotas dominate. The local implementation shares SQLite WAL only on one host. For multi-host operation migrate to PostgreSQL, one elected ingestion producer, transactionally allocated sequences and shared outbox, horizontally scale stateless Gateway and WS hubs, use Redis Pub/Sub for low latency plus a durable stream for catch-up, compact payloads/checkpoints, CDN/static assets, distributed quotas and independent background AI/push workers. Measure p95/p99 fan-out latency, reconnect bursts, event-loop lag, disconnected clients, Redis lag, DB and model queue depth. Do not claim capacity beyond actual measured load.

## File map

- src/server.js: REST, shared transaction and simulator clock
- src/cricket.js: deterministic reducer, prediction scoring
- src/ws.js: replay/high-water, heartbeat and bounded queue
- src/redis.js: separate RESP2 producer/consumer connections
- src/events.js: durable outbox + publication/fallback
- src/jobs.js: atomic worker claim/lease/retry, AI/push jobs
- src/ai.js: controlled-language generation and intent grounding
- src/push.js: Web Push encryption and VAPID signature
- public/app.js + snapshot.js + sw.js: client state, offline shell, notifications and voice
- compose.yaml + deploy/nginx.conf + deploy/Caddyfile: repeatable two-node infrastructure
