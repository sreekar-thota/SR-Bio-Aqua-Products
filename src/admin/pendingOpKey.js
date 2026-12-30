// Lightweight sessionStorage-backed pending idempotency key tracker.
// Stores ONLY a non-PII digest of the payload + the random UUID operation key
// so retrying an identical operation after closing a modal or refreshing the
// page safely replays on the server instead of creating a duplicate movement.

const memoryFallback = new Map();

function makeKey(prefix) {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}:${crypto.randomUUID()}`;
  }
  return `${prefix}:${Date.now()}-${Math.random().toString(36).slice(2, 12)}`;
}

// Fast synchronous 64-bit hex digest (stores zero PII / payload text in sessionStorage)
function digestFingerprint(input) {
  const str = String(input || '');
  let h1 = 0xdeadbeef ^ str.length;
  let h2 = 0x41c6ce57 ^ str.length;
  for (let i = 0; i < str.length; i++) {
    const ch = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return `${(h2 >>> 0).toString(16).padStart(8, '0')}${(h1 >>> 0).toString(16).padStart(8, '0')}`;
}

function readEntry(slot) {
  try {
    if (typeof sessionStorage !== 'undefined') {
      const raw = sessionStorage.getItem(slot);
      if (raw) return JSON.parse(raw);
    }
  } catch {
    // Fallback to memory map
  }
  return memoryFallback.get(slot) || null;
}

function writeEntry(slot, entry) {
  memoryFallback.set(slot, entry);
  try {
    if (typeof sessionStorage !== 'undefined') {
      sessionStorage.setItem(slot, JSON.stringify(entry));
    }
  } catch {
    // Ignore storage quota/disabled errors
  }
}

export function clearPendingOpKey(slot) {
  memoryFallback.delete(slot);
  try {
    if (typeof sessionStorage !== 'undefined') {
      sessionStorage.removeItem(slot);
    }
  } catch {
    // Ignore
  }
}

export function resolvePendingOpKey(slot, prefix, fingerprint) {
  const digest = digestFingerprint(fingerprint);
  const existing = readEntry(slot);
  if (existing && existing.key && existing.digest === digest) {
    return existing.key;
  }
  const key = makeKey(prefix);
  writeEntry(slot, { key, digest, at: Date.now() });
  return key;
}

export function isUncertainOutcomeError(err) {
  if (!err) return true;
  if (!err.status) return true; // Network failure, timeout, aborted response
  return err.status >= 500 || err.status === 408 || err.status === 429;
}
