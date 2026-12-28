-- ============================================================================
-- Migration 002: Persistent Auth Security Tables (Step 7)
-- Idempotent migration for cross-instance Vercel serverless rate limiting
-- and session revocation.
--
-- Tables added:
--   - auth_rate_limits  : Atomic per-IP failed login counters (hashed key)
--   - revoked_sessions  : Revoked session JTIs (hashed key) with expiration
--
-- Does NOT modify any existing business tables.
-- ============================================================================

CREATE OR REPLACE FUNCTION set_updated_at()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- ----------------------------------------------------------------------------
-- 1. auth_rate_limits (persistent, cross-instance login rate limiting)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS auth_rate_limits (
  rate_key TEXT PRIMARY KEY CHECK (length(rate_key) = 64),
  attempt_count INTEGER NOT NULL DEFAULT 1 CHECK (attempt_count >= 1),
  window_reset_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_auth_rate_limits_reset_at
  ON auth_rate_limits (window_reset_at);

DROP TRIGGER IF EXISTS trg_auth_rate_limits_updated_at ON auth_rate_limits;
CREATE TRIGGER trg_auth_rate_limits_updated_at
  BEFORE UPDATE ON auth_rate_limits
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ----------------------------------------------------------------------------
-- 2. revoked_sessions (persistent, cross-instance logout / token revocation)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS revoked_sessions (
  jti_hash TEXT PRIMARY KEY CHECK (length(jti_hash) = 64),
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_revoked_sessions_expires_at
  ON revoked_sessions (expires_at);
