import crypto from 'crypto';
import { query } from './db.js';

const SESSION_COOKIE_NAME = 'srb_admin_session';
const SESSION_TTL_MS = 8 * 60 * 60 * 1000; // 8 hours
const RATE_LIMIT_WINDOW_MS = 15 * 60 * 1000; // 15 minutes
const RATE_LIMIT_MAX_ATTEMPTS = 5;
const CLOCK_SKEW_TOLERANCE_MS = 60 * 1000; // 1 minute

export function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(String(password), salt, 64).toString('hex');
  return `scrypt:${salt}:${derived}`;
}

export function verifyPassword(password, storedHash) {
  if (!password || !storedHash || typeof storedHash !== 'string') return false;
  const parts = storedHash.split(':');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const [, salt, keyHex] = parts;
  if (!salt || !keyHex || keyHex.length % 2 !== 0) return false;
  try {
    const expected = Buffer.from(keyHex, 'hex');
    if (expected.length === 0) return false;
    const actual = crypto.scryptSync(String(password), salt, expected.length);
    return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
  } catch {
    return false;
  }
}

export function hashIdentifier(value) {
  return crypto.createHash('sha256').update(String(value || '')).digest('hex');
}

// Cache derived hash for ADMIN_PASSWORD so we don't re-salt on every login attempt
let cachedEnvHash = null;
let cachedPlainRef = null;

export function normalizeUsername(value) {
  return String(value || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
}

export function resolveAuthConfig() {
  const username = (process.env.ADMIN_USERNAME || '').trim();
  const displayName = (process.env.ADMIN_DISPLAY_NAME || 'Sateesh Kumar').trim();
  const envHash = (process.env.ADMIN_PASSWORD_HASH || '').trim();
  const plainPassword = process.env.ADMIN_PASSWORD || '';
  const sessionSecret = (process.env.SESSION_SECRET || '').trim();

  let passwordHash = envHash;
  if (!passwordHash && plainPassword) {
    if (cachedPlainRef !== plainPassword || !cachedEnvHash) {
      cachedEnvHash = hashPassword(plainPassword);
      cachedPlainRef = plainPassword;
    }
    passwordHash = cachedEnvHash;
  }

  return {
    configured: Boolean(username && passwordHash && sessionSecret),
    username,
    displayName,
    passwordHash,
    sessionSecret
  };
}

export function safeCompareStrings(a, b) {
  const bufA = Buffer.from(String(a || ''), 'utf8');
  const bufB = Buffer.from(String(b || ''), 'utf8');
  if (bufA.length !== bufB.length) {
    const dummy = Buffer.alloc(bufA.length);
    crypto.timingSafeEqual(bufA, dummy);
    return false;
  }
  return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * Deletes expired rows from auth_rate_limits and revoked_sessions.
 * Safe to call opportunistically on login/logout across serverless instances.
 */
export async function cleanupExpiredAuthRecords() {
  await Promise.all([
    query(`DELETE FROM auth_rate_limits WHERE window_reset_at <= now()`),
    query(`DELETE FROM revoked_sessions WHERE expires_at <= now()`)
  ]);
}

/**
 * Atomically checks and increments the persistent failed-login counter in PostgreSQL.
 * Prevents race conditions across concurrent requests and multiple serverless instances.
 * Call before scryptSync so locked-out clients cannot exhaust CPU.
 * On successful login, call clearFailedLogins(ip).
 */
export async function consumeRateLimit(ip, scope = 'login-ip') {
  const rateKey = hashIdentifier(`${scope}:${String(ip || 'unknown').trim().toLowerCase()}`);
  const rows = await query(
    `INSERT INTO auth_rate_limits (rate_key, attempt_count, window_reset_at)
     VALUES ($1, 1, now() + ($2::double precision * interval '1 millisecond'))
     ON CONFLICT (rate_key) DO UPDATE SET
       attempt_count = CASE
         WHEN auth_rate_limits.window_reset_at <= now() THEN 1
         ELSE auth_rate_limits.attempt_count + 1
       END,
       window_reset_at = CASE
         WHEN auth_rate_limits.window_reset_at <= now() THEN now() + ($2::double precision * interval '1 millisecond')
         ELSE auth_rate_limits.window_reset_at
       END
     RETURNING attempt_count, window_reset_at`,
    [rateKey, RATE_LIMIT_WINDOW_MS]
  );

  const row = rows[0];
  const count = Number(row?.attempt_count || 1);
  const resetAtMs = row?.window_reset_at ? new Date(row.window_reset_at).getTime() : Date.now() + RATE_LIMIT_WINDOW_MS;
  const retryAfterSec = Math.max(1, Math.ceil((resetAtMs - Date.now()) / 1000));

  if (count > RATE_LIMIT_MAX_ATTEMPTS) {
    return { allowed: false, remaining: 0, retryAfterSec, attemptCount: count };
  }
  return {
    allowed: true,
    remaining: Math.max(0, RATE_LIMIT_MAX_ATTEMPTS - count),
    retryAfterSec: 0,
    attemptCount: count
  };
}

export async function checkRateLimit(ip) {
  const rateKey = hashIdentifier(`login-ip:${String(ip || 'unknown').trim().toLowerCase()}`);
  const rows = await query(
    `SELECT attempt_count, window_reset_at FROM auth_rate_limits WHERE rate_key = $1 LIMIT 1`,
    [rateKey]
  );
  if (rows.length === 0) {
    return { allowed: true, remaining: RATE_LIMIT_MAX_ATTEMPTS, retryAfterSec: 0 };
  }
  const resetAtMs = new Date(rows[0].window_reset_at).getTime();
  if (Date.now() >= resetAtMs) {
    return { allowed: true, remaining: RATE_LIMIT_MAX_ATTEMPTS, retryAfterSec: 0 };
  }
  const count = Number(rows[0].attempt_count || 0);
  if (count >= RATE_LIMIT_MAX_ATTEMPTS) {
    return {
      allowed: false,
      remaining: 0,
      retryAfterSec: Math.max(1, Math.ceil((resetAtMs - Date.now()) / 1000))
    };
  }
  return {
    allowed: true,
    remaining: RATE_LIMIT_MAX_ATTEMPTS - count,
    retryAfterSec: 0
  };
}

export async function recordFailedLogin(ip) {
  return consumeRateLimit(ip);
}

export async function clearFailedLogins(ip, scope = 'login-ip') {
  const rateKey = hashIdentifier(`${scope}:${String(ip || 'unknown').trim().toLowerCase()}`);
  await query(`DELETE FROM auth_rate_limits WHERE rate_key = $1`, [rateKey]);
}

function signPayload(payloadB64, secret) {
  return crypto.createHmac('sha256', secret).update(payloadB64).digest('base64url');
}

export function createSessionToken(username, secret, displayName = 'Sateesh Kumar') {
  const now = Date.now();
  const payload = {
    sub: username,
    displayName,
    iat: now,
    exp: now + SESSION_TTL_MS,
    jti: crypto.randomBytes(16).toString('base64url')
  };
  const payloadB64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = signPayload(payloadB64, secret);
  return `${payloadB64}.${sig}`;
}

function verifySessionTokenSignature(token, secret) {
  if (!token || !secret || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [payloadB64, sig] = parts;
  if (!payloadB64 || !sig) return null;
  const expectedSig = signPayload(payloadB64, secret);
  if (!safeCompareStrings(sig, expectedSig)) return null;
  try {
    const payload = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
    if (!payload || typeof payload !== 'object') return null;
    if (typeof payload.sub !== 'string' || !payload.sub.trim()) return null;
    if (typeof payload.jti !== 'string' || payload.jti.length < 16) return null;
    if (typeof payload.iat !== 'number' || typeof payload.exp !== 'number') return null;
    if (!Number.isFinite(payload.iat) || !Number.isFinite(payload.exp)) return null;
    const now = Date.now();
    if (payload.iat > now + CLOCK_SKEW_TOLERANCE_MS) return null;
    if (payload.exp <= payload.iat || now > payload.exp) return null;
    if (payload.exp - payload.iat > SESSION_TTL_MS + CLOCK_SKEW_TOLERANCE_MS) return null;
    return payload;
  } catch {
    return null;
  }
}

/**
 * Verifies the token signature BEFORE storing its hashed JTI in PostgreSQL,
 * preventing unauthenticated callers from flooding revoked_sessions.
 */
export async function revokeSessionToken(token, secret) {
  const payload = verifySessionTokenSignature(token, secret);
  if (!payload) return false;
  const jtiHash = hashIdentifier(`jti:${payload.jti}`);
  await query(
    `INSERT INTO revoked_sessions (jti_hash, expires_at)
     VALUES ($1, to_timestamp($2::double precision / 1000.0))
     ON CONFLICT (jti_hash) DO NOTHING`,
    [jtiHash, payload.exp]
  );
  return true;
}

/**
 * Verifies HMAC signature, claims/expiration, and persistent PostgreSQL revocation list.
 * Returns the decoded payload if valid and unrevoked, or null otherwise.
 */
export async function verifySessionToken(token, secret) {
  const payload = verifySessionTokenSignature(token, secret);
  if (!payload) return null;
  const jtiHash = hashIdentifier(`jti:${payload.jti}`);
  const rows = await query(
    `SELECT 1 FROM revoked_sessions WHERE jti_hash = $1 AND expires_at > now() LIMIT 1`,
    [jtiHash]
  );
  if (rows.length > 0) return null;
  return payload;
}

export function parseCookies(cookieHeader) {
  const out = {};
  if (!cookieHeader) return out;
  for (const part of String(cookieHeader).split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (!key) continue;
    try {
      out[key] = decodeURIComponent(val);
    } catch {
      // Ignore malformed percent-encoding instead of throwing URIError
    }
  }
  return out;
}

export function buildSessionCookie(token, isSecure) {
  const parts = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Strict',
    `Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}`
  ];
  if (isSecure) parts.push('Secure');
  return parts.join('; ');
}

export function buildClearSessionCookie(isSecure) {
  const parts = [
    `${SESSION_COOKIE_NAME}=`,
    'Path=/',
    'HttpOnly',
    'SameSite=Strict',
    'Max-Age=0'
  ];
  if (isSecure) parts.push('Secure');
  return parts.join('; ');
}

export { SESSION_COOKIE_NAME, RATE_LIMIT_MAX_ATTEMPTS, RATE_LIMIT_WINDOW_MS, SESSION_TTL_MS };
