import crypto from 'crypto';
import Decimal from 'decimal.js';
import { query, withTransaction, isDatabaseConfigured } from './db.js';
import { calculateInvoice } from '../src/invoice/calculations.js';

Decimal.set({ precision: 20, rounding: Decimal.ROUND_HALF_UP });

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isValidUuid(value) {
  return UUID_RE.test(String(value || '').trim());
}

export function generateShareToken() {
  return crypto.randomBytes(24).toString('base64url');
}

export function getStoreInfo() {
  return {
    adapter: 'neon-postgresql',
    configured: isDatabaseConfigured(),
    database: 'neondb',
    productionWarning: null
  };
}

function toIsoString(val) {
  if (!val) return null;
  if (val instanceof Date) return val.toISOString();
  return String(val);
}

function toDateOnly(val) {
  if (!val) return '';
  if (val instanceof Date) {
    const y = val.getFullYear();
    const m = String(val.getMonth() + 1).padStart(2, '0');
    const d = String(val.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }
  return String(val).slice(0, 10);
}

function num(val, fallback = 0) {
  if (val === null || val === undefined || val === '') return fallback;
  const n = Number(val);
  return Number.isFinite(n) ? n : fallback;
}

function mapSettingsRow(row) {
  if (!row) return null;
  return {
    companyName: row.company_name,
    addressLine1: row.address_line1,
    addressLine2: row.address_line2,
    state: row.state,
    gstin: row.gstin,
    mobile: row.mobile,
    email: row.email,
    website: row.website,
    bankAccountHolder: row.bank_account_holder,
    bankIfsc: row.bank_ifsc,
    bankAccountNo: row.bank_account_no,
    bankName: row.bank_name,
    upiId: row.upi_id,
    upiPayeeName: row.upi_payee_name,
    upiMobile: row.upi_mobile,
    docTitle: row.doc_title,
    copyLabel: row.copy_label,
    termsAndConditions: row.terms_and_conditions,
    footerNote: row.footer_note,
    signatoryLine1: row.signatory_line1,
    signatoryLine2: row.signatory_line2,
    nextInvoiceNumber: num(row.next_invoice_number, 1),
    invoicePrefix: row.invoice_prefix,
    defaultDueDays: num(row.default_due_days, 10),
    defaultPlaceOfSupply: row.default_place_of_supply
  };
}

function mapCustomerRow(row) {
  return {
    id: row.id,
    name: row.name,
    address: row.address,
    placeOfSupply: row.place_of_supply,
    mobile: row.mobile,
    gstin: row.gstin,
    createdAt: toIsoString(row.created_at),
    updatedAt: toIsoString(row.updated_at)
  };
}

function mapProductRow(row) {
  return {
    id: row.id,
    catalogKey: row.catalog_key || null,
    name: row.name,
    description: row.description,
    hsn: row.hsn,
    unit: row.unit,
    rate: row.rate === null || row.rate === undefined ? '' : num(row.rate, 0),
    taxRate: num(row.tax_rate, 0),
    active: Boolean(row.active),
    updatedAt: toIsoString(row.updated_at)
  };
}

function mapInvoiceItemRow(row) {
  return {
    id: row.id,
    productId: row.product_id || null,
    name: row.name,
    description: row.description,
    hsn: row.hsn,
    quantity: num(row.quantity, 0),
    unit: row.unit,
    rate: num(row.rate, 0),
    taxRate: num(row.tax_rate, 0),
    taxableValue: num(row.taxable_value, 0),
    taxAmount: num(row.tax_amount, 0),
    cgstRate: num(row.cgst_rate, 0),
    cgstAmount: num(row.cgst_amount, 0),
    sgstRate: num(row.sgst_rate, 0),
    sgstAmount: num(row.sgst_amount, 0),
    igstRate: num(row.igst_rate, 0),
    igstAmount: num(row.igst_amount, 0),
    amount: num(row.amount, 0)
  };
}

function mapInvoiceRow(row, items = [], activeShareLinks = undefined) {
  const mapped = {
    id: row.id,
    invoiceNumber: row.invoice_number,
    invoiceDate: toDateOnly(row.invoice_date),
    dueDate: toDateOnly(row.due_date),
    vehicleNumber: row.vehicle_number,
    billTo: {
      name: row.bill_to_name,
      address: row.bill_to_address,
      placeOfSupply: row.bill_to_place_of_supply,
      mobile: row.bill_to_mobile,
      gstin: row.bill_to_gstin
    },
    shipToSameAsBill: Boolean(row.ship_to_same_as_bill),
    shipTo: {
      name: row.ship_to_name,
      address: row.ship_to_address
    },
    items,
    receivedAmount: num(row.received_amount, 0),
    status: row.status,
    totals: {
      totalQuantity: num(row.total_quantity, 0),
      totalQuantityDisplay: row.total_quantity_display,
      totalTaxable: num(row.total_taxable, 0),
      totalTax: num(row.total_tax, 0),
      grandTotal: num(row.grand_total, 0),
      balanceDue: num(row.balance_due, 0),
      paymentStatus: row.payment_status,
      isInterState: Boolean(row.is_inter_state),
      requiresStatutoryReview: Boolean(row.requires_statutory_review)
    },
    settingsSnapshot: row.settings_snapshot || null,
    createdAt: toIsoString(row.created_at),
    updatedAt: toIsoString(row.updated_at),
    finalizedAt: toIsoString(row.finalized_at),
    cancelledAt: toIsoString(row.cancelled_at),
    cancellationReason: row.cancellation_reason || ''
  };
  if (activeShareLinks !== undefined) {
    mapped.activeShareLinks = num(activeShareLinks, 0);
  }
  return mapped;
}

function mapPaymentRow(row) {
  return {
    id: row.id,
    invoiceId: row.invoice_id,
    invoiceNumber: row.invoice_number,
    customerName: row.customer_name,
    amount: num(row.amount, 0),
    previousTotalReceived: num(row.previous_total_received, 0),
    newTotalReceived: num(row.new_total_received, 0),
    mode: row.mode,
    reference: row.reference,
    note: row.note,
    recordedAt: toIsoString(row.recorded_at),
    recordedBy: row.recorded_by
  };
}

function mapShareTokenRow(row) {
  return {
    token: row.token,
    invoiceId: row.invoice_id,
    createdAt: toIsoString(row.created_at),
    expiresAt: toIsoString(row.expires_at),
    revoked: Boolean(row.revoked)
  };
}

function mapAuditRow(row) {
  return {
    id: row.id,
    at: toIsoString(row.at),
    actor: row.actor,
    action: row.action,
    entityType: row.entity_type,
    entityId: row.entity_id,
    details: row.details
  };
}

function parseNonNegativeFinite(raw, fieldLabel, { allowEmpty = true } = {}) {
  if (raw === '' || raw === null || raw === undefined) {
    if (allowEmpty) return 0;
    throw makeAppError(400, `${fieldLabel} is required.`);
  }
  const n = Number(raw);
  if (!Number.isFinite(n)) {
    throw makeAppError(400, `${fieldLabel} must be a valid finite number.`);
  }
  if (n < 0) {
    throw makeAppError(400, `${fieldLabel} cannot be negative.`);
  }
  return n;
}

function buildSanitizedInvoice(raw, settings) {
  const status = raw?.status === 'final' ? 'final' : 'draft';
  const isFinal = status === 'final';

  const billTo = {
    name: String(raw?.billTo?.name || '').trim(),
    address: String(raw?.billTo?.address || '').trim(),
    placeOfSupply: String(raw?.billTo?.placeOfSupply || settings.defaultPlaceOfSupply || 'Andhra Pradesh').trim(),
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
    ? raw.items
        .map((it, idx) => {
          const name = String(it?.name || '').trim();
          if (!name) return null;
          const rowNo = idx + 1;
          const hsn = String(it?.hsn ?? '').trim();
          const quantity = parseNonNegativeFinite(it?.quantity, `Quantity for item #${rowNo} (${name})`);
          const rate = parseNonNegativeFinite(it?.rate, `Rate for item #${rowNo} (${name})`);
          const taxRate = parseNonNegativeFinite(it?.taxRate, `Tax rate for item #${rowNo} (${name})`);
          if (taxRate > 100) {
            throw makeAppError(400, `Tax rate for item #${rowNo} (${name}) cannot exceed 100%.`);
          }
          if (isFinal) {
            if (!hsn) {
              throw makeAppError(400, `HSN code is required for item #${rowNo} (${name}) before finalizing.`);
            }
            if (quantity <= 0) {
              throw makeAppError(400, `Quantity must be greater than zero for item #${rowNo} (${name}) before finalizing.`);
            }
          }
          return {
            name,
            description: String(it?.description || '').trim(),
            hsn,
            quantity,
            unit: String(it?.unit || 'KGS').trim().toUpperCase(),
            rate,
            taxRate
          };
        })
        .filter(Boolean)
    : [];

  const rawInvNo = String(raw?.invoiceNumber ?? '').trim();
  const invoiceDate = String(raw?.invoiceDate || '').trim() || new Date().toISOString().slice(0, 10);
  const dueDate = String(raw?.dueDate || '').trim() || null;
  const vehicleNumber = String(raw?.vehicleNumber || '').trim().toUpperCase();
  const rawReceived = parseNonNegativeFinite(raw?.receivedAmount, 'Received amount');
  const receivedAmount = new Decimal(rawReceived)
    .toDecimalPlaces(2, Decimal.ROUND_HALF_UP)
    .toNumber();

  const calc = calculateInvoice(
    { billTo, items, receivedAmount },
    settings.state || 'Andhra Pradesh'
  );

  if (isFinal && new Decimal(receivedAmount).gt(new Decimal(calc.grandTotal))) {
    throw makeAppError(
      400,
      `Received amount (₹ ${receivedAmount}) cannot exceed the grand total (₹ ${calc.grandTotal}).`
    );
  }

  return {
    invoiceNumber: rawInvNo,
    invoiceDate,
    dueDate,
    vehicleNumber,
    billTo,
    shipToSameAsBill,
    shipTo,
    receivedAmount,
    status,
    calc
  };
}

const PG_INT_MAX = 2147483647;
const PG_INT_MAX_BIGINT = BigInt(PG_INT_MAX);

function escapeRegExp(str) {
  return String(str || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Extracts a positive integer suffix only when invoiceNumber exactly matches
 * `<invoicePrefix><digits>`. Never extracts or concatenates unrelated digits
 * from custom alphanumeric invoice numbers. Returns NaN when non-matching,
 * non-positive, or outside PostgreSQL INTEGER bounds.
 */
export function parseNumericInvoiceSuffix(invoiceNumber, invoicePrefix = '') {
  const numStr = String(invoiceNumber || '').trim();
  const prefix = String(invoicePrefix || '');
  if (!numStr) return NaN;
  const pattern = new RegExp(`^${escapeRegExp(prefix)}(\\d+)$`);
  const match = pattern.exec(numStr);
  if (!match) return NaN;
  const parsed = BigInt(match[1]);
  if (parsed <= 0n || parsed > PG_INT_MAX_BIGINT) return NaN;
  return Number(parsed);
}

function allocateAutoInvoiceNumber(settings) {
  const nextNum = settings.nextInvoiceNumber;
  if (!Number.isSafeInteger(nextNum) || nextNum < 1 || nextNum >= PG_INT_MAX) {
    throw makeAppError(
      409,
      'Invoice numbering limit reached (maximum sequence is 2,147,483,646). Please configure a new invoice prefix or adjust numbering settings.'
    );
  }
  return `${settings.invoicePrefix || ''}${nextNum}`;
}

async function advanceNextInvoiceNumberTx(client, invoiceNumber, settings) {
  const numericSuffix = parseNumericInvoiceSuffix(invoiceNumber, settings.invoicePrefix);
  if (Number.isNaN(numericSuffix) || numericSuffix < settings.nextInvoiceNumber) return;
  if (numericSuffix >= PG_INT_MAX) {
    throw makeAppError(
      409,
      'Invoice numbering limit reached (maximum sequence is 2,147,483,646). Please configure a new invoice prefix or use a custom alphanumeric invoice number.'
    );
  }
  await client.query(
    `UPDATE company_settings SET next_invoice_number = $1 WHERE singleton_key = 'default'`,
    [numericSuffix + 1]
  );
}

async function insertAuditTx(client, { actor, action, entityType, entityId, details }) {
  await client.query(
    `INSERT INTO audit_log (actor, action, entity_type, entity_id, details)
     VALUES ($1, $2, $3, $4, $5)`,
    [actor || 'admin', action, entityType, String(entityId), details || '']
  );
}

async function fetchItemsByInvoiceIds(invoiceIds, client = null) {
  const map = new Map();
  if (!invoiceIds || invoiceIds.length === 0) return map;
  const sqlText = `SELECT * FROM invoice_items WHERE invoice_id = ANY($1::uuid[]) ORDER BY invoice_id, sort_order ASC`;
  const rows = client ? (await client.query(sqlText, [invoiceIds])).rows : await query(sqlText, [invoiceIds]);
  for (const r of rows) {
    if (!map.has(r.invoice_id)) map.set(r.invoice_id, []);
    map.get(r.invoice_id).push(mapInvoiceItemRow(r));
  }
  return map;
}

async function insertInvoiceItemsTx(client, invoiceId, calcItems) {
  for (let i = 0; i < calcItems.length; i++) {
    const it = calcItems[i];
    // Optional nullable link to live product row for reporting; snapshot columns stay immutable
    const prodRes = await client.query(
      `SELECT id FROM products WHERE lower(trim(name)) = lower(trim($1)) LIMIT 1`,
      [it.name]
    );
    const productId = prodRes.rows[0]?.id || null;

    await client.query(
      `INSERT INTO invoice_items (
        invoice_id, product_id, sort_order,
        name, description, hsn, quantity, unit, rate, tax_rate,
        taxable_value, tax_amount, cgst_rate, cgst_amount,
        sgst_rate, sgst_amount, igst_rate, igst_amount, amount
      ) VALUES (
        $1, $2, $3,
        $4, $5, $6, $7, $8, $9, $10,
        $11, $12, $13, $14,
        $15, $16, $17, $18, $19
      )`,
      [
        invoiceId,
        productId,
        i,
        it.name,
        it.description,
        it.hsn,
        new Decimal(it.quantity).toFixed(3),
        it.unit,
        new Decimal(it.rate).toFixed(2),
        new Decimal(it.taxRate).toFixed(2),
        new Decimal(it.taxableValue).toFixed(2),
        new Decimal(it.taxAmount).toFixed(2),
        new Decimal(it.cgstRate).toFixed(2),
        new Decimal(it.cgstAmount).toFixed(2),
        new Decimal(it.sgstRate).toFixed(2),
        new Decimal(it.sgstAmount).toFixed(2),
        new Decimal(it.igstRate).toFixed(2),
        new Decimal(it.igstAmount).toFixed(2),
        new Decimal(it.amount).toFixed(2)
      ]
    );
  }
}

function makeAppError(status, message) {
  const err = new Error(message);
  err.httpStatus = status;
  return err;
}

// ----------------------------------------------------------------------------
// 1. COMPANY SETTINGS
// ----------------------------------------------------------------------------
export async function getSettings() {
  const rows = await query(
    `SELECT * FROM company_settings WHERE singleton_key = 'default' LIMIT 1`
  );
  if (rows.length === 0) {
    throw makeAppError(503, 'Company settings have not been initialized in the database.');
  }
  return mapSettingsRow(rows[0]);
}

export async function updateSettings(body, actor) {
  return withTransaction(async (client) => {
    const curRes = await client.query(
      `SELECT * FROM company_settings WHERE singleton_key = 'default' FOR UPDATE`
    );
    if (curRes.rows.length === 0) {
      throw makeAppError(503, 'Company settings have not been initialized in the database.');
    }
    const current = mapSettingsRow(curRes.rows[0]);

    const fieldMap = [
      ['companyName', 'company_name'],
      ['addressLine1', 'address_line1'],
      ['addressLine2', 'address_line2'],
      ['state', 'state'],
      ['gstin', 'gstin'],
      ['mobile', 'mobile'],
      ['email', 'email'],
      ['website', 'website'],
      ['bankAccountHolder', 'bank_account_holder'],
      ['bankIfsc', 'bank_ifsc'],
      ['bankAccountNo', 'bank_account_no'],
      ['bankName', 'bank_name'],
      ['upiId', 'upi_id'],
      ['upiPayeeName', 'upi_payee_name'],
      ['upiMobile', 'upi_mobile'],
      ['docTitle', 'doc_title'],
      ['copyLabel', 'copy_label'],
      ['termsAndConditions', 'terms_and_conditions'],
      ['footerNote', 'footer_note'],
      ['signatoryLine1', 'signatory_line1'],
      ['signatoryLine2', 'signatory_line2'],
      ['nextInvoiceNumber', 'next_invoice_number'],
      ['invoicePrefix', 'invoice_prefix'],
      ['defaultDueDays', 'default_due_days'],
      ['defaultPlaceOfSupply', 'default_place_of_supply']
    ];

    const sets = [];
    const vals = [];
    let pIdx = 1;
    for (const [jsKey, dbCol] of fieldMap) {
      if (body[jsKey] === undefined) continue;
      if (jsKey === 'nextInvoiceNumber') {
        const parsedNext = Number(body[jsKey]);
        if (!Number.isInteger(parsedNext) || parsedNext < 1 || parsedNext >= PG_INT_MAX) {
          throw makeAppError(
            400,
            'Next invoice number must be a whole number between 1 and 2,147,483,646.'
          );
        }
        vals.push(parsedNext);
      } else if (jsKey === 'defaultDueDays') {
        vals.push(Math.max(0, Math.floor(Number(body[jsKey]) || 0)));
      } else if (jsKey === 'companyName') {
        const trimmed = String(body[jsKey]).trim();
        if (!trimmed) throw makeAppError(400, 'Company name cannot be empty.');
        vals.push(trimmed);
      } else {
        vals.push(String(body[jsKey]));
      }
      sets.push(`${dbCol} = $${pIdx++}`);
    }

    let updatedRow = curRes.rows[0];
    if (sets.length > 0) {
      const updRes = await client.query(
        `UPDATE company_settings SET ${sets.join(', ')} WHERE singleton_key = 'default' RETURNING *`,
        vals
      );
      updatedRow = updRes.rows[0];
    }

    await insertAuditTx(client, {
      actor,
      action: 'SETTINGS_UPDATED',
      entityType: 'settings',
      entityId: 'company',
      details: 'Updated company and invoice template settings'
    });

    return mapSettingsRow(updatedRow);
  });
}

// ----------------------------------------------------------------------------
// 2. CUSTOMERS
// ----------------------------------------------------------------------------
export async function listCustomers(q = '') {
  const trimmed = String(q || '').trim();
  if (!trimmed) {
    const rows = await query(`SELECT * FROM customers ORDER BY created_at DESC`);
    return rows.map(mapCustomerRow);
  }
  const like = `%${trimmed}%`;
  const rows = await query(
    `SELECT * FROM customers
     WHERE name ILIKE $1 OR mobile ILIKE $1 OR gstin ILIKE $1 OR place_of_supply ILIKE $1 OR address ILIKE $1
     ORDER BY created_at DESC`,
    [like]
  );
  return rows.map(mapCustomerRow);
}

export async function createCustomer(body, actor) {
  const name = String(body?.name || '').trim();
  if (!name) throw makeAppError(400, 'Customer name is required.');

  return withTransaction(async (client) => {
    const sRes = await client.query(
      `SELECT default_place_of_supply FROM company_settings WHERE singleton_key = 'default' LIMIT 1`
    );
    const defaultPos = sRes.rows[0]?.default_place_of_supply || 'Andhra Pradesh';

    const insRes = await client.query(
      `INSERT INTO customers (name, address, place_of_supply, mobile, gstin)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING *`,
      [
        name,
        String(body?.address || '').trim(),
        String(body?.placeOfSupply || defaultPos).trim(),
        String(body?.mobile || '').trim(),
        String(body?.gstin || '').trim().toUpperCase()
      ]
    );
    const entry = mapCustomerRow(insRes.rows[0]);
    await insertAuditTx(client, {
      actor,
      action: 'CUSTOMER_CREATED',
      entityType: 'customer',
      entityId: entry.id,
      details: `Added customer ${entry.name}`
    });
    return entry;
  });
}

export async function updateCustomer(id, body, actor) {
  if (!isValidUuid(id)) return null;
  return withTransaction(async (client) => {
    const curRes = await client.query(`SELECT * FROM customers WHERE id = $1 FOR UPDATE`, [id]);
    if (curRes.rows.length === 0) return null;
    const cur = curRes.rows[0];
    const name = body.name !== undefined ? String(body.name).trim() : cur.name;
    if (!name) throw makeAppError(400, 'Customer name cannot be empty.');

    const updRes = await client.query(
      `UPDATE customers
       SET name = $1, address = $2, place_of_supply = $3, mobile = $4, gstin = $5
       WHERE id = $6
       RETURNING *`,
      [
        name,
        body.address !== undefined ? String(body.address).trim() : cur.address,
        body.placeOfSupply !== undefined ? String(body.placeOfSupply).trim() : cur.place_of_supply,
        body.mobile !== undefined ? String(body.mobile).trim() : cur.mobile,
        body.gstin !== undefined ? String(body.gstin).trim().toUpperCase() : cur.gstin,
        id
      ]
    );
    const entry = mapCustomerRow(updRes.rows[0]);
    await insertAuditTx(client, {
      actor,
      action: 'CUSTOMER_UPDATED',
      entityType: 'customer',
      entityId: id,
      details: `Updated customer ${entry.name}`
    });
    return entry;
  });
}

export async function deleteCustomer(id, actor) {
  if (!isValidUuid(id)) return null;
  return withTransaction(async (client) => {
    const delRes = await client.query(`DELETE FROM customers WHERE id = $1 RETURNING *`, [id]);
    if (delRes.rows.length === 0) return null;
    const entry = delRes.rows[0];
    await insertAuditTx(client, {
      actor,
      action: 'CUSTOMER_DELETED',
      entityType: 'customer',
      entityId: id,
      details: `Removed customer ${entry.name}`
    });
    return mapCustomerRow(entry);
  });
}

// ----------------------------------------------------------------------------
// 3. PRODUCTS & PRICING
// ----------------------------------------------------------------------------
export async function listProducts() {
  const rows = await query(`SELECT * FROM products ORDER BY created_at DESC, name ASC`);
  return rows.map(mapProductRow);
}

export async function createProduct(body, actor) {
  const name = String(body?.name || '').trim();
  if (!name) throw makeAppError(400, 'Product name is required.');
  const rateVal =
    body?.rate === '' || body?.rate === undefined || body?.rate === null
      ? null
      : new Decimal(Math.max(0, Number(body.rate) || 0)).toFixed(2);
  const taxRateVal = new Decimal(Math.min(100, Math.max(0, Number(body?.taxRate) || 0))).toFixed(2);

  return withTransaction(async (client) => {
    const insRes = await client.query(
      `INSERT INTO products (name, description, hsn, unit, rate, tax_rate, active)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       RETURNING *`,
      [
        name,
        String(body?.description || '').trim(),
        String(body?.hsn || '').trim(),
        String(body?.unit || 'KGS').trim().toUpperCase(),
        rateVal,
        taxRateVal,
        body?.active !== false
      ]
    );
    const entry = mapProductRow(insRes.rows[0]);
    await insertAuditTx(client, {
      actor,
      action: 'PRODUCT_CREATED',
      entityType: 'product',
      entityId: entry.id,
      details: `Added product ${entry.name}`
    });
    return entry;
  });
}

export async function updateProduct(id, body, actor) {
  if (!isValidUuid(id)) return null;
  return withTransaction(async (client) => {
    const curRes = await client.query(`SELECT * FROM products WHERE id = $1 FOR UPDATE`, [id]);
    if (curRes.rows.length === 0) return null;
    const cur = curRes.rows[0];
    const name = body.name !== undefined ? String(body.name).trim() : cur.name;
    if (!name) throw makeAppError(400, 'Product name cannot be empty.');

    const rateVal =
      body.rate === undefined
        ? cur.rate
        : body.rate === '' || body.rate === null
          ? null
          : new Decimal(Math.max(0, Number(body.rate) || 0)).toFixed(2);
    const taxRateVal =
      body.taxRate === undefined
        ? cur.tax_rate
        : new Decimal(Math.min(100, Math.max(0, Number(body.taxRate) || 0))).toFixed(2);

    const updRes = await client.query(
      `UPDATE products
       SET name = $1, description = $2, hsn = $3, unit = $4, rate = $5, tax_rate = $6, active = $7
       WHERE id = $8
       RETURNING *`,
      [
        name,
        body.description !== undefined ? String(body.description).trim() : cur.description,
        body.hsn !== undefined ? String(body.hsn).trim() : cur.hsn,
        body.unit !== undefined ? String(body.unit).trim().toUpperCase() : cur.unit,
        rateVal,
        taxRateVal,
        body.active !== undefined ? Boolean(body.active) : cur.active,
        id
      ]
    );
    const entry = mapProductRow(updRes.rows[0]);
    await insertAuditTx(client, {
      actor,
      action: 'PRODUCT_UPDATED',
      entityType: 'product',
      entityId: id,
      details: `Updated product ${entry.name}`
    });
    return entry;
  });
}

export async function deleteProduct(id, actor) {
  if (!isValidUuid(id)) return null;
  return withTransaction(async (client) => {
    const delRes = await client.query(`DELETE FROM products WHERE id = $1 RETURNING *`, [id]);
    if (delRes.rows.length === 0) return null;
    const entry = delRes.rows[0];
    await insertAuditTx(client, {
      actor,
      action: 'PRODUCT_DELETED',
      entityType: 'product',
      entityId: id,
      details: `Deleted product ${entry.name}`
    });
    return mapProductRow(entry);
  });
}

// ----------------------------------------------------------------------------
// 4. INVOICES (Transactional Creation, Finalization & Cancellation)
// ----------------------------------------------------------------------------
export async function listInvoices({ q = '', date = '', status = '' } = {}) {
  const conditions = [];
  const params = [];
  let pIdx = 1;

  const trimmedQ = String(q || '').trim();
  if (trimmedQ) {
    params.push(`%${trimmedQ}%`);
    conditions.push(
      `(i.invoice_number ILIKE $${pIdx} OR i.bill_to_name ILIKE $${pIdx} OR i.bill_to_mobile ILIKE $${pIdx} OR i.invoice_date::text ILIKE $${pIdx})`
    );
    pIdx++;
  }
  const trimmedDate = String(date || '').trim();
  if (trimmedDate) {
    params.push(trimmedDate);
    conditions.push(`i.invoice_date = $${pIdx++}::date`);
  }
  const trimmedStatus = String(status || '').trim().toLowerCase();
  if (trimmedStatus && ['draft', 'final', 'cancelled'].includes(trimmedStatus)) {
    params.push(trimmedStatus);
    conditions.push(`i.status = $${pIdx++}`);
  }

  const whereSql = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  const rows = await query(
    `SELECT
       i.*,
       (
         SELECT count(*)::int FROM share_tokens st
         WHERE st.invoice_id = i.id
           AND st.revoked = false
           AND (st.expires_at IS NULL OR st.expires_at > now())
       ) AS active_share_links
     FROM invoices i
     ${whereSql}
     ORDER BY i.created_at DESC`,
    params
  );

  const itemsMap = await fetchItemsByInvoiceIds(rows.map((r) => r.id));
  return rows.map((r) => mapInvoiceRow(r, itemsMap.get(r.id) || [], r.active_share_links));
}

export async function getInvoiceDetail(id) {
  if (!isValidUuid(id)) return null;
  const invRows = await query(`SELECT * FROM invoices WHERE id = $1 LIMIT 1`, [id]);
  if (invRows.length === 0) return null;

  const [itemsMap, shareRows, historyRows, settings] = await Promise.all([
    fetchItemsByInvoiceIds([id]),
    query(`SELECT * FROM share_tokens WHERE invoice_id = $1 ORDER BY created_at DESC`, [id]),
    query(
      `SELECT * FROM audit_log WHERE entity_type = 'invoice' AND entity_id = $1 ORDER BY at DESC`,
      [id]
    ),
    getSettings()
  ]);

  return {
    invoice: mapInvoiceRow(invRows[0], itemsMap.get(id) || []),
    shareLinks: shareRows.map(mapShareTokenRow),
    history: historyRows.map(mapAuditRow),
    settings
  };
}

export async function createInvoice(rawBody, actor) {
  return withTransaction(async (client) => {
    // 1. Lock company_settings row to serialize numbering allocation & prevent concurrent conflicts
    const sRes = await client.query(
      `SELECT * FROM company_settings WHERE singleton_key = 'default' FOR UPDATE`
    );
    if (sRes.rows.length === 0) {
      throw makeAppError(503, 'Company settings have not been initialized in the database.');
    }
    const settings = mapSettingsRow(sRes.rows[0]);

    // 2. Build & validate payload using server-side Decimal.js rules
    const sanitized = buildSanitizedInvoice(rawBody, settings);

    // Safe automatic number allocation if blank/AUTO
    let invoiceNumber = sanitized.invoiceNumber;
    if (!invoiceNumber || invoiceNumber.toUpperCase() === 'AUTO') {
      invoiceNumber = allocateAutoInvoiceNumber(settings);
    }
    if (!sanitized.billTo.name) {
      throw makeAppError(400, 'Customer name (Bill To) is required.');
    }
    if (sanitized.calc.items.length === 0) {
      throw makeAppError(400, 'Add at least one product row.');
    }

    // 3. Enforce uniqueness across ALL statuses (including cancelled)
    const dupRes = await client.query(
      `SELECT id, status FROM invoices WHERE invoice_number_normalized = lower(trim($1)) LIMIT 1`,
      [invoiceNumber]
    );
    if (dupRes.rows.length > 0) {
      throw makeAppError(
        409,
        `Invoice number "${invoiceNumber}" already exists. Cancelled and finalized invoice numbers cannot be reused.`
      );
    }

    // 4. Find or auto-create customer row (nullable reference; invoice keeps its own snapshot)
    const custRes = await client.query(
      `SELECT id FROM customers WHERE lower(trim(name)) = lower(trim($1)) LIMIT 1`,
      [sanitized.billTo.name]
    );
    let customerId = custRes.rows[0]?.id || null;
    if (!customerId) {
      const newCust = await client.query(
        `INSERT INTO customers (name, address, place_of_supply, mobile, gstin)
         VALUES ($1, $2, $3, $4, $5)
         RETURNING id`,
        [
          sanitized.billTo.name,
          sanitized.billTo.address,
          sanitized.billTo.placeOfSupply,
          sanitized.billTo.mobile,
          sanitized.billTo.gstin
        ]
      );
      customerId = newCust.rows[0].id;
    }

    const { calc } = sanitized;
    const settingsSnapshot = sanitized.status === 'final' ? settings : null;

    // 5. Insert invoice record
    let invRow;
    try {
      const insRes = await client.query(
        `INSERT INTO invoices (
          invoice_number, customer_id, invoice_date, due_date, vehicle_number,
          bill_to_name, bill_to_address, bill_to_place_of_supply, bill_to_mobile, bill_to_gstin,
          ship_to_same_as_bill, ship_to_name, ship_to_address,
          total_quantity, total_quantity_display, total_taxable, total_tax, grand_total,
          received_amount, balance_due, status, payment_status,
          is_inter_state, requires_statutory_review,
          settings_snapshot, finalized_at
        ) VALUES (
          $1, $2, $3::date, $4::date, $5,
          $6, $7, $8, $9, $10,
          $11, $12, $13,
          $14, $15, $16, $17, $18,
          $19, $20, $21, $22,
          $23, $24,
          $25::jsonb, $26
        )
        RETURNING *`,
        [
          invoiceNumber,
          customerId,
          sanitized.invoiceDate,
          sanitized.dueDate,
          sanitized.vehicleNumber,
          sanitized.billTo.name,
          sanitized.billTo.address,
          sanitized.billTo.placeOfSupply,
          sanitized.billTo.mobile,
          sanitized.billTo.gstin,
          sanitized.shipToSameAsBill,
          sanitized.shipTo.name,
          sanitized.shipTo.address,
          new Decimal(calc.totalQuantity).toFixed(3),
          calc.totalQuantityDisplay,
          new Decimal(calc.totalTaxable).toFixed(2),
          new Decimal(calc.totalTax).toFixed(2),
          new Decimal(calc.grandTotal).toFixed(2),
          new Decimal(sanitized.receivedAmount).toFixed(2),
          new Decimal(calc.balanceDue).toFixed(2),
          sanitized.status,
          calc.paymentStatus,
          calc.isInterState,
          calc.requiresStatutoryReview,
          settingsSnapshot ? JSON.stringify(settingsSnapshot) : null,
          sanitized.status === 'final' ? new Date().toISOString() : null
        ]
      );
      invRow = insRes.rows[0];
    } catch (err) {
      if (err?.code === '23505') {
        throw makeAppError(409, `Invoice number "${invoiceNumber}" already exists.`);
      }
      throw err;
    }

    // 6. Insert ordered line items with historical snapshots
    await insertInvoiceItemsTx(client, invRow.id, calc.items);

    // 7. Safely advance next_invoice_number inside the same locked transaction
    await advanceNextInvoiceNumberTx(client, invoiceNumber, settings);

    // 8. Record initial payment row if receivedAmount > 0 (never duplicated)
    if (sanitized.receivedAmount > 0) {
      const amtStr = new Decimal(sanitized.receivedAmount).toFixed(2);
      await client.query(
        `INSERT INTO payments (
          invoice_id, invoice_number, customer_name,
          amount, previous_total_received, new_total_received,
          mode, reference, note, recorded_by
        ) VALUES ($1, $2, $3, $4, 0.00, $4, $5, $6, '', $7)`,
        [
          invRow.id,
          invRow.invoice_number,
          sanitized.billTo.name,
          amtStr,
          String(rawBody?.paymentMode || 'Recorded with invoice'),
          String(rawBody?.paymentReference || ''),
          actor || 'admin'
        ]
      );
    }

    // 9. Audit trail
    await insertAuditTx(client, {
      actor,
      action: invRow.status === 'final' ? 'INVOICE_FINALIZED' : 'INVOICE_DRAFT_CREATED',
      entityType: 'invoice',
      entityId: invRow.id,
      details: `Invoice #${invRow.invoice_number} for ${sanitized.billTo.name} (₹ ${calc.grandTotal})`
    });

    const itemsMap = await fetchItemsByInvoiceIds([invRow.id], client);
    return mapInvoiceRow(invRow, itemsMap.get(invRow.id) || []);
  });
}

export async function updateInvoice(id, rawBody, actor) {
  if (!isValidUuid(id)) {
    throw makeAppError(404, 'Invoice not found.');
  }

  return withTransaction(async (client) => {
    // Lock company_settings first (consistent lock order prevents deadlocks!)
    const sRes = await client.query(
      `SELECT * FROM company_settings WHERE singleton_key = 'default' FOR UPDATE`
    );
    if (sRes.rows.length === 0) {
      throw makeAppError(503, 'Company settings have not been initialized in the database.');
    }
    const settings = mapSettingsRow(sRes.rows[0]);

    // Lock invoice row to prevent concurrent edits / double finalization
    const curRes = await client.query(`SELECT * FROM invoices WHERE id = $1 FOR UPDATE`, [id]);
    if (curRes.rows.length === 0) {
      throw makeAppError(404, 'Invoice not found.');
    }
    const existing = curRes.rows[0];
    if (existing.status === 'final') {
      throw makeAppError(
        409,
        'Finalized invoices are locked to preserve the audit trail. Record a payment, cancel with a reason, or create a corrected invoice.'
      );
    }
    if (existing.status === 'cancelled') {
      throw makeAppError(409, 'Cancelled invoices cannot be edited.');
    }

    const sanitized = buildSanitizedInvoice(rawBody, settings);
    let invoiceNumber = sanitized.invoiceNumber || existing.invoice_number;
    if (invoiceNumber.toUpperCase() === 'AUTO') {
      invoiceNumber = allocateAutoInvoiceNumber(settings);
    }
    if (!sanitized.billTo.name) {
      throw makeAppError(400, 'Customer name (Bill To) is required.');
    }
    if (sanitized.calc.items.length === 0) {
      throw makeAppError(400, 'Add at least one product row.');
    }

    // Check duplicate against ALL other invoices (including cancelled)
    const dupRes = await client.query(
      `SELECT id FROM invoices
       WHERE invoice_number_normalized = lower(trim($1)) AND id <> $2
       LIMIT 1`,
      [invoiceNumber, id]
    );
    if (dupRes.rows.length > 0) {
      throw makeAppError(
        409,
        `Invoice number "${invoiceNumber}" already exists. Cancelled and finalized invoice numbers cannot be reused.`
      );
    }

    const { calc } = sanitized;
    const isFinalizing = sanitized.status === 'final';
    const settingsSnapshot = isFinalizing ? settings : existing.settings_snapshot;

    let updRow;
    try {
      const updRes = await client.query(
        `UPDATE invoices SET
          invoice_number = $1,
          invoice_date = $2::date,
          due_date = $3::date,
          vehicle_number = $4,
          bill_to_name = $5,
          bill_to_address = $6,
          bill_to_place_of_supply = $7,
          bill_to_mobile = $8,
          bill_to_gstin = $9,
          ship_to_same_as_bill = $10,
          ship_to_name = $11,
          ship_to_address = $12,
          total_quantity = $13,
          total_quantity_display = $14,
          total_taxable = $15,
          total_tax = $16,
          grand_total = $17,
          received_amount = $18,
          balance_due = $19,
          status = $20,
          payment_status = $21,
          is_inter_state = $22,
          requires_statutory_review = $23,
          settings_snapshot = $24::jsonb,
          finalized_at = $25
         WHERE id = $26
         RETURNING *`,
        [
          invoiceNumber,
          sanitized.invoiceDate,
          sanitized.dueDate,
          sanitized.vehicleNumber,
          sanitized.billTo.name,
          sanitized.billTo.address,
          sanitized.billTo.placeOfSupply,
          sanitized.billTo.mobile,
          sanitized.billTo.gstin,
          sanitized.shipToSameAsBill,
          sanitized.shipTo.name,
          sanitized.shipTo.address,
          new Decimal(calc.totalQuantity).toFixed(3),
          calc.totalQuantityDisplay,
          new Decimal(calc.totalTaxable).toFixed(2),
          new Decimal(calc.totalTax).toFixed(2),
          new Decimal(calc.grandTotal).toFixed(2),
          new Decimal(sanitized.receivedAmount).toFixed(2),
          new Decimal(calc.balanceDue).toFixed(2),
          sanitized.status,
          calc.paymentStatus,
          calc.isInterState,
          calc.requiresStatutoryReview,
          settingsSnapshot ? JSON.stringify(settingsSnapshot) : null,
          isFinalizing ? new Date().toISOString() : existing.finalized_at,
          id
        ]
      );
      updRow = updRes.rows[0];
    } catch (err) {
      if (err?.code === '23505') {
        throw makeAppError(409, `Invoice number "${invoiceNumber}" already exists.`);
      }
      throw err;
    }

    // Replace draft line items cleanly with fresh ordered snapshots
    await client.query(`DELETE FROM invoice_items WHERE invoice_id = $1`, [id]);
    await insertInvoiceItemsTx(client, id, calc.items);

    if (isFinalizing) {
      await advanceNextInvoiceNumberTx(client, invoiceNumber, settings);

      // Ensure initial payment is never duplicated when finalizing a draft
      if (sanitized.receivedAmount > 0) {
        const payCnt = await client.query(
          `SELECT count(*)::int AS c FROM payments WHERE invoice_id = $1`,
          [id]
        );
        if ((payCnt.rows[0]?.c || 0) === 0) {
          const amtStr = new Decimal(sanitized.receivedAmount).toFixed(2);
          await client.query(
            `INSERT INTO payments (
              invoice_id, invoice_number, customer_name,
              amount, previous_total_received, new_total_received,
              mode, reference, note, recorded_by
            ) VALUES ($1, $2, $3, $4, 0.00, $4, $5, $6, '', $7)`,
            [
              id,
              updRow.invoice_number,
              sanitized.billTo.name,
              amtStr,
              String(rawBody?.paymentMode || 'Recorded with invoice'),
              String(rawBody?.paymentReference || ''),
              actor || 'admin'
            ]
          );
        }
      }
    }

    await insertAuditTx(client, {
      actor,
      action: isFinalizing ? 'INVOICE_FINALIZED' : 'INVOICE_DRAFT_UPDATED',
      entityType: 'invoice',
      entityId: id,
      details: `Invoice #${updRow.invoice_number} updated (₹ ${calc.grandTotal})`
    });

    const itemsMap = await fetchItemsByInvoiceIds([id], client);
    return mapInvoiceRow(updRow, itemsMap.get(id) || []);
  });
}

export async function recordPayment(id, body, actor) {
  if (!isValidUuid(id)) {
    throw makeAppError(404, 'Invoice not found.');
  }

  const parsedInput = Number(body?.receivedAmount);
  if (!Number.isFinite(parsedInput) || parsedInput < 0) {
    throw makeAppError(400, 'Received amount must be a valid non-negative number.');
  }

  return withTransaction(async (client) => {
    const curRes = await client.query(`SELECT * FROM invoices WHERE id = $1 FOR UPDATE`, [id]);
    if (curRes.rows.length === 0) {
      throw makeAppError(404, 'Invoice not found.');
    }
    const inv = curRes.rows[0];
    if (inv.status === 'cancelled') {
      throw makeAppError(409, 'Cannot record payment on a cancelled invoice.');
    }

    const prevDec = new Decimal(inv.received_amount || 0).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
    const nextDec = new Decimal(parsedInput).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
    const grandDec = new Decimal(inv.grand_total || 0).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
    if (nextDec.gt(grandDec)) {
      throw makeAppError(
        400,
        `Received amount (₹ ${nextDec.toString()}) cannot exceed the grand total (₹ ${grandDec.toString()}).`
      );
    }
    const deltaDec = nextDec.minus(prevDec).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
    const balanceDec = grandDec.minus(nextDec).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);

    let paymentStatus = 'Unpaid';
    if (grandDec.isZero() && nextDec.isZero()) {
      paymentStatus = 'Zero';
    } else if (balanceDec.lte(0)) {
      paymentStatus = 'Paid';
    } else if (nextDec.gt(0)) {
      paymentStatus = 'Partial';
    }

    const updRes = await client.query(
      `UPDATE invoices
       SET received_amount = $1, balance_due = $2, payment_status = $3
       WHERE id = $4
       RETURNING *`,
      [nextDec.toFixed(2), balanceDec.toFixed(2), paymentStatus, id]
    );

    if (!deltaDec.isZero()) {
      await client.query(
        `INSERT INTO payments (
          invoice_id, invoice_number, customer_name,
          amount, previous_total_received, new_total_received,
          mode, reference, note, recorded_by
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
        [
          id,
          inv.invoice_number,
          inv.bill_to_name,
          deltaDec.toFixed(2),
          prevDec.toFixed(2),
          nextDec.toFixed(2),
          String(body?.mode || 'Direct'),
          String(body?.reference || ''),
          String(body?.note || ''),
          actor || 'admin'
        ]
      );
      await insertAuditTx(client, {
        actor,
        action: 'PAYMENT_UPDATED',
        entityType: 'invoice',
        entityId: id,
        details: `Received amount updated from ₹ ${prevDec.toString()} to ₹ ${nextDec.toString()} (${paymentStatus})`
      });
    }

    const itemsMap = await fetchItemsByInvoiceIds([id], client);
    return mapInvoiceRow(updRes.rows[0], itemsMap.get(id) || []);
  });
}

export async function cancelInvoice(id, reason, actor) {
  if (!isValidUuid(id)) {
    throw makeAppError(404, 'Invoice not found.');
  }
  const cleanReason = String(reason || '').trim();
  if (!cleanReason) {
    throw makeAppError(400, 'Please provide a reason for cancellation.');
  }

  return withTransaction(async (client) => {
    const curRes = await client.query(`SELECT * FROM invoices WHERE id = $1 FOR UPDATE`, [id]);
    if (curRes.rows.length === 0) {
      throw makeAppError(404, 'Invoice not found.');
    }
    const inv = curRes.rows[0];
    if (inv.status === 'cancelled') {
      throw makeAppError(409, 'Invoice is already cancelled.');
    }

    const updRes = await client.query(
      `UPDATE invoices
       SET status = 'cancelled', cancelled_at = now(), cancellation_reason = $1
       WHERE id = $2
       RETURNING *`,
      [cleanReason, id]
    );

    // Auto-revoke all active share links for this cancelled invoice
    await client.query(
      `UPDATE share_tokens SET revoked = true WHERE invoice_id = $1 AND revoked = false`,
      [id]
    );

    await insertAuditTx(client, {
      actor,
      action: 'INVOICE_CANCELLED',
      entityType: 'invoice',
      entityId: id,
      details: `Cancelled Invoice #${inv.invoice_number}. Reason: ${cleanReason}`
    });

    const itemsMap = await fetchItemsByInvoiceIds([id], client);
    return mapInvoiceRow(updRes.rows[0], itemsMap.get(id) || []);
  });
}

// ----------------------------------------------------------------------------
// 5. SHARE TOKENS (Cryptographically Random, Expiring & Revocable)
// ----------------------------------------------------------------------------
export async function createShareToken(invoiceId, expiresInDays, actor) {
  if (!isValidUuid(invoiceId)) {
    throw makeAppError(404, 'Invoice not found.');
  }
  const days = Math.min(90, Math.max(1, Number(expiresInDays) || 7));

  return withTransaction(async (client) => {
    const invRes = await client.query(`SELECT id, status FROM invoices WHERE id = $1 FOR UPDATE`, [invoiceId]);
    if (invRes.rows.length === 0) {
      throw makeAppError(404, 'Invoice not found.');
    }
    if (invRes.rows[0].status === 'cancelled') {
      throw makeAppError(409, 'Cannot share a cancelled invoice.');
    }

    const token = generateShareToken();
    const expiresAt = new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString();

    const insRes = await client.query(
      `INSERT INTO share_tokens (token, invoice_id, expires_at, revoked)
       VALUES ($1, $2, $3, false)
       RETURNING *`,
      [token, invoiceId, expiresAt]
    );

    await insertAuditTx(client, {
      actor,
      action: 'SHARE_LINK_CREATED',
      entityType: 'invoice',
      entityId: invoiceId,
      details: `Created private share link expiring in ${days} day(s)`
    });

    return mapShareTokenRow(insRes.rows[0]);
  });
}

export async function revokeShareToken(tokenStr, actor) {
  return withTransaction(async (client) => {
    const updRes = await client.query(
      `UPDATE share_tokens SET revoked = true WHERE token = $1 RETURNING *`,
      [String(tokenStr || '')]
    );
    if (updRes.rows.length === 0) return null;
    const row = updRes.rows[0];
    await insertAuditTx(client, {
      actor,
      action: 'SHARE_LINK_REVOKED',
      entityType: 'invoice',
      entityId: row.invoice_id,
      details: 'Revoked private share link'
    });
    return mapShareTokenRow(row);
  });
}

export async function getSharedInvoiceByToken(tokenStr) {
  const rows = await query(
    `SELECT
       st.expires_at AS share_expires_at,
       st.revoked AS share_revoked,
       i.*
     FROM share_tokens st
     JOIN invoices i ON i.id = st.invoice_id
     WHERE st.token = $1
     LIMIT 1`,
    [String(tokenStr || '')]
  );

  if (rows.length === 0 || rows[0].share_revoked) {
    throw makeAppError(404, 'This invoice link is invalid or has been revoked.');
  }
  const row = rows[0];
  if (row.share_expires_at && Date.now() > new Date(row.share_expires_at).getTime()) {
    throw makeAppError(410, 'This invoice link has expired.');
  }
  if (row.status === 'cancelled') {
    throw makeAppError(404, 'Invoice not available.');
  }

  const itemsMap = await fetchItemsByInvoiceIds([row.id]);
  const settings = row.settings_snapshot || (await getSettings());

  // Expose strictly the authorized invoice snapshot — zero other customers or internal admin fields
  return {
    invoice: {
      invoiceNumber: row.invoice_number,
      invoiceDate: toDateOnly(row.invoice_date),
      dueDate: toDateOnly(row.due_date),
      vehicleNumber: row.vehicle_number,
      billTo: {
        name: row.bill_to_name,
        address: row.bill_to_address,
        placeOfSupply: row.bill_to_place_of_supply,
        mobile: row.bill_to_mobile,
        gstin: row.bill_to_gstin
      },
      shipToSameAsBill: Boolean(row.ship_to_same_as_bill),
      shipTo: {
        name: row.ship_to_name,
        address: row.ship_to_address
      },
      items: (itemsMap.get(row.id) || []).map((it) => ({
        name: it.name,
        description: it.description,
        hsn: it.hsn,
        quantity: it.quantity,
        unit: it.unit,
        rate: it.rate,
        taxRate: it.taxRate
      })),
      receivedAmount: num(row.received_amount, 0),
      status: row.status
    },
    settings,
    expiresAt: toIsoString(row.share_expires_at)
  };
}

// ----------------------------------------------------------------------------
// 6. PAYMENTS & AUDIT LOG
// ----------------------------------------------------------------------------
export async function listPayments() {
  const [paymentRows, invoiceRows] = await Promise.all([
    query(`SELECT * FROM payments ORDER BY recorded_at DESC LIMIT 500`),
    query(`SELECT * FROM invoices WHERE status <> 'cancelled' ORDER BY created_at DESC`)
  ]);
  const itemsMap = await fetchItemsByInvoiceIds(invoiceRows.map((r) => r.id));
  return {
    payments: paymentRows.map(mapPaymentRow),
    invoices: invoiceRows.map((r) => mapInvoiceRow(r, itemsMap.get(r.id) || []))
  };
}

export async function listAuditLog(limit = 100) {
  const safeLimit = Math.min(500, Math.max(1, Number(limit) || 100));
  const rows = await query(`SELECT * FROM audit_log ORDER BY at DESC LIMIT $1`, [safeLimit]);
  return rows.map(mapAuditRow);
}
