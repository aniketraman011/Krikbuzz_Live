# Krikbuzz Live

A real-time, mobile-first cricket match centre with AI commentary, over predictions, live leaderboard, moderated fan chat, and grounded match Q&A.

## Architecture

- **Client (`client/`)**: TypeScript React + Vite mobile-first PWA (`manifest.json`, `sw.js` offline scorecard cache, Wicket Push Notifications, Voice "Ask the Match"). Uses native WebSockets (`/ws`) in realtime mode and automatically falls back to `since=<seq>` polling (`2.5s`) on Vercel serverless.
- **API & WebSocket Hub (`server/*.ts`, `api/index.ts`)**: Express REST API written in TypeScript + native `ws` WebSocket server at `/ws?matchId=<id>&since=<seq>` for local/Node runs, plus a Vercel Serverless Function entrypoint (`api/index.ts`) with lazy auto-tick simulation backed by MongoDB Atlas.
- **Always-Live Simulator (`server/index.js`, `server/cricket.js`)**: Emits a delivery for match `demo` every 2.5 seconds (`<= 3s`), looping forever across innings and cycles while keeping `seq` monotonically increasing.
- **Persistent Storage (`server/mongo.js`, `server/sqliteStore.js`, `server/db.js`)**: **MongoDB / MongoDB Atlas** when `MONGODB_URI` is set in `.env` (with automatic Windows SRV DNS workaround and atomic sequence counters), falling back to built-in `node:sqlite` (WAL mode) for local/offline runs and tests. Stores `users`, `matches`, `balls`, `predictions`, `chat_messages`, and `innings_summaries`.
- **Pub/Sub Bus (`server/pubsub.js`)**: In-memory `EventEmitter` by default, or **Redis Pub/Sub** (`REDIS_URL`) to scale the WebSocket hub across multiple server instances.
- **Grounded AI (`server/ai.js`)**: Supports Gemini, Groq, OpenRouter, or OpenAI via env keys, with a deterministic grounded fallback when no API key is configured.

## Quick Start

```bash
npm install
npm --prefix client install
npm run build
npm start
```

Open `http://localhost:3001` (or run `npm run dev` for Vite HMR on `:5173` + API on `:3001`).

### Seeded Admin Account
- **Email**: `admin@krikbuzz.live`
- **Password**: `admin123`

## Running Tests

```bash
# Contract & unit tests
npm test

# 50-client WebSocket fan-out benchmark (< 1s)
npm run test:load
```

## Scaling Across 2 Instances with Redis Pub/Sub (G1)

Start two server instances pointing to the same SQLite DB and Redis:

```bash
PORT=3001 REDIS_URL=redis://localhost:6379 node server/index.js
PORT=3002 REDIS_URL=redis://localhost:6379 node server/index.js
```

## Walkthrough Notes

1. **How a reconnecting fan gets missed balls**: The client tracks `lastSeq` and reconnects to `/ws?matchId=demo&since=<lastSeq>`. The server buffers any live pub/sub events during DB replay, queries `balls WHERE match_id = ? AND seq > ? ORDER BY seq ASC`, sends all missed balls in order, and then flushes buffered live events with `seq > lastReplayedSeq`.
2. **How we stop the AI from inventing stats**: `POST /api/matches/:id/ask` computes exact verified aggregates (`getMatchStats`) directly from SQLite and passes only those numbers to the LLM with strict refusal instructions (and a deterministic SQLite-backed fallback).
3. **What breaks first at 100,000 fans**: Single-node SQLite write locks / single-process WebSocket file descriptors and event-loop JSON serialization. At 100k concurrent fans, we would shard/fan-out WebSocket connections across stateless edge WS nodes via Redis/Kafka pub/sub and move persistent writes to Postgres + read-replicas/Redis cache.
