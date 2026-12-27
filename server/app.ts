import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import express from 'express';
import cors from 'cors';
import { WebSocketServer, WebSocket } from 'ws';

import {
  signup,
  login,
  loginWithGoogle,
  authenticateToken,
  requireAdmin,
  type AuthRequest,
  type VerifyGoogleTokenFn,
} from './auth';
import { createPubSub } from './pubsub';
import {
  VALID_BUCKETS,
  formatBallRow,
  getMatchState,
  recordDelivery,
  getMatchStats,
  type DeliveryInput,
} from './cricket';
import {
  generateBallCommentary,
  deterministicCommentary,
  answerMatchQuestion,
  moderateChatMessage,
  generateInningsSummary,
} from './ai';
import type { Bucket, PubSub, Store } from './types';

export interface ServerAppOptions {
  store: Store;
  pubsub?: PubSub;
  redisUrl?: string;
  disableAsyncAI?: boolean;
  serverlessAutoTick?: boolean;
  simulatorIntervalMs?: number;
  googleClientId?: string;
  verifyGoogleToken?: VerifyGoogleTokenFn;
  skipStatic?: boolean;
}

interface WsClient {
  ws: WebSocket;
  matchId: string;
  replaying: boolean;
  buffer: Array<Record<string, unknown>>;
  closed: boolean;
}

export function createServerApp(options: ServerAppOptions) {
  const store = options.store;
  const pubsub = options.pubsub || createPubSub(options.redisUrl);
  const serverlessAutoTick = Boolean(options.serverlessAutoTick);
  const autoTickIntervalMs = Math.max(
    1500,
    Number(options.simulatorIntervalMs || process.env.SIMULATOR_INTERVAL_MS || 2500)
  );
  const app = express();

  app.use(cors());
  app.use(express.json({ limit: '1mb' }));

  app.use((_req, res, next) => {
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin-allow-popups');
    res.setHeader('Referrer-Policy', 'no-referrer-when-downgrade');
    next();
  });

  // Per-user sliding window rate limiter for chat: 5 messages per 10 seconds
  const chatRateMap = new Map<string, number[]>();
  const RATE_LIMIT_MAX = 5;
  const RATE_LIMIT_WINDOW_MS = 10_000;

  function isChatRateLimited(userId: string): boolean {
    const now = Date.now();
    const timestamps = (chatRateMap.get(userId) || []).filter(
      (ts) => now - ts < RATE_LIMIT_WINDOW_MS
    );
    chatRateMap.set(userId, timestamps);
    return timestamps.length >= RATE_LIMIT_MAX;
  }

  function recordChatTimestamp(userId: string): void {
    const now = Date.now();
    const timestamps = (chatRateMap.get(userId) || []).filter(
      (ts) => now - ts < RATE_LIMIT_WINDOW_MS
    );
    timestamps.push(now);
    chatRateMap.set(userId, timestamps);
  }

  async function emitBall(matchId: string, input: DeliveryInput = {}, inlineCommentary = false) {
    const result = await recordDelivery(store, matchId, input);
    const { ball, scoredPredictions, endedInnings, endedCycle, matchState } = result;

    if (inlineCommentary) {
      // On serverless runtimes (Vercel), background work freezes after HTTP response ends
      const commentary = options.disableAsyncAI
        ? deterministicCommentary(ball)
        : await generateBallCommentary(ball);
      ball.commentary = commentary;
      await store.updateBallCommentary(matchId, ball.seq, commentary);

      if (endedInnings && !options.disableAsyncAI) {
        const stats = await getMatchStats(store, matchId, endedCycle, endedInnings);
        if (stats) {
          const summary = await generateInningsSummary(stats, endedInnings);
          await store.upsertInningsSummary({
            matchId,
            cycle: endedCycle,
            innings: endedInnings,
            summary,
            createdAt: Date.now(),
          });
        }
      }
      return { ball, match: matchState };
    }

    pubsub.publish({
      matchId,
      payload: ball as unknown as Record<string, unknown>,
    });

    if (scoredPredictions.length > 0) {
      pubsub.publish({
        matchId,
        payload: {
          type: 'prediction_scored',
          matchId,
          scoredPredictions,
        },
      });
    }

    if (!options.disableAsyncAI) {
      setImmediate(async () => {
        try {
          const commentary = await generateBallCommentary(ball);
          await store.updateBallCommentary(matchId, ball.seq, commentary);
          pubsub.publish({
            matchId,
            payload: {
              type: 'ball_commentary',
              matchId,
              seq: ball.seq,
              commentary,
            },
          });
        } catch (err) {
          console.error('[AI Commentary] Error:', (err as Error).message);
        }

        if (endedInnings) {
          try {
            const stats = await getMatchStats(store, matchId, endedCycle, endedInnings);
            if (stats) {
              const summary = await generateInningsSummary(stats, endedInnings);
              await store.upsertInningsSummary({
                matchId,
                cycle: endedCycle,
                innings: endedInnings,
                summary,
                createdAt: Date.now(),
              });

              pubsub.publish({
                matchId,
                payload: {
                  type: 'innings_summary',
                  matchId,
                  summary,
                },
              });
            }
          } catch (err) {
            console.error('[AI Innings Summary] Error:', (err as Error).message);
          }
        }
      });
    }

    return { ball, match: matchState };
  }

  // Lazy auto-tick simulator for Vercel serverless (no infinite background timers on Vercel)
  let pendingTick: Promise<void> | null = null;
  async function maybeAdvanceDemoMatch(matchId: string): Promise<void> {
    if (!serverlessAutoTick || matchId !== 'demo') return;
    if (pendingTick) {
      await pendingTick;
      return;
    }

    pendingTick = (async () => {
      try {
        const match = await store.getMatch('demo');
        if (!match) return;
        const elapsed = Date.now() - (match.updatedAt || 0);
        if (elapsed < autoTickIntervalMs) return;
        await emitBall('demo', {}, true);
      } catch (err) {
        console.error('[Serverless AutoTick] Error:', (err as Error).message);
      } finally {
        pendingTick = null;
      }
    })();

    await pendingTick;
  }

  // --- REST API ---

  app.get('/api/health', (_req, res) => {
    res.json({
      status: 'ok',
      database: store.mode,
      pubsub: pubsub.mode,
      mode: serverlessAutoTick ? 'serverless' : 'realtime',
    });
  });

  app.get('/api/auth/config', (_req, res) => {
    const googleClientId = (options.googleClientId ?? process.env.GOOGLE_CLIENT_ID ?? '').trim();
    res.json({
      googleClientId: googleClientId || null,
      googleEnabled: Boolean(googleClientId),
    });
  });

  app.post('/api/auth/google', async (req, res) => {
    try {
      const result = await loginWithGoogle(store, req.body || {}, {
        googleClientId: options.googleClientId,
        verifyGoogleToken: options.verifyGoogleToken,
      });
      console.log(`[Google Auth] Signed in ${result.user.email} (${result.user.role})`);
      res.status(200).json(result);
    } catch (err) {
      const e = err as Error & { status?: number };
      console.error(`[Google Auth] Failed (${e.status || 401}): ${e.message}`);
      res.status(e.status || 401).json({ error: e.message });
    }
  });

  app.post('/api/auth/signup', async (req, res) => {
    try {
      const result = await signup(store, req.body || {});
      res.status(201).json(result);
    } catch (err) {
      const e = err as Error & { status?: number };
      res.status(e.status || 400).json({ error: e.message });
    }
  });

  app.post('/api/auth/login', async (req, res) => {
    try {
      const result = await login(store, req.body || {});
      res.status(200).json(result);
    } catch (err) {
      const e = err as Error & { status?: number };
      res.status(e.status || 401).json({ error: e.message });
    }
  });

  app.get('/api/matches', async (_req, res) => {
    try {
      await maybeAdvanceDemoMatch('demo');
      const ids = await store.listMatchIds();
      const matches = await Promise.all(ids.map((id) => getMatchState(store, id)));
      res.json({ matches });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  app.get('/api/matches/:id', async (req, res) => {
    try {
      await maybeAdvanceDemoMatch(req.params.id);
      const state = await getMatchState(store, req.params.id);
      if (!state) {
        res.status(404).json({ error: 'Match not found' });
        return;
      }
      const stats = await getMatchStats(store, req.params.id, null, null, state);
      res.json({ match: state, stats });
    } catch (err) {
      console.error(`[API] GET /api/matches/${req.params.id} failed:`, (err as Error).message);
      res.status(500).json({ error: 'Database temporarily unavailable. Please retry.' });
    }
  });

  app.get('/api/matches/:id/balls', async (req, res) => {
    try {
      await maybeAdvanceDemoMatch(req.params.id);
      const match = await store.getMatch(req.params.id);
      if (!match) {
        res.status(404).json({ error: 'Match not found' });
        return;
      }

      const since = Math.max(0, Number.parseInt(String(req.query.since ?? '0'), 10) || 0);
      const rows = await store.getBallsSince(req.params.id, since);
      res.json({ balls: rows.map((r) => formatBallRow(r)) });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  app.post('/api/matches/:id/predictions', authenticateToken, async (req: AuthRequest, res) => {
    try {
      const matchId = String(req.params.id);
      const match = await store.getMatch(matchId);
      if (!match) {
        res.status(404).json({ error: 'Match not found' });
        return;
      }

      const innings = Number(req.body?.innings);
      const over = Number(req.body?.over);
      const bucket = req.body?.bucket as Bucket;

      if (![1, 2].includes(innings)) {
        res.status(400).json({ error: 'innings must be 1 or 2' });
        return;
      }
      if (!Number.isInteger(over) || over < 1 || over > match.oversLimit) {
        res.status(400).json({ error: `over must be an integer between 1 and ${match.oversLimit}` });
        return;
      }
      if (!VALID_BUCKETS.includes(bucket)) {
        res.status(400).json({ error: `bucket must be one of: ${VALID_BUCKETS.join(', ')}` });
        return;
      }

      if (innings < match.currentInnings) {
        res.status(409).json({ error: 'Innings already completed; predictions locked' });
        return;
      }

      if (innings === match.currentInnings) {
        const started = await store.hasBallInOrAfterOver(match.id, match.cycle, innings, over);
        if (started) {
          res.status(409).json({ error: `Over ${over} has already started; predictions are locked` });
          return;
        }
      }

      const prediction = await store.createPrediction({
        userId: req.user!.id,
        matchId: match.id,
        cycle: match.cycle,
        innings,
        over,
        bucket,
        createdAt: Date.now(),
      });

      res.status(201).json({ prediction });
    } catch (err) {
      const e = err as Error & { code?: string };
      if (e.code === 'DUPLICATE') {
        res.status(409).json({ error: e.message });
        return;
      }
      res.status(500).json({ error: 'Failed to save prediction' });
    }
  });

  app.get('/api/matches/:id/predictions', authenticateToken, async (req: AuthRequest, res) => {
    try {
      const matchId = String(req.params.id);
      const match = await store.getMatch(matchId);
      if (!match) {
        res.status(404).json({ error: 'Match not found' });
        return;
      }

      const predictions = await store.getUserPredictions(req.user!.id, match.id, match.cycle);
      res.json({ predictions });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  app.get('/api/matches/:id/leaderboard', async (req, res) => {
    try {
      const match = await store.getMatch(req.params.id);
      if (!match) {
        res.status(404).json({ error: 'Match not found' });
        return;
      }

      const leaderboard = await store.getLeaderboard(req.params.id);
      res.json({ leaderboard });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  app.get('/api/matches/:id/chat', async (req, res) => {
    try {
      const match = await store.getMatch(req.params.id);
      if (!match) {
        res.status(404).json({ error: 'Match not found' });
        return;
      }

      const messages = await store.getRecentChatMessages(req.params.id, 50);
      res.json({ messages });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  app.post('/api/matches/:id/chat', authenticateToken, async (req: AuthRequest, res) => {
    try {
      const matchId = String(req.params.id);
      const match = await store.getMatch(matchId);
      if (!match) {
        res.status(404).json({ error: 'Match not found' });
        return;
      }

      const text = typeof req.body?.text === 'string' ? req.body.text.trim() : '';
      if (!text) {
        res.status(400).json({ error: 'Chat message text is required' });
        return;
      }
      if (text.length > 500) {
        res.status(400).json({ error: 'Message too long (max 500 chars)' });
        return;
      }

      if (isChatRateLimited(req.user!.id)) {
        res.status(429).json({ error: 'Rate limit exceeded: max 5 messages per 10 seconds' });
        return;
      }

      const moderation = await moderateChatMessage(text);
      if (!moderation.allowed) {
        res.status(422).json({ error: moderation.reason });
        return;
      }

      recordChatTimestamp(req.user!.id);

      const message = await store.createChatMessage({
        matchId: match.id,
        userId: req.user!.id,
        userName: req.user!.name,
        userRole: req.user!.role,
        text,
        createdAt: Date.now(),
      });

      pubsub.publish({
        matchId: match.id,
        payload: {
          type: 'chat',
          matchId: match.id,
          message,
        },
      });

      res.status(201).json({ message });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  app.post('/api/matches/:id/ask', async (req, res) => {
    try {
      const match = await store.getMatch(req.params.id);
      if (!match) {
        res.status(404).json({ error: 'Match not found' });
        return;
      }

      const question = typeof req.body?.question === 'string' ? req.body.question.trim() : '';
      if (!question) {
        res.status(400).json({ error: 'Question is required' });
        return;
      }

      const stats = await getMatchStats(store, req.params.id);
      const answer = await answerMatchQuestion(stats, question);
      res.json({ answer });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  app.post(
    '/api/matches/:id/simulate',
    authenticateToken,
    requireAdmin,
    async (req: AuthRequest, res) => {
      try {
        const result = await emitBall(String(req.params.id), req.body || {}, serverlessAutoTick);
        res.status(201).json(result);
      } catch (err) {
        const e = err as Error & { status?: number };
        res.status(e.status || 400).json({ error: e.message });
      }
    }
  );

  // Serve built client when running as a standalone Node server (skipped on Vercel)
  if (!options.skipStatic) {
    const clientDist = path.join(process.cwd(), 'client', 'dist');
    if (fs.existsSync(clientDist)) {
      app.use(express.static(clientDist));
      app.get(/^(?!\/api|\/ws).*/, (_req, res) => {
        res.sendFile(path.join(clientDist, 'index.html'));
      });
    }
  }

  // --- HTTP + WebSocket Server ---
  const server = http.createServer(app);
  const wss = new WebSocketServer({ server, path: '/ws' });

  const rooms = new Map<string, Set<WsClient>>();

  function getRoom(matchId: string): Set<WsClient> {
    if (!rooms.has(matchId)) {
      rooms.set(matchId, new Set());
    }
    return rooms.get(matchId)!;
  }

  function safeSend(ws: WebSocket, data: unknown): void {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(data));
    }
  }

  const unsubscribePubSub = pubsub.subscribe((event) => {
    const { matchId, payload } = event;
    const room = rooms.get(matchId);
    if (!room || room.size === 0) return;

    for (const client of room) {
      if (client.replaying) {
        client.buffer.push(payload);
      } else {
        safeSend(client.ws, payload);
      }
    }
  });

  wss.on('connection', async (ws, req) => {
    const url = new URL(req.url || '/ws', `http://${req.headers.host || 'localhost'}`);
    const matchId = url.searchParams.get('matchId') || 'demo';
    const sinceParam = url.searchParams.get('since');
    const hasSince = sinceParam !== null && sinceParam !== '';
    const since = hasSince ? Math.max(0, Number.parseInt(sinceParam, 10) || 0) : null;

    const client: WsClient = {
      ws,
      matchId,
      replaying: true,
      buffer: [],
      closed: false,
    };

    const room = getRoom(matchId);
    room.add(client);

    ws.on('close', () => {
      client.closed = true;
      room.delete(client);
      if (room.size === 0) rooms.delete(matchId);
    });

    ws.on('error', () => {
      client.closed = true;
      room.delete(client);
    });

    let lastReplayedSeq = since ?? 0;
    try {
      if (hasSince && since !== null) {
        const missedRows = await store.getBallsSince(matchId, since);
        if (client.closed) return;

        for (const row of missedRows) {
          const formatted = formatBallRow(row)!;
          safeSend(ws, formatted);
          lastReplayedSeq = formatted.seq;
        }
      }
    } catch (err) {
      console.error('[WS Replay] Error:', (err as Error).message);
    }

    if (client.closed) return;

    for (const payload of client.buffer) {
      if (payload.type === 'ball' && Number(payload.seq) <= lastReplayedSeq) {
        continue;
      }
      safeSend(ws, payload);
      if (payload.type === 'ball') {
        lastReplayedSeq = Number(payload.seq);
      }
    }
    client.buffer = [];
    client.replaying = false;
  });

  async function close(): Promise<void> {
    unsubscribePubSub();
    await new Promise<void>((resolve) => wss.close(() => resolve()));
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await pubsub.close();
    if (store.close) {
      await store.close();
    }
  }

  return { app, server, wss, store, pubsub, emitBall, close };
}
