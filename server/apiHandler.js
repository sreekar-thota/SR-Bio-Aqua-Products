import {
  resolveAuthConfig,
  normalizeUsername,
  verifyPassword,
  safeCompareStrings,
  consumeRateLimit,
  clearFailedLogins,
  cleanupExpiredAuthRecords,
  createSessionToken,
  verifySessionToken,
  revokeSessionToken,
  parseCookies,
  buildSessionCookie,
  buildClearSessionCookie,
  SESSION_COOKIE_NAME
} from './auth.js';
import { loadEnvFiles } from './db.js';
import {
  getStoreInfo,
  getSettings,
  updateSettings,
  listCustomers,
  createCustomer,
  updateCustomer,
  deleteCustomer,
  listProducts,
  createProduct,
  updateProduct,
  deleteProduct,
  listStock,
  addStock,
  adjustStock,
  undoLastAddStock,
  updateLowStockThreshold,
  listStockMovements,
  deleteStockMovement,
  previewTestStockReset,
  resetTestStockMovements,
  listInvoices,
  getInvoiceDetail,
  createInvoice,
  updateInvoice,
  recordPayment,
  getInvoiceReturnable,
  recordGoodsReturn,
  cancelInvoice,
  deleteCancelledInvoice,
  createShareToken,
  revokeShareToken,
  getSharedInvoiceByToken,
  listPayments,
  listAuditLog
} from './storage.js';

function sendJson(res, statusCode, payload, extraHeaders = {}) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
    ...extraHeaders
  });
  res.end(body);
}

const STATE_CHANGING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

function getExpectedHost(req) {
  const fwdHost = req.headers['x-forwarded-host'];
  const raw = typeof fwdHost === 'string' && fwdHost.trim()
    ? fwdHost.split(',')[0].trim()
    : String(req.headers.host || '').trim();
  return raw.toLowerCase();
}

function checkCsrfProtection(req) {
  const method = (req.method || 'GET').toUpperCase();
  if (!STATE_CHANGING_METHODS.has(method)) return { ok: true };

  // 1. Fetch Metadata header guard (modern browsers)
  const fetchSite = String(req.headers['sec-fetch-site'] || '').trim().toLowerCase();
  if (fetchSite === 'cross-site') {
    return { ok: false, status: 403, error: 'Cross-site request blocked.' };
  }

  // 2. Same-origin check via Origin or Referer when present
  const expectedHost = getExpectedHost(req);
  const originHeader = req.headers.origin;
  const refererHeader = req.headers.referer;

  if (expectedHost && originHeader) {
    try {
      const originHost = new URL(String(originHeader)).host.toLowerCase();
      if (originHost !== expectedHost) {
        return { ok: false, status: 403, error: 'Cross-origin request blocked.' };
      }
    } catch {
      return { ok: false, status: 403, error: 'Invalid request origin.' };
    }
  } else if (expectedHost && refererHeader) {
    try {
      const refHost = new URL(String(refererHeader)).host.toLowerCase();
      if (refHost !== expectedHost) {
        return { ok: false, status: 403, error: 'Cross-origin request blocked.' };
      }
    } catch {
      return { ok: false, status: 403, error: 'Invalid request referer.' };
    }
  }

  // 3. Reject HTML simple-form Content-Types used in classic CSRF attacks
  const contentType = String(req.headers['content-type'] || '').trim().toLowerCase();
  if (
    contentType &&
    !contentType.startsWith('application/json') &&
    (contentType.startsWith('application/x-www-form-urlencoded') ||
      contentType.startsWith('multipart/form-data') ||
      contentType.startsWith('text/plain'))
  ) {
    return { ok: false, status: 415, error: 'Unsupported Content-Type. Expected application/json.' };
  }

  return { ok: true };
}

async function readJsonBody(req, maxBytes = 1024 * 1024) {
  // Support serverless runtimes (e.g. Vercel) that may pre-parse req.body
  if (req.body && typeof req.body === 'object' && !Buffer.isBuffer(req.body)) {
    const serializedLen = Buffer.byteLength(JSON.stringify(req.body), 'utf8');
    if (serializedLen > maxBytes) throw new Error('PAYLOAD_TOO_LARGE');
    return req.body;
  }
  if (typeof req.body === 'string' && req.body.trim()) {
    if (Buffer.byteLength(req.body, 'utf8') > maxBytes) throw new Error('PAYLOAD_TOO_LARGE');
    try {
      return JSON.parse(req.body);
    } catch {
      throw new Error('INVALID_JSON');
    }
  }
  const declaredLen = Number(req.headers?.['content-length'] || 0);
  if (Number.isFinite(declaredLen) && declaredLen > maxBytes) {
    throw new Error('PAYLOAD_TOO_LARGE');
  }
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    let exceeded = false;
    req.on('data', (chunk) => {
      if (exceeded) return;
      total += chunk.length;
      if (total > maxBytes) {
        exceeded = true;
        chunks.length = 0;
        reject(new Error('PAYLOAD_TOO_LARGE'));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (exceeded) return;
      if (chunks.length === 0) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(new Error('INVALID_JSON'));
      }
    });
    req.on('error', (err) => {
      if (!exceeded) reject(err);
    });
  });
}

function getClientIp(req) {
  const fwd = req.headers['x-forwarded-for'];
  if (typeof fwd === 'string' && fwd.trim()) {
    return fwd.split(',')[0].trim().slice(0, 128);
  }
  const realIp = req.headers['x-real-ip'];
  if (typeof realIp === 'string' && realIp.trim()) {
    return realIp.trim().slice(0, 128);
  }
  return String(req.socket?.remoteAddress || 'unknown').trim().slice(0, 128);
}

function isSecureRequest(req) {
  if (process.env.VERCEL === '1' || process.env.NODE_ENV === 'production') return true;
  const proto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
  if (proto === 'https') return true;
  return Boolean(req.socket?.encrypted);
}

async function requireAuth(req, res) {
  const cfg = resolveAuthConfig();
  if (!cfg.configured) {
    sendJson(res, 503, {
      error: 'Admin authentication is not configured on the server. Set ADMIN_USERNAME, ADMIN_PASSWORD_HASH, and SESSION_SECRET in environment variables.'
    });
    return null;
  }
  const cookies = parseCookies(req.headers.cookie);
  const token = cookies[SESSION_COOKIE_NAME];
  const session = await verifySessionToken(token, cfg.sessionSecret);
  if (!session) {
    sendJson(res, 401, { error: 'Unauthorized. Please sign in.' });
    return null;
  }
  return {
    session: { ...session, displayName: session.displayName || cfg.displayName },
    token,
    secret: cfg.sessionSecret
  };
}

/**
 * Handles all `/api/*` requests for authentication, invoices, customers, products,
 * payments, settings, audit trail, and private tokenized share links.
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
    const shareMatch = pathname.match(/^\/api\/invoices\/shared\/([A-Za-z0-9_-]{16,128})$/);
    if (shareMatch && method === 'GET') {
      const data = await getSharedInvoiceByToken(shareMatch[1]);
      sendJson(res, 200, data);
      return true;
    }

    // --- CSRF PROTECTION FOR STATE-CHANGING /api/admin/* REQUESTS ---
    if (pathname.startsWith('/api/admin/')) {
      const csrf = checkCsrfProtection(req);
      if (!csrf.ok) {
        sendJson(res, csrf.status, { error: csrf.error });
        return true;
      }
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
      const rate = await consumeRateLimit(ip);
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
        sendJson(res, 401, { error: 'Invalid username or password' });
        return true;
      }

      await clearFailedLogins(ip);
      cleanupExpiredAuthRecords().catch(() => {});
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
      const cfg = resolveAuthConfig();
      const cookies = parseCookies(req.headers.cookie);
      if (cfg.sessionSecret) {
        await revokeSessionToken(cookies[SESSION_COOKIE_NAME], cfg.sessionSecret);
      }
      cleanupExpiredAuthRecords().catch(() => {});
      sendJson(
        res,
        200,
        { authenticated: false },
        { 'Set-Cookie': buildClearSessionCookie(isSecureRequest(req)) }
      );
      return true;
    }

    if (pathname === '/api/admin/auth/me' && method === 'GET') {
      const auth = await requireAuth(req, res);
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

    const auth = await requireAuth(req, res);
    if (!auth) return true;
    const actor = auth.session.displayName || auth.session.sub;

    // --- SETTINGS ---
    if (pathname === '/api/admin/settings' && method === 'GET') {
      const settings = await getSettings();
      sendJson(res, 200, { settings, storage: getStoreInfo() });
      return true;
    }

    if (pathname === '/api/admin/settings' && method === 'PUT') {
      const body = await readJsonBody(req);
      const settings = await updateSettings(body, actor);
      sendJson(res, 200, { settings });
      return true;
    }

    // --- CUSTOMERS ---
    if (pathname === '/api/admin/customers' && method === 'GET') {
      const customers = await listCustomers(url.searchParams.get('q') || '');
      sendJson(res, 200, { customers });
      return true;
    }

    if (pathname === '/api/admin/customers' && method === 'POST') {
      const body = await readJsonBody(req);
      const customer = await createCustomer(body, actor);
      sendJson(res, 201, { customer });
      return true;
    }

    const custMatch = pathname.match(/^\/api\/admin\/customers\/([A-Za-z0-9-]+)$/);
    if (custMatch && method === 'PUT') {
      const body = await readJsonBody(req);
      const customer = await updateCustomer(custMatch[1], body, actor);
      if (!customer) {
        sendJson(res, 404, { error: 'Customer not found.' });
        return true;
      }
      sendJson(res, 200, { customer });
      return true;
    }

    if (custMatch && method === 'DELETE') {
      const removed = await deleteCustomer(custMatch[1], actor);
      if (!removed) {
        sendJson(res, 404, { error: 'Customer not found.' });
        return true;
      }
      sendJson(res, 200, { ok: true });
      return true;
    }

    // --- INVOICES ---
    if (pathname === '/api/admin/invoices' && method === 'GET') {
      const invoices = await listInvoices({
        q: url.searchParams.get('q') || '',
        date: url.searchParams.get('date') || '',
        status: url.searchParams.get('status') || ''
      });
      sendJson(res, 200, { invoices });
      return true;
    }

    if (pathname === '/api/admin/invoices' && method === 'POST') {
      const body = await readJsonBody(req);
      const result = await createInvoice(body, actor);
      sendJson(res, result.replayed ? 200 : 201, result);
      return true;
    }

    const invMatch = pathname.match(/^\/api\/admin\/invoices\/([A-Za-z0-9-]+)$/);
    if (invMatch && method === 'GET') {
      const detail = await getInvoiceDetail(invMatch[1]);
      if (!detail) {
        sendJson(res, 404, { error: 'Invoice not found.' });
        return true;
      }
      sendJson(res, 200, detail);
      return true;
    }

    if (invMatch && method === 'PUT') {
      const body = await readJsonBody(req);
      const result = await updateInvoice(invMatch[1], body, actor);
      sendJson(res, 200, result);
      return true;
    }

    if (invMatch && method === 'DELETE') {
      const body = await readJsonBody(req);
      const result = await deleteCancelledInvoice(invMatch[1], body, actor);
      sendJson(res, 200, result);
      return true;
    }

    // Record payment update
    const payMatch = pathname.match(/^\/api\/admin\/invoices\/([A-Za-z0-9-]+)\/payment$/);
    if (payMatch && method === 'POST') {
      const body = await readJsonBody(req);
      const invoice = await recordPayment(payMatch[1], body, actor);
      sendJson(res, 200, { invoice });
      return true;
    }

    // Returnable stock quantities derived from immutable stock_movements
    const returnableMatch = pathname.match(/^\/api\/admin\/invoices\/([A-Za-z0-9-]+)\/returnable$/);
    if (returnableMatch && method === 'GET') {
      const data = await getInvoiceReturnable(returnableMatch[1]);
      if (!data) {
        sendJson(res, 404, { error: 'Invoice not found.' });
        return true;
      }
      sendJson(res, 200, data);
      return true;
    }

    // Record partial or full physical goods return (final or cancelled invoices with deductions)
    const returnsMatch = pathname.match(/^\/api\/admin\/invoices\/([A-Za-z0-9-]+)\/returns$/);
    if (returnsMatch && method === 'POST') {
      const body = await readJsonBody(req);
      const result = await recordGoodsReturn(returnsMatch[1], body, actor);
      sendJson(res, result.replayed ? 200 : 201, result);
      return true;
    }

    // Cancel invoice (preserves number, revokes share links, optional atomic stock restoration)
    const cancelMatch = pathname.match(/^\/api\/admin\/invoices\/([A-Za-z0-9-]+)\/cancel$/);
    if (cancelMatch && method === 'POST') {
      const body = await readJsonBody(req);
      const result = await cancelInvoice(cancelMatch[1], body, actor);
      sendJson(res, 200, result);
      return true;
    }

    // Create private share token
    const shareCreateMatch = pathname.match(/^\/api\/admin\/invoices\/([A-Za-z0-9-]+)\/share-token$/);
    if (shareCreateMatch && method === 'POST') {
      const body = await readJsonBody(req);
      const shareLink = await createShareToken(shareCreateMatch[1], body?.expiresInDays, actor);
      sendJson(res, 201, { shareLink });
      return true;
    }

    // Revoke share token
    const revokeMatch = pathname.match(/^\/api\/admin\/share-tokens\/([A-Za-z0-9_-]{16,128})\/revoke$/);
    if (revokeMatch && method === 'POST') {
      const shareLink = await revokeShareToken(revokeMatch[1], actor);
      if (!shareLink) {
        sendJson(res, 404, { error: 'Share link not found.' });
        return true;
      }
      sendJson(res, 200, { shareLink });
      return true;
    }

    // --- PRODUCTS & PRICING ---
    if (pathname === '/api/admin/products' && method === 'GET') {
      const products = await listProducts();
      sendJson(res, 200, { products });
      return true;
    }

    if (pathname === '/api/admin/products' && method === 'POST') {
      const body = await readJsonBody(req);
      const product = await createProduct(body, actor);
      sendJson(res, 201, { product });
      return true;
    }

    const prodMatch = pathname.match(/^\/api\/admin\/products\/([A-Za-z0-9-]+)$/);
    if (prodMatch && method === 'PUT') {
      const body = await readJsonBody(req);
      const product = await updateProduct(prodMatch[1], body, actor);
      if (!product) {
        sendJson(res, 404, { error: 'Product not found.' });
        return true;
      }
      sendJson(res, 200, { product });
      return true;
    }

    if (prodMatch && method === 'DELETE') {
      const removed = await deleteProduct(prodMatch[1], actor);
      if (!removed) {
        sendJson(res, 404, { error: 'Product not found.' });
        return true;
      }
      sendJson(res, 200, { ok: true });
      return true;
    }

    // --- STOCK MANAGEMENT ---
    if (pathname === '/api/admin/stock' && method === 'GET') {
      const stock = await listStock();
      sendJson(res, 200, { stock });
      return true;
    }

    if (pathname === '/api/admin/stock/add' && method === 'POST') {
      const body = await readJsonBody(req);
      const result = await addStock(body, actor);
      sendJson(res, result.replayed ? 200 : 201, result);
      return true;
    }

    if (pathname === '/api/admin/stock/adjust' && method === 'POST') {
      const body = await readJsonBody(req);
      const result = await adjustStock(body, actor);
      sendJson(res, result.replayed ? 200 : 201, result);
      return true;
    }

    if (pathname === '/api/admin/stock/undo-add' && method === 'POST') {
      const body = await readJsonBody(req);
      const result = await undoLastAddStock(body, actor);
      sendJson(res, result.replayed ? 200 : 201, result);
      return true;
    }

    const stockThrMatch = pathname.match(/^\/api\/admin\/stock\/([A-Za-z0-9-]+)\/threshold$/);
    if (stockThrMatch && method === 'PUT') {
      const body = await readJsonBody(req);
      const stock = await updateLowStockThreshold(stockThrMatch[1], body, actor);
      sendJson(res, 200, { stock });
      return true;
    }

    if (pathname === '/api/admin/stock/movements' && method === 'GET') {
      const data = await listStockMovements({
        productId: url.searchParams.get('productId') || '',
        type: url.searchParams.get('type') || '',
        invoiceRef: url.searchParams.get('invoiceRef') || '',
        from: url.searchParams.get('from') || '',
        to: url.searchParams.get('to') || '',
        limit: url.searchParams.get('limit') || 50,
        offset: url.searchParams.get('offset') || 0
      });
      sendJson(res, 200, data);
      return true;
    }

    const movDelMatch = pathname.match(/^\/api\/admin\/stock\/movements\/([A-Za-z0-9-]+)$/);
    if (movDelMatch && method === 'DELETE') {
      const body = await readJsonBody(req);
      const result = await deleteStockMovement(movDelMatch[1], body, actor);
      sendJson(res, 200, result);
      return true;
    }

    if (pathname === '/api/admin/stock/reset-test-data/preview' && method === 'GET') {
      const preview = await previewTestStockReset(url.searchParams.get('movementIds') || '');
      sendJson(res, 200, preview);
      return true;
    }

    if (pathname === '/api/admin/stock/reset-test-data' && method === 'POST') {
      const cfg = resolveAuthConfig();
      if (!cfg.configured) {
        sendJson(res, 503, { error: 'Server authentication is not configured.' });
        return true;
      }
      const ip = getClientIp(req);
      const rate = await consumeRateLimit(ip, 'reset-pw-ip');
      if (!rate.allowed) {
        sendJson(
          res,
          429,
          { error: `Too many failed password attempts. Try again in ${rate.retryAfterSec} seconds.` },
          { 'Retry-After': String(rate.retryAfterSec) }
        );
        return true;
      }
      const body = await readJsonBody(req);
      const pwdOk = verifyPassword(body?.confirmPassword || '', cfg.passwordHash);
      if (!pwdOk) {
        sendJson(res, 403, { error: 'Incorrect administrator password.' });
        return true;
      }
      await clearFailedLogins(ip, 'reset-pw-ip');
      const { confirmPassword: _omitPwd, actor: _omitActor, ...safeBody } = body || {};
      const result = await resetTestStockMovements(safeBody, actor);
      sendJson(res, 200, result);
      return true;
    }

    // --- PAYMENT RECORDS ---
    if (pathname === '/api/admin/payments' && method === 'GET') {
      const data = await listPayments();
      sendJson(res, 200, data);
      return true;
    }

    // --- AUDIT LOG ---
    if (pathname === '/api/admin/audit' && method === 'GET') {
      const auditLog = await listAuditLog(100);
      sendJson(res, 200, { auditLog });
      return true;
    }

    sendJson(res, 404, { error: 'API endpoint not found.' });
    return true;
  } catch (err) {
    if (err?.message === 'PAYLOAD_TOO_LARGE') {
      sendJson(res, 413, { error: 'Request payload is too large.' }, { Connection: 'close' });
      return true;
    }
    if (err?.message === 'INVALID_JSON') {
      sendJson(res, 400, { error: 'Invalid JSON request body.' });
      return true;
    }
    if (err?.httpStatus) {
      sendJson(res, err.httpStatus, { error: err.message });
      return true;
    }
    if (err?.code === '23505') {
      sendJson(res, 409, { error: 'A record with this unique value already exists.' });
      return true;
    }
    if (err?.code === '22P02' || err?.code === '22007' || err?.code === '22003') {
      sendJson(res, 400, { error: 'Invalid input identifier or numeric format.' });
      return true;
    }
    if (err?.code === '23503') {
      sendJson(res, 409, { error: 'Record cannot be deleted because it is referenced by existing invoices.' });
      return true;
    }
    if (
      String(err?.message || '').includes('DATABASE_URL') ||
      String(err?.message || '').includes('Error connecting to database')
    ) {
      console.error('Database unavailable:', err?.code || err?.name || 'connection_error');
      sendJson(res, 503, { error: 'Database service is temporarily unavailable. Please try again.' });
      return true;
    }
    console.error('API Error:', err?.code || err?.name || 'unexpected_error');
    sendJson(res, 500, { error: 'Internal server error.' });
    return true;
  }
}
