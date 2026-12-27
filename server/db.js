const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const bcrypt = require('bcryptjs');
const crypto = require('node:crypto');

function createDatabase(dbPath = process.env.DB_PATH || path.join(__dirname, '..', 'data', 'krikbuzz.db')) {
  if (dbPath !== ':memory:') {
    const dir = path.dirname(path.resolve(dbPath));
    fs.mkdirSync(dir, { recursive: true });
  }

  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA busy_timeout = 5000;');
  db.exec('PRAGMA foreign_keys = ON;');

  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      email TEXT UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      name TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'fan' CHECK(role IN ('fan', 'admin')),
      avatar TEXT,
      google_id TEXT,
      provider TEXT NOT NULL DEFAULT 'local',
      created_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS matches (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      team_a TEXT NOT NULL,
      team_b TEXT NOT NULL,
      team_a_short TEXT NOT NULL,
      team_b_short TEXT NOT NULL,
      overs_limit INTEGER NOT NULL DEFAULT 20,
      status TEXT NOT NULL DEFAULT 'live',
      current_innings INTEGER NOT NULL DEFAULT 1,
      batting_team TEXT NOT NULL,
      bowling_team TEXT NOT NULL,
      target INTEGER,
      cycle INTEGER NOT NULL DEFAULT 1,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS balls (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      match_id TEXT NOT NULL,
      cycle INTEGER NOT NULL DEFAULT 1,
      seq INTEGER NOT NULL,
      innings INTEGER NOT NULL,
      over_num INTEGER NOT NULL,
      ball_in_over INTEGER NOT NULL,
      legal_ball INTEGER NOT NULL DEFAULT 1,
      batsman TEXT NOT NULL,
      non_striker TEXT NOT NULL,
      bowler TEXT NOT NULL,
      runs INTEGER NOT NULL DEFAULT 0,
      bat_runs INTEGER NOT NULL DEFAULT 0,
      extra_runs INTEGER NOT NULL DEFAULT 0,
      extra_type TEXT,
      is_wicket INTEGER NOT NULL DEFAULT 0,
      wicket_type TEXT,
      dismissed_player TEXT,
      total_runs INTEGER NOT NULL,
      total_wickets INTEGER NOT NULL,
      total_legal_balls INTEGER NOT NULL,
      commentary TEXT,
      created_at INTEGER NOT NULL,
      UNIQUE(match_id, seq)
    );

    CREATE INDEX IF NOT EXISTS idx_balls_match_seq ON balls(match_id, seq);
    CREATE INDEX IF NOT EXISTS idx_balls_match_cycle_innings ON balls(match_id, cycle, innings, over_num);

    CREATE TABLE IF NOT EXISTS predictions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id TEXT NOT NULL,
      match_id TEXT NOT NULL,
      cycle INTEGER NOT NULL DEFAULT 1,
      innings INTEGER NOT NULL,
      over_num INTEGER NOT NULL,
      bucket TEXT NOT NULL CHECK(bucket IN ('0-5', '6-10', '11+')),
      points INTEGER,
      scored INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      UNIQUE(user_id, match_id, cycle, innings, over_num)
    );

    CREATE INDEX IF NOT EXISTS idx_predictions_match ON predictions(match_id, cycle, innings, over_num);

    CREATE TABLE IF NOT EXISTS chat_messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      match_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      user_name TEXT NOT NULL,
      user_role TEXT NOT NULL DEFAULT 'fan',
      text TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_chat_match ON chat_messages(match_id, id DESC);

    CREATE TABLE IF NOT EXISTS innings_summaries (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      match_id TEXT NOT NULL,
      cycle INTEGER NOT NULL DEFAULT 1,
      innings INTEGER NOT NULL,
      summary_json TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      UNIQUE(match_id, cycle, innings)
    );
  `);

  // Safely add Google auth columns on existing SQLite DBs created before this change
  const userCols = new Set(db.prepare('PRAGMA table_info(users)').all().map((c) => c.name));
  if (!userCols.has('avatar')) db.exec('ALTER TABLE users ADD COLUMN avatar TEXT;');
  if (!userCols.has('google_id')) db.exec('ALTER TABLE users ADD COLUMN google_id TEXT;');
  if (!userCols.has('provider')) db.exec("ALTER TABLE users ADD COLUMN provider TEXT NOT NULL DEFAULT 'local';");

  seedDefaults(db);
  return db;
}

function seedDefaults(db) {
  const now = Date.now();

  // Seed demo match if not present
  const existingMatch = db.prepare('SELECT id FROM matches WHERE id = ?').get('demo');
  if (!existingMatch) {
    db.prepare(`
      INSERT INTO matches (id, title, team_a, team_b, team_a_short, team_b_short, overs_limit, status, current_innings, batting_team, bowling_team, target, cycle, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      'demo',
      'India vs Australia · T20 Live',
      'India',
      'Australia',
      'IND',
      'AUS',
      20,
      'live',
      1,
      'India',
      'Australia',
      null,
      1,
      now
    );
  }

  // Seed default admin account for testing/demo
  const adminEmail = 'admin@krikbuzz.live';
  const existingAdmin = db.prepare('SELECT id FROM users WHERE email = ?').get(adminEmail);
  if (!existingAdmin) {
    const hash = bcrypt.hashSync('admin123', 8);
    db.prepare(`
      INSERT INTO users (id, email, password_hash, name, role, created_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(crypto.randomUUID(), adminEmail, hash, 'Match Admin', 'admin', now);
  }
}

module.exports = { createDatabase };
