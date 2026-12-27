import crypto from 'crypto';

const SESSION_COOKIE_NAME = 'srb_admin_session';
const SESSION_TTL_MS = 8 * 60 * 60 * 1000; // 8 hours
const RATE_LIMIT_WINDOW_MS = 15 * 60 * 1000; // 15 minutes
const RATE_LIMIT_MAX_ATTEMPTS = 5;

const failedAttempts = new Map(); // ip -> { count, resetAt }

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
  try {
    const expected = Buffer.from(keyHex, 'hex');
    const actual = crypto.scryptSync(String(password), salt, expected.length);
    return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
  } catch {
    return false;
  }
}

export function getAuthConfig() {
  const username = (process.env.ADMIN_USERNAME || '').trim();
  let passwordHash = (process.env.ADMIN_PASSWORD_HASH || '').trim();
  const plainPassword = process.env.ADMIN_PASSWORD || '';
  const sessionSecret = (process.env.SESSION_SECRET || '').trim();

  if (!passwordHash && plainPassword) {
    // Derived in memory once if ADMIN_PASSWORD provided via env (preferred: ADMIN_PASSWORD_HASH)
    passwordHash = hashPassword(plainPassword);
  }

  return {
    configured: Boolean(username && passwordHash && sessionSecret),
    username,
    passwordHash,
    sessionSecret
  };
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
    // Compare dummy to keep timing flat
    const dummy = Buffer.alloc(bufA.length);
    crypto.timingSafeEqual(bufA, dummy);
    return false;
  }
  return crypto.timingSafeEqual(bufA, bufB);
}

export function checkRateLimit(ip) {
  const now = Date.now();
  const entry = failedAttempts.get(ip);
  if (!entry || now > entry.resetAt) {
    return { allowed: true, remaining: RATE_LIMIT_MAX_ATTEMPTS, retryAfterSec: 0 };
  }
  if (entry.count >= RATE_LIMIT_MAX_ATTEMPTS) {
    return {
      allowed: false,
      remaining: 0,
      retryAfterSec: Math.max(1, Math.ceil((entry.resetAt - now) / 1000))
    };
  }
  return {
    allowed: true,
    remaining: RATE_LIMIT_MAX_ATTEMPTS - entry.count,
    retryAfterSec: 0
  };
}

export function recordFailedLogin(ip) {
  const now = Date.now();
  const entry = failedAttempts.get(ip);
  if (!entry || now > entry.resetAt) {
    failedAttempts.set(ip, { count: 1, resetAt: now + RATE_LIMIT_WINDOW_MS });
  } else {
    entry.count += 1;
  }
}

export function clearFailedLogins(ip) {
  failedAttempts.delete(ip);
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

// Track revoked session JTIs in memory (logout invalidates token server-side)
const revokedJtis = new Set();

export function revokeSessionToken(token) {
  if (!token || typeof token !== 'string') return;
  const parts = token.split('.');
  if (parts.length !== 2) return;
  try {
    const payload = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8'));
    if (payload?.jti) revokedJtis.add(payload.jti);
  } catch {
    // ignore malformed token
  }
}

export function verifySessionToken(token, secret) {
  if (!token || !secret || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [payloadB64, sig] = parts;
  const expectedSig = signPayload(payloadB64, secret);
  if (!safeCompareStrings(sig, expectedSig)) return null;
  try {
    const payload = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
    if (!payload?.exp || Date.now() > payload.exp) return null;
    if (payload?.jti && revokedJtis.has(payload.jti)) return null;
    return payload;
  } catch {
    return null;
  }
}

export function parseCookies(cookieHeader) {
  const out = {};
  if (!cookieHeader) return out;
  for (const part of String(cookieHeader).split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    out[key] = decodeURIComponent(val);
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

export { SESSION_COOKIE_NAME, revokedJtis };
