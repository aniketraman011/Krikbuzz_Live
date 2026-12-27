import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { OAuth2Client } from 'google-auth-library';
import type { SafeUser, Store, UserDoc } from './types';

const JWT_SECRET = process.env.JWT_SECRET || 'krikbuzz-live-dev-secret-change-in-prod';
const TOKEN_EXPIRY = '7d';

export interface AuthRequest extends Request {
  user?: SafeUser;
}

class HttpError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

export function signToken(user: SafeUser): string {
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

export function verifyToken(token: string): SafeUser {
  return jwt.verify(token, JWT_SECRET) as SafeUser;
}

function sanitizeUser(doc: UserDoc): SafeUser {
  return {
    id: doc.id,
    email: doc.email,
    name: doc.name,
    role: doc.role,
    avatar: doc.avatar || null,
    provider: doc.provider || 'local',
  };
}

export async function signup(
  store: Store,
  body: { email?: string; password?: string; name?: string }
): Promise<{ token: string; user: SafeUser }> {
  const cleanEmail = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
  const cleanName = typeof body.name === 'string' ? body.name.trim() : '';

  if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
    throw new HttpError('Valid email is required', 400);
  }
  if (typeof body.password !== 'string' || body.password.length < 6) {
    throw new HttpError('Password must be at least 6 characters', 400);
  }
  if (!cleanName) {
    throw new HttpError('Name is required', 400);
  }

  const existing = await store.findUserByEmail(cleanEmail);
  if (existing) {
    throw new HttpError('Email is already registered', 409);
  }

  const id = crypto.randomUUID();
  const passwordHash = bcrypt.hashSync(body.password, 8);
  const role = 'fan' as const;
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
    if ((err as { code?: string }).code === 'DUPLICATE') {
      throw new HttpError('Email is already registered', 409);
    }
    throw err;
  }

  const user: SafeUser = { id, email: cleanEmail, name: cleanName, role, avatar: null, provider: 'local' };
  return { token: signToken(user), user };
}

export async function login(
  store: Store,
  body: { email?: string; password?: string }
): Promise<{ token: string; user: SafeUser }> {
  const cleanEmail = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
  if (!cleanEmail || typeof body.password !== 'string') {
    throw new HttpError('Email and password are required', 400);
  }

  const doc = await store.findUserByEmail(cleanEmail);
  if (!doc) {
    throw new HttpError('Invalid email or password', 401);
  }

  if (typeof doc.passwordHash === 'string' && doc.passwordHash.startsWith('!google:')) {
    throw new HttpError('This account uses Google Sign-In. Please continue with Google.', 401);
  }

  if (!bcrypt.compareSync(body.password, doc.passwordHash)) {
    throw new HttpError('Invalid email or password', 401);
  }

  const user = sanitizeUser(doc);
  return { token: signToken(user), user };
}

export interface GoogleTokenPayload {
  sub?: string;
  email?: string;
  email_verified?: boolean;
  name?: string;
  picture?: string;
}

export type VerifyGoogleTokenFn = (
  credential: string,
  clientId: string
) => Promise<GoogleTokenPayload | undefined>;

async function defaultVerifyGoogleToken(
  credential: string,
  clientId: string
): Promise<GoogleTokenPayload | undefined> {
  const client = new OAuth2Client(clientId);
  const ticket = await client.verifyIdToken({
    idToken: credential,
    audience: clientId,
  });
  return ticket.getPayload();
}

export async function loginWithGoogle(
  store: Store,
  body: { credential?: string },
  options: { googleClientId?: string; verifyGoogleToken?: VerifyGoogleTokenFn } = {}
): Promise<{ token: string; user: SafeUser }> {
  const clientId = (options.googleClientId ?? process.env.GOOGLE_CLIENT_ID ?? '').trim();
  const verifyFn = options.verifyGoogleToken || defaultVerifyGoogleToken;

  if (!clientId) {
    throw new HttpError(
      'Google Sign-In is not configured yet. Add GOOGLE_CLIENT_ID in environment variables.',
      503
    );
  }

  if (typeof body.credential !== 'string' || !body.credential.trim()) {
    throw new HttpError('Google ID token credential is required', 400);
  }

  let payload: GoogleTokenPayload | undefined;
  try {
    payload = await verifyFn(body.credential.trim(), clientId);
  } catch (verifyErr) {
    const msg = String((verifyErr as Error).message || '');
    console.error('[Google Auth] Token verification failed:', msg);
    const hint = msg.includes('Wrong recipient')
      ? 'Google Client ID mismatch between browser and server.'
      : msg.includes('too early') || msg.includes('too late') || msg.includes('expired')
        ? 'Google token expired or system clock mismatch. Please try again.'
        : 'Invalid or expired Google Sign-In token.';
    throw new HttpError(hint, 401);
  }

  const cleanEmail = typeof payload?.email === 'string' ? payload.email.trim().toLowerCase() : '';
  if (!cleanEmail || payload?.email_verified === false) {
    throw new HttpError('Verified Google email address is required', 401);
  }

  const cleanName =
    (typeof payload?.name === 'string' && payload.name.trim()) ||
    cleanEmail.split('@')[0];
  const avatar = typeof payload?.picture === 'string' ? payload.picture : null;
  const googleId = typeof payload?.sub === 'string' ? payload.sub : null;

  let doc = await store.findUserByEmail(cleanEmail);
  if (doc) {
    const patch: Partial<Pick<UserDoc, 'avatar' | 'googleId'>> = {};
    if (avatar && doc.avatar !== avatar) patch.avatar = avatar;
    if (googleId && !doc.googleId) patch.googleId = googleId;
    if (Object.keys(patch).length > 0) {
      doc = (await store.updateUser(doc.id, patch)) || { ...doc, ...patch };
    }
    const user = sanitizeUser(doc);
    return { token: signToken(user), user };
  }

  const id = crypto.randomUUID();
  const newUser: UserDoc = {
    id,
    email: cleanEmail,
    passwordHash: `!google:${crypto.randomUUID()}`,
    name: cleanName,
    role: 'fan',
    avatar,
    googleId,
    provider: 'google',
    createdAt: Date.now(),
  };

  await store.createUser(newUser);
  const user = sanitizeUser(newUser);
  return { token: signToken(user), user };
}

export function authenticateToken(req: AuthRequest, res: Response, next: NextFunction): void {
  const authHeader = req.headers.authorization || '';
  if (!authHeader.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Missing or invalid Authorization header' });
    return;
  }
  const token = authHeader.slice(7).trim();
  try {
    req.user = verifyToken(token);
    next();
  } catch {
    res.status(401).json({ error: 'Invalid or expired token' });
  }
}

export function requireAdmin(req: AuthRequest, res: Response, next: NextFunction): void {
  if (!req.user || req.user.role !== 'admin') {
    res.status(403).json({ error: 'Admin role required' });
    return;
  }
  next();
}
