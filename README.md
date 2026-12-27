# Krikbuzz Live

A real-time, mobile-first cricket match centre with AI commentary, over predictions, live leaderboard, moderated fan chat, grounded match Q&A, Google OAuth, and offline PWA support.

- **Live Demo (Vercel)**: https://krikbuzzlive-peach.vercel.app
- **Architecture & Data Model**: See [ARCHITECTURE.md](./ARCHITECTURE.md)

## Tech Stack

- **Frontend (`client/`)**: TypeScript, React 18, Vite, Midnight Broadcast dark UI, PWA (`manifest.json` + `sw.js` with `showNotification()` wicket alerts & offline cached-scorecard banner).
- **Backend (`server/`, `api/`)**: TypeScript, Node.js (`>=22.5.0`), Express, native `ws` WebSockets attached to `http.createServer` (supported natively on **Vercel Fluid Compute** with `maxDuration: 300`), `ioredis` dual-client pub/sub (`rediss://` TLS auto-enabled), distributed sim lock (`SET lock:sim:demo NX PX 2200` + atomic Mongo/SQLite fallback), and Redis sliding-window rate limiter (`ZREMRANGEBYSCORE` + `ZCARD` + `ZADD` + `PEXPIRE`).
- **Database**: **MongoDB Atlas** (`server/mongo.ts`) with automatic SQLite fallback (`node:sqlite` in `server/sqliteStore.ts`) when `MONGODB_URI` is unset (used for offline/local dev and automated tests).
- **Auth**: JWT Bearer tokens (`bcryptjs` passwords) + server-verified **Google OAuth 2.0** (`google-auth-library`).
- **AI**: Optional Gemini, Groq, OpenRouter, or OpenAI API keys with a deterministic, SQLite/Mongo-grounded fallback when no LLM key is set.

## Setup

### 1. Prerequisites
- Node.js `>= 22.5` (tested on `v24.15.0`; required for built-in `node:sqlite` fallback and tests)
- npm `>= 10`

### 2. Configure Environment
Copy `.env.example` to `.env`:

```bash
cp .env.example .env
```

Environment variables documented in [`.env.example`](./.env.example):

| Variable | Required | Description |
| --- | --- | --- |
| `PORT` | No | Local HTTP/WS port (default `3001`) |
| `JWT_SECRET` | Yes (prod) | Signing secret for JWT Bearer tokens |
| `MONGODB_URI` | Prod / Vercel | MongoDB Atlas connection string (falls back to SQLite locally if unset) |
| `MONGODB_DB_NAME` | No | MongoDB database name (default `krikbuzz_live`) |
| `DB_PATH` | No | SQLite file path for local fallback (default `./data/krikbuzz.db`) |
| `GOOGLE_CLIENT_ID` | No | Google OAuth 2.0 Web Client ID (`.apps.googleusercontent.com`) |
| `GEMINI_API_KEY` / `GROQ_API_KEY` / `OPENROUTER_API_KEY` / `OPENAI_API_KEY` | No | Optional LLM provider key; falls back to deterministic grounded logic |
| `GEMINI_MODEL` | No | Gemini model name (default `gemini-3.5-flash-lite`) |
| `REDIS_URL` | No | Redis URL for pub/sub, distributed tick lock & rate limiter (also auto-detects `KRIKBUZZ_LIVE_REDIS_REDIS_URL`, `KRIKBUZZ_LIVE_REDIS_KV_URL`, and `KV_URL`) |
| `SIMULATOR_INTERVAL_MS` | No | Ball simulator interval in ms (default `2500`, `<= 3000`) |

### 3. Install, Build, and Run Locally (Full WebSocket Mode)

```bash
npm install
npm --prefix client install
npm run build
npm start
```

Open `http://localhost:3001`. For development with HMR, run `npm run dev`.

### 4. Deploy on Vercel (Fluid Compute Native WebSockets)
The repository includes [`vercel.json`](./vercel.json) (`maxDuration: 300`, routing both `/ws` and `/api/(.*)` to `api/index.ts`) and [`api/index.ts`](./api/index.ts) exporting a raw `http.Server` with `ws` attached for Vercel Fluid Compute native WebSockets. Set **Root Directory** to repository root (`.`), add `MONGODB_URI`, `MONGODB_DB_NAME`, `JWT_SECRET`, `GOOGLE_CLIENT_ID`, `GEMINI_API_KEY`, and optionally `REDIS_URL` (e.g. Upstash `rediss://...`) under **Vercel → Settings → Environment Variables**, and deploy. An autonomous distributed-lock ticker emits a `demo` delivery every `2.5s` whenever WebSocket clients are connected (HTTP polling activates only as a last-resort fallback after repeated WS failures).

## Test Logins

| Role | Email | Password | Notes |
| --- | --- | --- | --- |
| **Admin** | `admin@krikbuzz.live` | `admin123` | Seeded idempotently; opens the **Admin Control Room** (match/ball CRUD, pause/resume, user management, chat moderation, leaderboard reset) |
| **Fan** | Sign up in UI or via `POST /api/auth/signup` | Any (`6+` chars) | Public signup and Google Sign-In always enforce `role: "fan"` server-side |

## Required API & WebSocket Contract

| Endpoint | Auth | Purpose |
| --- | --- | --- |
| `GET /api/health` | Public | Returns `{ "status": "ok", "database": "...", "pubsub": "...", "aiProvider": "...", "redis": "..." }` |
| `POST /api/auth/signup` | Public | `{ email, password, name }` → `{ token, user }` (`role` forced to `"fan"`) |
| `POST /api/auth/login` | Public | `{ email, password }` → `{ token, user }` |
| `GET /api/auth/config` | Public | Returns `{ googleClientId, googleEnabled }` |
| `POST /api/auth/google` | Public | Verifies Google ID token server-side → `{ token, user }` |
| `GET /api/matches` | Public | Lists matches including always-live `demo` |
| `GET /api/matches/:id/balls?since=<seq>` | Public | Returns `{ balls: [...] }` for every ball after `seq`, ordered ascending |
| `WS /ws?matchId=<id>&since=<seq>` | Public | Replays missed `{ type: "ball", seq, ... }` in order before live balls (Vercel Fluid Compute & Node host) |
| `POST /api/matches/:id/predictions` | Bearer | `{ innings, over, bucket }` (`0-5`, `6-10`, `11+`); locked on over start, unique per fan/over |
| `GET /api/matches/:id/leaderboard` | Public | Live fan leaderboard ordered by points, exact hits, predictions |
| `POST /api/matches/:id/chat` | Bearer | `{ text }`; rate-limited (`5 / 10s` → `429`), AI-moderated (abuse → `422`) |
| `POST /api/matches/:id/ask` | Public | `{ question }` → `{ answer }` grounded strictly in stored match stats |
| `POST /api/matches/:id/simulate` | Admin only | Emits a delivery immediately (`401` unauth, `403` fan, `201` admin) |
| `GET /api/admin/overview` | Admin only | Returns live system counts, matches, DB/mode status |
| `POST/PATCH/DELETE /api/admin/matches` | Admin only | Create, edit/pause/resume, reset (`/reset`), or delete matches (`demo` protected) |
| `PATCH/DELETE /api/admin/matches/:id/balls/:seq` | Admin only | Edit ball commentary/runs or delete a delivery |
| `GET/PATCH/DELETE /api/admin/users` | Admin only | List users (no password hashes), rename, change role (`fan`/`admin`), or delete (self-protected) |
| `DELETE /api/admin/matches/:id/predictions` | Admin only | Reset match leaderboard (or single fan via `?userId=...`) |
| `DELETE /api/admin/chat/:id` | Admin only | Delete spam/abusive chat messages and notify connected clients |

## Feature Status

| ID | Feature | Status | Details |
| --- | --- | --- | --- |
| M1 | Auth and roles | Complete | JWT Bearer auth, bcrypt password hashing, server-enforced `fan`/`admin`, plus Google OAuth |
| M2 | Live feed & scoreboard | Complete | Monotonic `seq`, legal-ball-only overs, run rate, projected score, batter/bowler stats |
| M3 | Realtime & replay | Complete | Native `/ws` fan-out (`<10ms` local, `77ms` spread live on Vercel for 50 clients) + buffer-then-replay for `since=<seq>`; last-resort polling fallback |
| M4 | Predictions & leaderboard | Complete | `0-5`, `6-10`, `11+` buckets; locked on over start; DB unique constraint; `10`/`3`/`0` scoring; live leaderboard |
| M5 | Fan chat | Complete | Persistent realtime chat, Redis sliding-window `5 msg / 10s` limit (`429`), AI moderation (`422`) |
| M6 | Grounded AI | Complete | Non-blocking per-ball commentary + `Ask the Match` grounded in stored stats with refusal guardrails |
| M7 | Product quality | Complete | Midnight Broadcast responsive UI (desktop 68/32 + mobile bottom nav), skeletons, empty/error states, ARIA/keyboard basics |
| G1 | Redis pub/sub scaling | Complete | `server/pubsub.ts` dual `ioredis` clients (`rediss://` TLS live on Vercel), distributed lock & sliding-window rate limiter |
| G2 | AI innings summary | Complete | 3-highlight summary persisted and broadcast when an innings completes |
| Bonus | Wicket notifications | Complete | `ServiceWorkerRegistration.showNotification()` trigger on wickets (with `Notification()` fallback) |
| Bonus | Offline PWA | Complete | `manifest.json` + `sw.js` caching static shell and `res.ok` match responses |
| Bonus | Voice "Ask the Match" | Complete | Web Speech API (`SpeechRecognition`) voice input inside the Ask AI panel |

## Running Tests

```bash
# Compiles TypeScript and runs 10 contract & unit tests
npm test

# Spawns 50 concurrent WebSocket clients and verifies < 1s ball delivery
npm run test:load

# Full end-to-end check against a live deployed URL (HTTP contract + 50 WS + 8s reconnect replay)
npm run test:live -- https://krikbuzzlive-peach.vercel.app
```

Latest verified results:
- `npm run build` — **0 TypeScript errors** (`server/`, `api/index.ts`, `client/`)
- `npm test` — **10/10 passing** (health with `aiProvider`/`redis`, auth & role enforcement, admin-only simulate, legal-ball overs & WS `since=<seq>` replay, prediction locking/dedup/scoring, chat moderation `422` & rate limit `429`, grounded Q&A & refusal, Google OAuth verification, distributed tick lock, and Admin Control Room CRUD & `401`/`403` guards)
- `npm run test:load` — **50/50 clients**, `avg=9.02ms`, `max=10ms` (budget `< 1000ms`)
- `npm run test:live -- https://krikbuzzlive-peach.vercel.app` — **PASS**: all HTTP contract checks, **50/50 WS fan-out** (`fanOutSpread=77ms`, budget `< 1000ms`), and **10/10 8s reconnect replay** (`>= 4` autonomous balls, `0` gaps, `0` dupes)
- Live health check (`https://krikbuzzlive-peach.vercel.app/api/health`) — `{"status":"ok","database":"mongodb","pubsub":"redis","aiProvider":"gemini","redis":"connected"}`

## Scaling Across 2 Instances with Redis Pub/Sub (G1)

```bash
PORT=3001 REDIS_URL=redis://localhost:6379 MONGODB_URI=... node dist-server/server/index.js
PORT=3002 REDIS_URL=redis://localhost:6379 MONGODB_URI=... node dist-server/server/index.js
```

## AI Usage Log

- **Runtime AI features in the app**:
  - Per-ball commentary (`server/ai.ts` → `generateBallCommentary`): fed only the single delivery JSON; runs asynchronously after WS broadcast on both local Node and Vercel Fluid Compute so live balls are never blocked. Emits `{ type: "commentary", seq, text }`.
  - Match Q&A (`answerMatchQuestion`): receives only pre-aggregated stats from `getMatchStats` in DB (`temperature: 0`), with strict system instructions and a deterministic refusal fallback when data cannot answer the question.
  - Chat moderation (`moderateChatMessage`): combines local abuse pattern screening with optional LLM classification (`temperature: 0`); blocks abusive messages with HTTP `422`.
  - Innings summary (`generateInningsSummary`): produces headline + exactly 3 highlights grounded in innings totals.
  - **Deterministic fallback**: When no LLM API key is set (or an upstream API fails/times out at `7s`), all four features fall back to deterministic, DB-grounded templates and rules so zero stats are invented.
- **AI-assisted development**:
  - Used an AI coding assistant during implementation for scaffolding, TypeScript migration, UI styling, Admin Control Room, contract tests, live verification script, and debugging (Windows SRV DNS workaround for MongoDB Atlas, Google OAuth popup COOP headers, Vercel Fluid Compute native WebSockets, Upstash `rediss://` pub/sub/locks/rate-limiter). All endpoints, tests, builds, and live deployments were verified with automated checks and live probes.
