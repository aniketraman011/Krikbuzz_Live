const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const crypto = require('node:crypto');
const { OAuth2Client } = require('google-auth-library');

const JWT_SECRET = process.env.JWT_SECRET || 'krikbuzz-live-dev-secret-change-in-prod';
const TOKEN_EXPIRY = '7d';

function signToken(user) {
  return jwt.sign(
    {
      id: user.id,
      email: user.email,
      name: user.name,
      role: user.role,
      avatar: user.avatar || null,
      provider: user.provider || 'local',
    },
    JWT_SECRET,
    { expiresIn: TOKEN_EXPIRY }
  );
}

function verifyToken(token) {
  return jwt.verify(token, JWT_SECRET);
}

function sanitizeUser(doc) {
  return {
    id: doc.id,
    email: doc.email,
    name: doc.name,
    role: doc.role,
    avatar: doc.avatar || null,
    provider: doc.provider || 'local',
  };
}

async function signup(store, { email, password, name }) {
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

  const existing = await store.findUserByEmail(cleanEmail);
  if (existing) {
    const err = new Error('Email is already registered');
    err.status = 409;
    throw err;
  }

  const id = crypto.randomUUID();
  const passwordHash = bcrypt.hashSync(password, 8);
  const role = 'fan'; // Always enforce 'fan' on public signup
  const createdAt = Date.now();

  try {
    await store.createUser({
      id,
      email: cleanEmail,
      passwordHash,
      name: cleanName,
      role,
      avatar: null,
      googleId: null,
      provider: 'local',
      createdAt,
    });
  } catch (err) {
    if (err.code === 'DUPLICATE') {
      const dup = new Error('Email is already registered');
      dup.status = 409;
      throw dup;
    }
    throw err;
  }

  const user = { id, email: cleanEmail, name: cleanName, role, avatar: null, provider: 'local' };
  return { token: signToken(user), user };
}

async function login(store, { email, password }) {
  const cleanEmail = typeof email === 'string' ? email.trim().toLowerCase() : '';
  if (!cleanEmail || typeof password !== 'string') {
    const err = new Error('Email and password are required');
    err.status = 400;
    throw err;
  }

  const doc = await store.findUserByEmail(cleanEmail);
  if (!doc) {
    const err = new Error('Invalid email or password');
    err.status = 401;
    throw err;
  }

  if (typeof doc.passwordHash === 'string' && doc.passwordHash.startsWith('!google:')) {
    const err = new Error('This account uses Google Sign-In. Please continue with Google.');
    err.status = 401;
    throw err;
  }

  if (!bcrypt.compareSync(password, doc.passwordHash)) {
    const err = new Error('Invalid email or password');
    err.status = 401;
    throw err;
  }

  const user = sanitizeUser(doc);
  return { token: signToken(user), user };
}

async function defaultVerifyGoogleToken(credential, clientId) {
  const client = new OAuth2Client(clientId);
  const ticket = await client.verifyIdToken({
    idToken: credential,
    audience: clientId,
  });
  return ticket.getPayload();
}

async function loginWithGoogle(store, { credential }, options = {}) {
  const clientId = (options.googleClientId ?? process.env.GOOGLE_CLIENT_ID ?? '').trim();
  const verifyFn = options.verifyGoogleToken || defaultVerifyGoogleToken;

  if (!clientId) {
    const err = new Error(
      'Google Sign-In is not configured yet. Add GOOGLE_CLIENT_ID to .env and restart the server.'
    );
    err.status = 503;
    throw err;
  }

  if (typeof credential !== 'string' || !credential.trim()) {
    const err = new Error('Google ID token credential is required');
    err.status = 400;
    throw err;
  }

  let payload;
  try {
    payload = await verifyFn(credential.trim(), clientId);
  } catch (verifyErr) {
    console.error('[Google Auth] Token verification failed:', verifyErr.message);
    const msg = String(verifyErr.message || '');
    const hint = msg.includes('Wrong recipient')
      ? 'Google Client ID mismatch between browser and server (.env).'
      : msg.includes('too early') || msg.includes('too late') || msg.includes('expired')
        ? 'Google token expired or system clock mismatch. Please try again.'
        : 'Invalid or expired Google Sign-In token.';
    const err = new Error(hint);
    err.status = 401;
    throw err;
  }

  const cleanEmail = typeof payload?.email === 'string' ? payload.email.trim().toLowerCase() : '';
  if (!cleanEmail || payload?.email_verified === false) {
    const err = new Error('Verified Google email address is required');
    err.status = 401;
    throw err;
  }

  const cleanName =
    (typeof payload?.name === 'string' && payload.name.trim()) ||
    cleanEmail.split('@')[0];
  const avatar = typeof payload?.picture === 'string' ? payload.picture : null;
  const googleId = typeof payload?.sub === 'string' ? payload.sub : null;

  let doc = await store.findUserByEmail(cleanEmail);
  if (doc) {
    const patch = {};
    if (avatar && doc.avatar !== avatar) patch.avatar = avatar;
    if (googleId && !doc.googleId) patch.googleId = googleId;
    if (Object.keys(patch).length > 0 && typeof store.updateUser === 'function') {
      doc = (await store.updateUser(doc.id, patch)) || { ...doc, ...patch };
    }
    const user = sanitizeUser(doc);
    return { token: signToken(user), user };
  }

  const id = crypto.randomUUID();
  const role = 'fan'; // Always enforce 'fan' on public Google signup
  const createdAt = Date.now();
  const newUser = {
    id,
    email: cleanEmail,
    passwordHash: `!google:${crypto.randomUUID()}`,
    name: cleanName,
    role,
    avatar,
    googleId,
    provider: 'google',
    createdAt,
  };

  await store.createUser(newUser);
  const user = sanitizeUser(newUser);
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
  loginWithGoogle,
  signToken,
  verifyToken,
  authenticateToken,
  requireAdmin,
};
