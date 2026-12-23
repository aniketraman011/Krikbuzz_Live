const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const express = require('express');
const cors = require('cors');
const { WebSocketServer, WebSocket } = require('ws');

const { createDatabase } = require('./db');
const { signup, login, authenticateToken, requireAdmin } = require('./auth');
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
  const db = options.db || createDatabase(options.dbPath);
  const pubsub = options.pubsub || createPubSub(options.redisUrl);
  const app = express();

  app.use(cors());
  app.use(express.json({ limit: '1mb' }));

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
  function emitBall(matchId, input = {}) {
    const result = recordDelivery(db, matchId, input);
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
          db.prepare('UPDATE balls SET commentary = ? WHERE id = ?').run(
            commentary,
            ball.id
          );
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
            const stats = getMatchStats(db, matchId, endedCycle, endedInnings);
            const summary = await generateInningsSummary(stats, endedInnings);
            db.prepare(
              `INSERT OR REPLACE INTO innings_summaries (match_id, cycle, innings, summary_json, created_at)
               VALUES (?, ?, ?, ?, ?)`
            ).run(matchId, endedCycle, endedInnings, JSON.stringify(summary), Date.now());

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
    res.json({ status: 'ok', pubsub: pubsub.mode });
  });

  app.post('/api/auth/signup', (req, res) => {
    try {
      const result = signup(db, req.body || {});
      res.status(201).json(result);
    } catch (err) {
      res.status(err.status || 400).json({ error: err.message });
    }
  });

  app.post('/api/auth/login', (req, res) => {
    try {
      const result = login(db, req.body || {});
      res.status(200).json(result);
    } catch (err) {
      res.status(err.status || 401).json({ error: err.message });
    }
  });

  app.get('/api/matches', (_req, res) => {
    const rows = db.prepare('SELECT id FROM matches ORDER BY id ASC').all();
    const matches = rows.map((r) => getMatchState(db, r.id));
    res.json({ matches });
  });

  app.get('/api/matches/:id', (req, res) => {
    const state = getMatchState(db, req.params.id);
    if (!state) return res.status(404).json({ error: 'Match not found' });
    const stats = getMatchStats(db, req.params.id);
    return res.json({ match: state, stats });
  });

  app.get('/api/matches/:id/balls', (req, res) => {
    const match = db.prepare('SELECT id FROM matches WHERE id = ?').get(req.params.id);
    if (!match) return res.status(404).json({ error: 'Match not found' });

    const since = Math.max(0, Number.parseInt(req.query.since ?? '0', 10) || 0);
    const rows = db
      .prepare(
        'SELECT * FROM balls WHERE match_id = ? AND seq > ? ORDER BY seq ASC'
      )
      .all(req.params.id, since);

    return res.json({ balls: rows.map(formatBallRow) });
  });

  app.post('/api/matches/:id/predictions', authenticateToken, (req, res) => {
    const match = db.prepare('SELECT * FROM matches WHERE id = ?').get(req.params.id);
    if (!match) return res.status(404).json({ error: 'Match not found' });

    const innings = Number(req.body?.innings);
    const over = Number(req.body?.over);
    const bucket = req.body?.bucket;

    if (![1, 2].includes(innings)) {
      return res.status(400).json({ error: 'innings must be 1 or 2' });
    }
    if (!Number.isInteger(over) || over < 1 || over > match.overs_limit) {
      return res
        .status(400)
        .json({ error: `over must be an integer between 1 and ${match.overs_limit}` });
    }
    if (!VALID_BUCKETS.includes(bucket)) {
      return res
        .status(400)
        .json({ error: `bucket must be one of: ${VALID_BUCKETS.join(', ')}` });
    }

    // Lock check: once an over has started (or innings has passed), predictions for it are locked
    if (innings < match.current_innings) {
      return res.status(409).json({ error: 'Innings already completed; predictions locked' });
    }

    if (innings === match.current_innings) {
      const existingBallInOver = db
        .prepare(
          `SELECT 1 FROM balls
           WHERE match_id = ? AND cycle = ? AND innings = ? AND over_num >= ?
           LIMIT 1`
        )
        .get(match.id, match.cycle, innings, over);

      if (existingBallInOver) {
        return res
          .status(409)
          .json({ error: `Over ${over} has already started; predictions are locked` });
      }
    }

    const now = Date.now();
    try {
      const result = db
        .prepare(
          `INSERT INTO predictions (user_id, match_id, cycle, innings, over_num, bucket, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`
        )
        .run(req.user.id, match.id, match.cycle, innings, over, bucket, now);

      return res.status(201).json({
        prediction: {
          id: result.lastInsertRowid,
          userId: req.user.id,
          matchId: match.id,
          cycle: match.cycle,
          innings,
          over,
          bucket,
          scored: false,
          points: null,
          createdAt: now,
        },
      });
    } catch (err) {
      if (String(err.message).includes('UNIQUE')) {
        return res
          .status(409)
          .json({ error: 'You have already submitted a prediction for this over' });
      }
      return res.status(500).json({ error: 'Failed to save prediction' });
    }
  });

  app.get('/api/matches/:id/predictions', authenticateToken, (req, res) => {
    const match = db.prepare('SELECT * FROM matches WHERE id = ?').get(req.params.id);
    if (!match) return res.status(404).json({ error: 'Match not found' });

    const rows = db
      .prepare(
        `SELECT id, innings, over_num AS over, bucket, points, scored, created_at AS createdAt
         FROM predictions
         WHERE user_id = ? AND match_id = ? AND cycle = ?
         ORDER BY innings DESC, over_num DESC`
      )
      .all(req.user.id, match.id, match.cycle);

    return res.json({
      predictions: rows.map((r) => ({ ...r, scored: Boolean(r.scored) })),
    });
  });

  app.get('/api/matches/:id/leaderboard', (req, res) => {
    const match = db.prepare('SELECT id FROM matches WHERE id = ?').get(req.params.id);
    if (!match) return res.status(404).json({ error: 'Match not found' });

    const rows = db
      .prepare(
        `SELECT
           u.id AS userId,
           u.name AS name,
           COALESCE(SUM(COALESCE(p.points, 0)), 0) AS points,
           COUNT(p.id) AS totalPredictions,
           SUM(CASE WHEN p.points = 10 THEN 1 ELSE 0 END) AS exactHits
         FROM predictions p
         JOIN users u ON u.id = p.user_id
         WHERE p.match_id = ?
         GROUP BY u.id, u.name
         ORDER BY points DESC, exactHits DESC, totalPredictions ASC, u.name ASC
         LIMIT 50`
      )
      .all(req.params.id);

    return res.json({ leaderboard: rows });
  });

  app.get('/api/matches/:id/chat', (req, res) => {
    const match = db.prepare('SELECT id FROM matches WHERE id = ?').get(req.params.id);
    if (!match) return res.status(404).json({ error: 'Match not found' });

    const rows = db
      .prepare(
        `SELECT id, match_id AS matchId, user_id AS userId, user_name AS userName, user_role AS userRole, text, created_at AS createdAt
         FROM chat_messages
         WHERE match_id = ?
         ORDER BY id DESC LIMIT 50`
      )
      .all(req.params.id);

    return res.json({ messages: rows.reverse() });
  });

  app.post('/api/matches/:id/chat', authenticateToken, async (req, res) => {
    const match = db.prepare('SELECT id FROM matches WHERE id = ?').get(req.params.id);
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

    const now = Date.now();
    const result = db
      .prepare(
        `INSERT INTO chat_messages (match_id, user_id, user_name, user_role, text, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`
      )
      .run(match.id, req.user.id, req.user.name, req.user.role, text, now);

    const message = {
      id: result.lastInsertRowid,
      matchId: match.id,
      userId: req.user.id,
      userName: req.user.name,
      userRole: req.user.role,
      text,
      createdAt: now,
    };

    pubsub.publish({
      matchId: match.id,
      payload: {
        type: 'chat',
        matchId: match.id,
        message,
      },
    });

    return res.status(201).json({ message });
  });

  app.post('/api/matches/:id/ask', async (req, res) => {
    const match = db.prepare('SELECT id FROM matches WHERE id = ?').get(req.params.id);
    if (!match) return res.status(404).json({ error: 'Match not found' });

    const question = typeof req.body?.question === 'string' ? req.body.question.trim() : '';
    if (!question) {
      return res.status(400).json({ error: 'Question is required' });
    }

    const stats = getMatchStats(db, req.params.id);
    const answer = await answerMatchQuestion(stats, question);
    return res.json({ answer });
  });

  app.post('/api/matches/:id/simulate', authenticateToken, requireAdmin, (req, res) => {
    try {
      const result = emitBall(req.params.id, req.body || {});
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

  wss.on('connection', (ws, req) => {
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
    };

    const room = getRoom(matchId);
    room.add(client);

    ws.on('close', () => {
      room.delete(client);
      if (room.size === 0) rooms.delete(matchId);
    });

    ws.on('error', () => {
      room.delete(client);
    });

    // Replay missed balls in ascending seq order BEFORE live ones
    let lastReplayedSeq = since ?? 0;
    if (hasSince) {
      const missedRows = db
        .prepare('SELECT * FROM balls WHERE match_id = ? AND seq > ? ORDER BY seq ASC')
        .all(matchId, since);

      for (const row of missedRows) {
        const formatted = formatBallRow(row);
        safeSend(ws, formatted);
        lastReplayedSeq = formatted.seq;
      }
    }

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
  }

  return { app, server, wss, db, pubsub, emitBall, close };
}

module.exports = { createServerApp };
