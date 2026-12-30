import crypto from 'crypto';
import Decimal from 'decimal.js';
import { query, withTransaction, withResetTransaction, isDatabaseConfigured } from './db.js';
import { calculateInvoice } from '../src/invoice/calculations.js';

Decimal.set({ precision: 20, rounding: Decimal.ROUND_HALF_UP });

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE_ONLY_RE = /^\d{4}-\d{2}-\d{2}$/;
const DECIMAL_3_RE = /^\d+(\.\d{1,3})?$/;
const SIGNED_DECIMAL_3_RE = /^-?\d+(\.\d{1,3})?$/;
const IDEM_KEY_RE = /^[A-Za-z0-9:._-]{8,160}$/;
const NUMERIC_16_3_MAX = new Decimal('9999999999999.999');
const VALID_MOVEMENT_TYPES = new Set([
  'STOCK_IN',
  'STOCK_ADD_REVERSAL',
  'INVOICE_DEDUCTION',
  'INVOICE_CANCEL_RESTORE',
  'GOODS_RETURN_RESTORE',
  'ADJUSTMENT_IN',
  'ADJUSTMENT_OUT'
]);
const DELETABLE_MOVEMENT_TYPES = new Set([
  'STOCK_IN',
  'ADJUSTMENT_IN',
  'ADJUSTMENT_OUT',
  'STOCK_ADD_REVERSAL'
]);

function getStockStatus(stockQty, lowStockThreshold) {
  const qty = new Decimal(stockQty || 0);
  const thr = new Decimal(lowStockThreshold || 0);
  if (qty.lt(0)) return 'Stock Shortage';
  if (qty.eq(0)) return 'Out of Stock';
  if (qty.gt(0) && qty.lte(thr)) return 'Low Stock';
  return 'In Stock';
}

function parseStrictKgDecimal(raw, label, { allowZero = false } = {}) {
  if (raw === '' || raw === null || raw === undefined) {
    throw makeAppError(400, `${label} is required.`);
  }
  const str = typeof raw === 'number' ? (Number.isFinite(raw) ? raw.toString() : 'INVALID') : String(raw).trim();
  if (!DECIMAL_3_RE.test(str)) {
    throw makeAppError(
      400,
      `${label} must be a non-negative number with at most 3 decimal places (e.g. 10.500).`
    );
  }
  const dec = new Decimal(str);
  if (!dec.isFinite() || dec.gt(NUMERIC_16_3_MAX)) {
    throw makeAppError(400, `${label} exceeds the supported numeric limit.`);
  }
  if (!allowZero && dec.lte(0)) {
    throw makeAppError(400, `${label} must be greater than zero.`);
  }
  return dec.toDecimalPlaces(3);
}

function parseStrictSignedKgDecimal(raw, label) {
  if (raw === '' || raw === null || raw === undefined) {
    throw makeAppError(400, `${label} is required.`);
  }
  const str = typeof raw === 'number' ? (Number.isFinite(raw) ? raw.toString() : 'INVALID') : String(raw).trim();
  if (!SIGNED_DECIMAL_3_RE.test(str)) {
    throw makeAppError(
      400,
      `${label} must be a valid number with at most 3 decimal places (e.g. -5.000 or 10.500).`
    );
  }
  const dec = new Decimal(str);
  if (!dec.isFinite() || dec.abs().gt(NUMERIC_16_3_MAX)) {
    throw makeAppError(400, `${label} exceeds the supported numeric limit.`);
  }
  return dec.toDecimalPlaces(3);
}

function parseIdempotencyKey(raw) {
  const key = String(raw || '').trim();
  if (!IDEM_KEY_RE.test(key)) {
    throw makeAppError(
      400,
      'A valid idempotencyKey (8–160 chars: letters, numbers, :, ., _, -) is required.'
    );
  }
  return key;
}

function hashCanonicalRequest(payload) {
  return crypto.createHash('sha256').update(JSON.stringify(payload)).digest('hex');
}

async function withStockRetryTx(callback, maxAttempts = 3) {
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await withTransaction(callback);
    } catch (err) {
      const idemRace =
        err?.code === '23505' &&
        (err?.constraint === 'stock_idempotency_pkey' || err?.constraint === 'stock_movements_idempotency_key_key');
      if (idemRace && attempt < maxAttempts) {
        continue;
      }
      if ((err?.code === '40001' || err?.code === '40P01') && attempt < maxAttempts) {
        continue;
      }
      throw err;
    }
  }
}

async function withResetRetryTx(callback, maxAttempts = 3) {
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await withResetTransaction(callback);
    } catch (err) {
      const idemRace =
        err?.code === '23505' &&
        (err?.constraint === 'stock_idempotency_pkey' || err?.constraint === 'stock_movements_idempotency_key_key');
      if (idemRace && attempt < maxAttempts) {
        continue;
      }
      if ((err?.code === '40001' || err?.code === '40P01') && attempt < maxAttempts) {
        continue;
      }
      throw err;
    }
  }
}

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
  const stockDec = new Decimal(row.stock_qty ?? 0).toDecimalPlaces(3);
  const thrDec = new Decimal(row.low_stock_threshold ?? 0).toDecimalPlaces(3);
  return {
    id: row.id,
    catalogKey: row.catalog_key || null,
    name: row.name,
    description: row.description,
    hsn: row.hsn,
    unit: row.unit,
    rate: row.rate === null || row.rate === undefined ? '' : num(row.rate, 0),
    taxRate: num(row.tax_rate, 0),
    stockQty: num(stockDec.toFixed(3), 0),
    stockQtyDisplay: stockDec.toFixed(3),
    lowStockThreshold: num(thrDec.toFixed(3), 0),
    lowStockThresholdDisplay: thrDec.toFixed(3),
    stockStatus: getStockStatus(stockDec, thrDec),
    active: Boolean(row.active),
    updatedAt: toIsoString(row.updated_at)
  };
}

function mapStockItemRow(row) {
  const stockDec = new Decimal(row.stock_qty ?? 0).toDecimalPlaces(3);
  const thrDec = new Decimal(row.low_stock_threshold ?? 0).toDecimalPlaces(3);
  return {
    productId: row.id,
    catalogKey: row.catalog_key || null,
    name: row.name,
    hsn: row.hsn,
    unit: row.unit,
    stockQty: num(stockDec.toFixed(3), 0),
    stockQtyDisplay: stockDec.toFixed(3),
    lowStockThreshold: num(thrDec.toFixed(3), 0),
    lowStockThresholdDisplay: thrDec.toFixed(3),
    status: getStockStatus(stockDec, thrDec),
    updatedAt: toIsoString(row.updated_at)
  };
}

function mapStockMovementRow(row) {
  const deltaDec = new Decimal(row.quantity_delta).toDecimalPlaces(3);
  const prevDec = new Decimal(row.previous_balance).toDecimalPlaces(3);
  const nextDec = new Decimal(row.new_balance).toDecimalPlaces(3);
  const hasEligibilityCtx =
    row.current_stock !== undefined &&
    row.current_stock !== null &&
    row.product_latest_seq !== undefined &&
    row.product_latest_seq !== null;

  const base = {
    id: row.id,
    ledgerSeq: row.ledger_seq !== undefined && row.ledger_seq !== null ? Number(row.ledger_seq) : null,
    productId: row.product_id,
    productName: row.product_name || '',
    catalogKey: row.catalog_key || null,
    invoiceId: row.invoice_id || null,
    invoiceNumber: row.invoice_number || '',
    invoiceDeleted: row.invoice_identity_state === 'deleted',
    returnOperationId: row.return_operation_id || null,
    reversedMovementId: row.reversed_movement_id || null,
    isReversed: Boolean(row.is_reversed),
    movementType: row.movement_type,
    quantityDelta: num(deltaDec.toFixed(3), 0),
    quantityDeltaDisplay: deltaDec.toFixed(3),
    previousBalance: num(prevDec.toFixed(3), 0),
    previousBalanceDisplay: prevDec.toFixed(3),
    newBalance: num(nextDec.toFixed(3), 0),
    newBalanceDisplay: nextDec.toFixed(3),
    unit: row.unit,
    actor: row.actor,
    reason: row.reason,
    idempotencyKey: row.idempotency_key,
    createdAt: toIsoString(row.created_at)
  };

  if (hasEligibilityCtx) {
    const currentDec = new Decimal(row.current_stock).toDecimalPlaces(3);
    const projectedDec = currentDec.minus(deltaDec).toDecimalPlaces(3);
    const isLatest = String(row.ledger_seq) === String(row.product_latest_seq);
    let canDelete = false;
    let deleteBlockReason = '';

    if (!DELETABLE_MOVEMENT_TYPES.has(row.movement_type)) {
      deleteBlockReason = `Invoice-linked ${row.movement_type} movements cannot be deleted individually.`;
    } else if (row.invoice_id) {
      deleteBlockReason = 'Movements linked to an invoice cannot be deleted individually.';
    } else if (Boolean(row.is_reversed)) {
      deleteBlockReason = 'Referenced by a Stock Add Reversal. Delete the reversal first if eligible.';
    } else if (!isLatest) {
      deleteBlockReason = 'Only the latest movement for this product can be permanently deleted (LIFO).';
    } else if (!currentDec.eq(nextDec)) {
      deleteBlockReason = 'Current product stock does not match this movement balance. Refresh and inspect.';
    } else {
      canDelete = true;
    }

    base.currentStock = num(currentDec.toFixed(3), 0);
    base.currentStockDisplay = currentDec.toFixed(3);
    base.projectedStockAfterDeletion = num(projectedDec.toFixed(3), 0);
    base.projectedStockAfterDeletionDisplay = projectedDec.toFixed(3);
    base.canDelete = canDelete;
    base.deleteBlockReason = deleteBlockReason;
  }

  return base;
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
    stockDeductedAt: toIsoString(row.stock_deducted_at),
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

function parseDraftQuantity(raw, fieldLabel) {
  if (raw === '' || raw === null || raw === undefined) return 0;
  const str = typeof raw === 'number' ? (Number.isFinite(raw) ? raw.toString() : 'INVALID') : String(raw).trim();
  if (str === '') return 0;
  if (!DECIMAL_3_RE.test(str)) {
    throw makeAppError(
      400,
      `${fieldLabel} must be a non-negative number with at most 3 decimal places (e.g. 10.500).`
    );
  }
  const dec = new Decimal(str);
  if (!dec.isFinite() || dec.gt(NUMERIC_16_3_MAX)) {
    throw makeAppError(400, `${fieldLabel} exceeds the supported numeric limit.`);
  }
  return dec.toDecimalPlaces(3).toNumber();
}

function buildStockWarning(prodRow, availableDec, requestedDec) {
  const newBalDec = availableDec.minus(requestedDec).toDecimalPlaces(3);
  const existingShortageDec = availableDec.lt(0) ? availableDec.abs().toDecimalPlaces(3) : new Decimal(0);
  const totalShortageDec = requestedDec.gt(availableDec)
    ? requestedDec.minus(availableDec).toDecimalPlaces(3)
    : new Decimal(0);
  const additionalShortageDec = totalShortageDec.minus(existingShortageDec).toDecimalPlaces(3);
  if (totalShortageDec.lte(0)) return null;
  const thrDec = new Decimal(prodRow.low_stock_threshold ?? 0).toDecimalPlaces(3);
  return {
    productId: prodRow.id,
    catalogKey: prodRow.catalog_key || null,
    productName: prodRow.name,
    unit: 'KGS',
    availableQty: num(availableDec.toFixed(3), 0),
    availableQtyDisplay: availableDec.toFixed(3),
    requestedQty: num(requestedDec.toFixed(3), 0),
    requestedQtyDisplay: requestedDec.toFixed(3),
    existingShortage: num(existingShortageDec.toFixed(3), 0),
    existingShortageDisplay: existingShortageDec.toFixed(3),
    totalShortage: num(totalShortageDec.toFixed(3), 0),
    totalShortageDisplay: totalShortageDec.toFixed(3),
    additionalShortage: num(additionalShortageDec.toFixed(3), 0),
    additionalShortageDisplay: additionalShortageDec.toFixed(3),
    newBalance: num(newBalDec.toFixed(3), 0),
    newBalanceDisplay: newBalDec.toFixed(3),
    status: getStockStatus(newBalDec, thrDec)
  };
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

  const rawItems = Array.isArray(raw?.items) ? raw.items : [];
  const items = [];
  for (let idx = 0; idx < rawItems.length; idx++) {
    const it = rawItems[idx];
    const rowNo = idx + 1;
    const rawProductId = String(it?.productId ?? '').trim();
    const rawName = String(it?.name || '').trim();
    const hasAnyContent =
      Boolean(rawProductId) ||
      Boolean(rawName) ||
      (it?.quantity !== '' && it?.quantity !== null && it?.quantity !== undefined) ||
      (it?.rate !== '' && it?.rate !== null && it?.rate !== undefined);

    if (!hasAnyContent) continue;

    let productId = null;
    if (rawProductId) {
      if (!isValidUuid(rawProductId)) {
        throw makeAppError(400, `Item #${rowNo} has an invalid productId UUID.`);
      }
      productId = rawProductId.toLowerCase();
    } else if (isFinal) {
      throw makeAppError(
        400,
        `Item #${rowNo}${rawName ? ` (${rawName})` : ''} must be linked to one of the five catalogue products before finalizing.`
      );
    } else if (!rawName) {
      continue;
    }

    const label = rawName || `item #${rowNo}`;
    const hsn = String(it?.hsn ?? '').trim();
    const unit = String(it?.unit || 'KGS').trim().toUpperCase();
    const quantity = isFinal
      ? parseStrictKgDecimal(it?.quantity, `Quantity for item #${rowNo} (${label})`, { allowZero: false }).toNumber()
      : parseDraftQuantity(it?.quantity, `Quantity for item #${rowNo} (${label})`);
    const rate = parseNonNegativeFinite(it?.rate, `Rate for item #${rowNo} (${label})`);
    const taxRate = parseNonNegativeFinite(it?.taxRate, `Tax rate for item #${rowNo} (${label})`);
    if (taxRate > 100) {
      throw makeAppError(400, `Tax rate for item #${rowNo} (${label}) cannot exceed 100%.`);
    }
    if (isFinal && unit !== 'KGS') {
      throw makeAppError(400, `Unit for item #${rowNo} (${label}) must be KGS.`);
    }
    if (!isFinal && productId && unit !== 'KGS') {
      throw makeAppError(400, `Unit for item #${rowNo} (${label}) must be KGS.`);
    }

    items.push({
      productId,
      name: rawName,
      description: String(it?.description || '').trim(),
      hsn,
      quantity,
      unit,
      rate,
      taxRate
    });
  }

  const rawInvNo = String(raw?.invoiceNumber ?? '').trim();
  const invoiceDate = String(raw?.invoiceDate || '').trim() || new Date().toISOString().slice(0, 10);
  const dueDate = String(raw?.dueDate || '').trim() || null;
  const vehicleNumber = String(raw?.vehicleNumber || '').trim().toUpperCase();
  const rawReceived = parseNonNegativeFinite(raw?.receivedAmount, 'Received amount');
  const receivedAmount = new Decimal(rawReceived)
    .toDecimalPlaces(2, Decimal.ROUND_HALF_UP)
    .toNumber();

  return {
    invoiceNumber: rawInvNo,
    invoiceDate,
    dueDate,
    vehicleNumber,
    billTo,
    shipToSameAsBill,
    shipTo,
    items,
    receivedAmount,
    status
  };
}

function finalizeInvoicePayload(sanitized, settings) {
  const calc = calculateInvoice(
    { billTo: sanitized.billTo, items: sanitized.items, receivedAmount: sanitized.receivedAmount },
    settings.state || 'Andhra Pradesh'
  );

  if (sanitized.status === 'final' && new Decimal(sanitized.receivedAmount).gt(new Decimal(calc.grandTotal))) {
    throw makeAppError(
      400,
      `Received amount (₹ ${sanitized.receivedAmount}) cannot exceed the grand total (₹ ${calc.grandTotal}).`
    );
  }
  return calc;
}

function buildInvoiceFinalizeHash({ mode, invoiceId, sanitized, rawBody }) {
  const normalizedItems = sanitized.items.map((it) => ({
    productId: it.productId || null,
    description: it.description || '',
    quantity: new Decimal(it.quantity).toDecimalPlaces(3).toFixed(3),
    unit: it.unit,
    rate: new Decimal(it.rate).toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2),
    taxRate: new Decimal(it.taxRate).toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2)
  }));
  const invNoRaw = sanitized.invoiceNumber;
  const invNoKey = !invNoRaw || invNoRaw.toUpperCase() === 'AUTO' ? 'AUTO' : invNoRaw;
  return hashCanonicalRequest({
    operationType: 'INVOICE_FINALIZE',
    mode,
    invoiceId: invoiceId ? String(invoiceId).toLowerCase() : null,
    invoiceNumber: invNoKey,
    invoiceDate: sanitized.invoiceDate,
    dueDate: sanitized.dueDate || null,
    vehicleNumber: sanitized.vehicleNumber || '',
    billTo: sanitized.billTo,
    shipToSameAsBill: sanitized.shipToSameAsBill,
    shipTo: sanitized.shipTo,
    receivedAmount: new Decimal(sanitized.receivedAmount).toFixed(2),
    paymentMode: String(rawBody?.paymentMode || ''),
    paymentReference: String(rawBody?.paymentReference || ''),
    items: normalizedItems
  });
}

async function lockAndApplyCanonicalProductsTx(client, items, isFinal) {
  const uniqueIds = Array.from(
    new Set(items.map((it) => it.productId).filter(Boolean))
  ).sort();

  const lockedProducts = new Map();
  if (uniqueIds.length > 0) {
    const prodRes = await client.query(
      `SELECT * FROM products WHERE id = ANY($1::uuid[]) ORDER BY id ASC FOR UPDATE`,
      [uniqueIds]
    );
    for (const row of prodRes.rows) {
      lockedProducts.set(String(row.id).toLowerCase(), row);
    }
    for (const pid of uniqueIds) {
      const prod = lockedProducts.get(pid);
      if (!prod) {
        throw makeAppError(400, 'Invoice contains an unknown productId that does not exist in the fixed catalogue.');
      }
      if (!prod.active) {
        throw makeAppError(400, `Product "${prod.name}" is inactive and cannot be used.`);
      }
      if (String(prod.unit || '').trim().toUpperCase() !== 'KGS') {
        throw makeAppError(400, `Product "${prod.name}" has an unsupported unit (expected KGS).`);
      }
    }
  }

  const canonicalItems = items.map((it, idx) => {
    if (!it.productId) {
      if (isFinal) {
        throw makeAppError(400, `Item #${idx + 1} must be linked to a valid catalogue product UUID.`);
      }
      return it;
    }
    const prod = lockedProducts.get(it.productId);
    const canonicalHsn = String(prod.hsn || '').trim();
    if (isFinal && !canonicalHsn) {
      throw makeAppError(400, `Canonical HSN code is missing for product "${prod.name}".`);
    }
    return {
      ...it,
      productId: prod.id,
      name: prod.name,
      description: it.description !== '' ? it.description : (prod.description || ''),
      hsn: canonicalHsn || it.hsn,
      unit: 'KGS'
    };
  });

  return { lockedProducts, sortedProductIds: uniqueIds, canonicalItems };
}

async function applyInvoiceStockDeductionTx(client, { invoiceRow, canonicalItems, lockedProducts, sortedProductIds, actor }) {
  const aggregated = new Map();
  for (const it of canonicalItems) {
    const pid = String(it.productId).toLowerCase();
    const prev = aggregated.get(pid) || new Decimal(0);
    aggregated.set(pid, prev.plus(new Decimal(it.quantity)).toDecimalPlaces(3));
  }

  const stockWarnings = [];
  for (const pid of sortedProductIds) {
    const reqDec = aggregated.get(pid);
    if (!reqDec || reqDec.lte(0)) continue;
    const prod = lockedProducts.get(pid);
    const prevDec = new Decimal(prod.stock_qty ?? 0).toDecimalPlaces(3);
    const nextDec = prevDec.minus(reqDec).toDecimalPlaces(3);
    if (nextDec.abs().gt(NUMERIC_16_3_MAX)) {
      throw makeAppError(400, `Resulting stock balance for "${prod.name}" exceeds supported NUMERIC(16,3) limit.`);
    }

    const warning = buildStockWarning(prod, prevDec, reqDec);
    if (warning) stockWarnings.push(warning);

    await client.query(
      `UPDATE products SET stock_qty = $1 WHERE id = $2`,
      [nextDec.toFixed(3), prod.id]
    );

    const deductKey = `inv-deduct:${invoiceRow.id}:${prod.id}`;
    await client.query(
      `INSERT INTO stock_movements (
        product_id, invoice_id, invoice_number, return_operation_id,
        movement_type, quantity_delta, previous_balance, new_balance,
        unit, actor, reason, idempotency_key
      ) VALUES (
        $1, $2, $3, NULL,
        'INVOICE_DEDUCTION', $4, $5, $6,
        'KGS', $7, $8, $9
      )`,
      [
        prod.id,
        invoiceRow.id,
        invoiceRow.invoice_number,
        reqDec.neg().toFixed(3),
        prevDec.toFixed(3),
        nextDec.toFixed(3),
        actor || 'admin',
        `Automatic deduction on invoice #${invoiceRow.invoice_number} finalization`,
        deductKey
      ]
    );
  }

  return stockWarnings;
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

async function allocateAutoInvoiceNumberTx(client, settings) {
  let nextNum = settings.nextInvoiceNumber;
  while (true) {
    if (!Number.isSafeInteger(nextNum) || nextNum < 1 || nextNum >= PG_INT_MAX) {
      throw makeAppError(
        409,
        'Invoice numbering limit reached (maximum sequence is 2,147,483,646). Please configure a new invoice prefix or adjust numbering settings.'
      );
    }
    const candidate = `${settings.invoicePrefix || ''}${nextNum}`;
    const existsRes = await client.query(
      `SELECT 1 FROM invoice_identities WHERE invoice_number_normalized = lower(trim($1))
       UNION ALL
       SELECT 1 FROM invoices WHERE invoice_number_normalized = lower(trim($1))
       LIMIT 1`,
      [candidate]
    );
    if (existsRes.rows.length === 0) {
      return candidate;
    }
    nextNum += 1;
  }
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
    const productId = it.productId || null;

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
// 3. PRODUCTS & PRICING (Fixed 5-Product Catalogue)
// ----------------------------------------------------------------------------
export async function listProducts() {
  const rows = await query(`SELECT * FROM products ORDER BY created_at ASC, name ASC`);
  return rows.map(mapProductRow);
}

export async function createProduct() {
  throw makeAppError(
    403,
    'The product catalogue is fixed to the five approved products. New products cannot be added.'
  );
}

export async function updateProduct(id, body, actor) {
  if (!isValidUuid(id)) return null;

  // Reject direct stock / threshold writes through the product API
  if (body?.stockQty !== undefined || body?.stock_qty !== undefined || body?.lowStockThreshold !== undefined || body?.low_stock_threshold !== undefined) {
    throw makeAppError(
      400,
      'Stock quantities and low-stock thresholds cannot be modified through the product endpoint. Use the Stock Management APIs.'
    );
  }

  return withTransaction(async (client) => {
    const curRes = await client.query(`SELECT * FROM products WHERE id = $1 FOR UPDATE`, [id]);
    if (curRes.rows.length === 0) return null;
    const cur = curRes.rows[0];

    // Block identity, HSN, unit, description, and deactivation changes
    const identityChanged =
      (body?.name !== undefined && String(body.name).trim() !== cur.name) ||
      (body?.catalogKey !== undefined && String(body.catalogKey || '').trim() !== String(cur.catalog_key || '')) ||
      (body?.hsn !== undefined && String(body.hsn).trim() !== cur.hsn) ||
      (body?.unit !== undefined && String(body.unit).trim().toUpperCase() !== cur.unit) ||
      (body?.description !== undefined && String(body.description).trim() !== cur.description) ||
      (body?.active !== undefined && Boolean(body.active) !== Boolean(cur.active));

    if (identityChanged) {
      throw makeAppError(
        403,
        'The five product identities, HSN codes, units, and active status are fixed. Only selling rate and GST rate can be updated.'
      );
    }

    let rateVal = cur.rate;
    if (body?.rate !== undefined) {
      if (body.rate === '' || body.rate === null) {
        rateVal = null;
      } else {
        const r = Number(body.rate);
        if (!Number.isFinite(r) || r < 0) {
          throw makeAppError(400, 'Selling rate must be a valid non-negative number.');
        }
        rateVal = new Decimal(r).toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2);
      }
    }

    let taxRateVal = cur.tax_rate;
    if (body?.taxRate !== undefined) {
      const t = Number(body.taxRate);
      if (!Number.isFinite(t) || t < 0 || t > 100) {
        throw makeAppError(400, 'Tax rate must be a valid number between 0 and 100.');
      }
      taxRateVal = new Decimal(t).toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2);
    }

    const updRes = await client.query(
      `UPDATE products SET rate = $1, tax_rate = $2 WHERE id = $3 RETURNING *`,
      [rateVal, taxRateVal, id]
    );
    const entry = mapProductRow(updRes.rows[0]);
    await insertAuditTx(client, {
      actor,
      action: 'PRODUCT_PRICING_UPDATED',
      entityType: 'product',
      entityId: id,
      details: `Updated pricing for ${entry.name} (rate=${rateVal ?? 'blank'}, tax=${taxRateVal}%)`
    });
    return entry;
  });
}

export async function deleteProduct() {
  throw makeAppError(
    403,
    'Default products are permanent and cannot be deleted.'
  );
}

// ----------------------------------------------------------------------------
// 3b. STOCK MANAGEMENT (Immutable Ledger, Signed Balances & Idempotency)
// ----------------------------------------------------------------------------
async function fetchLastReversibleStockInByProduct(client = null) {
  const sqlText = `
    SELECT DISTINCT ON (m.product_id)
      m.id,
      m.product_id,
      m.quantity_delta,
      m.reason,
      m.actor,
      m.created_at
    FROM stock_movements m
    LEFT JOIN stock_movements r
      ON r.reversed_movement_id = m.id
     AND r.movement_type = 'STOCK_ADD_REVERSAL'
    WHERE m.movement_type = 'STOCK_IN'
      AND r.id IS NULL
    ORDER BY m.product_id, m.ledger_seq DESC
  `;
  const rows = client ? (await client.query(sqlText)).rows : await query(sqlText);
  const map = new Map();
  for (const r of rows) {
    const qtyDec = new Decimal(r.quantity_delta).toDecimalPlaces(3);
    map.set(String(r.product_id).toLowerCase(), {
      movementId: r.id,
      quantity: num(qtyDec.toFixed(3), 0),
      quantityDisplay: qtyDec.toFixed(3),
      reason: r.reason || '',
      actor: r.actor || '',
      createdAt: toIsoString(r.created_at)
    });
  }
  return map;
}

export async function listStock() {
  const [rows, lastAddMap] = await Promise.all([
    query(`SELECT * FROM products ORDER BY created_at ASC, name ASC`),
    fetchLastReversibleStockInByProduct()
  ]);
  return rows.map((row) => ({
    ...mapStockItemRow(row),
    lastReversibleStockIn: lastAddMap.get(String(row.id).toLowerCase()) || null
  }));
}

export async function undoLastAddStock(body, actor) {
  const productId = String(body?.productId || '').trim();
  if (!isValidUuid(productId)) {
    throw makeAppError(400, 'A valid productId UUID is required.');
  }
  const targetMovementId = String(body?.targetMovementId || '').trim();
  if (!isValidUuid(targetMovementId)) {
    throw makeAppError(400, 'A valid targetMovementId UUID is required.');
  }
  const reason = String(body?.reason || '').trim();
  if (!reason) {
    throw makeAppError(400, 'A reason is mandatory to reverse a stock addition.');
  }
  if (reason.length > 500) {
    throw makeAppError(400, 'Reason cannot exceed 500 characters.');
  }
  const idempotencyKey = parseIdempotencyKey(body?.idempotencyKey);
  const operationType = 'STOCK_ADD_REVERSAL';
  const requestHash = hashCanonicalRequest({
    operationType,
    productId: productId.toLowerCase(),
    targetMovementId: targetMovementId.toLowerCase(),
    reason
  });

  return withStockRetryTx(async (client) => {
    const prodRes = await client.query(`SELECT * FROM products WHERE id = $1 FOR UPDATE`, [productId]);
    if (prodRes.rows.length === 0) {
      throw makeAppError(404, 'Product not found.');
    }

    const replay = await checkIdempotencyTx(client, idempotencyKey, operationType, requestHash);
    if (replay) {
      await assertMovementNotDeletedTx(
        client,
        replay.movement?.id,
        'This reversal movement was permanently deleted and cannot be replayed or resurrected.'
      );
      return { ...replay, replayed: true };
    }

    const targetRes = await client.query(
      `SELECT * FROM stock_movements WHERE id = $1 LIMIT 1`,
      [targetMovementId]
    );
    if (targetRes.rows.length === 0) {
      throw makeAppError(404, 'Target stock addition movement not found.');
    }
    const target = targetRes.rows[0];
    if (String(target.product_id).toLowerCase() !== productId.toLowerCase()) {
      throw makeAppError(400, 'Target movement does not belong to the selected product.');
    }
    if (target.movement_type !== 'STOCK_IN') {
      throw makeAppError(
        400,
        'Only STOCK_IN additions can be reversed with Undo Last Add.'
      );
    }

    const alreadyRevRes = await client.query(
      `SELECT id FROM stock_movements
       WHERE reversed_movement_id = $1 AND movement_type = 'STOCK_ADD_REVERSAL'
       LIMIT 1`,
      [target.id]
    );
    if (alreadyRevRes.rows.length > 0) {
      throw makeAppError(409, 'This stock addition has already been reversed.');
    }

    const latestRes = await client.query(
      `SELECT m.id
       FROM stock_movements m
       LEFT JOIN stock_movements r
         ON r.reversed_movement_id = m.id
        AND r.movement_type = 'STOCK_ADD_REVERSAL'
       WHERE m.product_id = $1
         AND m.movement_type = 'STOCK_IN'
         AND r.id IS NULL
       ORDER BY m.ledger_seq DESC
       LIMIT 1`,
      [productId]
    );
    if (latestRes.rows.length === 0) {
      throw makeAppError(409, 'No eligible unreversed stock addition exists for this product.');
    }
    if (String(latestRes.rows[0].id).toLowerCase() !== String(target.id).toLowerCase()) {
      throw makeAppError(
        409,
        'A newer unreversed stock addition exists for this product. Please refresh Stock Management before undoing.'
      );
    }

    const prod = prodRes.rows[0];
    const origQtyDec = new Decimal(target.quantity_delta).toDecimalPlaces(3);
    const deltaDec = origQtyDec.neg().toDecimalPlaces(3);
    const prevDec = new Decimal(prod.stock_qty ?? 0).toDecimalPlaces(3);
    const nextDec = prevDec.plus(deltaDec).toDecimalPlaces(3);
    if (nextDec.abs().gt(NUMERIC_16_3_MAX)) {
      throw makeAppError(400, 'Resulting stock balance exceeds supported NUMERIC(16,3) limit.');
    }

    const updRes = await client.query(
      `UPDATE products SET stock_qty = $1 WHERE id = $2 RETURNING *`,
      [nextDec.toFixed(3), productId]
    );

    const revMovKey = idempotencyKey;
    let movRow;
    try {
      const movRes = await client.query(
        `INSERT INTO stock_movements (
          product_id, invoice_id, invoice_number, return_operation_id, reversed_movement_id,
          movement_type, quantity_delta, previous_balance, new_balance,
          unit, actor, reason, idempotency_key
        ) VALUES (
          $1, NULL, '', NULL, $2,
          'STOCK_ADD_REVERSAL', $3, $4, $5,
          'KGS', $6, $7, $8
        ) RETURNING *`,
        [
          productId,
          target.id,
          deltaDec.toFixed(3),
          prevDec.toFixed(3),
          nextDec.toFixed(3),
          actor || 'admin',
          reason,
          revMovKey
        ]
      );
      movRow = movRes.rows[0];
    } catch (err) {
      if (err?.code === '23505') {
        throw makeAppError(409, 'This stock addition has already been reversed.');
      }
      throw err;
    }

    const lastAddMap = await fetchLastReversibleStockInByProduct(client);
    const stockWarning = buildStockWarning(prod, prevDec, origQtyDec);

    const summary = {
      stock: {
        ...mapStockItemRow(updRes.rows[0]),
        lastReversibleStockIn: lastAddMap.get(String(productId).toLowerCase()) || null
      },
      movement: mapStockMovementRow({
        ...movRow,
        product_name: prod.name,
        catalog_key: prod.catalog_key
      }),
      reversedMovementId: target.id,
      stockWarning
    };

    await client.query(
      `INSERT INTO stock_idempotency (idempotency_key, operation_type, request_hash, result_summary, actor)
       VALUES ($1, $2, $3, $4::jsonb, $5)`,
      [idempotencyKey, operationType, requestHash, JSON.stringify(summary), actor || 'admin']
    );

    await insertAuditTx(client, {
      actor,
      action: 'STOCK_ADD_REVERSED',
      entityType: 'product',
      entityId: productId,
      details: `Reversed STOCK_IN ${origQtyDec.toFixed(3)} KGS on ${prod.name} (${prevDec.toFixed(3)} -> ${nextDec.toFixed(3)} KGS). Reason: ${reason}`
    });

    return { ...summary, replayed: false };
  });
}

async function assertMovementNotDeletedTx(client, movementId, errorMessage) {
  if (!movementId) return;
  const delRes = await client.query(
    `SELECT 1 FROM deleted_stock_movements WHERE movement_id = $1 LIMIT 1`,
    [movementId]
  );
  if (delRes.rows.length > 0) {
    throw makeAppError(
      409,
      errorMessage || 'This stock movement was permanently deleted and cannot be replayed or resurrected.'
    );
  }
}

async function checkIdempotencyTx(client, idempotencyKey, operationType, requestHash) {
  const res = await client.query(
    `SELECT operation_type, request_hash, result_summary
     FROM stock_idempotency
     WHERE idempotency_key = $1
     LIMIT 1`,
    [idempotencyKey]
  );
  if (res.rows.length === 0) return null;
  const row = res.rows[0];
  if (row.operation_type !== operationType || row.request_hash !== requestHash) {
    throw makeAppError(
      409,
      'Idempotency key was already used with a different request payload or operation.'
    );
  }
  return row.result_summary;
}

export async function addStock(body, actor) {
  const productId = String(body?.productId || '').trim();
  if (!isValidUuid(productId)) {
    throw makeAppError(400, 'A valid productId UUID is required.');
  }
  const qtyDec = parseStrictKgDecimal(body?.quantity, 'Quantity', { allowZero: false });
  const reason = String(body?.reason || '').trim();
  if (reason.length > 500) {
    throw makeAppError(400, 'Reason cannot exceed 500 characters.');
  }
  const idempotencyKey = parseIdempotencyKey(body?.idempotencyKey);
  const operationType = 'STOCK_IN';
  const requestHash = hashCanonicalRequest({
    operationType,
    productId: productId.toLowerCase(),
    quantity: qtyDec.toFixed(3),
    reason
  });

  return withStockRetryTx(async (client) => {
    // Lock product row FIRST so concurrent identical/distinct requests serialize cleanly
    const prodRes = await client.query(`SELECT * FROM products WHERE id = $1 FOR UPDATE`, [productId]);
    if (prodRes.rows.length === 0) {
      throw makeAppError(404, 'Product not found.');
    }

    const replay = await checkIdempotencyTx(client, idempotencyKey, operationType, requestHash);
    if (replay) {
      await assertMovementNotDeletedTx(
        client,
        replay.movement?.id,
        'This stock movement was permanently deleted and cannot be replayed or resurrected.'
      );
      return { ...replay, replayed: true };
    }

    const prod = prodRes.rows[0];
    const prevDec = new Decimal(prod.stock_qty ?? 0).toDecimalPlaces(3);
    const nextDec = prevDec.plus(qtyDec).toDecimalPlaces(3);
    if (nextDec.abs().gt(NUMERIC_16_3_MAX)) {
      throw makeAppError(400, 'Resulting stock balance exceeds supported NUMERIC(16,3) limit.');
    }

    const updRes = await client.query(
      `UPDATE products SET stock_qty = $1 WHERE id = $2 RETURNING *`,
      [nextDec.toFixed(3), productId]
    );
    const movRes = await client.query(
      `INSERT INTO stock_movements (
        product_id, invoice_id, invoice_number, return_operation_id,
        movement_type, quantity_delta, previous_balance, new_balance,
        unit, actor, reason, idempotency_key
      ) VALUES (
        $1, NULL, '', NULL,
        'STOCK_IN', $2, $3, $4,
        'KGS', $5, $6, $7
      ) RETURNING *`,
      [
        productId,
        qtyDec.toFixed(3),
        prevDec.toFixed(3),
        nextDec.toFixed(3),
        actor || 'admin',
        reason,
        idempotencyKey
      ]
    );

    const summary = {
      stock: mapStockItemRow(updRes.rows[0]),
      movement: mapStockMovementRow({ ...movRes.rows[0], product_name: prod.name, catalog_key: prod.catalog_key })
    };

    await client.query(
      `INSERT INTO stock_idempotency (idempotency_key, operation_type, request_hash, result_summary, actor)
       VALUES ($1, $2, $3, $4::jsonb, $5)`,
      [idempotencyKey, operationType, requestHash, JSON.stringify(summary), actor || 'admin']
    );

    await insertAuditTx(client, {
      actor,
      action: 'STOCK_ADDED',
      entityType: 'product',
      entityId: productId,
      details: `Added ${qtyDec.toFixed(3)} KGS to ${prod.name} (${prevDec.toFixed(3)} -> ${nextDec.toFixed(3)} KGS)`
    });

    return { ...summary, replayed: false };
  });
}

export async function adjustStock(body, actor) {
  const productId = String(body?.productId || '').trim();
  if (!isValidUuid(productId)) {
    throw makeAppError(400, 'A valid productId UUID is required.');
  }
  const direction = String(body?.direction || '').trim().toLowerCase();
  if (direction !== 'in' && direction !== 'out') {
    throw makeAppError(400, 'Adjustment direction must be "in" or "out".');
  }
  const qtyDec = parseStrictKgDecimal(body?.quantity, 'Quantity', { allowZero: false });
  const reason = String(body?.reason || '').trim();
  if (!reason) {
    throw makeAppError(400, 'A reason is mandatory for stock adjustments.');
  }
  if (reason.length > 500) {
    throw makeAppError(400, 'Reason cannot exceed 500 characters.');
  }
  const idempotencyKey = parseIdempotencyKey(body?.idempotencyKey);
  const operationType = direction === 'in' ? 'ADJUSTMENT_IN' : 'ADJUSTMENT_OUT';
  const deltaDec = direction === 'in' ? qtyDec : qtyDec.neg();
  const requestHash = hashCanonicalRequest({
    operationType,
    productId: productId.toLowerCase(),
    direction,
    quantity: qtyDec.toFixed(3),
    reason
  });

  return withStockRetryTx(async (client) => {
    const prodRes = await client.query(`SELECT * FROM products WHERE id = $1 FOR UPDATE`, [productId]);
    if (prodRes.rows.length === 0) {
      throw makeAppError(404, 'Product not found.');
    }

    const replay = await checkIdempotencyTx(client, idempotencyKey, operationType, requestHash);
    if (replay) {
      await assertMovementNotDeletedTx(
        client,
        replay.movement?.id,
        'This stock movement was permanently deleted and cannot be replayed or resurrected.'
      );
      return { ...replay, replayed: true };
    }

    const prod = prodRes.rows[0];
    const prevDec = new Decimal(prod.stock_qty ?? 0).toDecimalPlaces(3);
    const nextDec = prevDec.plus(deltaDec).toDecimalPlaces(3);
    if (nextDec.abs().gt(NUMERIC_16_3_MAX)) {
      throw makeAppError(400, 'Resulting stock balance exceeds supported NUMERIC(16,3) limit.');
    }

    const updRes = await client.query(
      `UPDATE products SET stock_qty = $1 WHERE id = $2 RETURNING *`,
      [nextDec.toFixed(3), productId]
    );
    const movRes = await client.query(
      `INSERT INTO stock_movements (
        product_id, invoice_id, invoice_number, return_operation_id,
        movement_type, quantity_delta, previous_balance, new_balance,
        unit, actor, reason, idempotency_key
      ) VALUES (
        $1, NULL, '', NULL,
        $2, $3, $4, $5,
        'KGS', $6, $7, $8
      ) RETURNING *`,
      [
        productId,
        operationType,
        deltaDec.toFixed(3),
        prevDec.toFixed(3),
        nextDec.toFixed(3),
        actor || 'admin',
        reason,
        idempotencyKey
      ]
    );

    const summary = {
      stock: mapStockItemRow(updRes.rows[0]),
      movement: mapStockMovementRow({ ...movRes.rows[0], product_name: prod.name, catalog_key: prod.catalog_key })
    };

    await client.query(
      `INSERT INTO stock_idempotency (idempotency_key, operation_type, request_hash, result_summary, actor)
       VALUES ($1, $2, $3, $4::jsonb, $5)`,
      [idempotencyKey, operationType, requestHash, JSON.stringify(summary), actor || 'admin']
    );

    await insertAuditTx(client, {
      actor,
      action: operationType === 'ADJUSTMENT_IN' ? 'STOCK_ADJUSTED_IN' : 'STOCK_ADJUSTED_OUT',
      entityType: 'product',
      entityId: productId,
      details: `Adjusted ${prod.name} by ${deltaDec.toFixed(3)} KGS (${prevDec.toFixed(3)} -> ${nextDec.toFixed(3)} KGS). Reason: ${reason}`
    });

    return { ...summary, replayed: false };
  });
}

export async function updateLowStockThreshold(productId, body, actor) {
  if (!isValidUuid(productId)) {
    throw makeAppError(400, 'A valid productId UUID is required.');
  }
  const thrDec = parseStrictKgDecimal(body?.lowStockThreshold, 'Low-stock threshold', { allowZero: true });

  return withTransaction(async (client) => {
    const curRes = await client.query(`SELECT * FROM products WHERE id = $1 FOR UPDATE`, [productId]);
    if (curRes.rows.length === 0) {
      throw makeAppError(404, 'Product not found.');
    }
    const updRes = await client.query(
      `UPDATE products SET low_stock_threshold = $1 WHERE id = $2 RETURNING *`,
      [thrDec.toFixed(3), productId]
    );
    await insertAuditTx(client, {
      actor,
      action: 'STOCK_THRESHOLD_UPDATED',
      entityType: 'product',
      entityId: productId,
      details: `Low-stock threshold for ${curRes.rows[0].name} set to ${thrDec.toFixed(3)} KGS`
    });
    return mapStockItemRow(updRes.rows[0]);
  });
}

export async function listStockMovements({
  productId = '',
  type = '',
  invoiceRef = '',
  from = '',
  to = '',
  limit = 50,
  offset = 0
} = {}) {
  const conditions = [];
  const params = [];
  let pIdx = 1;

  const trimmedProd = String(productId || '').trim();
  if (trimmedProd) {
    if (!isValidUuid(trimmedProd)) {
      throw makeAppError(400, 'Invalid productId filter.');
    }
    params.push(trimmedProd);
    conditions.push(`m.product_id = $${pIdx++}`);
  }

  const trimmedType = String(type || '').trim().toUpperCase();
  if (trimmedType) {
    if (!VALID_MOVEMENT_TYPES.has(trimmedType)) {
      throw makeAppError(400, 'Invalid movement type filter.');
    }
    params.push(trimmedType);
    conditions.push(`m.movement_type = $${pIdx++}`);
  }

  const trimmedInvRef = String(invoiceRef || '').trim();
  if (trimmedInvRef) {
    if (isValidUuid(trimmedInvRef)) {
      params.push(trimmedInvRef);
      conditions.push(`m.invoice_id = $${pIdx++}::uuid`);
    } else {
      params.push(trimmedInvRef.toLowerCase());
      conditions.push(`lower(trim(m.invoice_number)) = $${pIdx++}`);
    }
  }

  const trimmedFrom = String(from || '').trim();
  if (trimmedFrom) {
    if (!DATE_ONLY_RE.test(trimmedFrom)) {
      throw makeAppError(400, 'Invalid "from" date filter (expected YYYY-MM-DD).');
    }
    params.push(trimmedFrom);
    conditions.push(`m.created_at >= $${pIdx++}::date`);
  }

  const trimmedTo = String(to || '').trim();
  if (trimmedTo) {
    if (!DATE_ONLY_RE.test(trimmedTo)) {
      throw makeAppError(400, 'Invalid "to" date filter (expected YYYY-MM-DD).');
    }
    params.push(trimmedTo);
    conditions.push(`m.created_at < ($${pIdx++}::date + interval '1 day')`);
  }

  const rawLimit = Number(limit);
  const safeLimit = Number.isFinite(rawLimit) ? Math.min(200, Math.max(1, Math.floor(rawLimit))) : 50;
  const rawOffset = Number(offset);
  const safeOffset = Number.isFinite(rawOffset) ? Math.max(0, Math.floor(rawOffset)) : 0;

  const whereSql = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  const countRows = await query(
    `SELECT count(*)::int AS total FROM stock_movements m ${whereSql}`,
    params
  );
  const total = countRows[0]?.total || 0;

  const rows = await query(
    `SELECT
       m.*,
       p.name AS product_name,
       p.catalog_key,
       p.stock_qty AS current_stock,
       (SELECT MAX(m2.ledger_seq) FROM stock_movements m2 WHERE m2.product_id = m.product_id) AS product_latest_seq,
       ii.state AS invoice_identity_state,
       (rev.id IS NOT NULL) AS is_reversed
     FROM stock_movements m
     JOIN products p ON p.id = m.product_id
     LEFT JOIN invoice_identities ii ON ii.invoice_id = m.invoice_id
     LEFT JOIN stock_movements rev
       ON rev.reversed_movement_id = m.id
      AND rev.movement_type = 'STOCK_ADD_REVERSAL'
     ${whereSql}
     ORDER BY m.ledger_seq DESC
     LIMIT $${pIdx++} OFFSET $${pIdx++}`,
    [...params, safeLimit, safeOffset]
  );

  return {
    movements: rows.map(mapStockMovementRow),
    total,
    limit: safeLimit,
    offset: safeOffset
  };
}

export async function deleteStockMovement(id, body, actor) {
  const movementId = String(id || '').trim();
  if (!isValidUuid(movementId)) {
    throw makeAppError(404, 'Stock movement not found.');
  }
  const reason = String(body?.reason || '').trim();
  if (!reason) {
    throw makeAppError(400, 'A deletion reason is mandatory.');
  }
  if (reason.length > 500) {
    throw makeAppError(400, 'Deletion reason cannot exceed 500 characters.');
  }
  if (body?.confirmPermanentDelete !== true || body?.confirmEligibleRecord !== true) {
    throw makeAppError(
      400,
      'You must confirm permanent deletion and verify that this record is erroneous/test-only and not required for statutory retention.'
    );
  }
  const expectedCurrentDec = parseStrictSignedKgDecimal(
    body?.expectedCurrentStock,
    'expectedCurrentStock'
  );
  const expectedProjectedDec = parseStrictSignedKgDecimal(
    body?.expectedProjectedStock,
    'expectedProjectedStock'
  );
  const idempotencyKey = parseIdempotencyKey(body?.idempotencyKey);

  return withStockRetryTx(async (client) => {
    try {
      const res = await client.query(
        `SELECT public.delete_eligible_stock_movement(
          $1::uuid, $2::text, $3::text, $4::text, $5::boolean, $6::numeric, $7::numeric
        ) AS result`,
        [
          movementId,
          reason,
          String(actor || 'admin').trim() || 'admin',
          idempotencyKey,
          true,
          expectedCurrentDec.toFixed(3),
          expectedProjectedDec.toFixed(3)
        ]
      );
      return res.rows[0].result;
    } catch (err) {
      const m = String(err?.message || '').match(/^ERR_(\d{3}):\s*(.+)$/);
      if (m) {
        throw makeAppError(Number(m[1]), m[2]);
      }
      throw err;
    }
  });
}

function buildResetPreviewHash(selectedRows, productsById, invoiceIdentitiesById) {
  const itemsStr = [...selectedRows]
    .sort((a, b) => String(a.id).toLowerCase().localeCompare(String(b.id).toLowerCase()))
    .map((m) => `${String(m.id).toLowerCase()}:${m.ledger_seq}:${String(m.product_id).toLowerCase()}:${new Decimal(m.quantity_delta).toFixed(3)}`)
    .join(',');

  const affectedProdIds = Array.from(new Set(selectedRows.map((m) => String(m.product_id).toLowerCase()))).sort();
  const prodsStr = affectedProdIds
    .map((pid) => {
      const p = productsById.get(pid);
      return `${pid}:${new Decimal(p?.stock_qty ?? 0).toFixed(3)}`;
    })
    .join(',');

  const affectedInvIds = Array.from(
    new Set(selectedRows.filter((m) => m.invoice_id).map((m) => String(m.invoice_id).toLowerCase()))
  ).sort();
  const invsStr = affectedInvIds
    .map((iid) => {
      const ii = invoiceIdentitiesById.get(iid);
      return `${iid}:${ii?.state || 'missing'}`;
    })
    .join(',');

  return crypto.createHash('sha256').update(`${itemsStr}|${prodsStr}|${invsStr}`).digest('hex');
}

export async function previewTestStockReset(rawMovementIds = '') {
  let requestedIds = null;
  if (typeof rawMovementIds === 'string' && rawMovementIds.trim()) {
    const parts = rawMovementIds.split(',').map((s) => s.trim()).filter(Boolean);
    if (parts.length > 200) {
      throw makeAppError(400, 'Selection exceeds maximum batch limit of 200 movements.');
    }
    const seen = new Set();
    for (const pid of parts) {
      if (!isValidUuid(pid)) {
        throw makeAppError(400, `Invalid movement UUID: ${pid}`);
      }
      const norm = pid.toLowerCase();
      if (seen.has(norm)) {
        throw makeAppError(400, 'Duplicate movement IDs are not allowed in preview.');
      }
      seen.add(norm);
    }
    requestedIds = Array.from(seen);
  }

  const [prodRows, movRows] = await Promise.all([
    query(`SELECT id, catalog_key, name, stock_qty FROM products ORDER BY name ASC`),
    query(
      `SELECT
         m.*,
         p.name AS product_name,
         p.catalog_key,
         ii.state AS invoice_identity_state,
         ii.deleted_at AS invoice_deleted_at,
         ii.deleted_by AS invoice_deleted_by,
         ii.deleted_reason AS invoice_deleted_reason,
         (inv.id IS NOT NULL) AS live_invoice_exists,
         rev.id AS reversal_movement_id
       FROM stock_movements m
       JOIN products p ON p.id = m.product_id
       LEFT JOIN invoice_identities ii ON ii.invoice_id = m.invoice_id
       LEFT JOIN invoices inv ON inv.id = m.invoice_id
       LEFT JOIN stock_movements rev
         ON rev.reversed_movement_id = m.id
        AND rev.movement_type = 'STOCK_ADD_REVERSAL'
       ORDER BY m.ledger_seq DESC`
    )
  ]);

  const productsById = new Map(prodRows.map((p) => [String(p.id).toLowerCase(), p]));
  const movById = new Map(movRows.map((m) => [String(m.id).toLowerCase(), m]));
  const invoiceIdentitiesById = new Map();
  const movsByInvoiceId = new Map();
  const movsByProductId = new Map();

  for (const m of movRows) {
    const pid = String(m.product_id).toLowerCase();
    if (!movsByProductId.has(pid)) movsByProductId.set(pid, []);
    movsByProductId.get(pid).push(m);
    if (m.invoice_id) {
      const iid = String(m.invoice_id).toLowerCase();
      if (!movsByInvoiceId.has(iid)) movsByInvoiceId.set(iid, []);
      movsByInvoiceId.get(iid).push(m);
      if (!invoiceIdentitiesById.has(iid)) {
        invoiceIdentitiesById.set(iid, {
          invoiceId: m.invoice_id,
          invoiceNumber: m.invoice_number || '',
          state: m.invoice_identity_state || null,
          deletedAt: toIsoString(m.invoice_deleted_at),
          deletedBy: m.invoice_deleted_by || '',
          deletedReason: m.invoice_deleted_reason || '',
          liveInvoiceExists: Boolean(m.live_invoice_exists)
        });
      }
    }
  }

  // Determine structurally eligible candidate movements (never tied to live/non-deleted invoice)
  // Expand dependency closure iteratively from suffix candidates:
  const isRowBaseEligible = (m) => {
    if (!m.invoice_id) return true;
    const ii = invoiceIdentitiesById.get(String(m.invoice_id).toLowerCase());
    return Boolean(
      ii &&
      !ii.liveInvoiceExists &&
      ii.state === 'deleted' &&
      ii.deletedAt &&
      String(ii.deletedBy || '').trim() &&
      String(ii.deletedReason || '').trim()
    );
  };

  // Compute maximal eligible suffix-closed set (movements that can safely be reset together)
  const eligibleSet = new Set();
  const blockReasonByMov = new Map();

  for (const m of movRows) {
    if (!isRowBaseEligible(m)) {
      const iid = m.invoice_id ? String(m.invoice_id).toLowerCase() : null;
      const ii = iid ? invoiceIdentitiesById.get(iid) : null;
      if (ii?.liveInvoiceExists) {
        blockReasonByMov.set(String(m.id).toLowerCase(), `Linked to live invoice #${m.invoice_number || ''}.`);
      } else {
        blockReasonByMov.set(String(m.id).toLowerCase(), 'Invoice identity is not verified as permanently deleted.');
      }
    } else {
      eligibleSet.add(String(m.id).toLowerCase());
    }
  }

  // Iteratively prune any movement blocked by a later movement on the same product,
  // or belonging to a partially-ineligible invoice chain or reversal pair.
  let changed = true;
  while (changed) {
    changed = false;
    for (const [pid, list] of movsByProductId.entries()) {
      // list is ordered ledger_seq DESC (latest first)
      let blockedAbove = false;
      for (const m of list) {
        const mid = String(m.id).toLowerCase();
        if (!eligibleSet.has(mid)) {
          blockedAbove = true;
          continue;
        }
        if (blockedAbove) {
          eligibleSet.delete(mid);
          blockReasonByMov.set(mid, 'Protected because a later non-eligible movement exists on this product.');
          changed = true;
        }
      }
    }
    for (const [iid, list] of movsByInvoiceId.entries()) {
      const anyBlocked = list.some((m) => !eligibleSet.has(String(m.id).toLowerCase()));
      if (anyBlocked) {
        for (const m of list) {
          const mid = String(m.id).toLowerCase();
          if (eligibleSet.has(mid)) {
            eligibleSet.delete(mid);
            blockReasonByMov.set(mid, `Blocked because another movement for invoice #${m.invoice_number || ''} is protected.`);
            changed = true;
          }
        }
      }
    }
    for (const m of movRows) {
      const mid = String(m.id).toLowerCase();
      if (eligibleSet.has(mid) && m.reversal_movement_id) {
        const revId = String(m.reversal_movement_id).toLowerCase();
        if (!eligibleSet.has(revId)) {
          eligibleSet.delete(mid);
          blockReasonByMov.set(mid, 'Blocked because its linked reversal movement is protected.');
          changed = true;
        }
      }
    }
  }

  const eligibleMovements = movRows
    .filter((m) => eligibleSet.has(String(m.id).toLowerCase()))
    .map((m) => ({
      id: m.id,
      ledgerSeq: Number(m.ledger_seq),
      productId: m.product_id,
      productName: m.product_name,
      movementType: m.movement_type,
      quantityDeltaDisplay: new Decimal(m.quantity_delta).toDecimalPlaces(3).toFixed(3),
      invoiceId: m.invoice_id || null,
      invoiceNumber: m.invoice_number || '',
      invoiceDeleted: m.invoice_identity_state === 'deleted',
      reversedMovementId: m.reversed_movement_id || null,
      reversalMovementId: m.reversal_movement_id || null,
      dependencyGroupKey: m.invoice_id ? `inv:${String(m.invoice_id).toLowerCase()}` : null,
      createdAt: toIsoString(m.created_at)
    }));

  const protectedRecords = movRows
    .filter((m) => !eligibleSet.has(String(m.id).toLowerCase()))
    .map((m) => ({
      id: m.id,
      ledgerSeq: Number(m.ledger_seq),
      productName: m.product_name,
      movementType: m.movement_type,
      quantityDeltaDisplay: new Decimal(m.quantity_delta).toDecimalPlaces(3).toFixed(3),
      invoiceNumber: m.invoice_number || '',
      blockingReason: blockReasonByMov.get(String(m.id).toLowerCase()) || 'Protected ledger record.'
    }));

  // Determine active selection (requestedIds if supplied, otherwise all eligibleMovements)
  let selectedRows = [];
  const blockingReasons = [];
  if (requestedIds !== null) {
    if (requestedIds.length === 0) {
      blockingReasons.push('Select at least one eligible movement.');
    }
    for (const rid of requestedIds) {
      const row = movById.get(rid);
      if (!row) {
        blockingReasons.push(`Movement ${rid} was not found or was already deleted.`);
      } else {
        selectedRows.push(row);
      }
    }
    if (blockingReasons.length === 0 && selectedRows.length > 0) {
      const selSet = new Set(requestedIds);
      for (const m of selectedRows) {
        if (!isRowBaseEligible(m)) {
          blockingReasons.push(blockReasonByMov.get(String(m.id).toLowerCase()) || `Movement ${m.id} is protected.`);
        }
        if (m.invoice_id) {
          const chain = movsByInvoiceId.get(String(m.invoice_id).toLowerCase()) || [];
          if (chain.some((c) => !selSet.has(String(c.id).toLowerCase()))) {
            blockingReasons.push(`All movements for deleted invoice #${m.invoice_number || ''} must be selected together.`);
          }
        }
        if (m.reversal_movement_id && !selSet.has(String(m.reversal_movement_id).toLowerCase())) {
          blockingReasons.push(`STOCK_IN (${m.product_name}) has a live reversal that must also be selected.`);
        }
      }
      // Suffix check per product
      const byProdSel = new Map();
      for (const m of selectedRows) {
        const pid = String(m.product_id).toLowerCase();
        if (!byProdSel.has(pid)) byProdSel.set(pid, []);
        byProdSel.get(pid).push(m);
      }
      for (const [pid, selList] of byProdSel.entries()) {
        const minSeq = Math.min(...selList.map((x) => Number(x.ledger_seq)));
        const allList = movsByProductId.get(pid) || [];
        const laterUnselected = allList.filter((x) => Number(x.ledger_seq) >= minSeq && !selSet.has(String(x.id).toLowerCase()));
        if (laterUnselected.length > 0) {
          const pName = productsById.get(pid)?.name || pid;
          blockingReasons.push(`Unselected later movement(s) exist on ${pName} above selected movement(s).`);
        }
      }
    }
  } else {
    selectedRows = eligibleMovements.map((em) => movById.get(String(em.id).toLowerCase()));
  }

  const dedupBlockingReasons = Array.from(new Set(blockingReasons));
  const selectedMovementIds = selectedRows.map((m) => m.id);

  // Per-product before/after balances
  const removedByProd = new Map();
  for (const m of selectedRows) {
    const pid = String(m.product_id).toLowerCase();
    const prev = removedByProd.get(pid) || new Decimal(0);
    removedByProd.set(pid, prev.plus(m.quantity_delta).toDecimalPlaces(3));
  }
  const perProductBeforeAfter = prodRows.map((p) => {
    const pid = String(p.id).toLowerCase();
    const cur = new Decimal(p.stock_qty ?? 0).toDecimalPlaces(3);
    const rem = removedByProd.get(pid) || new Decimal(0);
    const proj = cur.minus(rem).toDecimalPlaces(3);
    return {
      productId: p.id,
      catalogKey: p.catalog_key,
      productName: p.name,
      currentStockDisplay: cur.toFixed(3),
      projectedStockDisplay: proj.toFixed(3),
      removedDeltaDisplay: rem.toFixed(3),
      affected: !rem.eq(0) || selectedRows.some((m) => String(m.product_id).toLowerCase() === pid)
    };
  });

  const affectedInvoiceIdentities = Array.from(
    new Set(selectedRows.filter((m) => m.invoice_id).map((m) => String(m.invoice_id).toLowerCase()))
  )
    .sort()
    .map((iid) => {
      const ii = invoiceIdentitiesById.get(iid);
      return {
        invoiceId: ii.invoiceId,
        invoiceNumber: ii.invoiceNumber,
        state: ii.state,
        deletedAt: ii.deletedAt
      };
    });

  const dependencyGroups = Array.from(
    new Set(eligibleMovements.filter((m) => m.dependencyGroupKey).map((m) => m.dependencyGroupKey))
  ).map((gKey) => {
    const members = eligibleMovements.filter((m) => m.dependencyGroupKey === gKey);
    return {
      groupKey: gKey,
      invoiceNumber: members[0]?.invoiceNumber || '',
      movementIds: members.map((m) => m.id)
    };
  });

  const previewHash =
    selectedRows.length > 0 && dedupBlockingReasons.length === 0
      ? buildResetPreviewHash(selectedRows, productsById, invoiceIdentitiesById)
      : '';

  return {
    eligibleMovements,
    eligibleCount: eligibleMovements.length,
    selectedMovementIds,
    selectedCount: selectedMovementIds.length,
    affectedInvoiceIdentities,
    perProductBeforeAfter,
    dependencyGroups,
    protectedRecords,
    blockingReasons: dedupBlockingReasons,
    canReset: selectedMovementIds.length > 0 && dedupBlockingReasons.length === 0,
    previewHash
  };
}

export async function resetTestStockMovements(body, actor) {
  const rawIds = body?.movementIds;
  if (!Array.isArray(rawIds) || rawIds.length === 0) {
    throw makeAppError(400, 'At least one movement UUID must be selected.');
  }
  if (rawIds.length > 200) {
    throw makeAppError(400, 'Selection exceeds maximum batch limit of 200 movements.');
  }
  const seen = new Set();
  const cleanIds = [];
  for (const id of rawIds) {
    const s = String(id || '').trim();
    if (!isValidUuid(s)) {
      throw makeAppError(400, `Invalid movement UUID: ${s || '(empty)'}`);
    }
    const norm = s.toLowerCase();
    if (seen.has(norm)) {
      throw makeAppError(400, 'Duplicate movement IDs are not allowed.');
    }
    seen.add(norm);
    cleanIds.push(norm);
  }

  const reason = String(body?.reason || '').trim();
  if (!reason) {
    throw makeAppError(400, 'A reset reason is mandatory.');
  }
  if (reason.length > 500) {
    throw makeAppError(400, 'Reset reason cannot exceed 500 characters.');
  }
  if (body?.confirmEligibleTestOnly !== true || body?.confirmPermanentReset !== true) {
    throw makeAppError(
      400,
      'You must confirm that the selected records are test-only and permanent reset is intended.'
    );
  }
  if (String(body?.typedConfirmation || '').trim() !== 'RESET TEST DATA') {
    throw makeAppError(400, 'Please type RESET TEST DATA exactly to confirm.');
  }
  const previewHash = String(body?.previewHash || '').trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(previewHash)) {
    throw makeAppError(400, 'A valid 64-character previewHash is required.');
  }
  const idempotencyKey = parseIdempotencyKey(body?.idempotencyKey);

  return withResetRetryTx(async (client) => {
    try {
      const res = await client.query(
        `SELECT public.reset_eligible_test_stock_movements(
          $1::uuid[], $2::text, $3::text, $4::text, $5::text, $6::boolean, $7::boolean
        ) AS result`,
        [
          cleanIds,
          reason,
          String(actor || 'admin').trim() || 'admin',
          idempotencyKey,
          previewHash,
          true,
          true
        ]
      );
      return res.rows[0].result;
    } catch (err) {
      const m = String(err?.message || '').match(/^ERR_(\d{3}):\s*(.+)$/);
      if (m) {
        throw makeAppError(Number(m[1]), m[2]);
      }
      throw err;
    }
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
  const isFinalReq = rawBody?.status === 'final';
  const hasIdemKey = rawBody?.idempotencyKey !== undefined;
  const idempotencyKey =
    isFinalReq && hasIdemKey ? parseIdempotencyKey(rawBody.idempotencyKey) : null;

  return withStockRetryTx(async (client) => {
    // 1. Lock company_settings row to serialize numbering allocation & direct-finalize idempotency
    const sRes = await client.query(
      `SELECT * FROM company_settings WHERE singleton_key = 'default' FOR UPDATE`
    );
    if (sRes.rows.length === 0) {
      throw makeAppError(503, 'Company settings have not been initialized in the database.');
    }
    const settings = mapSettingsRow(sRes.rows[0]);

    // 2. Build & validate payload (strict UUIDs, units, and 3-decimal quantities)
    const sanitized = buildSanitizedInvoice(rawBody, settings);
    const isFinalizing = sanitized.status === 'final';

    let requestHash = null;
    if (isFinalizing && idempotencyKey) {
      requestHash = buildInvoiceFinalizeHash({
        mode: 'create',
        invoiceId: null,
        sanitized,
        rawBody
      });
      const replay = await checkIdempotencyTx(client, idempotencyKey, 'INVOICE_FINALIZE', requestHash);
      if (replay) {
        return { ...replay, replayed: true };
      }
    }

    if (!sanitized.billTo.name) {
      throw makeAppError(400, 'Customer name (Bill To) is required.');
    }
    if (sanitized.items.length === 0) {
      throw makeAppError(400, 'Add at least one product row.');
    }

    // 3. Lock affected product rows in sorted UUID order and apply canonical identity/HSN/unit
    const { lockedProducts, sortedProductIds, canonicalItems } =
      await lockAndApplyCanonicalProductsTx(client, sanitized.items, isFinalizing);
    sanitized.items = canonicalItems;

    const calc = finalizeInvoicePayload(sanitized, settings);
    if (calc.items.length === 0) {
      throw makeAppError(400, 'Add at least one product row.');
    }

    // Safe automatic number allocation if blank/AUTO (skips reserved/deleted numbers)
    let invoiceNumber = sanitized.invoiceNumber;
    if (!invoiceNumber || invoiceNumber.toUpperCase() === 'AUTO') {
      invoiceNumber = await allocateAutoInvoiceNumberTx(client, settings);
    }

    // 4. Enforce uniqueness across ALL statuses AND permanently deleted invoice_identities
    const dupRes = await client.query(
      `SELECT invoice_id AS id, state FROM invoice_identities
       WHERE invoice_number_normalized = lower(trim($1))
       LIMIT 1`,
      [invoiceNumber]
    );
    if (dupRes.rows.length > 0) {
      throw makeAppError(
        409,
        `Invoice number "${invoiceNumber}" already exists or is permanently reserved (cancelled, finalized, or deleted) and cannot be reused.`
      );
    }

    // 5. Find or auto-create customer row (nullable reference; invoice keeps its own snapshot)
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

    const settingsSnapshot = isFinalizing ? settings : null;
    const nowIso = isFinalizing ? new Date().toISOString() : null;

    // 6. Insert invoice record (stock_deducted_at set strictly on finalization)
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
          settings_snapshot, finalized_at, stock_deducted_at
        ) VALUES (
          $1, $2, $3::date, $4::date, $5,
          $6, $7, $8, $9, $10,
          $11, $12, $13,
          $14, $15, $16, $17, $18,
          $19, $20, $21, $22,
          $23, $24,
          $25::jsonb, $26, $27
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
          nowIso,
          nowIso
        ]
      );
      invRow = insRes.rows[0];
    } catch (err) {
      if (err?.code === '23505') {
        throw makeAppError(409, `Invoice number "${invoiceNumber}" already exists.`);
      }
      throw err;
    }

    // 7. Insert ordered line items with strict product_id UUIDs and historical snapshots
    await insertInvoiceItemsTx(client, invRow.id, calc.items);

    // 8. Deduct stock atomically ONLY on finalization (warning only, never blocks shortage)
    let stockWarnings = [];
    if (isFinalizing) {
      stockWarnings = await applyInvoiceStockDeductionTx(client, {
        invoiceRow: invRow,
        canonicalItems: sanitized.items,
        lockedProducts,
        sortedProductIds,
        actor
      });
    }

    // 9. Safely advance next_invoice_number inside the same locked transaction
    await advanceNextInvoiceNumberTx(client, invoiceNumber, settings);

    // 10. Record initial payment row if receivedAmount > 0 (never duplicated)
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

    // 11. Audit trail
    const warnSuffix = stockWarnings.length > 0 ? ` [${stockWarnings.length} stock shortage warning(s)]` : '';
    await insertAuditTx(client, {
      actor,
      action: invRow.status === 'final' ? 'INVOICE_FINALIZED' : 'INVOICE_DRAFT_CREATED',
      entityType: 'invoice',
      entityId: invRow.id,
      details: `Invoice #${invRow.invoice_number} for ${sanitized.billTo.name} (₹ ${calc.grandTotal})${warnSuffix}`
    });

    const itemsMap = await fetchItemsByInvoiceIds([invRow.id], client);
    const invoice = mapInvoiceRow(invRow, itemsMap.get(invRow.id) || []);
    const result = { invoice, stockWarnings };

    // 12. Persist idempotency record inside the same transaction
    if (isFinalizing && idempotencyKey) {
      await client.query(
        `INSERT INTO stock_idempotency (idempotency_key, operation_type, request_hash, result_summary, actor)
         VALUES ($1, 'INVOICE_FINALIZE', $2, $3::jsonb, $4)`,
        [idempotencyKey, requestHash, JSON.stringify(result), actor || 'admin']
      );
    }

    return { ...result, replayed: false };
  });
}

export async function updateInvoice(id, rawBody, actor) {
  if (!isValidUuid(id)) {
    throw makeAppError(404, 'Invoice not found.');
  }
  const isFinalReq = rawBody?.status === 'final';
  const hasIdemKey = rawBody?.idempotencyKey !== undefined;
  const idempotencyKey =
    isFinalReq && hasIdemKey ? parseIdempotencyKey(rawBody.idempotencyKey) : null;

  return withStockRetryTx(async (client) => {
    // 1. Lock company_settings first (consistent lock order prevents deadlocks)
    const sRes = await client.query(
      `SELECT * FROM company_settings WHERE singleton_key = 'default' FOR UPDATE`
    );
    if (sRes.rows.length === 0) {
      throw makeAppError(503, 'Company settings have not been initialized in the database.');
    }
    const settings = mapSettingsRow(sRes.rows[0]);

    // 2. Lock invoice row to prevent concurrent edits / double finalization
    const curRes = await client.query(`SELECT * FROM invoices WHERE id = $1 FOR UPDATE`, [id]);
    if (curRes.rows.length === 0) {
      throw makeAppError(404, 'Invoice not found.');
    }
    const existing = curRes.rows[0];

    // 3. Validate payload and check finalization idempotency BEFORE "already finalized" 409
    const sanitized = buildSanitizedInvoice(rawBody, settings);
    const isFinalizing = sanitized.status === 'final';

    let requestHash = null;
    if (isFinalizing && idempotencyKey) {
      requestHash = buildInvoiceFinalizeHash({
        mode: 'update',
        invoiceId: id,
        sanitized,
        rawBody
      });
      const replay = await checkIdempotencyTx(client, idempotencyKey, 'INVOICE_FINALIZE', requestHash);
      if (replay) {
        return { ...replay, replayed: true };
      }
    }

    if (existing.status === 'final') {
      throw makeAppError(
        409,
        'Finalized invoices are locked to preserve the audit trail. Record a payment, cancel with a reason, or create a corrected invoice.'
      );
    }
    if (existing.status === 'cancelled') {
      throw makeAppError(409, 'Cancelled invoices cannot be edited.');
    }
    if (isFinalizing && existing.stock_deducted_at) {
      throw makeAppError(409, 'Stock has already been deducted for this invoice.');
    }

    if (!sanitized.billTo.name) {
      throw makeAppError(400, 'Customer name (Bill To) is required.');
    }
    if (sanitized.items.length === 0) {
      throw makeAppError(400, 'Add at least one product row.');
    }

    // 4. Lock affected product rows in sorted UUID order and apply canonical identity/HSN/unit
    const { lockedProducts, sortedProductIds, canonicalItems } =
      await lockAndApplyCanonicalProductsTx(client, sanitized.items, isFinalizing);
    sanitized.items = canonicalItems;

    const calc = finalizeInvoicePayload(sanitized, settings);
    if (calc.items.length === 0) {
      throw makeAppError(400, 'Add at least one product row.');
    }

    let invoiceNumber = sanitized.invoiceNumber || existing.invoice_number;
    if (invoiceNumber.toUpperCase() === 'AUTO') {
      invoiceNumber = await allocateAutoInvoiceNumberTx(client, settings);
    }

    // Check duplicate against ALL other invoices AND permanently deleted reservations
    const dupRes = await client.query(
      `SELECT invoice_id AS id FROM invoice_identities
       WHERE invoice_number_normalized = lower(trim($1)) AND invoice_id <> $2
       LIMIT 1`,
      [invoiceNumber, id]
    );
    if (dupRes.rows.length > 0) {
      throw makeAppError(
        409,
        `Invoice number "${invoiceNumber}" already exists or is permanently reserved and cannot be reused.`
      );
    }

    const settingsSnapshot = isFinalizing ? settings : existing.settings_snapshot;
    const finalizedAtVal = isFinalizing ? new Date().toISOString() : existing.finalized_at;
    const stockDeductedAtVal = isFinalizing ? finalizedAtVal : existing.stock_deducted_at;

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
          finalized_at = $25,
          stock_deducted_at = $26
         WHERE id = $27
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
          finalizedAtVal,
          stockDeductedAtVal,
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

    // Replace draft line items cleanly with fresh ordered snapshots preserving product_id UUIDs
    await client.query(`DELETE FROM invoice_items WHERE invoice_id = $1`, [id]);
    await insertInvoiceItemsTx(client, id, calc.items);

    let stockWarnings = [];
    if (isFinalizing) {
      stockWarnings = await applyInvoiceStockDeductionTx(client, {
        invoiceRow: updRow,
        canonicalItems: sanitized.items,
        lockedProducts,
        sortedProductIds,
        actor
      });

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

    const warnSuffix = stockWarnings.length > 0 ? ` [${stockWarnings.length} stock shortage warning(s)]` : '';
    await insertAuditTx(client, {
      actor,
      action: isFinalizing ? 'INVOICE_FINALIZED' : 'INVOICE_DRAFT_UPDATED',
      entityType: 'invoice',
      entityId: id,
      details: `Invoice #${updRow.invoice_number} updated (₹ ${calc.grandTotal})${warnSuffix}`
    });

    const itemsMap = await fetchItemsByInvoiceIds([id], client);
    const invoice = mapInvoiceRow(updRow, itemsMap.get(id) || []);
    const result = { invoice, stockWarnings };

    if (isFinalizing && idempotencyKey) {
      await client.query(
        `INSERT INTO stock_idempotency (idempotency_key, operation_type, request_hash, result_summary, actor)
         VALUES ($1, 'INVOICE_FINALIZE', $2, $3::jsonb, $4)`,
        [idempotencyKey, requestHash, JSON.stringify(result), actor || 'admin']
      );
    }

    return { ...result, replayed: false };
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

async function computeReturnableState(invoiceId, client = null) {
  const sqlText = `
    SELECT
      m.product_id,
      p.catalog_key,
      p.name AS product_name,
      m.return_operation_id,
      m.movement_type,
      m.quantity_delta,
      m.previous_balance,
      m.new_balance,
      m.actor,
      m.reason,
      m.created_at
    FROM stock_movements m
    JOIN products p ON p.id = m.product_id
    WHERE m.invoice_id = $1
      AND m.movement_type IN ('INVOICE_DEDUCTION', 'GOODS_RETURN_RESTORE', 'INVOICE_CANCEL_RESTORE')
    ORDER BY m.created_at ASC, m.id ASC
  `;
  const rows = client ? (await client.query(sqlText, [invoiceId])).rows : await query(sqlText, [invoiceId]);

  const byProduct = new Map();
  const byOp = new Map();

  for (const r of rows) {
    const pid = String(r.product_id).toLowerCase();
    const delta = new Decimal(r.quantity_delta).toDecimalPlaces(3);
    if (!byProduct.has(pid)) {
      byProduct.set(pid, {
        productId: r.product_id,
        catalogKey: r.catalog_key || null,
        productName: r.product_name,
        deducted: new Decimal(0),
        returned: new Decimal(0),
        cancelRestored: new Decimal(0),
        unit: 'KGS'
      });
    }
    const entry = byProduct.get(pid);

    if (r.movement_type === 'INVOICE_DEDUCTION') {
      entry.deducted = entry.deducted.plus(delta.abs()).toDecimalPlaces(3);
    } else if (r.movement_type === 'GOODS_RETURN_RESTORE') {
      entry.returned = entry.returned.plus(delta).toDecimalPlaces(3);
    } else if (r.movement_type === 'INVOICE_CANCEL_RESTORE') {
      entry.cancelRestored = entry.cancelRestored.plus(delta).toDecimalPlaces(3);
    }

    if (r.return_operation_id && (r.movement_type === 'GOODS_RETURN_RESTORE' || r.movement_type === 'INVOICE_CANCEL_RESTORE')) {
      const opId = String(r.return_operation_id);
      if (!byOp.has(opId)) {
        byOp.set(opId, {
          returnOperationId: opId,
          movementType: r.movement_type,
          reason: r.reason,
          actor: r.actor,
          createdAt: toIsoString(r.created_at),
          items: []
        });
      }
      byOp.get(opId).items.push({
        productId: r.product_id,
        productName: r.product_name,
        quantityDelta: num(delta.toFixed(3), 0),
        quantityDeltaDisplay: delta.toFixed(3),
        previousBalanceDisplay: new Decimal(r.previous_balance).toDecimalPlaces(3).toFixed(3),
        newBalanceDisplay: new Decimal(r.new_balance).toDecimalPlaces(3).toFixed(3),
        unit: 'KGS'
      });
    }
  }

  let totalDeducted = new Decimal(0);
  let totalReturned = new Decimal(0);
  let totalCancelRestored = new Decimal(0);
  let totalRemaining = new Decimal(0);

  const items = [];
  for (const e of byProduct.values()) {
    if (e.deducted.lte(0)) continue;
    const restored = e.returned.plus(e.cancelRestored).toDecimalPlaces(3);
    const remaining = e.deducted.minus(restored).toDecimalPlaces(3);
    const safeRemaining = remaining.lt(0) ? new Decimal(0) : remaining;

    totalDeducted = totalDeducted.plus(e.deducted).toDecimalPlaces(3);
    totalReturned = totalReturned.plus(e.returned).toDecimalPlaces(3);
    totalCancelRestored = totalCancelRestored.plus(e.cancelRestored).toDecimalPlaces(3);
    totalRemaining = totalRemaining.plus(safeRemaining).toDecimalPlaces(3);

    items.push({
      productId: e.productId,
      catalogKey: e.catalogKey,
      productName: e.productName,
      deductedQty: num(e.deducted.toFixed(3), 0),
      deductedQtyDisplay: e.deducted.toFixed(3),
      returnedQty: num(e.returned.toFixed(3), 0),
      returnedQtyDisplay: e.returned.toFixed(3),
      cancelRestoredQty: num(e.cancelRestored.toFixed(3), 0),
      cancelRestoredQtyDisplay: e.cancelRestored.toFixed(3),
      restoredQty: num(restored.toFixed(3), 0),
      restoredQtyDisplay: restored.toFixed(3),
      remainingQty: num(safeRemaining.toFixed(3), 0),
      remainingQtyDisplay: safeRemaining.toFixed(3),
      unit: 'KGS'
    });
  }

  items.sort((a, b) => a.productName.localeCompare(b.productName));
  const returnHistory = Array.from(byOp.values()).sort(
    (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
  );

  return {
    hasStockDeductions: items.length > 0,
    totalDeductedQty: num(totalDeducted.toFixed(3), 0),
    totalDeductedQtyDisplay: totalDeducted.toFixed(3),
    totalReturnedQty: num(totalReturned.toFixed(3), 0),
    totalReturnedQtyDisplay: totalReturned.toFixed(3),
    totalCancelRestoredQty: num(totalCancelRestored.toFixed(3), 0),
    totalCancelRestoredQtyDisplay: totalCancelRestored.toFixed(3),
    totalRemainingQty: num(totalRemaining.toFixed(3), 0),
    totalRemainingQtyDisplay: totalRemaining.toFixed(3),
    items,
    returnHistory
  };
}

function aggregateRestoreItems(rawItems, labelPrefix = 'Return') {
  if (!Array.isArray(rawItems) || rawItems.length === 0) {
    throw makeAppError(400, `${labelPrefix} must include at least one product and positive quantity.`);
  }
  const agg = new Map();
  for (let i = 0; i < rawItems.length; i++) {
    const it = rawItems[i];
    const pidRaw = String(it?.productId || '').trim();
    if (!isValidUuid(pidRaw)) {
      throw makeAppError(400, `${labelPrefix} item #${i + 1} has an invalid productId UUID.`);
    }
    const qtyDec = parseStrictKgDecimal(it?.quantity, `${labelPrefix} quantity for item #${i + 1}`, {
      allowZero: false
    });
    const pidKey = pidRaw.toLowerCase();
    const prev = agg.get(pidKey) || new Decimal(0);
    agg.set(pidKey, prev.plus(qtyDec).toDecimalPlaces(3));
  }
  return agg;
}

export async function getInvoiceReturnable(id) {
  if (!isValidUuid(id)) return null;
  const invRows = await query(
    `SELECT id, invoice_number, status, stock_deducted_at FROM invoices WHERE id = $1 LIMIT 1`,
    [id]
  );
  if (invRows.length === 0) return null;
  const inv = invRows[0];
  const state = await computeReturnableState(id);
  return {
    invoiceId: inv.id,
    invoiceNumber: inv.invoice_number,
    status: inv.status,
    stockDeductedAt: toIsoString(inv.stock_deducted_at),
    ...state
  };
}

export async function recordGoodsReturn(id, body, actor) {
  if (!isValidUuid(id)) {
    throw makeAppError(404, 'Invoice not found.');
  }
  const idempotencyKey = parseIdempotencyKey(body?.idempotencyKey);
  const cleanReason = String(body?.reason || '').trim();
  if (!cleanReason) {
    throw makeAppError(400, 'A reason is mandatory for goods returns.');
  }
  if (cleanReason.length > 500) {
    throw makeAppError(400, 'Return reason cannot exceed 500 characters.');
  }
  if (body?.physicallyReceived !== true) {
    throw makeAppError(400, 'You must confirm that the returned goods have been physically received.');
  }
  if (body?.resaleSuitable !== true) {
    throw makeAppError(400, 'You must confirm that the returned goods are in resale-suitable condition.');
  }

  const aggregated = aggregateRestoreItems(body?.items, 'Return');
  const sortedIds = Array.from(aggregated.keys()).sort();
  const canonicalItems = sortedIds.map((pid) => ({
    productId: pid,
    quantity: aggregated.get(pid).toFixed(3)
  }));
  const requestHash = hashCanonicalRequest({
    operationType: 'GOODS_RETURN_RESTORE',
    invoiceId: String(id).toLowerCase(),
    items: canonicalItems,
    reason: cleanReason,
    physicallyReceived: true,
    resaleSuitable: true
  });

  return withStockRetryTx(async (client) => {
    // Lock order: invoices -> products (sorted UUID ASC)
    const invRes = await client.query(`SELECT * FROM invoices WHERE id = $1 FOR UPDATE`, [id]);
    if (invRes.rows.length === 0) {
      throw makeAppError(404, 'Invoice not found.');
    }
    const inv = invRes.rows[0];

    const replay = await checkIdempotencyTx(client, idempotencyKey, 'GOODS_RETURN_RESTORE', requestHash);
    if (replay) {
      return { ...replay, replayed: true };
    }

    if (inv.status === 'draft') {
      throw makeAppError(409, 'Draft invoices do not have deducted stock to return.');
    }

    const beforeState = await computeReturnableState(id, client);
    if (!beforeState.hasStockDeductions) {
      throw makeAppError(
        409,
        'This historical invoice has no recorded stock deductions and cannot restore stock.'
      );
    }

    const returnableByPid = new Map(
      beforeState.items.map((it) => [String(it.productId).toLowerCase(), it])
    );
    for (const pid of sortedIds) {
      const eligible = returnableByPid.get(pid);
      if (!eligible) {
        throw makeAppError(400, 'One or more products were not deducted on this invoice and cannot be returned.');
      }
      const reqDec = aggregated.get(pid);
      const remDec = new Decimal(eligible.remainingQtyDisplay);
      if (reqDec.gt(remDec)) {
        throw makeAppError(
          409,
          `Return quantity (${reqDec.toFixed(3)} KGS) for "${eligible.productName}" exceeds remaining returnable quantity (${remDec.toFixed(3)} KGS).`
        );
      }
    }

    const prodRes = await client.query(
      `SELECT * FROM products WHERE id = ANY($1::uuid[]) ORDER BY id ASC FOR UPDATE`,
      [sortedIds]
    );
    const lockedProducts = new Map(prodRes.rows.map((p) => [String(p.id).toLowerCase(), p]));
    if (lockedProducts.size !== sortedIds.length) {
      throw makeAppError(400, 'Unknown product ID in return request.');
    }

    const returnOperationId = crypto.randomUUID();
    const restoredItems = [];

    for (const pid of sortedIds) {
      const prod = lockedProducts.get(pid);
      const qtyDec = aggregated.get(pid);
      const prevDec = new Decimal(prod.stock_qty ?? 0).toDecimalPlaces(3);
      const nextDec = prevDec.plus(qtyDec).toDecimalPlaces(3);
      if (nextDec.abs().gt(NUMERIC_16_3_MAX)) {
        throw makeAppError(400, `Resulting stock balance for "${prod.name}" exceeds supported NUMERIC(16,3) limit.`);
      }

      await client.query(`UPDATE products SET stock_qty = $1 WHERE id = $2`, [
        nextDec.toFixed(3),
        prod.id
      ]);

      const movKey = `ret:${returnOperationId}:${prod.id}`;
      await client.query(
        `INSERT INTO stock_movements (
          product_id, invoice_id, invoice_number, return_operation_id,
          movement_type, quantity_delta, previous_balance, new_balance,
          unit, actor, reason, idempotency_key
        ) VALUES (
          $1, $2, $3, $4,
          'GOODS_RETURN_RESTORE', $5, $6, $7,
          'KGS', $8, $9, $10
        )`,
        [
          prod.id,
          inv.id,
          inv.invoice_number,
          returnOperationId,
          qtyDec.toFixed(3),
          prevDec.toFixed(3),
          nextDec.toFixed(3),
          actor || 'admin',
          cleanReason,
          movKey
        ]
      );

      restoredItems.push({
        productId: prod.id,
        productName: prod.name,
        quantityDelta: num(qtyDec.toFixed(3), 0),
        quantityDeltaDisplay: qtyDec.toFixed(3),
        previousBalanceDisplay: prevDec.toFixed(3),
        newBalanceDisplay: nextDec.toFixed(3),
        unit: 'KGS'
      });
    }

    const summaryText = restoredItems.map((r) => `${r.productName} +${r.quantityDeltaDisplay} KGS`).join(', ');
    await insertAuditTx(client, {
      actor,
      action: 'GOODS_RETURN_RECORDED',
      entityType: 'invoice',
      entityId: id,
      details: `Goods return on Invoice #${inv.invoice_number} (${summaryText}). Reason: ${cleanReason}`
    });

    const afterState = await computeReturnableState(id, client);
    const result = {
      invoiceId: inv.id,
      invoiceNumber: inv.invoice_number,
      returnOperationId,
      restoredItems,
      returnable: {
        invoiceId: inv.id,
        invoiceNumber: inv.invoice_number,
        status: inv.status,
        stockDeductedAt: toIsoString(inv.stock_deducted_at),
        ...afterState
      }
    };

    await client.query(
      `INSERT INTO stock_idempotency (idempotency_key, operation_type, request_hash, result_summary, actor)
       VALUES ($1, 'GOODS_RETURN_RESTORE', $2, $3::jsonb, $4)`,
      [idempotencyKey, requestHash, JSON.stringify(result), actor || 'admin']
    );

    return { ...result, replayed: false };
  });
}

export async function cancelInvoice(id, payloadOrReason, actor) {
  if (!isValidUuid(id)) {
    throw makeAppError(404, 'Invoice not found.');
  }
  const body = typeof payloadOrReason === 'object' && payloadOrReason !== null
    ? payloadOrReason
    : { reason: payloadOrReason };

  const cleanReason = String(body?.reason || '').trim();
  if (!cleanReason) {
    throw makeAppError(400, 'Please provide a reason for cancellation.');
  }
  if (cleanReason.length > 500) {
    throw makeAppError(400, 'Cancellation reason cannot exceed 500 characters.');
  }

  const hasIdemKey = body?.idempotencyKey !== undefined;
  const idempotencyKey = hasIdemKey ? parseIdempotencyKey(body.idempotencyKey) : null;
  const hasRestoreFlag = body?.restoreStock !== undefined;
  if (hasRestoreFlag && typeof body.restoreStock !== 'boolean') {
    throw makeAppError(400, 'restoreStock must be a boolean (true or false).');
  }

  return withStockRetryTx(async (client) => {
    // Lock order: invoices -> products (sorted UUID ASC)
    const curRes = await client.query(`SELECT * FROM invoices WHERE id = $1 FOR UPDATE`, [id]);
    if (curRes.rows.length === 0) {
      throw makeAppError(404, 'Invoice not found.');
    }
    const inv = curRes.rows[0];

    const isDraft = inv.status === 'draft';
    const restoreStock = isDraft ? false : body.restoreStock;
    const stockConditionConfirmed = Boolean(body?.stockConditionConfirmed === true);
    const hasExplicitEligible = body?.eligibleItems !== undefined && body?.eligibleItems !== null;

    let explicitAgg = null;
    if (!isDraft && restoreStock === true && hasExplicitEligible) {
      explicitAgg = aggregateRestoreItems(body.eligibleItems, 'Eligible restoration');
    }

    // Build canonical hash for finalized/cancelled invoice idempotency check
    let requestHash = null;
    if (idempotencyKey && !isDraft) {
      const eligibleCanonical = explicitAgg
        ? Array.from(explicitAgg.keys())
            .sort()
            .map((pid) => ({ productId: pid, quantity: explicitAgg.get(pid).toFixed(3) }))
        : null;
      requestHash = hashCanonicalRequest({
        operationType: 'INVOICE_CANCEL_RESTORE',
        invoiceId: String(id).toLowerCase(),
        reason: cleanReason,
        restoreStock: Boolean(restoreStock),
        stockConditionConfirmed: restoreStock === true ? stockConditionConfirmed : false,
        eligibleItems: eligibleCanonical
      });

      const replay = await checkIdempotencyTx(client, idempotencyKey, 'INVOICE_CANCEL_RESTORE', requestHash);
      if (replay) {
        return { ...replay, replayed: true };
      }
    }

    if (inv.status === 'cancelled') {
      throw makeAppError(409, 'Invoice is already cancelled.');
    }

    if (!isDraft) {
      if (!hasRestoreFlag) {
        throw makeAppError(
          400,
          'Please explicitly choose whether to restore eligible stock (restoreStock: true or false).'
        );
      }
      if (!idempotencyKey) {
        throw makeAppError(
          400,
          'A valid idempotencyKey is required when cancelling a finalized invoice.'
        );
      }
    }

    let returnOperationId = null;
    const restoredItems = [];

    if (!isDraft && restoreStock === true) {
      if (!stockConditionConfirmed) {
        throw makeAppError(
          400,
          'You must confirm that the goods were never dispatched or have physically returned in resale-suitable condition.'
        );
      }

      const beforeState = await computeReturnableState(id, client);
      if (!beforeState.hasStockDeductions) {
        throw makeAppError(
          409,
          'This historical invoice has no recorded stock deductions and cannot restore stock. Cancel without restoring stock instead.'
        );
      }
      if (new Decimal(beforeState.totalRemainingQtyDisplay).lte(0)) {
        throw makeAppError(
          409,
          'All deducted stock for this invoice has already been restored. Cancel without restoring stock instead.'
        );
      }

      const returnableByPid = new Map(
        beforeState.items.map((it) => [String(it.productId).toLowerCase(), it])
      );

      let toRestoreMap;
      if (explicitAgg) {
        toRestoreMap = explicitAgg;
        for (const [pid, reqDec] of toRestoreMap.entries()) {
          const eligible = returnableByPid.get(pid);
          if (!eligible) {
            throw makeAppError(400, 'One or more eligible products were not deducted on this invoice.');
          }
          const remDec = new Decimal(eligible.remainingQtyDisplay);
          if (reqDec.gt(remDec)) {
            throw makeAppError(
              409,
              `Eligible restoration quantity (${reqDec.toFixed(3)} KGS) for "${eligible.productName}" exceeds remaining returnable quantity (${remDec.toFixed(3)} KGS).`
            );
          }
        }
      } else {
        toRestoreMap = new Map();
        for (const it of beforeState.items) {
          const remDec = new Decimal(it.remainingQtyDisplay);
          if (remDec.gt(0)) {
            toRestoreMap.set(String(it.productId).toLowerCase(), remDec);
          }
        }
      }

      const sortedIds = Array.from(toRestoreMap.keys()).sort();
      const prodRes = await client.query(
        `SELECT * FROM products WHERE id = ANY($1::uuid[]) ORDER BY id ASC FOR UPDATE`,
        [sortedIds]
      );
      const lockedProducts = new Map(prodRes.rows.map((p) => [String(p.id).toLowerCase(), p]));

      returnOperationId = crypto.randomUUID();
      for (const pid of sortedIds) {
        const prod = lockedProducts.get(pid);
        const qtyDec = toRestoreMap.get(pid);
        const prevDec = new Decimal(prod.stock_qty ?? 0).toDecimalPlaces(3);
        const nextDec = prevDec.plus(qtyDec).toDecimalPlaces(3);
        if (nextDec.abs().gt(NUMERIC_16_3_MAX)) {
          throw makeAppError(400, `Resulting stock balance for "${prod.name}" exceeds supported NUMERIC(16,3) limit.`);
        }

        await client.query(`UPDATE products SET stock_qty = $1 WHERE id = $2`, [
          nextDec.toFixed(3),
          prod.id
        ]);

        const movKey = `cancel:${returnOperationId}:${prod.id}`;
        await client.query(
          `INSERT INTO stock_movements (
            product_id, invoice_id, invoice_number, return_operation_id,
            movement_type, quantity_delta, previous_balance, new_balance,
            unit, actor, reason, idempotency_key
          ) VALUES (
            $1, $2, $3, $4,
            'INVOICE_CANCEL_RESTORE', $5, $6, $7,
            'KGS', $8, $9, $10
          )`,
          [
            prod.id,
            inv.id,
            inv.invoice_number,
            returnOperationId,
            qtyDec.toFixed(3),
            prevDec.toFixed(3),
            nextDec.toFixed(3),
            actor || 'admin',
            cleanReason,
            movKey
          ]
        );

        restoredItems.push({
          productId: prod.id,
          productName: prod.name,
          quantityDelta: num(qtyDec.toFixed(3), 0),
          quantityDeltaDisplay: qtyDec.toFixed(3),
          previousBalanceDisplay: prevDec.toFixed(3),
          newBalanceDisplay: nextDec.toFixed(3),
          unit: 'KGS'
        });
      }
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

    const stockNote = isDraft
      ? 'Draft cancelled (no stock deducted/restored).'
      : restoreStock
        ? `Restored stock: ${restoredItems.map((r) => `${r.productName} +${r.quantityDeltaDisplay} KGS`).join(', ')}.`
        : 'Cancelled without restoring stock.';

    await insertAuditTx(client, {
      actor,
      action: 'INVOICE_CANCELLED',
      entityType: 'invoice',
      entityId: id,
      details: `Cancelled Invoice #${inv.invoice_number}. ${stockNote} Reason: ${cleanReason}`
    });

    const itemsMap = await fetchItemsByInvoiceIds([id], client);
    const result = {
      invoice: mapInvoiceRow(updRes.rows[0], itemsMap.get(id) || []),
      restoreStock: Boolean(restoreStock),
      returnOperationId,
      restoredItems
    };

    if (idempotencyKey && !isDraft) {
      await client.query(
        `INSERT INTO stock_idempotency (idempotency_key, operation_type, request_hash, result_summary, actor)
         VALUES ($1, 'INVOICE_CANCEL_RESTORE', $2, $3::jsonb, $4)`,
        [idempotencyKey, requestHash, JSON.stringify(result), actor || 'admin']
      );
    }

    return { ...result, replayed: false };
  });
}

export async function deleteCancelledInvoice(id, body, actor) {
  if (!isValidUuid(id)) {
    throw makeAppError(404, 'Invoice not found.');
  }
  const idempotencyKey = parseIdempotencyKey(body?.idempotencyKey);
  const cleanReason = String(body?.reason || '').trim();
  if (!cleanReason) {
    throw makeAppError(400, 'A deletion reason is mandatory.');
  }
  if (cleanReason.length > 500) {
    throw makeAppError(400, 'Deletion reason cannot exceed 500 characters.');
  }
  if (body?.confirmPermanentDelete !== true) {
    throw makeAppError(
      400,
      'You must explicitly confirm permanent deletion and non-retention eligibility.'
    );
  }
  if (body?.hasFinancialObligation === true) {
    throw makeAppError(
      409,
      'Invoice cannot be deleted because an outstanding refund or financial obligation exists.'
    );
  }

  const operationType = 'INVOICE_DELETE';
  const requestHash = hashCanonicalRequest({
    operationType,
    invoiceId: String(id).toLowerCase(),
    reason: cleanReason,
    confirmPermanentDelete: true
  });

  return withStockRetryTx(async (client) => {
    // Lock order: company_settings -> invoices (consistent with createInvoice/updateInvoice)
    await client.query(
      `SELECT singleton_key FROM company_settings WHERE singleton_key = 'default' FOR UPDATE`
    );

    // Check idempotency BEFORE requiring the invoice row to still exist, so
    // lost-response retries after successful deletion safely replay 200.
    const replay = await checkIdempotencyTx(client, idempotencyKey, operationType, requestHash);
    if (replay) {
      return { ...replay, replayed: true };
    }

    const invRes = await client.query(`SELECT * FROM invoices WHERE id = $1 FOR UPDATE`, [id]);
    if (invRes.rows.length === 0) {
      throw makeAppError(404, 'Invoice not found.');
    }
    const inv = invRes.rows[0];

    // Strict mandatory eligibility rules
    if (inv.status !== 'cancelled') {
      throw makeAppError(
        409,
        inv.status === 'final'
          ? 'Active finalized invoices cannot be deleted. Cancel the invoice first and verify eligibility.'
          : 'Only cancelled invoices can be permanently deleted through this action.'
      );
    }

    const payCount = (
      await client.query(`SELECT count(*)::int AS c FROM payments WHERE invoice_id = $1`, [id])
    ).rows[0].c;
    if (payCount > 0 || new Decimal(inv.received_amount || 0).gt(0)) {
      throw makeAppError(
        409,
        'Cannot permanently delete an invoice with payment records or received amount.'
      );
    }

    if (new Decimal(inv.total_tax || 0).gt(0)) {
      throw makeAppError(
        409,
        'Tax-bearing (GST) cancelled invoices must be retained for statutory tax reporting and cannot be permanently deleted.'
      );
    }

    const returnable = await computeReturnableState(id, client);
    if (returnable.hasStockDeductions && new Decimal(returnable.totalRemainingQtyDisplay).gt(0)) {
      throw makeAppError(
        409,
        `Cannot permanently delete invoice with unresolved stock restoration remaining (${returnable.totalRemainingQtyDisplay} KGS). Complete goods return or stock restoration first.`
      );
    }

    const hadStockMovements =
      (await client.query(`SELECT count(*)::int AS c FROM stock_movements WHERE invoice_id = $1`, [id])).rows[0].c > 0;

    // 1. Freeze permanent identity & number reservation (never deleted/reused)
    await client.query(
      `UPDATE invoice_identities
          SET state = 'deleted',
              original_invoice_date = $2::date,
              original_grand_total = $3,
              original_total_tax = $4,
              had_stock_movements = $5,
              deleted_reason = $6,
              deleted_by = $7,
              deleted_at = now()
        WHERE invoice_id = $1 AND state = 'active'`,
      [
        id,
        toDateOnly(inv.invoice_date),
        new Decimal(inv.grand_total || 0).toFixed(2),
        new Decimal(inv.total_tax || 0).toFixed(2),
        hadStockMovements,
        cleanReason,
        actor || 'admin'
      ]
    );

    // 2. Remove dependent share links & line items (stock_movements stays 100% intact!)
    await client.query(`DELETE FROM share_tokens WHERE invoice_id = $1`, [id]);
    await client.query(`DELETE FROM invoice_items WHERE invoice_id = $1`, [id]);

    // 3. Permanently delete the invoice row (does NOT touch customers, stock_qty, or next_invoice_number)
    await client.query(`DELETE FROM invoices WHERE id = $1`, [id]);

    // 4. Minimal deletion audit entry
    await insertAuditTx(client, {
      actor,
      action: 'INVOICE_PERMANENTLY_DELETED',
      entityType: 'invoice',
      entityId: id,
      details: `Permanently deleted cancelled erroneous/test Invoice #${inv.invoice_number} (total ₹ ${new Decimal(inv.grand_total || 0).toFixed(2)}, hadStockMovements=${hadStockMovements}). Number permanently reserved. Reason: ${cleanReason}`
    });

    const summary = {
      deleted: true,
      invoiceId: id,
      invoiceNumber: inv.invoice_number,
      hadStockMovements
    };

    await client.query(
      `INSERT INTO stock_idempotency (idempotency_key, operation_type, request_hash, result_summary, actor)
       VALUES ($1, $2, $3, $4::jsonb, $5)`,
      [idempotencyKey, operationType, requestHash, JSON.stringify(summary), actor || 'admin']
    );

    return { ...summary, replayed: false };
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
