# Krikbuzz Live — Architecture

## 1. System Overview

```mermaid
flowchart LR
  Client["React + Vite PWA (TypeScript)"]
  API["Express REST API (server/app.ts)"]
  WSHub["WebSocket Hub (/ws?matchId&since)"]
  Vercel["Vercel Serverless Handler (api/index.ts)"]
  Sim["Ball Simulator (2.5s loop / lazy auto-tick)"]
  PubSub["Pub/Sub Bus (Memory or Redis via ioredis)"]
  Store["Storage Adapter (Store Interface)"]
  Mongo["MongoDB Atlas (Production)"]
  SQLite["SQLite WAL (Local Fallback & Tests)"]
  AI["Grounded AI Layer (server/ai.ts)"]

  Client -->|"REST /api/*"| API
  Client -->|"WS /ws (Node host)"| WSHub
  Client -->|"Fallback 2.5s poll (Vercel)"| Vercel
  Vercel --> API
  Sim -->|"recordDelivery()"| Store
  Sim -->|"publish ball"| PubSub
  API --> Store
  API -->|"async / inline"| AI
  PubSub --> WSHub
  Store --> Mongo
  Store --> SQLite
```

## 2. Reconnect Replay Flow (`since=<seq>`)

To guarantee a reconnecting fan never misses a delivery or receives balls out of order or duplicated:

```mermaid
sequenceDiagram
  participant C as Client (lastSeq = 10)
  participant WS as WebSocket Hub
  participant DB as MongoDB / SQLite
  participant PS as Pub/Sub Bus

  C->>WS: Connect /ws?matchId=demo&since=10
  Note over WS: Add client to room with replaying=true, buffer=[]
  PS-->>WS: Live ball seq=13 arrives during replay
  WS->>WS: Append seq=13 to client.buffer
  WS->>DB: getBallsSince("demo", 10) ORDER BY seq ASC
  DB-->>WS: Returns balls seq=11, 12
  WS-->>C: Send seq=11, then seq=12 (lastReplayedSeq = 12)
  WS->>WS: Flush buffer skipping any seq <= 12
  WS-->>C: Send seq=13
  Note over WS: Set replaying=false; subsequent events stream directly
```

## 3. Data Model

Both `server/mongo.ts` (MongoDB Atlas) and `server/sqliteStore.ts` (`node:sqlite` WAL) implement the unified `Store` interface defined in [`server/types.ts`](./server/types.ts).

| Collection / Table | Key Fields | Indexes / Constraints | Purpose |
| --- | --- | --- | --- |
| `users` | `id`, `email`, `passwordHash`, `name`, `role` (`fan` \| `admin`), `avatar`, `googleId`, `provider`, `createdAt` | Unique `email`, Unique `id` | Auth accounts (local bcrypt + Google OAuth) |
| `matches` | `id`, `title`, `teamA`, `teamB`, `oversLimit`, `status`, `currentInnings`, `battingTeam`, `bowlingTeam`, `target`, `cycle`, `updatedAt` | Unique `id` | Match metadata & loop state (`demo` loops forever) |
| `balls` | `matchId`, `cycle`, `seq`, `innings`, `over`, `ballInOver`, `legalBall`, `batsman`, `nonStriker`, `bowler`, `runs`, `batRuns`, `extraRuns`, `extraType`, `isWicket`, `wicketType`, `dismissedPlayer`, `totalRuns`, `totalWickets`, `totalLegalBalls`, `commentary`, `createdAt` | Unique `(matchId, seq)`; Index `(matchId, cycle, innings, seq DESC)`; Index `(matchId, cycle, innings, over)` | Immutable delivery log with monotonically increasing `seq` |
| `predictions` | `id`, `userId`, `matchId`, `cycle`, `innings`, `over`, `bucket` (`0-5` \| `6-10` \| `11+`), `points`, `scored`, `createdAt` | Unique `(userId, matchId, cycle, innings, over)`; Index `(matchId, cycle, innings, over, scored)` | Enforces one prediction per fan per over; scored at over completion |
| `chat_messages` | `id`, `matchId`, `userId`, `userName`, `userRole`, `text`, `createdAt` | Index `(matchId, id DESC)` | Persisted moderated fan chat |
| `innings_summaries` | `matchId`, `cycle`, `innings`, `summary` (`headline`, `highlights[3]`), `createdAt` | Unique `(matchId, cycle, innings)` | AI innings summaries (G2) |
| `counters` (Mongo) | `_id`, `seq` | Atomic `$inc` via `findOneAndUpdate` | Race-free sequences for `balls`, `predictions`, `chat_messages` |

### Key Invariants
- **Strict sequence ordering**: `seq` never resets when `demo` loops to a new `cycle`; only `cycle` increments. Reconnecting clients using `since=<lastSeq>` remain consistent forever.
- **Legal balls only for overs**: `wide` and `noball` record `legalBall = false`, adding runs without incrementing `totalLegalBalls` or advancing `over`/`ballInOver`.
- **Server-enforced auth & roles**: Public signup (`POST /api/auth/signup`) and Google sign-in (`POST /api/auth/google`) always assign `role: "fan"`, ignoring any client-supplied role. Google-only accounts receive an unusable sentinel hash (`!google:<uuid>`) so password login cannot succeed.
- **Prediction locking & dedup**: Rejected with HTTP `409` if the over already has any recorded ball (or innings completed) or if the unique constraint detects a duplicate submission.

## 4. AI Guardrails (Preventing Fabricated Stats)

1. **Non-blocking per-ball commentary**: Live ball JSON is published to WebSocket clients *before* commentary generation runs (`setImmediate` on Node hosts). Only the single delivery's verified JSON is passed to the LLM prompt.
2. **Data-first Q&A (`POST /api/matches/:id/ask`)**: Exact aggregates (top scorers, wicket-takers, strike rates, economies, fours, sixes, extras, over runs) are computed directly from persisted `balls` via `getMatchStats()`. The LLM is instructed to answer **only** from `MATCH_DATA` and reply `"I cannot answer that from the available match data."` when asked about unsupported topics (weather, ticket prices, player ages, future results).
3. **Deterministic grounded fallback**: When no LLM key is set (or an upstream call fails/times out after 5s), commentary, Q&A, moderation, and innings summaries fall back to deterministic logic backed by the same DB aggregates and explicit refusal messages.
4. **Chat moderation + rate limit**: Sliding-window per-user rate limit (`5` messages per `10s` → HTTP `429`) runs before moderation; abusive content is blocked with HTTP `422` and does not consume a valid message slot.

## 5. Key Trade-offs & Scaling to 100,000 Fans

| Decision | Trade-off |
| --- | --- |
| **Dual MongoDB / SQLite `Store`** | MongoDB Atlas powers cloud persistence and Vercel serverless; SQLite (`node:sqlite`) enables zero-dependency local runs and fast isolated unit/load tests (`:memory:`). |
| **Vercel Serverless Adapter (`api/index.ts`)** | Allows single-platform Vercel deployment with zero separate backend host. Trade-off: Vercel does not support persistent inbound WebSockets or infinite background timers, so serverless mode uses lazy MongoDB auto-tick simulation + `2.5s` `since=<seq>` polling, while persistent Node hosts run native WebSockets (`/ws`) with `<10ms` fan-out. |
| **In-process chat rate limiter** | Zero extra infrastructure for single-node deployments. Across multiple instances, the limiter should move to Redis (`INCR` + `EXPIRE` or Lua sliding window). |
| **Initial ball fetch (`lastSeq - 60`)** | Keeps initial client payload small even after tens of thousands of simulated balls, while preserving `GET /api/matches/:id/balls?since=<seq>` to return every ball after `seq`. |

### What Breaks First at 100,000 Concurrent Fans?
1. **Single-process WebSocket fan-out & event loop**: Serializing and sending JSON to 100k sockets on one Node.js process hits CPU, memory, and OS file-descriptor limits.
2. **Database read/write contention**: Uncached per-ball `getMatchState` / `getMatchStats` queries on every ball fan-out would saturate the primary DB.
3. **In-memory rate limiting & pub/sub**: Single-instance state cannot enforce global chat limits or broadcast across horizontally scaled nodes.

**Path to 100,000 fans**:
- Place stateless **WebSocket edge gateways** behind a load balancer, connected via **Redis Pub/Sub** (already abstracted in `server/pubsub.ts`) or **Kafka** partitioned by `matchId`.
- Pre-serialize each ball JSON payload once and fan out cached frames; cache live scoreboard snapshots and `last 60 balls` in **Redis**.
- Move chat rate limiting to Redis and put read-heavy stats/leaderboards on cached materialized views / read replicas.
