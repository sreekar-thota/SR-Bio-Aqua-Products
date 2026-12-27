import fs from 'fs/promises';
import path from 'path';
import crypto from 'crypto';
import { DEFAULT_COMPANY_SETTINGS, INVOICE_PRODUCT_PRESETS } from '../src/invoice/defaults.js';

const DATA_DIR = path.resolve(process.cwd(), 'server', 'data');
const STORE_PATH = path.join(DATA_DIR, 'store.json');

// Promise queue serializes all writes so concurrent invoice submissions cannot collide
let writeChain = Promise.resolve();

function withLock(fn) {
  const run = writeChain.then(fn, fn);
  writeChain = run.catch(() => {});
  return run;
}

function createInitialProducts() {
  return INVOICE_PRODUCT_PRESETS.map((p) => ({
    id: p.catalogId,
    name: p.name,
    description: p.description,
    hsn: p.defaultHsn || '',
    unit: p.defaultUnit || 'KGS',
    rate: '',
    taxRate: p.defaultTaxRate ?? 0,
    active: true,
    updatedAt: new Date().toISOString()
  }));
}

function createInitialStore() {
  return {
    version: 1,
    settings: { ...DEFAULT_COMPANY_SETTINGS },
    products: createInitialProducts(),
    customers: [],
    invoices: [],
    payments: [],
    shareTokens: [],
    auditLog: []
  };
}

async function ensureStoreFile() {
  await fs.mkdir(DATA_DIR, { recursive: true });
  try {
    await fs.access(STORE_PATH);
  } catch {
    const initial = createInitialStore();
    await atomicWriteJson(STORE_PATH, initial);
  }
}

async function atomicWriteJson(filePath, data) {
  const tmpPath = `${filePath}.${crypto.randomBytes(6).toString('hex')}.tmp`;
  const content = JSON.stringify(data, null, 2);
  await fs.writeFile(tmpPath, content, 'utf8');
  await fs.rename(tmpPath, filePath);
}

export async function readStore() {
  await ensureStoreFile();
  const raw = await fs.readFile(STORE_PATH, 'utf8');
  const parsed = JSON.parse(raw);
  return {
    version: 1,
    settings: { ...DEFAULT_COMPANY_SETTINGS, ...(parsed.settings || {}) },
    products: Array.isArray(parsed.products) ? parsed.products : createInitialProducts(),
    customers: Array.isArray(parsed.customers) ? parsed.customers : [],
    invoices: Array.isArray(parsed.invoices) ? parsed.invoices : [],
    payments: Array.isArray(parsed.payments) ? parsed.payments : [],
    shareTokens: Array.isArray(parsed.shareTokens) ? parsed.shareTokens : [],
    auditLog: Array.isArray(parsed.auditLog) ? parsed.auditLog : []
  };
}

export function mutateStore(mutatorFn) {
  return withLock(async () => {
    const store = await readStore();
    const result = await mutatorFn(store);
    await atomicWriteJson(STORE_PATH, store);
    return result;
  });
}

export function appendAudit(store, { actor, action, entityType, entityId, details }) {
  store.auditLog.unshift({
    id: crypto.randomUUID(),
    at: new Date().toISOString(),
    actor: actor || 'admin',
    action,
    entityType,
    entityId,
    details: details || ''
  });
  // Keep audit log bounded to latest 1000 entries
  if (store.auditLog.length > 1000) {
    store.auditLog.length = 1000;
  }
}

export function generateShareToken() {
  return crypto.randomBytes(24).toString('base64url');
}

export function getStoreInfo() {
  return {
    adapter: 'local-file-json',
    path: STORE_PATH,
    productionWarning:
      'Local file storage is suitable for development or single-instance self-hosted Node servers. For serverless hosting (e.g., Vercel), configure a persistent database adapter before production use.'
  };
}
