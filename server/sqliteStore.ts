import { createDatabase } from './db';
import type { BallDoc, Bucket, ChatMessageDoc, MatchDoc, Store, UserDoc } from './types';

function mapMatchRow(row: any): MatchDoc | null {
  if (!row) return null;
  return {
    id: row.id,
    title: row.title,
    teamA: row.team_a,
    teamB: row.team_b,
    teamAShort: row.team_a_short,
    teamBShort: row.team_b_short,
    oversLimit: row.overs_limit,
    status: row.status,
    currentInnings: row.current_innings,
    battingTeam: row.batting_team,
    bowlingTeam: row.bowling_team,
    target: row.target,
    cycle: row.cycle,
    updatedAt: row.updated_at,
  };
}

function mapBallRow(row: any): BallDoc | null {
  if (!row) return null;
  return {
    id: row.id,
    matchId: row.match_id,
    cycle: row.cycle,
    seq: row.seq,
    innings: row.innings,
    over: row.over_num,
    ballInOver: row.ball_in_over,
    legalBall: Boolean(row.legal_ball),
    batsman: row.batsman,
    nonStriker: row.non_striker,
    bowler: row.bowler,
    runs: row.runs,
    batRuns: row.bat_runs,
    extraRuns: row.extra_runs,
    extraType: row.extra_type,
    isWicket: Boolean(row.is_wicket),
    wicketType: row.wicket_type,
    dismissedPlayer: row.dismissed_player,
    totalRuns: row.total_runs,
    totalWickets: row.total_wickets,
    totalLegalBalls: row.total_legal_balls,
    commentary: row.commentary,
    createdAt: row.created_at,
  };
}

export function createSqliteStore(dbPath?: string): Store {
  const db = createDatabase(dbPath);

  return {
    mode: 'sqlite',

    async close() {
      db.close();
    },

    async findUserByEmail(email) {
      const row = db
        .prepare(
          `SELECT id, email, password_hash AS passwordHash, name, role, avatar, google_id AS googleId, provider, created_at AS createdAt
           FROM users WHERE email = ?`
        )
        .get(email);
      return (row as UserDoc) || null;
    },

    async createUser(userDoc) {
      try {
        db.prepare(
          `INSERT INTO users (id, email, password_hash, name, role, avatar, google_id, provider, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(
          userDoc.id,
          userDoc.email,
          userDoc.passwordHash,
          userDoc.name,
          userDoc.role,
          userDoc.avatar || null,
          userDoc.googleId || null,
          userDoc.provider || 'local',
          userDoc.createdAt
        );
        return { ...userDoc };
      } catch (err) {
        if (String((err as Error).message).includes('UNIQUE')) {
          const dup = new Error('Email is already registered') as Error & { code?: string };
          dup.code = 'DUPLICATE';
          throw dup;
        }
        throw err;
      }
    },

    async updateUser(id, patch) {
      const colMap: Record<string, string> = {
        name: 'name',
        avatar: 'avatar',
        googleId: 'google_id',
        provider: 'provider',
      };
      const sets: string[] = [];
      const vals: unknown[] = [];
      for (const [key, val] of Object.entries(patch)) {
        if (colMap[key]) {
          sets.push(`${colMap[key]} = ?`);
          vals.push(val);
        }
      }
      if (sets.length > 0) {
        vals.push(id);
        db.prepare(`UPDATE users SET ${sets.join(', ')} WHERE id = ?`).run(...vals);
      }
      const row = db
        .prepare(
          `SELECT id, email, password_hash AS passwordHash, name, role, avatar, google_id AS googleId, provider, created_at AS createdAt
           FROM users WHERE id = ?`
        )
        .get(id);
      return (row as UserDoc) || null;
    },

    async getMatch(matchId) {
      const row = db.prepare('SELECT * FROM matches WHERE id = ?').get(matchId);
      return mapMatchRow(row);
    },

    async listMatchIds() {
      return (db.prepare('SELECT id FROM matches ORDER BY id ASC').all() as Array<{ id: string }>).map(
        (r) => r.id
      );
    },

    async updateMatch(matchId, patch) {
      const colMap: Record<string, string> = {
        currentInnings: 'current_innings',
        battingTeam: 'batting_team',
        bowlingTeam: 'bowling_team',
        target: 'target',
        cycle: 'cycle',
        status: 'status',
        updatedAt: 'updated_at',
      };
      const sets: string[] = [];
      const vals: unknown[] = [];
      for (const [key, val] of Object.entries(patch)) {
        if (colMap[key]) {
          sets.push(`${colMap[key]} = ?`);
          vals.push(val);
        }
      }
      if (sets.length === 0) return;
      vals.push(matchId);
      db.prepare(`UPDATE matches SET ${sets.join(', ')} WHERE id = ?`).run(...vals);
    },

    async getMaxSeq(matchId) {
      const row = db
        .prepare('SELECT COALESCE(MAX(seq), 0) AS maxSeq FROM balls WHERE match_id = ?')
        .get(matchId) as { maxSeq: number };
      return row.maxSeq;
    },

    async nextSeq(matchId) {
      const row = db
        .prepare('SELECT COALESCE(MAX(seq), 0) AS maxSeq FROM balls WHERE match_id = ?')
        .get(matchId) as { maxSeq: number };
      return row.maxSeq + 1;
    },

    async insertBall(ballDoc) {
      const res = db
        .prepare(
          `INSERT INTO balls (
            match_id, cycle, seq, innings, over_num, ball_in_over, legal_ball,
            batsman, non_striker, bowler, runs, bat_runs, extra_runs, extra_type,
            is_wicket, wicket_type, dismissed_player, total_runs, total_wickets,
            total_legal_balls, commentary, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          ballDoc.matchId,
          ballDoc.cycle,
          ballDoc.seq,
          ballDoc.innings,
          ballDoc.over,
          ballDoc.ballInOver,
          ballDoc.legalBall ? 1 : 0,
          ballDoc.batsman,
          ballDoc.nonStriker,
          ballDoc.bowler,
          ballDoc.runs,
          ballDoc.batRuns,
          ballDoc.extraRuns,
          ballDoc.extraType,
          ballDoc.isWicket ? 1 : 0,
          ballDoc.wicketType,
          ballDoc.dismissedPlayer,
          ballDoc.totalRuns,
          ballDoc.totalWickets,
          ballDoc.totalLegalBalls,
          ballDoc.commentary,
          ballDoc.createdAt
        );
      return { ...ballDoc, id: Number(res.lastInsertRowid) };
    },

    async getBallsSince(matchId, since) {
      return db
        .prepare('SELECT * FROM balls WHERE match_id = ? AND seq > ? ORDER BY seq ASC')
        .all(matchId, since)
        .map((r: any) => mapBallRow(r)!);
    },

    async getRecentBalls(matchId, cycle, innings, limit = 12) {
      return db
        .prepare(
          `SELECT * FROM balls
           WHERE match_id = ? AND cycle = ? AND innings = ?
           ORDER BY seq DESC LIMIT ?`
        )
        .all(matchId, cycle, innings, limit)
        .map((r: any) => mapBallRow(r)!);
    },

    async getInningsBalls(matchId, cycle, innings) {
      return db
        .prepare(
          `SELECT * FROM balls
           WHERE match_id = ? AND cycle = ? AND innings = ?
           ORDER BY seq ASC`
        )
        .all(matchId, cycle, innings)
        .map((r: any) => mapBallRow(r)!);
    },

    async getCycleBalls(matchId, cycle, inningsOverride = null) {
      if (inningsOverride !== null && inningsOverride !== undefined) {
        return db
          .prepare(
            `SELECT * FROM balls
             WHERE match_id = ? AND cycle = ? AND innings = ?
             ORDER BY seq ASC`
          )
          .all(matchId, cycle, inningsOverride)
          .map((r: any) => mapBallRow(r)!);
      }
      return db
        .prepare(
          `SELECT * FROM balls
           WHERE match_id = ? AND cycle = ?
           ORDER BY seq ASC`
        )
        .all(matchId, cycle)
        .map((r: any) => mapBallRow(r)!);
    },

    async hasBallInOrAfterOver(matchId, cycle, innings, over) {
      const row = db
        .prepare(
          `SELECT 1 FROM balls
           WHERE match_id = ? AND cycle = ? AND innings = ? AND over_num >= ?
           LIMIT 1`
        )
        .get(matchId, cycle, innings, over);
      return Boolean(row);
    },

    async getOverRuns(matchId, cycle, innings, over) {
      const row = db
        .prepare(
          `SELECT COALESCE(SUM(runs), 0) AS overRuns
           FROM balls
           WHERE match_id = ? AND cycle = ? AND innings = ? AND over_num = ?`
        )
        .get(matchId, cycle, innings, over) as { overRuns: number };
      return row.overRuns;
    },

    async updateBallCommentary(matchId, seq, commentary) {
      db.prepare('UPDATE balls SET commentary = ? WHERE match_id = ? AND seq = ?').run(
        commentary,
        matchId,
        seq
      );
    },

    async createPrediction(predDoc) {
      try {
        const res = db
          .prepare(
            `INSERT INTO predictions (user_id, match_id, cycle, innings, over_num, bucket, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?)`
          )
          .run(
            predDoc.userId,
            predDoc.matchId,
            predDoc.cycle,
            predDoc.innings,
            predDoc.over,
            predDoc.bucket,
            predDoc.createdAt
          );
        return {
          id: Number(res.lastInsertRowid),
          userId: predDoc.userId,
          matchId: predDoc.matchId,
          cycle: predDoc.cycle,
          innings: predDoc.innings,
          over: predDoc.over,
          bucket: predDoc.bucket,
          scored: false,
          points: null,
          createdAt: predDoc.createdAt,
        };
      } catch (err) {
        if (String((err as Error).message).includes('UNIQUE')) {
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
      return db
        .prepare(
          `SELECT id, innings, over_num AS over, bucket, points, scored, created_at AS createdAt
           FROM predictions
           WHERE user_id = ? AND match_id = ? AND cycle = ?
           ORDER BY innings DESC, over_num DESC`
        )
        .all(userId, matchId, cycle)
        .map((r: any) => ({ ...r, scored: Boolean(r.scored) }));
    },

    async getPendingPredictionsForOver(matchId, cycle, innings, over) {
      return db
        .prepare(
          `SELECT id, user_id AS userId, bucket FROM predictions
           WHERE match_id = ? AND cycle = ? AND innings = ? AND over_num = ? AND scored = 0`
        )
        .all(matchId, cycle, innings, over) as Array<{ id: number; userId: string; bucket: Bucket }>;
    },

    async scorePrediction(id, points) {
      db.prepare('UPDATE predictions SET points = ?, scored = 1 WHERE id = ?').run(points, id);
    },

    async getLeaderboard(matchId) {
      return db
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
        .all(matchId);
    },

    async getRecentChatMessages(matchId, limit = 50) {
      return (
        db
          .prepare(
            `SELECT id, match_id AS matchId, user_id AS userId, user_name AS userName, user_role AS userRole, text, created_at AS createdAt
             FROM chat_messages
             WHERE match_id = ?
             ORDER BY id DESC LIMIT ?`
          )
          .all(matchId, limit) as ChatMessageDoc[]
      ).reverse();
    },

    async createChatMessage(msgDoc) {
      const res = db
        .prepare(
          `INSERT INTO chat_messages (match_id, user_id, user_name, user_role, text, created_at)
           VALUES (?, ?, ?, ?, ?, ?)`
        )
        .run(
          msgDoc.matchId,
          msgDoc.userId,
          msgDoc.userName,
          msgDoc.userRole,
          msgDoc.text,
          msgDoc.createdAt
        );
      return { id: Number(res.lastInsertRowid), ...msgDoc };
    },

    async upsertInningsSummary({ matchId, cycle, innings, summary, createdAt }) {
      db.prepare(
        `INSERT OR REPLACE INTO innings_summaries (match_id, cycle, innings, summary_json, created_at)
         VALUES (?, ?, ?, ?, ?)`
      ).run(matchId, cycle, innings, JSON.stringify(summary), createdAt);
    },

    async getInningsSummaries(matchId, cycle) {
      return db
        .prepare(
          `SELECT innings, summary_json FROM innings_summaries
           WHERE match_id = ? AND cycle = ? ORDER BY innings ASC`
        )
        .all(matchId, cycle)
        .map((r: any) => ({ innings: r.innings, ...JSON.parse(r.summary_json) }));
    },
  };
}
