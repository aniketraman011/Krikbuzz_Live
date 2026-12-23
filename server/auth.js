const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const crypto = require('node:crypto');

const JWT_SECRET = process.env.JWT_SECRET || 'krikbuzz-live-dev-secret-change-in-prod';
const TOKEN_EXPIRY = '7d';

function signToken(user) {
  return jwt.sign(
    { id: user.id, email: user.email, name: user.name, role: user.role },
    JWT_SECRET,
    { expiresIn: TOKEN_EXPIRY }
  );
}

function verifyToken(token) {
  return jwt.verify(token, JWT_SECRET);
}

function sanitizeUser(row) {
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    role: row.role,
  };
}

function signup(db, { email, password, name }) {
  const cleanEmail = typeof email === 'string' ? email.trim().toLowerCase() : '';
  const cleanName = typeof name === 'string' ? name.trim() : '';

  if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
    const err = new Error('Valid email is required');
    err.status = 400;
    throw err;
  }
  if (typeof password !== 'string' || password.length < 6) {
    const err = new Error('Password must be at least 6 characters');
    err.status = 400;
    throw err;
  }
  if (!cleanName) {
    const err = new Error('Name is required');
    err.status = 400;
    throw err;
  }

  const existing = db.prepare('SELECT id FROM users WHERE email = ?').get(cleanEmail);
  if (existing) {
    const err = new Error('Email is already registered');
    err.status = 409;
    throw err;
  }

  const id = crypto.randomUUID();
  const passwordHash = bcrypt.hashSync(password, 8);
  const role = 'fan'; // Always enforce 'fan' on public signup
  const now = Date.now();

  db.prepare(
    'INSERT INTO users (id, email, password_hash, name, role, created_at) VALUES (?, ?, ?, ?, ?, ?)'
  ).run(id, cleanEmail, passwordHash, cleanName, role, now);

  const user = { id, email: cleanEmail, name: cleanName, role };
  return { token: signToken(user), user };
}

function login(db, { email, password }) {
  const cleanEmail = typeof email === 'string' ? email.trim().toLowerCase() : '';
  if (!cleanEmail || typeof password !== 'string') {
    const err = new Error('Email and password are required');
    err.status = 400;
    throw err;
  }

  const row = db
    .prepare('SELECT id, email, password_hash, name, role FROM users WHERE email = ?')
    .get(cleanEmail);

  if (!row || !bcrypt.compareSync(password, row.password_hash)) {
    const err = new Error('Invalid email or password');
    err.status = 401;
    throw err;
  }

  const user = sanitizeUser(row);
  return { token: signToken(user), user };
}

function authenticateToken(req, res, next) {
  const authHeader = req.headers.authorization || '';
  if (!authHeader.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Missing or invalid Authorization header' });
  }
  const token = authHeader.slice(7).trim();
  try {
    req.user = verifyToken(token);
    return next();
  } catch {
    return res.status(401).json({ error: 'Invalid or expired token' });
  }
}

function requireAdmin(req, res, next) {
  if (!req.user || req.user.role !== 'admin') {
    return res.status(403).json({ error: 'Admin role required' });
  }
  return next();
}

module.exports = {
  signup,
  login,
  signToken,
  verifyToken,
  authenticateToken,
  requireAdmin,
};
