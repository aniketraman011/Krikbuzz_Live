import dns from 'node:dns';
import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import { MongoClient } from 'mongodb';
import type {
  BallDoc,
  Bucket,
  ChatMessageDoc,
  InningsSummary,
  LeaderboardEntry,
  MatchDoc,
  PredictionDoc,
  Store,
  UserDoc,
} from './types';

async function connectMongoClient(uri: string): Promise<MongoClient> {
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
    if (String((err as Error).message || '').includes('querySrv ECONNREFUSED')) {
      dns.setServers(['8.8.8.8', '1.1.1.1']);
      const client = new MongoClient(uri, opts);
      await client.connect();
      return client;
    }
    throw err;
  }
}

function getDbNameFromUri(uri: string, fallback = 'krikbuzz_live'): string {
  try {
    const parsed = new URL(uri);
    const fromPath = parsed.pathname.replace(/^\//, '').trim();
    return fromPath || fallback;
  } catch {
    return fallback;
  }
}

export async function createMongoStore(
  uri: string = process.env.MONGODB_URI || '',
  dbName: string | undefined = process.env.MONGODB_DB_NAME
): Promise<Store> {
  if (!uri || !uri.trim()) {
    throw new Error('MONGODB_URI is required to create MongoDB store');
  }

  const client = await connectMongoClient(uri.trim());
  const resolvedDbName = (dbName && dbName.trim()) || getDbNameFromUri(uri.trim());
  const db = client.db(resolvedDbName);

  const users = db.collection<UserDoc>('users');
  const matches = db.collection<MatchDoc>('matches');
  const balls = db.collection<BallDoc>('balls');
  const predictions = db.collection<PredictionDoc>('predictions');
  const chatMessages = db.collection<ChatMessageDoc>('chat_messages');
  const inningsSummaries = db.collection<{
    matchId: string;
    cycle: number;
    innings: number;
    summary: Omit<InningsSummary, 'innings'>;
    createdAt: number;
  }>('innings_summaries');
  const counters = db.collection<{ _id: string; seq: number }>('counters');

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
          avatar: null,
          googleId: null,
          provider: 'local',
          createdAt: now,
        },
      },
      { upsert: true }
    );
  }

  const maxDemoBall = await balls.find({ matchId: 'demo' }).sort({ seq: -1 }).limit(1).toArray();
  const maxSeq = maxDemoBall[0]?.seq || 0;
  if (maxSeq > 0) {
    await counters.updateOne(
      { _id: 'ball:demo' },
      { $max: { seq: maxSeq } },
      { upsert: true }
    );
  }

  async function nextCounter(key: string): Promise<number> {
    const res = await counters.findOneAndUpdate(
      { _id: key },
      { $inc: { seq: 1 } },
      { upsert: true, returnDocument: 'after' }
    );
    return res!.seq;
  }

  function stripId<T extends Record<string, any>>(doc: T | null): Omit<T, '_id'> | null {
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

    async findUserByEmail(email) {
      const doc = await users.findOne({ email });
      return stripId(doc) as UserDoc | null;
    },

    async findUserById(id) {
      const doc = await users.findOne({ id });
      return stripId(doc) as UserDoc | null;
    },

    async listUsers() {
      const docs = await users
        .find({}, { projection: { _id: 0, passwordHash: 0, googleId: 0 } })
        .sort({ createdAt: -1 })
        .toArray();
      return docs.map((d) => ({
        id: d.id,
        email: d.email,
        name: d.name,
        role: d.role,
        avatar: d.avatar || null,
        provider: d.provider || 'local',
        createdAt: d.createdAt,
      }));
    },

    async createUser(userDoc) {
      try {
        await users.insertOne({ ...userDoc });
        return { ...userDoc };
      } catch (err) {
        if ((err as { code?: number }).code === 11000) {
          const dup = new Error('Email is already registered') as Error & { code?: string };
          dup.code = 'DUPLICATE';
          throw dup;
        }
        throw err;
      }
    },

    async updateUser(id, patch) {
      await users.updateOne({ id }, { $set: patch });
      const doc = await users.findOne({ id });
      return stripId(doc) as UserDoc | null;
    },

    async deleteUser(id) {
      const res = await users.deleteOne({ id });
      if (res.deletedCount > 0) {
        await Promise.all([
          predictions.deleteMany({ userId: id }),
          chatMessages.deleteMany({ userId: id }),
        ]);
        return true;
      }
      return false;
    },

    async countEntities() {
      const [
        totalMatches,
        totalUsers,
        totalAdmins,
        totalBalls,
        totalPredictions,
        totalChatMessages,
      ] = await Promise.all([
        matches.countDocuments(),
        users.countDocuments(),
        users.countDocuments({ role: 'admin' }),
        balls.countDocuments(),
        predictions.countDocuments(),
        chatMessages.countDocuments(),
      ]);
      return {
        totalMatches,
        totalUsers,
        totalAdmins,
        totalFans: Math.max(0, totalUsers - totalAdmins),
        totalBalls,
        totalPredictions,
        totalChatMessages,
      };
    },

    async getMatch(matchId) {
      const doc = await matches.findOne({ id: matchId });
      return stripId(doc) as MatchDoc | null;
    },

    async listMatchIds() {
      const docs = await matches
        .find({}, { projection: { _id: 0, id: 1 } })
        .sort({ id: 1 })
        .toArray();
      return docs.map((d) => d.id);
    },

    async createMatch(matchDoc) {
      try {
        await matches.insertOne({ ...matchDoc });
        return { ...matchDoc };
      } catch (err) {
        if ((err as { code?: number }).code === 11000) {
          const dup = new Error('Match ID already exists') as Error & { code?: string };
          dup.code = 'DUPLICATE';
          throw dup;
        }
        throw err;
      }
    },

    async updateMatch(matchId, patch) {
      await matches.updateOne({ id: matchId }, { $set: patch });
    },

    async tryAcquireMatchTickLock(matchId, now, minIntervalMs) {
      const threshold = now - minIntervalMs;
      const res = await matches.findOneAndUpdate(
        {
          id: matchId,
          status: 'live',
          $or: [
            { lastTickAt: { $exists: false } },
            { lastTickAt: null as any },
            { lastTickAt: { $lte: threshold } },
          ],
        },
        { $set: { lastTickAt: now } },
        { returnDocument: 'after' }
      );
      return Boolean(res);
    },

    async deleteMatch(matchId) {
      const res = await matches.deleteOne({ id: matchId });
      if (res.deletedCount > 0) {
        await Promise.all([
          balls.deleteMany({ matchId }),
          predictions.deleteMany({ matchId }),
          chatMessages.deleteMany({ matchId }),
          inningsSummaries.deleteMany({ matchId }),
          counters.deleteOne({ _id: `ball:${matchId}` }),
          counters.deleteOne({ _id: `pred:${matchId}` }),
          counters.deleteOne({ _id: `chat:${matchId}` }),
        ]);
        return true;
      }
      return false;
    },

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
      const doc: BallDoc = { ...ballDoc, id: ballDoc.seq };
      await balls.insertOne({ ...doc });
      return doc;
    },

    async updateBall(matchId, seq, patch) {
      await balls.updateOne({ matchId, seq }, { $set: patch });
      const doc = await balls.findOne({ matchId, seq }, { projection: { _id: 0 } });
      return doc as BallDoc | null;
    },

    async deleteBall(matchId, seq) {
      const res = await balls.deleteOne({ matchId, seq });
      return res.deletedCount > 0;
    },

    async getBallsSince(matchId, since) {
      return balls
        .find({ matchId, seq: { $gt: since } }, { projection: { _id: 0 } })
        .sort({ seq: 1 })
        .toArray();
    },

    async getRecentBalls(matchId, cycle, innings, limit = 12) {
      return balls
        .find({ matchId, cycle, innings }, { projection: { _id: 0 } })
        .sort({ seq: -1 })
        .limit(limit)
        .toArray();
    },

    async getInningsBalls(matchId, cycle, innings) {
      return balls
        .find({ matchId, cycle, innings }, { projection: { _id: 0 } })
        .sort({ seq: 1 })
        .toArray();
    },

    async getCycleBalls(matchId, cycle, inningsOverride = null) {
      const filter: Record<string, any> = { matchId, cycle };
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
        .aggregate<{ total: number }>([
          { $match: { matchId, cycle, innings, over } },
          { $group: { _id: null, total: { $sum: '$runs' } } },
        ])
        .toArray();
      return agg[0]?.total || 0;
    },

    async updateBallCommentary(matchId, seq, commentary) {
      await balls.updateOne({ matchId, seq }, { $set: { commentary } });
    },

    async createPrediction(predDoc) {
      const id = await nextCounter(`pred:${predDoc.matchId}`);
      const doc: PredictionDoc = {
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
        if ((err as { code?: number }).code === 11000) {
          const dup = new Error('You have already submitted a prediction for this over') as Error & {
            code?: string;
          };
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
      const docs = await predictions
        .find(
          { matchId, cycle, innings, over, scored: false },
          { projection: { _id: 0, id: 1, userId: 1, bucket: 1 } }
        )
        .toArray();
      return docs as Array<{ id: number; userId: string; bucket: Bucket }>;
    },

    async scorePrediction(id, points) {
      await predictions.updateOne({ id }, { $set: { points, scored: true } });
    },

    async clearPredictions(matchId, userId) {
      const filter: Record<string, string> = { matchId };
      if (userId) filter.userId = userId;
      const res = await predictions.deleteMany(filter);
      return res.deletedCount || 0;
    },

    async getLeaderboard(matchId) {
      return predictions
        .aggregate<LeaderboardEntry>([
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
      const doc: ChatMessageDoc = { id, ...msgDoc };
      await chatMessages.insertOne({ ...doc });
      return doc;
    },

    async deleteChatMessage(id) {
      const res = await chatMessages.deleteOne({ id });
      return res.deletedCount > 0;
    },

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
