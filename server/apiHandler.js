import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import {
  resolveAuthConfig,
  normalizeUsername,
  verifyPassword,
  safeCompareStrings,
  checkRateLimit,
  recordFailedLogin,
  clearFailedLogins,
  createSessionToken,
  verifySessionToken,
  revokeSessionToken,
  parseCookies,
  buildSessionCookie,
  buildClearSessionCookie,
  SESSION_COOKIE_NAME
} from './auth.js';
import { readStore, mutateStore, appendAudit, generateShareToken, getStoreInfo } from './storage.js';
import { calculateInvoice } from '../src/invoice/calculations.js';

// Load .env.local or .env once for server-side credentials (never leaked to frontend!)
let envLoaded = false;
function loadEnvFiles() {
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

function sendJson(res, statusCode, payload, extraHeaders = {}) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...extraHeaders
  });
  res.end(body);
}

async function readJsonBody(req, maxBytes = 1024 * 1024) {
  // Support serverless runtimes (e.g. Vercel) that may pre-parse req.body
  if (req.body && typeof req.body === 'object' && !Buffer.isBuffer(req.body)) {
    return req.body;
  }
  if (typeof req.body === 'string' && req.body.trim()) {
    try {
      return JSON.parse(req.body);
    } catch {
      throw new Error('INVALID_JSON');
    }
  }
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(new Error('PAYLOAD_TOO_LARGE'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (chunks.length === 0) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(new Error('INVALID_JSON'));
      }
    });
    req.on('error', reject);
  });
}

function getClientIp(req) {
  const fwd = req.headers['x-forwarded-for'];
  if (typeof fwd === 'string' && fwd.trim()) return fwd.split(',')[0].trim();
  return req.socket?.remoteAddress || 'unknown';
}

function isSecureRequest(req) {
  if (req.headers['x-forwarded-proto'] === 'https') return true;
  return Boolean(req.socket?.encrypted);
}

function normalizeInvoiceNo(val) {
  return String(val ?? '').trim().toLowerCase();
}

function requireAuth(req, res) {
  const cfg = resolveAuthConfig();
  if (!cfg.configured) {
    sendJson(res, 503, {
      error: 'Admin authentication is not configured on the server. Set ADMIN_USERNAME, ADMIN_PASSWORD_HASH, and SESSION_SECRET in environment variables.'
    });
    return null;
  }
  const cookies = parseCookies(req.headers.cookie);
  const token = cookies[SESSION_COOKIE_NAME];
  const session = verifySessionToken(token, cfg.sessionSecret);
  if (!session) {
    sendJson(res, 401, { error: 'Unauthorized. Please sign in.' });
    return null;
  }
  return {
    session: { ...session, displayName: session.displayName || cfg.displayName },
    token
  };
}

function sanitizeInvoicePayload(raw, settings) {
  const billTo = {
    name: String(raw?.billTo?.name || '').trim(),
    address: String(raw?.billTo?.address || '').trim(),
    placeOfSupply: String(raw?.billTo?.placeOfSupply || settings?.defaultPlaceOfSupply || 'Andhra Pradesh').trim(),
    mobile: String(raw?.billTo?.mobile || '').trim(),
    gstin: String(raw?.billTo?.gstin || '').trim().toUpperCase()
  };
  const shipToSameAsBill = Boolean(raw?.shipToSameAsBill);
  const shipTo = shipToSameAsBill
    ? { name: billTo.name, address: billTo.address }
    : {
        name: String(raw?.shipTo?.name || '').trim(),
        address: String(raw?.shipTo?.address || '').trim()
      };

  const items = Array.isArray(raw?.items)
    ? raw.items.map((it) => ({
        name: String(it?.name || '').trim(),
        description: String(it?.description || '').trim(),
        hsn: String(it?.hsn || '').trim(),
        quantity: Number(it?.quantity) || 0,
        unit: String(it?.unit || 'KGS').trim().toUpperCase(),
        rate: Number(it?.rate) || 0,
        taxRate: Number(it?.taxRate) || 0
      }))
    : [];

  const invoiceNumber = String(raw?.invoiceNumber ?? '').trim();
  const invoiceDate = String(raw?.invoiceDate || '').trim();
  const dueDate = String(raw?.dueDate || '').trim();
  const vehicleNumber = String(raw?.vehicleNumber || '').trim().toUpperCase();
  const receivedAmount = Math.max(0, Number(raw?.receivedAmount) || 0);
  const status = raw?.status === 'final' ? 'final' : 'draft';

  const calc = calculateInvoice(
    { billTo, items, receivedAmount },
    settings?.state || 'Andhra Pradesh'
  );

  return {
    invoiceNumber,
    invoiceDate,
    dueDate,
    vehicleNumber,
    billTo,
    shipToSameAsBill,
    shipTo,
    items,
    receivedAmount,
    status,
    totals: {
      totalQuantity: calc.totalQuantity,
      totalQuantityDisplay: calc.totalQuantityDisplay,
      totalTaxable: calc.totalTaxable,
      totalTax: calc.totalTax,
      grandTotal: calc.grandTotal,
      balanceDue: calc.balanceDue,
      paymentStatus: calc.paymentStatus,
      isInterState: calc.isInterState,
      requiresStatutoryReview: calc.requiresStatutoryReview
    }
  };
}

/**
 * Handles all `/api/*` requests for authentication, invoices, customers, settings,
 * audit trail, and private tokenized share links.
 * Returns `true` if handled, `false` if not an `/api/*` path.
 */
export async function handleApiRequest(req, res) {
  loadEnvFiles();
  const url = new URL(req.url || '/', 'http://localhost');
  const pathname = url.pathname;
  const method = (req.method || 'GET').toUpperCase();

  if (!pathname.startsWith('/api/')) return false;

  try {
    // --- PUBLIC TOKENIZED SHARE ENDPOINT (random revocable/expiring token only) ---
    const shareMatch = pathname.match(/^\/api\/invoices\/shared\/([A-Za-z0-9_-]{16,})$/);
    if (shareMatch && method === 'GET') {
      const token = shareMatch[1];
      const store = await readStore();
      const record = store.shareTokens.find((t) => t.token === token);
      if (!record || record.revoked) {
        sendJson(res, 404, { error: 'This invoice link is invalid or has been revoked.' });
        return true;
      }
      if (record.expiresAt && Date.now() > new Date(record.expiresAt).getTime()) {
        sendJson(res, 410, { error: 'This invoice link has expired.' });
        return true;
      }
      const invoice = store.invoices.find((inv) => inv.id === record.invoiceId);
      if (!invoice || invoice.status === 'cancelled') {
        sendJson(res, 404, { error: 'Invoice not available.' });
        return true;
      }
      // Return only invoice snapshot + public invoice template settings (no internal audit/admin info)
      sendJson(res, 200, {
        invoice: {
          invoiceNumber: invoice.invoiceNumber,
          invoiceDate: invoice.invoiceDate,
          dueDate: invoice.dueDate,
          vehicleNumber: invoice.vehicleNumber,
          billTo: invoice.billTo,
          shipToSameAsBill: invoice.shipToSameAsBill,
          shipTo: invoice.shipTo,
          items: invoice.items,
          receivedAmount: invoice.receivedAmount,
          status: invoice.status
        },
        settings: invoice.settingsSnapshot || store.settings,
        expiresAt: record.expiresAt
      });
      return true;
    }

    // --- AUTH ENDPOINTS ---
    if (pathname === '/api/admin/auth/status' && method === 'GET') {
      const cfg = resolveAuthConfig();
      sendJson(res, 200, {
        configured: cfg.configured,
        registrationEnabled: false,
        storage: getStoreInfo()
      });
      return true;
    }

    // Explicitly block any registration attempt
    if ((pathname === '/api/admin/auth/signup' || pathname === '/api/admin/auth/register') && method === 'POST') {
      sendJson(res, 403, { error: 'Registration is disabled.' });
      return true;
    }

    if (pathname === '/api/admin/auth/login' && method === 'POST') {
      const cfg = resolveAuthConfig();
      if (!cfg.configured) {
        sendJson(res, 503, {
          error: 'Server authentication is not configured yet. Set ADMIN_USERNAME, ADMIN_PASSWORD_HASH, and SESSION_SECRET in server environment variables.'
        });
        return true;
      }

      const ip = getClientIp(req);
      const rate = checkRateLimit(ip);
      if (!rate.allowed) {
        sendJson(
          res,
          429,
          { error: `Too many failed login attempts. Try again in ${rate.retryAfterSec} seconds.` },
          { 'Retry-After': String(rate.retryAfterSec) }
        );
        return true;
      }

      const body = await readJsonBody(req);
      const userOk = safeCompareStrings(normalizeUsername(body?.username), normalizeUsername(cfg.username));
      const passOk = verifyPassword(body?.password || '', cfg.passwordHash);

      if (!userOk || !passOk) {
        recordFailedLogin(ip);
        sendJson(res, 401, { error: 'Invalid username or password' });
        return true;
      }

      clearFailedLogins(ip);
      const token = createSessionToken(cfg.username, cfg.sessionSecret, cfg.displayName);
      sendJson(
        res,
        200,
        { authenticated: true, username: cfg.username, displayName: cfg.displayName },
        { 'Set-Cookie': buildSessionCookie(token, isSecureRequest(req)) }
      );
      return true;
    }

    if (pathname === '/api/admin/auth/logout' && method === 'POST') {
      const cookies = parseCookies(req.headers.cookie);
      revokeSessionToken(cookies[SESSION_COOKIE_NAME]);
      sendJson(
        res,
        200,
        { authenticated: false },
        { 'Set-Cookie': buildClearSessionCookie(isSecureRequest(req)) }
      );
      return true;
    }

    if (pathname === '/api/admin/auth/me' && method === 'GET') {
      const auth = requireAuth(req, res);
      if (!auth) return true;
      sendJson(res, 200, {
        authenticated: true,
        username: auth.session.sub,
        displayName: auth.session.displayName || auth.session.sub,
        storage: getStoreInfo()
      });
      return true;
    }

    // --- ALL REMAINING /api/admin/* REQUIRE AUTH ---
    if (!pathname.startsWith('/api/admin/')) {
      sendJson(res, 404, { error: 'API endpoint not found.' });
      return true;
    }

    const auth = requireAuth(req, res);
    if (!auth) return true;
    const actor = auth.session.displayName || auth.session.sub;

    // --- SETTINGS ---
    if (pathname === '/api/admin/settings' && method === 'GET') {
      const store = await readStore();
      sendJson(res, 200, { settings: store.settings, storage: getStoreInfo() });
      return true;
    }

    if (pathname === '/api/admin/settings' && method === 'PUT') {
      const body = await readJsonBody(req);
      const updated = await mutateStore((store) => {
        const allowedKeys = [
          'companyName', 'addressLine1', 'addressLine2', 'state', 'gstin',
          'mobile', 'email', 'website',
          'bankAccountHolder', 'bankIfsc', 'bankAccountNo', 'bankName',
          'upiId', 'upiPayeeName', 'upiMobile',
          'docTitle', 'copyLabel', 'termsAndConditions', 'footerNote',
          'signatoryLine1', 'signatoryLine2',
          'nextInvoiceNumber', 'invoicePrefix', 'defaultDueDays', 'defaultPlaceOfSupply'
        ];
        for (const k of allowedKeys) {
          if (body[k] !== undefined) {
            store.settings[k] = k === 'nextInvoiceNumber' || k === 'defaultDueDays'
              ? Math.max(k === 'defaultDueDays' ? 0 : 1, Math.floor(Number(body[k]) || 0))
              : String(body[k]);
          }
        }
        appendAudit(store, {
          actor,
          action: 'SETTINGS_UPDATED',
          entityType: 'settings',
          entityId: 'company',
          details: 'Updated company and invoice template settings'
        });
        return store.settings;
      });
      sendJson(res, 200, { settings: updated });
      return true;
    }

    // --- CUSTOMERS ---
    if (pathname === '/api/admin/customers' && method === 'GET') {
      const store = await readStore();
      const q = (url.searchParams.get('q') || '').trim().toLowerCase();
      const customers = q
        ? store.customers.filter((c) =>
            [c.name, c.mobile, c.gstin, c.placeOfSupply, c.address].some((v) =>
              String(v || '').toLowerCase().includes(q)
            )
          )
        : store.customers;
      sendJson(res, 200, { customers });
      return true;
    }

    if (pathname === '/api/admin/customers' && method === 'POST') {
      const body = await readJsonBody(req);
      const name = String(body?.name || '').trim();
      if (!name) {
        sendJson(res, 400, { error: 'Customer name is required.' });
        return true;
      }
      const customer = await mutateStore((store) => {
        const entry = {
          id: crypto.randomUUID(),
          name,
          address: String(body?.address || '').trim(),
          placeOfSupply: String(body?.placeOfSupply || store.settings.defaultPlaceOfSupply || 'Andhra Pradesh').trim(),
          mobile: String(body?.mobile || '').trim(),
          gstin: String(body?.gstin || '').trim().toUpperCase(),
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString()
        };
        store.customers.unshift(entry);
        appendAudit(store, {
          actor,
          action: 'CUSTOMER_CREATED',
          entityType: 'customer',
          entityId: entry.id,
          details: `Added customer ${entry.name}`
        });
        return entry;
      });
      sendJson(res, 201, { customer });
      return true;
    }

    const custMatch = pathname.match(/^\/api\/admin\/customers\/([A-Za-z0-9-]+)$/);
    if (custMatch && method === 'PUT') {
      const id = custMatch[1];
      const body = await readJsonBody(req);
      const updated = await mutateStore((store) => {
        const entry = store.customers.find((c) => c.id === id);
        if (!entry) return null;
        if (body.name !== undefined) entry.name = String(body.name).trim();
        if (body.address !== undefined) entry.address = String(body.address).trim();
        if (body.placeOfSupply !== undefined) entry.placeOfSupply = String(body.placeOfSupply).trim();
        if (body.mobile !== undefined) entry.mobile = String(body.mobile).trim();
        if (body.gstin !== undefined) entry.gstin = String(body.gstin).trim().toUpperCase();
        entry.updatedAt = new Date().toISOString();
        appendAudit(store, {
          actor,
          action: 'CUSTOMER_UPDATED',
          entityType: 'customer',
          entityId: id,
          details: `Updated customer ${entry.name}`
        });
        return entry;
      });
      if (!updated) {
        sendJson(res, 404, { error: 'Customer not found.' });
        return true;
      }
      sendJson(res, 200, { customer: updated });
      return true;
    }

    if (custMatch && method === 'DELETE') {
      const id = custMatch[1];
      const removed = await mutateStore((store) => {
        const idx = store.customers.findIndex((c) => c.id === id);
        if (idx === -1) return null;
        const [entry] = store.customers.splice(idx, 1);
        appendAudit(store, {
          actor,
          action: 'CUSTOMER_DELETED',
          entityType: 'customer',
          entityId: id,
          details: `Removed customer ${entry.name}`
        });
        return entry;
      });
      if (!removed) {
        sendJson(res, 404, { error: 'Customer not found.' });
        return true;
      }
      sendJson(res, 200, { ok: true });
      return true;
    }

    // --- INVOICES ---
    if (pathname === '/api/admin/invoices' && method === 'GET') {
      const store = await readStore();
      const q = (url.searchParams.get('q') || '').trim().toLowerCase();
      const dateFilter = (url.searchParams.get('date') || '').trim();
      const statusFilter = (url.searchParams.get('status') || '').trim().toLowerCase();

      let list = store.invoices;
      if (q) {
        list = list.filter((inv) =>
          [inv.invoiceNumber, inv.billTo?.name, inv.billTo?.mobile, inv.invoiceDate].some((v) =>
            String(v || '').toLowerCase().includes(q)
          )
        );
      }
      if (dateFilter) {
        list = list.filter((inv) => inv.invoiceDate === dateFilter);
      }
      if (statusFilter) {
        list = list.filter((inv) => inv.status === statusFilter);
      }
      // Include active share link count without leaking tokens unnecessarily in bulk list
      const invoices = list.map((inv) => ({
        ...inv,
        activeShareLinks: store.shareTokens.filter(
          (t) => t.invoiceId === inv.id && !t.revoked && (!t.expiresAt || Date.now() < new Date(t.expiresAt).getTime())
        ).length
      }));
      sendJson(res, 200, { invoices });
      return true;
    }

    if (pathname === '/api/admin/invoices' && method === 'POST') {
      const body = await readJsonBody(req);
      const outcome = await mutateStore((store) => {
        const sanitized = sanitizeInvoicePayload(body, store.settings);
        if (!sanitized.invoiceNumber) {
          return { error: 'Invoice number is required.', status: 400 };
        }
        if (!sanitized.billTo.name) {
          return { error: 'Customer name (Bill To) is required.', status: 400 };
        }
        if (sanitized.items.length === 0) {
          return { error: 'Add at least one product row.', status: 400 };
        }

        // Prevent duplicate invoice numbers (serialized inside mutateStore lock)
        const dup = store.invoices.find(
          (inv) =>
            inv.status !== 'cancelled' &&
            normalizeInvoiceNo(inv.invoiceNumber) === normalizeInvoiceNo(sanitized.invoiceNumber)
        );
        if (dup) {
          return {
            error: `Invoice number "${sanitized.invoiceNumber}" already exists. Use a unique invoice number.`,
            status: 409
          };
        }

        const now = new Date().toISOString();
        const invoice = {
          id: crypto.randomUUID(),
          ...sanitized,
          settingsSnapshot: sanitized.status === 'final' ? { ...store.settings } : null,
          createdAt: now,
          updatedAt: now,
          finalizedAt: sanitized.status === 'final' ? now : null,
          cancelledAt: null,
          cancellationReason: ''
        };
        store.invoices.unshift(invoice);

        // Advance nextInvoiceNumber if numeric matches or exceeds
        const numeric = parseInt(sanitized.invoiceNumber.replace(/\D/g, ''), 10);
        if (!Number.isNaN(numeric) && numeric >= (store.settings.nextInvoiceNumber || 1)) {
          store.settings.nextInvoiceNumber = numeric + 1;
        }

        // Auto-save customer to directory if new
        if (sanitized.billTo.name) {
          const exists = store.customers.find(
            (c) => c.name.trim().toLowerCase() === sanitized.billTo.name.toLowerCase()
          );
          if (!exists) {
            store.customers.unshift({
              id: crypto.randomUUID(),
              name: sanitized.billTo.name,
              address: sanitized.billTo.address,
              placeOfSupply: sanitized.billTo.placeOfSupply,
              mobile: sanitized.billTo.mobile,
              gstin: sanitized.billTo.gstin,
              createdAt: now,
              updatedAt: now
            });
          }
        }

        // Record initial received payment if > 0
        if (invoice.receivedAmount > 0) {
          store.payments.unshift({
            id: crypto.randomUUID(),
            invoiceId: invoice.id,
            invoiceNumber: invoice.invoiceNumber,
            customerName: invoice.billTo.name,
            amount: invoice.receivedAmount,
            previousTotalReceived: 0,
            newTotalReceived: invoice.receivedAmount,
            mode: String(body?.paymentMode || 'Recorded with invoice'),
            reference: String(body?.paymentReference || ''),
            note: '',
            recordedAt: now,
            recordedBy: actor
          });
        }

        appendAudit(store, {
          actor,
          action: invoice.status === 'final' ? 'INVOICE_FINALIZED' : 'INVOICE_DRAFT_CREATED',
          entityType: 'invoice',
          entityId: invoice.id,
          details: `Invoice #${invoice.invoiceNumber} for ${invoice.billTo.name} (₹ ${invoice.totals.grandTotal})`
        });

        return { invoice };
      });

      if (outcome.error) {
        sendJson(res, outcome.status, { error: outcome.error });
        return true;
      }
      sendJson(res, 201, { invoice: outcome.invoice });
      return true;
    }

    const invMatch = pathname.match(/^\/api\/admin\/invoices\/([A-Za-z0-9-]+)$/);
    if (invMatch && method === 'GET') {
      const id = invMatch[1];
      const store = await readStore();
      const invoice = store.invoices.find((inv) => inv.id === id);
      if (!invoice) {
        sendJson(res, 404, { error: 'Invoice not found.' });
        return true;
      }
      const shareLinks = store.shareTokens.filter((t) => t.invoiceId === id);
      const history = store.auditLog.filter((a) => a.entityType === 'invoice' && a.entityId === id);
      sendJson(res, 200, { invoice, shareLinks, history, settings: store.settings });
      return true;
    }

    if (invMatch && method === 'PUT') {
      const id = invMatch[1];
      const body = await readJsonBody(req);
      const outcome = await mutateStore((store) => {
        const idx = store.invoices.findIndex((inv) => inv.id === id);
        if (idx === -1) return { error: 'Invoice not found.', status: 404 };
        const existing = store.invoices[idx];
        if (existing.status === 'final') {
          return {
            error: 'Finalized invoices are locked to preserve the audit trail. Record a payment, cancel with a reason, or create a corrected invoice.',
            status: 409
          };
        }
        if (existing.status === 'cancelled') {
          return { error: 'Cancelled invoices cannot be edited.', status: 409 };
        }

        const sanitized = sanitizeInvoicePayload(body, store.settings);
        if (!sanitized.invoiceNumber) {
          return { error: 'Invoice number is required.', status: 400 };
        }
        const dup = store.invoices.find(
          (inv) =>
            inv.id !== id &&
            inv.status !== 'cancelled' &&
            normalizeInvoiceNo(inv.invoiceNumber) === normalizeInvoiceNo(sanitized.invoiceNumber)
        );
        if (dup) {
          return {
            error: `Invoice number "${sanitized.invoiceNumber}" already exists.`,
            status: 409
          };
        }

        const now = new Date().toISOString();
        const updated = {
          ...existing,
          ...sanitized,
          settingsSnapshot: sanitized.status === 'final' ? { ...store.settings } : existing.settingsSnapshot,
          updatedAt: now,
          finalizedAt: sanitized.status === 'final' ? now : existing.finalizedAt
        };
        store.invoices[idx] = updated;

        appendAudit(store, {
          actor,
          action: updated.status === 'final' ? 'INVOICE_FINALIZED' : 'INVOICE_DRAFT_UPDATED',
          entityType: 'invoice',
          entityId: id,
          details: `Invoice #${updated.invoiceNumber} updated (₹ ${updated.totals.grandTotal})`
        });
        return { invoice: updated };
      });
      if (outcome.error) {
        sendJson(res, outcome.status, { error: outcome.error });
        return true;
      }
      sendJson(res, 200, { invoice: outcome.invoice });
      return true;
    }

    // Update received payment amount on finalized/draft invoice (preserving audit trail)
    const payMatch = pathname.match(/^\/api\/admin\/invoices\/([A-Za-z0-9-]+)\/payment$/);
    if (payMatch && method === 'POST') {
      const id = payMatch[1];
      const body = await readJsonBody(req);
      const outcome = await mutateStore((store) => {
        const inv = store.invoices.find((i) => i.id === id);
        if (!inv) return { error: 'Invoice not found.', status: 404 };
        if (inv.status === 'cancelled') return { error: 'Cannot record payment on a cancelled invoice.', status: 409 };
        const prev = inv.receivedAmount || 0;
        const nextAmt = Math.max(0, Number(body?.receivedAmount) || 0);
        const delta = Number((nextAmt - prev).toFixed(2));
        inv.receivedAmount = nextAmt;
        const calc = calculateInvoice(inv, inv.settingsSnapshot?.state || store.settings.state);
        inv.totals = {
          ...inv.totals,
          balanceDue: calc.balanceDue,
          paymentStatus: calc.paymentStatus
        };
        const now = new Date().toISOString();
        inv.updatedAt = now;
        store.payments.unshift({
          id: crypto.randomUUID(),
          invoiceId: inv.id,
          invoiceNumber: inv.invoiceNumber,
          customerName: inv.billTo?.name || '',
          amount: delta,
          previousTotalReceived: prev,
          newTotalReceived: nextAmt,
          mode: String(body?.mode || 'Direct'),
          reference: String(body?.reference || ''),
          note: String(body?.note || ''),
          recordedAt: now,
          recordedBy: actor
        });
        appendAudit(store, {
          actor,
          action: 'PAYMENT_UPDATED',
          entityType: 'invoice',
          entityId: id,
          details: `Received amount updated from ₹ ${prev} to ₹ ${nextAmt} (${calc.paymentStatus})`
        });
        return { invoice: inv };
      });
      if (outcome.error) {
        sendJson(res, outcome.status, { error: outcome.error });
        return true;
      }
      sendJson(res, 200, { invoice: outcome.invoice });
      return true;
    }

    // Cancel invoice with audit reason (never hard-deletes finalized invoices)
    const cancelMatch = pathname.match(/^\/api\/admin\/invoices\/([A-Za-z0-9-]+)\/cancel$/);
    if (cancelMatch && method === 'POST') {
      const id = cancelMatch[1];
      const body = await readJsonBody(req);
      const reason = String(body?.reason || '').trim();
      if (!reason) {
        sendJson(res, 400, { error: 'Please provide a reason for cancellation.' });
        return true;
      }
      const outcome = await mutateStore((store) => {
        const inv = store.invoices.find((i) => i.id === id);
        if (!inv) return { error: 'Invoice not found.', status: 404 };
        inv.status = 'cancelled';
        inv.cancelledAt = new Date().toISOString();
        inv.cancellationReason = reason;
        inv.updatedAt = inv.cancelledAt;
        // Auto-revoke any active share tokens for cancelled invoice
        for (const t of store.shareTokens) {
          if (t.invoiceId === id) t.revoked = true;
        }
        appendAudit(store, {
          actor,
          action: 'INVOICE_CANCELLED',
          entityType: 'invoice',
          entityId: id,
          details: `Cancelled Invoice #${inv.invoiceNumber}. Reason: ${reason}`
        });
        return { invoice: inv };
      });
      if (outcome.error) {
        sendJson(res, outcome.status, { error: outcome.error });
        return true;
      }
      sendJson(res, 200, { invoice: outcome.invoice });
      return true;
    }

    // Create private share token (cryptographically random, expiring, revocable)
    const shareCreateMatch = pathname.match(/^\/api\/admin\/invoices\/([A-Za-z0-9-]+)\/share-token$/);
    if (shareCreateMatch && method === 'POST') {
      const id = shareCreateMatch[1];
      const body = await readJsonBody(req);
      const expiresInDays = Math.min(90, Math.max(1, Number(body?.expiresInDays) || 7));
      const outcome = await mutateStore((store) => {
        const inv = store.invoices.find((i) => i.id === id);
        if (!inv) return { error: 'Invoice not found.', status: 404 };
        if (inv.status === 'cancelled') return { error: 'Cannot share a cancelled invoice.', status: 409 };
        const tokenObj = {
          token: generateShareToken(),
          invoiceId: id,
          createdAt: new Date().toISOString(),
          expiresAt: new Date(Date.now() + expiresInDays * 24 * 60 * 60 * 1000).toISOString(),
          revoked: false
        };
        store.shareTokens.unshift(tokenObj);
        appendAudit(store, {
          actor,
          action: 'SHARE_LINK_CREATED',
          entityType: 'invoice',
          entityId: id,
          details: `Created private share link expiring in ${expiresInDays} day(s)`
        });
        return { shareLink: tokenObj };
      });
      if (outcome.error) {
        sendJson(res, outcome.status, { error: outcome.error });
        return true;
      }
      sendJson(res, 201, outcome);
      return true;
    }

    // Revoke share token
    const revokeMatch = pathname.match(/^\/api\/admin\/share-tokens\/([A-Za-z0-9_-]+)\/revoke$/);
    if (revokeMatch && method === 'POST') {
      const tokenStr = revokeMatch[1];
      const found = await mutateStore((store) => {
        const t = store.shareTokens.find((item) => item.token === tokenStr);
        if (!t) return null;
        t.revoked = true;
        appendAudit(store, {
          actor,
          action: 'SHARE_LINK_REVOKED',
          entityType: 'invoice',
          entityId: t.invoiceId,
          details: 'Revoked private share link'
        });
        return t;
      });
      if (!found) {
        sendJson(res, 404, { error: 'Share link not found.' });
        return true;
      }
      sendJson(res, 200, { shareLink: found });
      return true;
    }

    // --- PRODUCTS & PRICING ---
    if (pathname === '/api/admin/products' && method === 'GET') {
      const store = await readStore();
      sendJson(res, 200, { products: store.products });
      return true;
    }

    if (pathname === '/api/admin/products' && method === 'POST') {
      const body = await readJsonBody(req);
      const name = String(body?.name || '').trim();
      if (!name) {
        sendJson(res, 400, { error: 'Product name is required.' });
        return true;
      }
      const product = await mutateStore((store) => {
        const entry = {
          id: crypto.randomUUID(),
          name,
          description: String(body?.description || '').trim(),
          hsn: String(body?.hsn || '').trim(),
          unit: String(body?.unit || 'KGS').trim().toUpperCase(),
          rate: body?.rate === '' || body?.rate === undefined ? '' : Math.max(0, Number(body.rate) || 0),
          taxRate: Math.max(0, Number(body?.taxRate) || 0),
          active: body?.active !== false,
          updatedAt: new Date().toISOString()
        };
        store.products.unshift(entry);
        appendAudit(store, {
          actor,
          action: 'PRODUCT_CREATED',
          entityType: 'product',
          entityId: entry.id,
          details: `Added product ${entry.name}`
        });
        return entry;
      });
      sendJson(res, 201, { product });
      return true;
    }

    const prodMatch = pathname.match(/^\/api\/admin\/products\/([A-Za-z0-9-]+)$/);
    if (prodMatch && method === 'PUT') {
      const id = prodMatch[1];
      const body = await readJsonBody(req);
      const updated = await mutateStore((store) => {
        const entry = store.products.find((p) => p.id === id);
        if (!entry) return null;
        if (body.name !== undefined) entry.name = String(body.name).trim();
        if (body.description !== undefined) entry.description = String(body.description).trim();
        if (body.hsn !== undefined) entry.hsn = String(body.hsn).trim();
        if (body.unit !== undefined) entry.unit = String(body.unit).trim().toUpperCase();
        if (body.rate !== undefined) {
          entry.rate = body.rate === '' ? '' : Math.max(0, Number(body.rate) || 0);
        }
        if (body.taxRate !== undefined) entry.taxRate = Math.max(0, Number(body.taxRate) || 0);
        if (body.active !== undefined) entry.active = Boolean(body.active);
        entry.updatedAt = new Date().toISOString();
        appendAudit(store, {
          actor,
          action: 'PRODUCT_UPDATED',
          entityType: 'product',
          entityId: id,
          details: `Updated product ${entry.name}`
        });
        return entry;
      });
      if (!updated) {
        sendJson(res, 404, { error: 'Product not found.' });
        return true;
      }
      sendJson(res, 200, { product: updated });
      return true;
    }

    if (prodMatch && method === 'DELETE') {
      const id = prodMatch[1];
      const removed = await mutateStore((store) => {
        const idx = store.products.findIndex((p) => p.id === id);
        if (idx === -1) return null;
        const [entry] = store.products.splice(idx, 1);
        appendAudit(store, {
          actor,
          action: 'PRODUCT_DELETED',
          entityType: 'product',
          entityId: id,
          details: `Deleted product ${entry.name}`
        });
        return entry;
      });
      if (!removed) {
        sendJson(res, 404, { error: 'Product not found.' });
        return true;
      }
      sendJson(res, 200, { ok: true });
      return true;
    }

    // --- PAYMENT RECORDS ---
    if (pathname === '/api/admin/payments' && method === 'GET') {
      const store = await readStore();
      sendJson(res, 200, {
        payments: store.payments,
        invoices: store.invoices.filter((i) => i.status !== 'cancelled')
      });
      return true;
    }

    // Audit log
    if (pathname === '/api/admin/audit' && method === 'GET') {
      const store = await readStore();
      sendJson(res, 200, { auditLog: store.auditLog.slice(0, 100) });
      return true;
    }

    sendJson(res, 404, { error: 'API endpoint not found.' });
    return true;
  } catch (err) {
    if (err?.message === 'PAYLOAD_TOO_LARGE') {
      sendJson(res, 413, { error: 'Request payload is too large.' });
      return true;
    }
    if (err?.message === 'INVALID_JSON') {
      sendJson(res, 400, { error: 'Invalid JSON request body.' });
      return true;
    }
    console.error('API Error:', err);
    sendJson(res, 500, { error: 'Internal server error.' });
    return true;
  }
}
