import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import type { DecodedIdToken } from 'firebase-admin/auth';
import { db } from './db.ts';
import { verifyFirebaseIdToken } from './firebaseAdmin.ts';

export interface AuthUser {
  id: number;
  firebase_uid: string;
  username: string;
  email: string;
  display_name: string;
  avatar_url: string;
  bio: string;
  favorite_genres: string[];
  preferences: {
    spoilerFreeAI: boolean;
    discoverView: 'grid' | 'list';
  };
  role: string;
  created_at: string;
}

export interface AuthenticatedRequest extends Request {
  user?: AuthUser;
  firebaseUser?: DecodedIdToken;
}

export class AuthSyncConflictError extends Error {
  statusCode: number;
  constructor(message: string, statusCode = 409) {
    super(message);
    this.name = 'AuthSyncConflictError';
    this.statusCode = statusCode;
  }
}

const USERNAME_REGEX = /^[a-zA-Z0-9_]{3,24}$/;
const ADMIN_EMAIL = 'navinpari9@gmail.com';

export function isValidUsername(username: string): boolean {
  return USERNAME_REGEX.test(username);
}

export function extractBearerToken(req: Request): string | null {
  const authHeader = req.headers.authorization;
  if (typeof authHeader === 'string' && authHeader.startsWith('Bearer ')) {
    const token = authHeader.slice(7).trim();
    if (token.length > 0) return token;
  }
  return null;
}

export function serializeUser(row: Record<string, unknown>): AuthUser {
  let favoriteGenres: string[] = [];
  try {
    const parsed = JSON.parse(String(row.favorite_genres || '[]'));
    if (Array.isArray(parsed)) favoriteGenres = parsed.filter((g) => typeof g === 'string');
  } catch {
    favoriteGenres = [];
  }

  let preferences: AuthUser['preferences'] = { spoilerFreeAI: true, discoverView: 'grid' };
  try {
    const parsed = JSON.parse(String(row.preferences || '{}'));
    preferences = {
      spoilerFreeAI: parsed.spoilerFreeAI !== false,
      discoverView: parsed.discoverView === 'list' ? 'list' : 'grid',
    };
  } catch {
    preferences = { spoilerFreeAI: true, discoverView: 'grid' };
  }

  return {
    id: Number(row.id),
    firebase_uid: String(row.firebase_uid || ''),
    username: String(row.username),
    email: String(row.email),
    display_name: String(row.display_name),
    avatar_url: String(row.avatar_url || ''),
    bio: String(row.bio || ''),
    favorite_genres: favoriteGenres,
    preferences,
    role: String(row.role || 'user'),
    created_at: String(row.created_at),
  };
}

function generateUniqueUsername(baseSource: string): string {
  const sanitized = baseSource
    .toLowerCase()
    .replace(/[^a-z0-9_]/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_|_$/g, '')
    .slice(0, 18);

  const base = sanitized.length >= 3 ? sanitized : `fan_${sanitized || 'user'}`;
  const existsStmt = db.prepare('SELECT 1 FROM users WHERE username = ?');

  if (!existsStmt.get(base)) {
    return base;
  }

  for (let i = 0; i < 12; i += 1) {
    const suffix = crypto.randomInt(100, 9999);
    const candidate = `${base.slice(0, 18)}_${suffix}`.slice(0, 24);
    if (!existsStmt.get(candidate)) {
      return candidate;
    }
  }

  return `fan_${crypto.randomBytes(4).toString('hex')}`;
}

export function syncFirebaseUser(
  decoded: DecodedIdToken,
  preferred?: { username?: string; displayName?: string }
): AuthUser {
  const uid = decoded.uid;
  const email = (decoded.email || `${uid}@firebase.local`).trim().toLowerCase();
  const decodedName = typeof decoded.name === 'string' ? decoded.name.trim().slice(0, 48) : '';
  const decodedPicture = typeof decoded.picture === 'string' ? validateSafeUrl(decoded.picture) : '';

  const requestedUsername =
    typeof preferred?.username === 'string' ? preferred.username.trim() : '';
  const requestedDisplay =
    typeof preferred?.displayName === 'string' ? preferred.displayName.trim().slice(0, 48) : '';

  if (requestedUsername && !isValidUsername(requestedUsername)) {
    throw new AuthSyncConflictError(
      'Username must be 3–24 characters using letters, numbers, or underscores.',
      400
    );
  }

  const syncTx = db.transaction((): AuthUser => {
    // 1. Lookup by verified Firebase UID
    const byUid = db
      .prepare('SELECT * FROM users WHERE firebase_uid = ?')
      .get(uid) as Record<string, unknown> | undefined;

    if (byUid) {
      let nextUsername = String(byUid.username);
      let nextDisplay = String(byUid.display_name);
      let nextAvatar = String(byUid.avatar_url || '');
      let nextEmail = String(byUid.email);

      if (requestedUsername && requestedUsername.toLowerCase() !== nextUsername.toLowerCase()) {
        const collision = db
          .prepare('SELECT id FROM users WHERE username = ? AND id != ?')
          .get(requestedUsername, byUid.id);
        if (collision) {
          throw new AuthSyncConflictError('That username is already taken. Please choose another.', 409);
        }
        nextUsername = requestedUsername;
      }

      if (requestedDisplay) {
        nextDisplay = requestedDisplay;
      }

      if (!nextAvatar && decodedPicture) {
        nextAvatar = decodedPicture;
      }

      if (decoded.email && email !== nextEmail.toLowerCase()) {
        const emailCollision = db
          .prepare('SELECT id FROM users WHERE email = ? AND id != ?')
          .get(email, byUid.id);
        if (!emailCollision) {
          nextEmail = email;
        }
      }

      const tokenHasAdminClaim =
        decoded.admin === true ||
        decoded.role === 'admin' ||
        (email === ADMIN_EMAIL && decoded.email_verified !== false);
      const nextRole = tokenHasAdminClaim ? 'admin' : String(byUid.role || 'user');

      if (
        nextUsername !== byUid.username ||
        nextDisplay !== byUid.display_name ||
        nextAvatar !== (byUid.avatar_url || '') ||
        nextEmail !== byUid.email ||
        nextRole !== String(byUid.role || 'user')
      ) {
        db.prepare(
          `UPDATE users
           SET username = ?, display_name = ?, avatar_url = ?, email = ?, role = ?
           WHERE id = ?`
        ).run(nextUsername, nextDisplay, nextAvatar, nextEmail, nextRole, byUid.id);

        if (nextUsername !== byUid.username || nextDisplay !== byUid.display_name) {
          db.prepare('UPDATE posts SET author_name = ?, author_username = ? WHERE user_id = ?').run(
            nextDisplay,
            nextUsername,
            byUid.id
          );
          db.prepare(
            'UPDATE comments SET author_name = ?, author_username = ? WHERE user_id = ?'
          ).run(nextDisplay, nextUsername, byUid.id);
        }
      }

      const refreshed = db
        .prepare('SELECT * FROM users WHERE id = ?')
        .get(byUid.id) as Record<string, unknown>;
      return serializeUser(refreshed);
    }

    // 2. Migrate an existing pre-Firebase SQLite account with the same email (preserving all data & ownership)
    if (decoded.email) {
      const legacyByEmail = db
        .prepare('SELECT * FROM users WHERE email = ?')
        .get(email) as Record<string, unknown> | undefined;

      if (legacyByEmail) {
        const existingUid = legacyByEmail.firebase_uid ? String(legacyByEmail.firebase_uid) : '';
        if (existingUid && existingUid !== uid) {
          throw new AuthSyncConflictError(
            'This email is already linked to another ANIMEVERSE account.',
            409
          );
        }

        const nextAvatar = String(legacyByEmail.avatar_url || '') || decodedPicture;
        const nextDisplay =
          requestedDisplay || String(legacyByEmail.display_name) || decodedName || String(legacyByEmail.username);

        db.prepare(
          'UPDATE users SET firebase_uid = ?, display_name = ?, avatar_url = ?, password_hash = ? WHERE id = ?'
        ).run(uid, nextDisplay, nextAvatar, '', legacyByEmail.id);

        const migrated = db
          .prepare('SELECT * FROM users WHERE id = ?')
          .get(legacyByEmail.id) as Record<string, unknown>;
        return serializeUser(migrated);
      }
    }

    // 3. Create new ANIMEVERSE profile linked to Firebase UID
    let finalUsername = requestedUsername;
    if (finalUsername) {
      const taken = db.prepare('SELECT id FROM users WHERE username = ?').get(finalUsername);
      if (taken) {
        throw new AuthSyncConflictError('That username is already taken. Please choose another.', 409);
      }
    } else {
      const emailPrefix = email.includes('@') ? email.split('@')[0] : uid.slice(0, 12);
      finalUsername = generateUniqueUsername(decodedName || emailPrefix);
    }

    const finalDisplay = requestedDisplay || decodedName || finalUsername;
    const tokenHasAdminClaim =
      decoded.admin === true ||
      decoded.role === 'admin' ||
      (email === ADMIN_EMAIL && decoded.email_verified !== false);
    const role = tokenHasAdminClaim ? 'admin' : 'user';

    const insertResult = db
      .prepare(
        `INSERT INTO users (firebase_uid, username, email, password_hash, display_name, avatar_url, role)
         VALUES (?, ?, ?, '', ?, ?, ?)`
      )
      .run(uid, finalUsername, email, finalDisplay, decodedPicture, role);

    const created = db
      .prepare('SELECT * FROM users WHERE id = ?')
      .get(insertResult.lastInsertRowid) as Record<string, unknown>;

    return serializeUser(created);
  });

  return syncTx();
}

export async function optionalAuth(
  req: AuthenticatedRequest,
  _res: Response,
  next: NextFunction
): Promise<void> {
  const token = extractBearerToken(req);
  if (!token) {
    next();
    return;
  }

  try {
    const decoded = await verifyFirebaseIdToken(token);
    req.firebaseUser = decoded;
    req.user = syncFirebaseUser(decoded);
  } catch {
    // Unverified or expired token on an optional route: proceed as guest
  }

  next();
}

export async function requireAuth(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): Promise<void> {
  const token = extractBearerToken(req);
  if (!token) {
    res.status(401).json({ error: 'Authentication required. Please sign in.' });
    return;
  }

  try {
    const decoded = await verifyFirebaseIdToken(token);
    req.firebaseUser = decoded;
    req.user = syncFirebaseUser(decoded);
    next();
  } catch (err) {
    if (err instanceof AuthSyncConflictError) {
      res.status(err.statusCode).json({ error: err.message });
      return;
    }

    const code =
      err && typeof err === 'object' && 'code' in err ? String((err as { code: unknown }).code) : '';
    if (code === 'auth/id-token-expired') {
      res.status(401).json({ error: 'Your session expired. Please sign in again.' });
      return;
    }

    res.status(401).json({ error: 'Invalid or expired authentication token. Please sign in again.' });
  }
}

export function isAdminUser(user?: AuthUser | null): boolean {
  if (!user) return false;
  return user.role === 'admin' || user.role === 'moderator';
}

export function isVerifiedAdminRequest(req: AuthenticatedRequest): boolean {
  // Never trust client-supplied admin flags in req.body/req.query/req.headers.
  // Only trust server-verified Firebase ID token claims and server-side SQLite user roles.
  if (!req.user || !req.firebaseUser) return false;
  if (isAdminUser(req.user)) return true;
  return req.firebaseUser.admin === true || req.firebaseUser.role === 'admin';
}

export function requireAdmin(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): void {
  if (!req.user || !req.firebaseUser) {
    res.status(401).json({ error: 'Authentication required. Please sign in.' });
    return;
  }
  if (!isVerifiedAdminRequest(req)) {
    res.status(403).json({ error: 'Administrator privileges are required for this action.' });
    return;
  }
  next();
}

export function validateSafeUrl(url: string): string {
  const trimmed = url.trim();
  if (!trimmed) return '';
  if (trimmed.startsWith('/src/assets/')) return trimmed;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.toString();
    }
  } catch {
    return '';
  }
  return '';
}
