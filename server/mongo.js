const dns = require('node:dns');
const crypto = require('node:crypto');
const bcrypt = require('bcryptjs');
const { MongoClient } = require('mongodb');

async function connectMongoClient(uri) {
  const opts = {
    serverSelectionTimeoutMS: 12_000,
    socketTimeoutMS: 20_000,
    retryReads: true,
    retryWrites: true,
    maxPoolSize: 20,
  };
  try {
    const client = new MongoClient(uri, opts);
    await client.connect();
    return client;
  } catch (err) {
    // Workaround for Windows stub resolvers that refuse Node c-ares SRV lookups
    if (String(err.message || '').includes('querySrv ECONNREFUSED')) {
      dns.setServers(['8.8.8.8', '1.1.1.1']);
      const client = new MongoClient(uri, opts);
      await client.connect();
      return client;
    }
    throw err;
  }
}

function getDbNameFromUri(uri, fallback = 'krikbuzz_live') {
  try {
    const parsed = new URL(uri);
    const fromPath = parsed.pathname.replace(/^\//, '').trim();
    return fromPath || fallback;
  } catch {
    return fallback;
  }
}

async function createMongoStore(
  uri = process.env.MONGODB_URI,
  dbName = process.env.MONGODB_DB_NAME
) {
  if (!uri || !uri.trim()) {
    throw new Error('MONGODB_URI is required to create MongoDB store');
  }

  const client = await connectMongoClient(uri.trim());
  const resolvedDbName = (dbName && dbName.trim()) || getDbNameFromUri(uri.trim());
  const db = client.db(resolvedDbName);

  const users = db.collection('users');
  const matches = db.collection('matches');
  const balls = db.collection('balls');
  const predictions = db.collection('predictions');
  const chatMessages = db.collection('chat_messages');
  const inningsSummaries = db.collection('innings_summaries');
  const counters = db.collection('counters');

  // Ensure indexes
  await Promise.all([
    users.createIndex({ email: 1 }, { unique: true }),
    users.createIndex({ id: 1 }, { unique: true }),
    matches.createIndex({ id: 1 }, { unique: true }),
    balls.createIndex({ matchId: 1, seq: 1 }, { unique: true }),
    balls.createIndex({ matchId: 1, cycle: 1, innings: 1, seq: -1 }),
    balls.createIndex({ matchId: 1, cycle: 1, innings: 1, over: 1 }),
    predictions.createIndex(
      { userId: 1, matchId: 1, cycle: 1, innings: 1, over: 1 },
      { unique: true }
    ),
    predictions.createIndex({ matchId: 1, cycle: 1, innings: 1, over: 1, scored: 1 }),
    chatMessages.createIndex({ matchId: 1, id: -1 }),
    inningsSummaries.createIndex({ matchId: 1, cycle: 1, innings: 1 }, { unique: true }),
  ]);

  // Seed default demo match & admin user idempotently
  const now = Date.now();
  await matches.updateOne(
    { id: 'demo' },
    {
      $setOnInsert: {
        id: 'demo',
        title: 'India vs Australia · T20 Live',
        teamA: 'India',
        teamB: 'Australia',
        teamAShort: 'IND',
        teamBShort: 'AUS',
        oversLimit: 20,
        status: 'live',
        currentInnings: 1,
        battingTeam: 'India',
        bowlingTeam: 'Australia',
        target: null,
        cycle: 1,
        updatedAt: now,
      },
    },
    { upsert: true }
  );

  const adminEmail = 'admin@krikbuzz.live';
  const existingAdmin = await users.findOne({ email: adminEmail }, { projection: { _id: 1 } });
  if (!existingAdmin) {
    await users.updateOne(
      { email: adminEmail },
      {
        $setOnInsert: {
          id: crypto.randomUUID(),
          email: adminEmail,
          passwordHash: bcrypt.hashSync('admin123', 8),
          name: 'Match Admin',
          role: 'admin',
          createdAt: now,
        },
      },
      { upsert: true }
    );
  }

  // Ensure ball counter is at least max existing seq for demo
  const maxDemoBall = await balls.find({ matchId: 'demo' }).sort({ seq: -1 }).limit(1).toArray();
  const maxSeq = maxDemoBall[0]?.seq || 0;
  if (maxSeq > 0) {
    await counters.updateOne(
      { _id: 'ball:demo' },
      { $max: { seq: maxSeq } },
      { upsert: true }
    );
  }

  async function nextCounter(key) {
    const res = await counters.findOneAndUpdate(
      { _id: key },
      { $inc: { seq: 1 } },
      { upsert: true, returnDocument: 'after' }
    );
    return res.seq;
  }

  function stripId(doc) {
    if (!doc) return null;
    const { _id, ...rest } = doc;
    return rest;
  }

  return {
    mode: 'mongodb',
    dbName: resolvedDbName,

    async close() {
      await client.close();
    },

    // --- Users ---
    async findUserByEmail(email) {
      const doc = await users.findOne({ email });
      return stripId(doc);
    },

    async createUser(userDoc) {
      try {
        await users.insertOne({ ...userDoc });
        return { ...userDoc };
      } catch (err) {
        if (err.code === 11000) {
          const dup = new Error('Email is already registered');
          dup.code = 'DUPLICATE';
          throw dup;
        }
        throw err;
      }
    },

    async updateUser(id, patch) {
      await users.updateOne({ id }, { $set: patch });
      const doc = await users.findOne({ id });
      return stripId(doc);
    },

    // --- Matches ---
    async getMatch(matchId) {
      const doc = await matches.findOne({ id: matchId });
      return stripId(doc);
    },

    async listMatchIds() {
      const docs = await matches
        .find({}, { projection: { _id: 0, id: 1 } })
        .sort({ id: 1 })
        .toArray();
      return docs.map((d) => d.id);
    },

    async updateMatch(matchId, patch) {
      await matches.updateOne({ id: matchId }, { $set: patch });
    },

    // --- Balls ---
    async getMaxSeq(matchId) {
      const docs = await balls
        .find({ matchId }, { projection: { _id: 0, seq: 1 } })
        .sort({ seq: -1 })
        .limit(1)
        .toArray();
      return docs[0]?.seq || 0;
    },

    async nextSeq(matchId) {
      return nextCounter(`ball:${matchId}`);
    },

    async insertBall(ballDoc) {
      const doc = { ...ballDoc, id: ballDoc.seq };
      await balls.insertOne(doc);
      return stripId(doc);
    },

    async getBallsSince(matchId, since) {
      const docs = await balls
        .find({ matchId, seq: { $gt: since } }, { projection: { _id: 0 } })
        .sort({ seq: 1 })
        .toArray();
      return docs;
    },

    async getRecentBalls(matchId, cycle, innings, limit = 12) {
      const docs = await balls
        .find({ matchId, cycle, innings }, { projection: { _id: 0 } })
        .sort({ seq: -1 })
        .limit(limit)
        .toArray();
      return docs;
    },

    async getInningsBalls(matchId, cycle, innings) {
      const docs = await balls
        .find(
          { matchId, cycle, innings },
          {
            projection: {
              _id: 0,
              batsman: 1,
              nonStriker: 1,
              bowler: 1,
              batRuns: 1,
              legalBall: 1,
              isWicket: 1,
              dismissedPlayer: 1,
              over: 1,
              totalRuns: 1,
              totalWickets: 1,
              totalLegalBalls: 1,
            },
          }
        )
        .sort({ seq: 1 })
        .toArray();
      return docs;
    },

    async getCycleBalls(matchId, cycle, inningsOverride = null) {
      const filter = { matchId, cycle };
      if (inningsOverride !== null && inningsOverride !== undefined) {
        filter.innings = inningsOverride;
      }
      return balls.find(filter, { projection: { _id: 0 } }).sort({ seq: 1 }).toArray();
    },

    async hasBallInOrAfterOver(matchId, cycle, innings, over) {
      const doc = await balls.findOne(
        { matchId, cycle, innings, over: { $gte: over } },
        { projection: { _id: 1 } }
      );
      return Boolean(doc);
    },

    async getOverRuns(matchId, cycle, innings, over) {
      const agg = await balls
        .aggregate([
          { $match: { matchId, cycle, innings, over } },
          { $group: { _id: null, total: { $sum: '$runs' } } },
        ])
        .toArray();
      return agg[0]?.total || 0;
    },

    async updateBallCommentary(matchId, seq, commentary) {
      await balls.updateOne({ matchId, seq }, { $set: { commentary } });
    },

    // --- Predictions ---
    async createPrediction(predDoc) {
      const id = await nextCounter(`pred:${predDoc.matchId}`);
      const doc = {
        id,
        userId: predDoc.userId,
        matchId: predDoc.matchId,
        cycle: predDoc.cycle,
        innings: predDoc.innings,
        over: predDoc.over,
        bucket: predDoc.bucket,
        points: null,
        scored: false,
        createdAt: predDoc.createdAt,
      };
      try {
        await predictions.insertOne({ ...doc });
        return doc;
      } catch (err) {
        if (err.code === 11000) {
          const dup = new Error('You have already submitted a prediction for this over');
          dup.code = 'DUPLICATE';
          throw dup;
        }
        throw err;
      }
    },

    async getUserPredictions(userId, matchId, cycle) {
      return predictions
        .find(
          { userId, matchId, cycle },
          {
            projection: {
              _id: 0,
              id: 1,
              innings: 1,
              over: 1,
              bucket: 1,
              points: 1,
              scored: 1,
              createdAt: 1,
            },
          }
        )
        .sort({ innings: -1, over: -1 })
        .toArray();
    },

    async getPendingPredictionsForOver(matchId, cycle, innings, over) {
      return predictions
        .find(
          { matchId, cycle, innings, over, scored: false },
          { projection: { _id: 0, id: 1, userId: 1, bucket: 1 } }
        )
        .toArray();
    },

    async scorePrediction(id, points) {
      await predictions.updateOne({ id }, { $set: { points, scored: true } });
    },

    async getLeaderboard(matchId) {
      return predictions
        .aggregate([
          { $match: { matchId } },
          {
            $group: {
              _id: '$userId',
              points: { $sum: { $ifNull: ['$points', 0] } },
              totalPredictions: { $sum: 1 },
              exactHits: {
                $sum: { $cond: [{ $eq: ['$points', 10] }, 1, 0] },
              },
            },
          },
          {
            $lookup: {
              from: 'users',
              localField: '_id',
              foreignField: 'id',
              as: 'user',
            },
          },
          { $unwind: '$user' },
          {
            $project: {
              _id: 0,
              userId: '$_id',
              name: '$user.name',
              points: 1,
              totalPredictions: 1,
              exactHits: 1,
            },
          },
          {
            $sort: {
              points: -1,
              exactHits: -1,
              totalPredictions: 1,
              name: 1,
            },
          },
          { $limit: 50 },
        ])
        .toArray();
    },

    // --- Chat ---
    async getRecentChatMessages(matchId, limit = 50) {
      const docs = await chatMessages
        .find({ matchId }, { projection: { _id: 0 } })
        .sort({ id: -1 })
        .limit(limit)
        .toArray();
      return docs.reverse();
    },

    async createChatMessage(msgDoc) {
      const id = await nextCounter(`chat:${msgDoc.matchId}`);
      const doc = { id, ...msgDoc };
      await chatMessages.insertOne({ ...doc });
      return doc;
    },

    // --- Innings Summaries ---
    async upsertInningsSummary({ matchId, cycle, innings, summary, createdAt }) {
      await inningsSummaries.updateOne(
        { matchId, cycle, innings },
        { $set: { matchId, cycle, innings, summary, createdAt } },
        { upsert: true }
      );
    },

    async getInningsSummaries(matchId, cycle) {
      const docs = await inningsSummaries
        .find({ matchId, cycle }, { projection: { _id: 0, innings: 1, summary: 1 } })
        .sort({ innings: 1 })
        .toArray();
      return docs.map((d) => ({ innings: d.innings, ...d.summary }));
    },
  };
}

module.exports = { createMongoStore };
