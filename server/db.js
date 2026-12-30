import fs from 'fs';
import path from 'path';
import { neon, Pool } from '@neondatabase/serverless';

let envLoaded = false;

/**
 * Loads server-side environment variables from .env.local / .env when running locally.
 * Matches the existing loader pattern in server/apiHandler.js.
 * Never logs or exposes any environment variable values.
 */
export function loadEnvFiles() {
  if (envLoaded) return;
  envLoaded = true;
  for (const fname of ['.env.local', '.env']) {
    const fpath = path.resolve(process.cwd(), fname);
    if (!fs.existsSync(fpath)) continue;
    const content = fs.readFileSync(fpath, 'utf8');
    for (const rawLine of content.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith('#')) continue;
      const eq = line.indexOf('=');
      if (eq === -1) continue;
      const key = line.slice(0, eq).trim();
      let val = line.slice(eq + 1).trim();
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
        val = val.slice(1, -1);
      }
      if (!(key in process.env)) {
        process.env[key] = val;
      }
    }
  }
}

let cachedSql = null;
let cachedPool = null;
let cachedUrlRef = null;
let cachedResetPool = null;
let cachedResetUrlRef = null;

function getDatabaseUrl() {
  loadEnvFiles();
  const url = (process.env.DATABASE_URL || '').trim();
  if (!url) {
    throw new Error('DATABASE_URL is not configured in server environment variables.');
  }
  return url;
}

function getResetDatabaseUrl() {
  loadEnvFiles();
  const url = (process.env.RESET_DATABASE_URL || '').trim();
  if (!url) {
    const err = new Error('RESET_DATABASE_URL is not configured in server environment variables.');
    err.status = 503;
    throw err;
  }
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    const err = new Error('RESET_DATABASE_URL is invalid.');
    err.status = 503;
    throw err;
  }
  if (!parsed.protocol.startsWith('postgres')) {
    const err = new Error('RESET_DATABASE_URL must be a PostgreSQL connection string.');
    err.status = 503;
    throw err;
  }
  return url;
}

export function isDatabaseConfigured() {
  loadEnvFiles();
  return Boolean((process.env.DATABASE_URL || '').trim());
}

/**
 * Returns the cached Neon serverless HTTP SQL client.
 * Uses @neondatabase/serverless (safe for Vercel serverless cold starts and pooled connections).
 */
export function getSql() {
  const url = getDatabaseUrl();
  if (!cachedSql || cachedUrlRef !== url) {
    cachedSql = neon(url);
    cachedUrlRef = url;
    cachedPool = null;
  }
  return cachedSql;
}

/**
 * Executes a parameterized SQL query and returns the result rows array.
 * Always use $1, $2, ... placeholders — never interpolate untrusted input into SQL text.
 */
export async function query(text, params = []) {
  const sql = getSql();
  return sql.query(text, params);
}

/**
 * Executes a callback inside a PostgreSQL transaction using a pooled client.
 * Automatically commits on success and rolls back on error.
 */
export async function withTransaction(callback) {
  const url = getDatabaseUrl();
  if (!cachedPool || cachedUrlRef !== url) {
    cachedPool = new Pool({ connectionString: url });
    cachedUrlRef = url;
  }
  const client = await cachedPool.connect();
  try {
    await client.query('BEGIN');
    const result = await callback(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Executes a callback inside a PostgreSQL transaction using the isolated
 * RESET_DATABASE_URL connection (dedicated least-privilege reset role).
 * Fails closed with HTTP 503 if RESET_DATABASE_URL is missing or invalid.
 */
export async function withResetTransaction(callback) {
  const url = getResetDatabaseUrl();
  if (!cachedResetPool || cachedResetUrlRef !== url) {
    cachedResetPool = new Pool({ connectionString: url });
    cachedResetUrlRef = url;
  }
  const client = await cachedResetPool.connect();
  try {
    await client.query('BEGIN');
    const result = await callback(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Closes any open pooled connection (useful for standalone CLI scripts like seed.js).
 */
export async function closePool() {
  if (cachedPool) {
    await cachedPool.end();
    cachedPool = null;
  }
  if (cachedResetPool) {
    await cachedResetPool.end();
    cachedResetPool = null;
  }
}

/**
 * Safely tests Neon PostgreSQL connectivity using SELECT 1 without exposing DATABASE_URL.
 */
export async function testConnection() {
  const rows = await query(
    'SELECT 1 AS ok, current_database() AS database_name, current_schema() AS schema_name'
  );
  const row = rows[0] || {};
  return {
    connected: row.ok === 1,
    database: row.database_name || 'unknown',
    schema: row.schema_name || 'public'
  };
}
