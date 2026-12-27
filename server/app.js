const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const express = require('express');
const cors = require('cors');
const { WebSocketServer, WebSocket } = require('ws');

const { createSqliteStore } = require('./sqliteStore');
const {
  signup,
  login,
  loginWithGoogle,
  authenticateToken,
  requireAdmin,
} = require('./auth');
const { createPubSub } = require('./pubsub');
const {
  VALID_BUCKETS,
  formatBallRow,
  getMatchState,
  recordDelivery,
  getMatchStats,
} = require('./cricket');
const {
  generateBallCommentary,
  answerMatchQuestion,
  moderateChatMessage,
  generateInningsSummary,
} = require('./ai');

function createServerApp(options = {}) {
  const store = options.store || createSqliteStore(options.dbPath);
  const pubsub = options.pubsub || createPubSub(options.redisUrl);
  const app = express();

  app.use(cors());
  app.use(express.json({ limit: '1mb' }));

  // Required by Google Identity Services popup sign-in on localhost and production
  app.use((_req, res, next) => {
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin-allow-popups');
    res.setHeader('Referrer-Policy', 'no-referrer-when-downgrade');
    next();
  });

  // Per-user sliding window rate limiter for chat: 5 messages per 10 seconds
  const chatRateMap = new Map();
  const RATE_LIMIT_MAX = 5;
  const RATE_LIMIT_WINDOW_MS = 10_000;

  function isChatRateLimited(userId) {
    const now = Date.now();
    const timestamps = (chatRateMap.get(userId) || []).filter(
      (ts) => now - ts < RATE_LIMIT_WINDOW_MS
    );
    chatRateMap.set(userId, timestamps);
    return timestamps.length >= RATE_LIMIT_MAX;
  }

  function recordChatTimestamp(userId) {
    const now = Date.now();
    const timestamps = (chatRateMap.get(userId) || []).filter(
      (ts) => now - ts < RATE_LIMIT_WINDOW_MS
    );
    timestamps.push(now);
    chatRateMap.set(userId, timestamps);
  }

  // Emit a ball, broadcast immediately (< 1s), then run AI commentary & innings summary asynchronously
  async function emitBall(matchId, input = {}) {
    const result = await recordDelivery(store, matchId, input);
    const { ball, scoredPredictions, endedInnings, endedCycle, matchState } = result;

    // 1. Broadcast ball immediately over pub/sub -> WebSocket hub (never blocked by AI)
    pubsub.publish({
      matchId,
      payload: ball,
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

    // 2. Non-blocking AI commentary generation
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
          console.error('[AI Commentary] Error:', err.message);
        }

        if (endedInnings) {
          try {
            const stats = await getMatchStats(store, matchId, endedCycle, endedInnings);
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
          } catch (err) {
            console.error('[AI Innings Summary] Error:', err.message);
          }
        }
      });
    }

    return { ball, match: matchState };
  }

  // --- REST API ---

  app.get('/api/health', (_req, res) => {
    res.json({ status: 'ok', database: store.mode, pubsub: pubsub.mode });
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
      console.error(`[Google Auth] Failed (${err.status || 401}): ${err.message}`);
      res.status(err.status || 401).json({ error: err.message });
    }
  });

  app.post('/api/auth/signup', async (req, res) => {
    try {
      const result = await signup(store, req.body || {});
      res.status(201).json(result);
    } catch (err) {
      res.status(err.status || 400).json({ error: err.message });
    }
  });

  app.post('/api/auth/login', async (req, res) => {
    try {
      const result = await login(store, req.body || {});
      res.status(200).json(result);
    } catch (err) {
      res.status(err.status || 401).json({ error: err.message });
    }
  });

  app.get('/api/matches', async (_req, res) => {
    try {
      const ids = await store.listMatchIds();
      const matches = await Promise.all(ids.map((id) => getMatchState(store, id)));
      res.json({ matches });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.get('/api/matches/:id', async (req, res) => {
    try {
      const state = await getMatchState(store, req.params.id);
      if (!state) return res.status(404).json({ error: 'Match not found' });
      const stats = await getMatchStats(store, req.params.id, null, null, state);
      return res.json({ match: state, stats });
    } catch (err) {
      console.error(`[API] GET /api/matches/${req.params.id} failed:`, err.message);
      return res.status(500).json({ error: 'Database temporarily unavailable. Please retry.' });
    }
  });

  app.get('/api/matches/:id/balls', async (req, res) => {
    try {
      const match = await store.getMatch(req.params.id);
      if (!match) return res.status(404).json({ error: 'Match not found' });

      const since = Math.max(0, Number.parseInt(req.query.since ?? '0', 10) || 0);
      const rows = await store.getBallsSince(req.params.id, since);
      return res.json({ balls: rows.map(formatBallRow) });
    } catch (err) {
      return res.status(500).json({ error: err.message });
    }
  });

  app.post('/api/matches/:id/predictions', authenticateToken, async (req, res) => {
    try {
      const match = await store.getMatch(req.params.id);
      if (!match) return res.status(404).json({ error: 'Match not found' });

      const innings = Number(req.body?.innings);
      const over = Number(req.body?.over);
      const bucket = req.body?.bucket;

      if (![1, 2].includes(innings)) {
        return res.status(400).json({ error: 'innings must be 1 or 2' });
      }
      if (!Number.isInteger(over) || over < 1 || over > match.oversLimit) {
        return res
          .status(400)
          .json({ error: `over must be an integer between 1 and ${match.oversLimit}` });
      }
      if (!VALID_BUCKETS.includes(bucket)) {
        return res
          .status(400)
          .json({ error: `bucket must be one of: ${VALID_BUCKETS.join(', ')}` });
      }

      if (innings < match.currentInnings) {
        return res.status(409).json({ error: 'Innings already completed; predictions locked' });
      }

      if (innings === match.currentInnings) {
        const started = await store.hasBallInOrAfterOver(
          match.id,
          match.cycle,
          innings,
          over
        );
        if (started) {
          return res
            .status(409)
            .json({ error: `Over ${over} has already started; predictions are locked` });
        }
      }

      const prediction = await store.createPrediction({
        userId: req.user.id,
        matchId: match.id,
        cycle: match.cycle,
        innings,
        over,
        bucket,
        createdAt: Date.now(),
      });

      return res.status(201).json({ prediction });
    } catch (err) {
      if (err.code === 'DUPLICATE') {
        return res.status(409).json({ error: err.message });
      }
      return res.status(500).json({ error: 'Failed to save prediction' });
    }
  });

  app.get('/api/matches/:id/predictions', authenticateToken, async (req, res) => {
    try {
      const match = await store.getMatch(req.params.id);
      if (!match) return res.status(404).json({ error: 'Match not found' });

      const predictions = await store.getUserPredictions(req.user.id, match.id, match.cycle);
      return res.json({ predictions });
    } catch (err) {
      return res.status(500).json({ error: err.message });
    }
  });

  app.get('/api/matches/:id/leaderboard', async (req, res) => {
    try {
      const match = await store.getMatch(req.params.id);
      if (!match) return res.status(404).json({ error: 'Match not found' });

      const leaderboard = await store.getLeaderboard(req.params.id);
      return res.json({ leaderboard });
    } catch (err) {
      return res.status(500).json({ error: err.message });
    }
  });

  app.get('/api/matches/:id/chat', async (req, res) => {
    try {
      const match = await store.getMatch(req.params.id);
      if (!match) return res.status(404).json({ error: 'Match not found' });

      const messages = await store.getRecentChatMessages(req.params.id, 50);
      return res.json({ messages });
    } catch (err) {
      return res.status(500).json({ error: err.message });
    }
  });

  app.post('/api/matches/:id/chat', authenticateToken, async (req, res) => {
    try {
      const match = await store.getMatch(req.params.id);
      if (!match) return res.status(404).json({ error: 'Match not found' });

      const text = typeof req.body?.text === 'string' ? req.body.text.trim() : '';
      if (!text) {
        return res.status(400).json({ error: 'Chat message text is required' });
      }
      if (text.length > 500) {
        return res.status(400).json({ error: 'Message too long (max 500 chars)' });
      }

      if (isChatRateLimited(req.user.id)) {
        return res
          .status(429)
          .json({ error: 'Rate limit exceeded: max 5 messages per 10 seconds' });
      }

      const moderation = await moderateChatMessage(text);
      if (!moderation.allowed) {
        return res.status(422).json({ error: moderation.reason });
      }

      recordChatTimestamp(req.user.id);

      const message = await store.createChatMessage({
        matchId: match.id,
        userId: req.user.id,
        userName: req.user.name,
        userRole: req.user.role,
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

      return res.status(201).json({ message });
    } catch (err) {
      return res.status(500).json({ error: err.message });
    }
  });

  app.post('/api/matches/:id/ask', async (req, res) => {
    try {
      const match = await store.getMatch(req.params.id);
      if (!match) return res.status(404).json({ error: 'Match not found' });

      const question = typeof req.body?.question === 'string' ? req.body.question.trim() : '';
      if (!question) {
        return res.status(400).json({ error: 'Question is required' });
      }

      const stats = await getMatchStats(store, req.params.id);
      const answer = await answerMatchQuestion(stats, question);
      return res.json({ answer });
    } catch (err) {
      return res.status(500).json({ error: err.message });
    }
  });

  app.post('/api/matches/:id/simulate', authenticateToken, requireAdmin, async (req, res) => {
    try {
      const result = await emitBall(req.params.id, req.body || {});
      return res.status(201).json(result);
    } catch (err) {
      return res.status(err.status || 400).json({ error: err.message });
    }
  });

  // Serve built client if present
  const clientDist = path.join(__dirname, '..', 'client', 'dist');
  if (fs.existsSync(clientDist)) {
    app.use(express.static(clientDist));
    app.get(/^(?!\/api|\/ws).*/, (_req, res) => {
      res.sendFile(path.join(clientDist, 'index.html'));
    });
  }

  // --- HTTP + WebSocket Server ---
  const server = http.createServer(app);
  const wss = new WebSocketServer({ server, path: '/ws' });

  // Map<matchId, Set<clientState>>
  const rooms = new Map();

  function getRoom(matchId) {
    if (!rooms.has(matchId)) {
      rooms.set(matchId, new Set());
    }
    return rooms.get(matchId);
  }

  function safeSend(ws, data) {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(data));
    }
  }

  // Subscribe to pub/sub events and fan out to all matching WebSocket clients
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
    const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    const matchId = url.searchParams.get('matchId') || 'demo';
    const sinceParam = url.searchParams.get('since');
    const hasSince = sinceParam !== null && sinceParam !== '';
    const since = hasSince ? Math.max(0, Number.parseInt(sinceParam, 10) || 0) : null;

    const client = {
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

    // Replay missed balls in ascending seq order BEFORE live ones
    let lastReplayedSeq = since ?? 0;
    try {
      if (hasSince) {
        const missedRows = await store.getBallsSince(matchId, since);
        if (client.closed) return;

        for (const row of missedRows) {
          const formatted = formatBallRow(row);
          safeSend(ws, formatted);
          lastReplayedSeq = formatted.seq;
        }
      }
    } catch (err) {
      console.error('[WS Replay] Error:', err.message);
    }

    if (client.closed) return;

    // Flush any buffered live events that arrived during replay without duplicating seq
    for (const payload of client.buffer) {
      if (payload.type === 'ball' && payload.seq <= lastReplayedSeq) {
        continue;
      }
      safeSend(ws, payload);
      if (payload.type === 'ball') {
        lastReplayedSeq = payload.seq;
      }
    }
    client.buffer = [];
    client.replaying = false;
  });

  async function close() {
    unsubscribePubSub();
    await new Promise((resolve) => wss.close(resolve));
    await new Promise((resolve) => server.close(resolve));
    await pubsub.close();
    if (!options.store && store.close) {
      await store.close();
    }
  }

  return { app, server, wss, store, pubsub, emitBall, close };
}

module.exports = { createServerApp };
