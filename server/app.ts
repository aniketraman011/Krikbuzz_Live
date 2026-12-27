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
  answerMatchQuestion,
  moderateChatMessage,
  generateInningsSummary,
  getActiveAIProvider,
} from './ai';
import type { Bucket, PubSub, Store } from './types';

export interface ServerAppOptions {
  store: Store;
  pubsub?: PubSub;
  redisUrl?: string;
  disableAsyncAI?: boolean;
  enableAutoTicker?: boolean;
  simulatorIntervalMs?: number;
  googleClientId?: string;
  verifyGoogleToken?: VerifyGoogleTokenFn;
  skipStatic?: boolean;
  noServer?: boolean;
}

interface WsClient {
  ws: WebSocket;
  matchId: string;
  replaying: boolean;
  buffer: Array<Record<string, unknown>>;
  lastSentSeq: number;
  closed: boolean;
}

export function createServerApp(options: ServerAppOptions) {
  const store = options.store;
  const pubsub = options.pubsub || createPubSub(options.redisUrl);
  const enableAutoTicker = Boolean(options.enableAutoTicker);
  const autoTickIntervalMs = Math.min(
    3000,
    Math.max(1500, Number(options.simulatorIntervalMs || process.env.SIMULATOR_INTERVAL_MS || 2500))
  );
  const LOCK_TTL_MS = 2200;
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

  async function isChatRateLimited(userId: string): Promise<boolean> {
    const redisResult = await pubsub.isRateLimited(
      `rl:chat:${userId}`,
      RATE_LIMIT_MAX,
      RATE_LIMIT_WINDOW_MS
    );
    if (redisResult !== null) return redisResult;

    const now = Date.now();
    const timestamps = (chatRateMap.get(userId) || []).filter(
      (ts) => now - ts < RATE_LIMIT_WINDOW_MS
    );
    chatRateMap.set(userId, timestamps);
    return timestamps.length >= RATE_LIMIT_MAX;
  }

  async function recordChatTimestamp(userId: string): Promise<void> {
    if (pubsub.getStatus() === 'connected') {
      await pubsub.recordRateHit(`rl:chat:${userId}`, RATE_LIMIT_WINDOW_MS);
      return;
    }
    const now = Date.now();
    const timestamps = (chatRateMap.get(userId) || []).filter(
      (ts) => now - ts < RATE_LIMIT_WINDOW_MS
    );
    timestamps.push(now);
    chatRateMap.set(userId, timestamps);
  }

  async function emitBall(matchId: string, input: DeliveryInput = {}) {
    const result = await recordDelivery(store, matchId, input);
    const { ball, scoredPredictions, endedInnings, endedCycle, matchState } = result;

    // 1. Broadcast ball immediately over pub/sub -> WebSocket hub (never blocked by AI)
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

    // 2. Non-blocking AI commentary & innings summary
    if (!options.disableAsyncAI) {
      setImmediate(async () => {
        try {
          const commentary = await generateBallCommentary(ball);
          await store.updateBallCommentary(matchId, ball.seq, commentary);
          pubsub.publish({
            matchId,
            payload: {
              type: 'commentary',
              matchId,
              seq: ball.seq,
              text: commentary,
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

  // Distributed-lock guarded demo tick (Redis SET NX PX, with atomic Mongo/SQLite fallback)
  let tickInFlight = false;
  let lastActivityAt = Date.now();
  let tickerHandle: NodeJS.Timeout | null = null;
  const server = http.createServer(app);
  const wss = new WebSocketServer(options.noServer ? { noServer: true } : { server, path: '/ws' });
  const IDLE_GRACE_MS = 60_000;

  async function tryTickDemoMatch(): Promise<boolean> {
    if (tickInFlight) return false;
    tickInFlight = true;
    try {
      const demo = await store.getMatch('demo');
      if (!demo || demo.status !== 'live') return false;

      const now = Date.now();
      const redisLock = await pubsub.acquireLock('lock:sim:demo', LOCK_TTL_MS);
      if (redisLock === false) return false;
      // Always enforce the atomic DB tick guard too, preventing duplicate ticks if one node loses Redis briefly
      const dbLock = await store.tryAcquireMatchTickLock('demo', now, LOCK_TTL_MS);
      if (!dbLock) return false;

      await emitBall('demo');
      return true;
    } catch (err) {
      console.error('[Simulator] Distributed tick error:', (err as Error).message);
      return false;
    } finally {
      tickInFlight = false;
    }
  }

  function touchTicker(): void {
    lastActivityAt = Date.now();
    if (!enableAutoTicker || tickerHandle) return;

    tickerHandle = setInterval(async () => {
      const hasWsClients = wss.clients.size > 0;
      const recentlyActive = Date.now() - lastActivityAt < IDLE_GRACE_MS;
      if (!hasWsClients && !recentlyActive) {
        if (tickerHandle) {
          clearInterval(tickerHandle);
          tickerHandle = null;
        }
        return;
      }
      await tryTickDemoMatch();
    }, autoTickIntervalMs);

    if (typeof tickerHandle.unref === 'function') {
      tickerHandle.unref();
    }
  }

  app.use((req, _res, next) => {
    if (req.path.startsWith('/api/matches') || req.path === '/api/health') {
      touchTicker();
    }
    next();
  });

  // --- REST API ---

  app.get('/api/health', (_req, res) => {
    res.json({
      status: 'ok',
      database: store.mode,
      pubsub: pubsub.mode,
      aiProvider: getActiveAIProvider(),
      redis: pubsub.getStatus(),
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
      const ids = await store.listMatchIds();
      const matches = await Promise.all(ids.map((id) => getMatchState(store, id)));
      res.json({ matches });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  app.get('/api/matches/:id', async (req, res) => {
    try {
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

      if (await isChatRateLimited(req.user!.id)) {
        res.status(429).json({ error: 'Rate limit exceeded: max 5 messages per 10 seconds' });
        return;
      }

      const moderation = await moderateChatMessage(text);
      if (!moderation.allowed) {
        res.status(422).json({ error: moderation.reason });
        return;
      }

      await recordChatTimestamp(req.user!.id);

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
        const result = await emitBall(String(req.params.id), req.body || {});
        res.status(201).json(result);
      } catch (err) {
        const e = err as Error & { status?: number };
        res.status(e.status || 400).json({ error: e.message });
      }
    }
  );

  // --- ADMIN API (all require valid admin Bearer token) ---

  app.get('/api/admin/overview', authenticateToken, requireAdmin, async (_req, res) => {
    try {
      const [stats, ids] = await Promise.all([store.countEntities(), store.listMatchIds()]);
      const matches = (await Promise.all(ids.map((id) => getMatchState(store, id)))).filter(Boolean);
      res.json({
        stats,
        matches,
        database: store.mode,
        pubsub: pubsub.mode,
        aiProvider: getActiveAIProvider(),
        redis: pubsub.getStatus(),
      });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  app.post('/api/admin/matches', authenticateToken, requireAdmin, async (req, res) => {
    try {
      const rawId = typeof req.body?.id === 'string' ? req.body.id.trim().toLowerCase() : '';
      const id = rawId.replace(/[^a-z0-9-_]/g, '');
      const title = typeof req.body?.title === 'string' ? req.body.title.trim() : '';
      const teamA = typeof req.body?.teamA === 'string' ? req.body.teamA.trim() : '';
      const teamB = typeof req.body?.teamB === 'string' ? req.body.teamB.trim() : '';
      const teamAShort =
        (typeof req.body?.teamAShort === 'string' && req.body.teamAShort.trim().toUpperCase()) ||
        teamA.slice(0, 3).toUpperCase();
      const teamBShort =
        (typeof req.body?.teamBShort === 'string' && req.body.teamBShort.trim().toUpperCase()) ||
        teamB.slice(0, 3).toUpperCase();
      const oversLimit = Math.min(50, Math.max(1, Number(req.body?.oversLimit) || 20));

      if (!id || id.length < 2) {
        res.status(400).json({ error: 'Match ID must be at least 2 characters (a-z, 0-9, -, _)' });
        return;
      }
      if (!teamA || !teamB) {
        res.status(400).json({ error: 'Both Team A and Team B are required' });
        return;
      }

      const matchDoc = await store.createMatch({
        id,
        title: title || `${teamA} vs ${teamB} · T${oversLimit} Live`,
        teamA,
        teamB,
        teamAShort,
        teamBShort,
        oversLimit,
        status: 'live',
        currentInnings: 1,
        battingTeam: teamA,
        bowlingTeam: teamB,
        target: null,
        cycle: 1,
        updatedAt: Date.now(),
      });

      const matchState = await getMatchState(store, matchDoc.id);
      res.status(201).json({ match: matchState });
    } catch (err) {
      const e = err as Error & { code?: string };
      if (e.code === 'DUPLICATE') {
        res.status(409).json({ error: 'Match ID already exists' });
        return;
      }
      res.status(500).json({ error: e.message });
    }
  });

  app.patch('/api/admin/matches/:id', authenticateToken, requireAdmin, async (req, res) => {
    try {
      const matchId = String(req.params.id);
      const existing = await store.getMatch(matchId);
      if (!existing) {
        res.status(404).json({ error: 'Match not found' });
        return;
      }

      const patch: Record<string, unknown> = { updatedAt: Date.now() };
      if (typeof req.body?.title === 'string' && req.body.title.trim()) {
        patch.title = req.body.title.trim();
      }
      if (['live', 'paused', 'completed'].includes(req.body?.status)) {
        patch.status = req.body.status;
      }
      if (req.body?.oversLimit !== undefined) {
        const overs = Number(req.body.oversLimit);
        if (Number.isInteger(overs) && overs >= 1 && overs <= 50) {
          patch.oversLimit = overs;
        }
      }
      if (typeof req.body?.battingTeam === 'string' && req.body.battingTeam.trim()) {
        patch.battingTeam = req.body.battingTeam.trim();
      }
      if (typeof req.body?.bowlingTeam === 'string' && req.body.bowlingTeam.trim()) {
        patch.bowlingTeam = req.body.bowlingTeam.trim();
      }
      if ([1, 2].includes(Number(req.body?.currentInnings))) {
        patch.currentInnings = Number(req.body.currentInnings);
      }
      if (req.body?.target === null || Number.isInteger(Number(req.body?.target))) {
        patch.target = req.body.target === null ? null : Number(req.body.target);
      }

      await store.updateMatch(matchId, patch);
      const match = await getMatchState(store, matchId);
      pubsub.publish({ matchId, payload: { type: 'match_updated', matchId, match } });
      res.json({ match });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  app.post('/api/admin/matches/:id/reset', authenticateToken, requireAdmin, async (req, res) => {
    try {
      const matchId = String(req.params.id);
      const existing = await store.getMatch(matchId);
      if (!existing) {
        res.status(404).json({ error: 'Match not found' });
        return;
      }
      // Increment cycle so seq stays strictly increasing for reconnecting clients
      await store.updateMatch(matchId, {
        cycle: existing.cycle + 1,
        currentInnings: 1,
        battingTeam: existing.teamA,
        bowlingTeam: existing.teamB,
        target: null,
        status: 'live',
        updatedAt: Date.now(),
      });
      const match = await getMatchState(store, matchId);
      pubsub.publish({ matchId, payload: { type: 'match_updated', matchId, match } });
      res.json({ match });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  app.delete('/api/admin/matches/:id', authenticateToken, requireAdmin, async (req, res) => {
    try {
      const matchId = String(req.params.id);
      if (matchId === 'demo') {
        res.status(400).json({
          error: 'The default "demo" match cannot be deleted. Pause or reset it instead.',
        });
        return;
      }
      const deleted = await store.deleteMatch(matchId);
      if (!deleted) {
        res.status(404).json({ error: 'Match not found' });
        return;
      }
      res.json({ deleted: true, matchId });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  app.patch(
    '/api/admin/matches/:id/balls/:seq',
    authenticateToken,
    requireAdmin,
    async (req, res) => {
      try {
        const matchId = String(req.params.id);
        const seq = Number.parseInt(String(req.params.seq), 10);
        if (!Number.isInteger(seq) || seq < 1) {
          res.status(400).json({ error: 'Invalid ball seq' });
          return;
        }
        const patch: Record<string, unknown> = {};
        if (typeof req.body?.commentary === 'string') {
          patch.commentary = req.body.commentary.trim();
        }
        if (req.body?.runs !== undefined) patch.runs = Number(req.body.runs);
        if (req.body?.batRuns !== undefined) patch.batRuns = Number(req.body.batRuns);
        if (req.body?.isWicket !== undefined) patch.isWicket = Boolean(req.body.isWicket);

        const updated = await store.updateBall(matchId, seq, patch);
        if (!updated) {
          res.status(404).json({ error: 'Ball not found' });
          return;
        }
        const formatted = formatBallRow(updated);
        if (formatted && typeof patch.commentary === 'string') {
          pubsub.publish({
            matchId,
            payload: {
              type: 'commentary',
              matchId,
              seq,
              text: patch.commentary,
              commentary: patch.commentary,
            },
          });
        }
        res.json({ ball: formatted });
      } catch (err) {
        res.status(500).json({ error: (err as Error).message });
      }
    }
  );

  app.delete(
    '/api/admin/matches/:id/balls/:seq',
    authenticateToken,
    requireAdmin,
    async (req, res) => {
      try {
        const matchId = String(req.params.id);
        const seq = Number.parseInt(String(req.params.seq), 10);
        const deleted = await store.deleteBall(matchId, seq);
        if (!deleted) {
          res.status(404).json({ error: 'Ball not found' });
          return;
        }
        const match = await getMatchState(store, matchId);
        pubsub.publish({ matchId, payload: { type: 'ball_deleted', matchId, seq } });
        res.json({ deleted: true, seq, match });
      } catch (err) {
        res.status(500).json({ error: (err as Error).message });
      }
    }
  );

  app.get('/api/admin/users', authenticateToken, requireAdmin, async (_req, res) => {
    try {
      const users = await store.listUsers();
      res.json({ users });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  app.patch('/api/admin/users/:id', authenticateToken, requireAdmin, async (req: AuthRequest, res) => {
    try {
      const targetId = String(req.params.id);
      const target = await store.findUserById(targetId);
      if (!target) {
        res.status(404).json({ error: 'User not found' });
        return;
      }

      const patch: Record<string, unknown> = {};
      if (typeof req.body?.name === 'string' && req.body.name.trim()) {
        patch.name = req.body.name.trim();
      }
      if (req.body?.role === 'fan' || req.body?.role === 'admin') {
        if (targetId === req.user!.id && req.body.role !== 'admin') {
          res.status(400).json({ error: 'You cannot remove your own admin role' });
          return;
        }
        patch.role = req.body.role;
      }

      const updated = await store.updateUser(targetId, patch);
      if (!updated) {
        res.status(404).json({ error: 'User not found' });
        return;
      }
      res.json({
        user: {
          id: updated.id,
          email: updated.email,
          name: updated.name,
          role: updated.role,
          avatar: updated.avatar || null,
          provider: updated.provider || 'local',
          createdAt: updated.createdAt,
        },
      });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  app.delete('/api/admin/users/:id', authenticateToken, requireAdmin, async (req: AuthRequest, res) => {
    try {
      const targetId = String(req.params.id);
      if (targetId === req.user!.id) {
        res.status(400).json({ error: 'You cannot delete your own admin account' });
        return;
      }
      const deleted = await store.deleteUser(targetId);
      if (!deleted) {
        res.status(404).json({ error: 'User not found' });
        return;
      }
      res.json({ deleted: true, userId: targetId });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  app.delete(
    '/api/admin/matches/:id/predictions',
    authenticateToken,
    requireAdmin,
    async (req, res) => {
      try {
        const matchId = String(req.params.id);
        const userId =
          typeof req.query.userId === 'string' && req.query.userId.trim()
            ? req.query.userId.trim()
            : undefined;
        const removed = await store.clearPredictions(matchId, userId);
        pubsub.publish({ matchId, payload: { type: 'prediction_scored', matchId } });
        res.json({ deleted: true, removed });
      } catch (err) {
        res.status(500).json({ error: (err as Error).message });
      }
    }
  );

  app.delete('/api/admin/chat/:id', authenticateToken, requireAdmin, async (req, res) => {
    try {
      const msgId = Number.parseInt(String(req.params.id), 10);
      if (!Number.isInteger(msgId) || msgId < 1) {
        res.status(400).json({ error: 'Invalid chat message ID' });
        return;
      }
      const matchId =
        typeof req.query.matchId === 'string' && req.query.matchId.trim()
          ? req.query.matchId.trim()
          : 'demo';
      const deleted = await store.deleteChatMessage(msgId);
      if (!deleted) {
        res.status(404).json({ error: 'Chat message not found' });
        return;
      }
      pubsub.publish({ matchId, payload: { type: 'chat_deleted', matchId, id: msgId } });
      res.json({ deleted: true, id: msgId });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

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

  // --- WebSocket Hub (server & wss initialized earlier for auto-ticker access) ---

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
      } else if (payload.type === 'ball') {
        const seq = Number(payload.seq);
        if (seq <= client.lastSentSeq) continue;
        client.lastSentSeq = seq;
        safeSend(client.ws, payload);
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
      lastSentSeq: since ?? 0,
      closed: false,
    };

    const room = getRoom(matchId);
    room.add(client);
    touchTicker();

    ws.on('close', () => {
      client.closed = true;
      room.delete(client);
      if (room.size === 0) rooms.delete(matchId);
    });

    ws.on('error', () => {
      client.closed = true;
      room.delete(client);
    });

    try {
      if (hasSince && since !== null) {
        const missedRows = await store.getBallsSince(matchId, since);
        if (client.closed) return;

        for (const row of missedRows) {
          const formatted = formatBallRow(row)!;
          if (formatted.seq <= client.lastSentSeq) continue;
          client.lastSentSeq = formatted.seq;
          safeSend(ws, formatted);
        }
      }
    } catch (err) {
      console.error('[WS Replay] Error:', (err as Error).message);
    }

    if (client.closed) return;

    for (const payload of client.buffer) {
      if (payload.type === 'ball') {
        const seq = Number(payload.seq);
        if (seq <= client.lastSentSeq) continue;
        client.lastSentSeq = seq;
      }
      safeSend(ws, payload);
    }
    client.buffer = [];
    client.replaying = false;
  });

  async function close(): Promise<void> {
    if (tickerHandle) {
      clearInterval(tickerHandle);
      tickerHandle = null;
    }
    unsubscribePubSub();
    await new Promise<void>((resolve) => wss.close(() => resolve()));
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await pubsub.close();
    if (store.close) {
      await store.close();
    }
  }

  return { app, server, wss, store, pubsub, emitBall, tryTickDemoMatch, touchTicker, close };
}
