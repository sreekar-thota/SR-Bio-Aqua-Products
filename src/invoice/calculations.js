import Decimal from 'decimal.js';

Decimal.set({ precision: 20, rounding: Decimal.ROUND_HALF_UP });

function toDec(val, fallback = 0) {
  if (val === '' || val === null || val === undefined) return new Decimal(fallback);
  try {
    const cleaned = typeof val === 'string' ? val.replace(/,/g, '').trim() : val;
    if (cleaned === '') return new Decimal(fallback);
    const d = new Decimal(cleaned);
    return d.isFinite() ? d : new Decimal(fallback);
  } catch {
    return new Decimal(fallback);
  }
}

/**
 * Formats a numeric value using the Indian grouping system (e.g., 1,50,800 or 1,50,800.50).
 */
export function formatIndianNumber(value, { minDecimals = 0, maxDecimals = 2 } = {}) {
  const d = toDec(value, 0).toDecimalPlaces(maxDecimals, Decimal.ROUND_HALF_UP);
  const isNeg = d.isNegative();
  const abs = d.abs();
  const fixed = abs.toFixed(maxDecimals);
  let [intPart, fracPart = ''] = fixed.split('.');

  // Trim trailing zeros down to minDecimals
  while (fracPart.length > minDecimals && fracPart.endsWith('0')) {
    fracPart = fracPart.slice(0, -1);
  }

  // Indian comma grouping: last 3 digits, then pairs of 2
  let formattedInt = intPart;
  if (intPart.length > 3) {
    const last3 = intPart.slice(-3);
    const rest = intPart.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ',');
    formattedInt = `${rest},${last3}`;
  }

  const sign = isNeg ? '-' : '';
  return fracPart.length > 0 ? `${sign}${formattedInt}.${fracPart}` : `${sign}${formattedInt}`;
}

export function formatIndianCurrency(value, { minDecimals = 0, maxDecimals = 2 } = {}) {
  return `₹ ${formatIndianNumber(value, { minDecimals, maxDecimals })}`;
}

export function formatRatePercent(value) {
  const d = toDec(value, 0).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
  return `${d.toString()}%`;
}

export function formatQuantity(value) {
  const d = toDec(value, 0).toDecimalPlaces(3, Decimal.ROUND_HALF_UP);
  return d.toString();
}

const ONES = [
  '', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine',
  'Ten', 'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen',
  'Seventeen', 'Eighteen', 'Nineteen'
];
const TENS = [
  '', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'
];

function twoDigitsToWords(n) {
  if (n === 0) return '';
  if (n < 20) return ONES[n];
  const t = Math.floor(n / 10);
  const o = n % 10;
  return o ? `${TENS[t]} ${ONES[o]}` : TENS[t];
}

function threeDigitsToWords(n) {
  if (n === 0) return '';
  const h = Math.floor(n / 100);
  const rem = n % 100;
  const parts = [];
  if (h > 0) parts.push(`${ONES[h]} Hundred`);
  if (rem > 0) parts.push(twoDigitsToWords(rem));
  return parts.join(' ');
}

function integerToIndianWords(num) {
  if (num === 0) return 'Zero';
  const parts = [];
  let n = Math.floor(Math.abs(num));

  const crore = Math.floor(n / 10000000);
  n %= 10000000;
  const lakh = Math.floor(n / 100000);
  n %= 100000;
  const thousand = Math.floor(n / 1000);
  n %= 1000;

  if (crore > 0) {
    parts.push(`${integerToIndianWords(crore)} Crore`);
  }
  if (lakh > 0) {
    parts.push(`${twoDigitsToWords(lakh)} Lakh`);
  }
  if (thousand > 0) {
    parts.push(`${twoDigitsToWords(thousand)} Thousand`);
  }
  if (n > 0) {
    parts.push(threeDigitsToWords(n));
  }

  return parts.join(' ').trim();
}

/**
 * Converts a monetary amount into words using the Indian numbering system.
 * Example: 150800 -> "One Lakh Fifty Thousand Eight Hundred Rupees"
 */
export function amountToIndianWords(value) {
  const d = toDec(value, 0).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
  const isNeg = d.isNegative();
  const abs = d.abs();
  const rupees = abs.floor().toNumber();
  const paise = abs.minus(rupees).times(100).round().toNumber();

  let words = `${integerToIndianWords(rupees)} Rupees`;
  if (paise > 0) {
    words += ` and ${twoDigitsToWords(paise)} Paise`;
  }
  return isNeg ? `Minus ${words}` : words;
}

/**
 * Converts YYYY-MM-DD to DD/MM/YYYY for invoice display.
 * Passes through already-formatted DD/MM/YYYY strings untouched.
 */
export function formatInvoiceDate(dateStr) {
  if (!dateStr) return '';
  if (/^\d{2}\/\d{2}\/\d{4}$/.test(dateStr)) return dateStr;
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(dateStr);
  if (m) return `${m[3]}/${m[2]}/${m[1]}`;
  return String(dateStr);
}

export function normalizeStateName(stateStr) {
  return String(stateStr || '').trim().toLowerCase().replace(/\s+/g, ' ');
}

/**
 * Calculates all line items, grouped totals, HSN/SAC tax summary, grand total,
 * amount in words, and internal balance using Decimal.js.
 */
export function calculateInvoice(invoice, sellerState = 'Andhra Pradesh') {
  const rawItems = Array.isArray(invoice?.items) ? invoice.items : [];
  const placeOfSupply = String(invoice?.billTo?.placeOfSupply || sellerState || '').trim();
  const isInterState =
    Boolean(placeOfSupply) &&
    Boolean(sellerState) &&
    normalizeStateName(placeOfSupply) !== normalizeStateName(sellerState);

  let totalTaxable = new Decimal(0);
  let totalTax = new Decimal(0);
  let grandTotal = new Decimal(0);
  let totalQtyAll = new Decimal(0);
  const qtyByUnitMap = new Map();
  const hsnMap = new Map();

  const items = rawItems.map((item, idx) => {
    const qty = toDec(item.quantity, 0);
    const rate = toDec(item.rate, 0);
    const taxRate = toDec(item.taxRate, 0);
    const unit = String(item.unit || 'KGS').trim().toUpperCase();
    const hsn = String(item.hsn || '').trim();

    const taxableValue = qty.times(rate).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
    const taxAmount = taxableValue.times(taxRate).div(100).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
    const amount = taxableValue.plus(taxAmount).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);

    let cgstRate = new Decimal(0);
    let cgstAmount = new Decimal(0);
    let sgstRate = new Decimal(0);
    let sgstAmount = new Decimal(0);
    let igstRate = new Decimal(0);
    let igstAmount = new Decimal(0);

    if (isInterState) {
      igstRate = taxRate;
      igstAmount = taxAmount;
    } else {
      cgstRate = taxRate.div(2);
      sgstRate = taxRate.div(2);
      // Split carefully so cgst + sgst === taxAmount down to the paisa
      cgstAmount = taxAmount.div(2).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
      sgstAmount = taxAmount.minus(cgstAmount).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
    }

    totalTaxable = totalTaxable.plus(taxableValue);
    totalTax = totalTax.plus(taxAmount);
    grandTotal = grandTotal.plus(amount);
    totalQtyAll = totalQtyAll.plus(qty);

    const prevUnitQty = qtyByUnitMap.get(unit) || new Decimal(0);
    qtyByUnitMap.set(unit, prevUnitQty.plus(qty));

    // Group HSN summary by (hsn + taxRate) so mixed rates under one HSN stay accurate
    const hsnKey = `${hsn || '-'}__${taxRate.toString()}`;
    const existing = hsnMap.get(hsnKey) || {
      hsn: hsn || '-',
      taxableValue: new Decimal(0),
      taxRate,
      cgstRate,
      cgstAmount: new Decimal(0),
      sgstRate,
      sgstAmount: new Decimal(0),
      igstRate,
      igstAmount: new Decimal(0),
      totalTaxAmount: new Decimal(0)
    };
    existing.taxableValue = existing.taxableValue.plus(taxableValue);
    existing.cgstAmount = existing.cgstAmount.plus(cgstAmount);
    existing.sgstAmount = existing.sgstAmount.plus(sgstAmount);
    existing.igstAmount = existing.igstAmount.plus(igstAmount);
    existing.totalTaxAmount = existing.totalTaxAmount.plus(taxAmount);
    hsnMap.set(hsnKey, existing);

    return {
      ...item,
      sNo: idx + 1,
      name: String(item.name || ''),
      description: String(item.description || ''),
      hsn,
      unit,
      quantity: qty.toNumber(),
      rate: rate.toNumber(),
      taxRate: taxRate.toNumber(),
      taxableValue: taxableValue.toNumber(),
      taxAmount: taxAmount.toNumber(),
      cgstRate: cgstRate.toNumber(),
      cgstAmount: cgstAmount.toNumber(),
      sgstRate: sgstRate.toNumber(),
      sgstAmount: sgstAmount.toNumber(),
      igstRate: igstRate.toNumber(),
      igstAmount: igstAmount.toNumber(),
      amount: amount.toNumber()
    };
  });

  const quantityByUnit = Array.from(qtyByUnitMap.entries()).map(([unit, qty]) => ({
    unit,
    quantity: qty.toNumber(),
    formatted: `${formatQuantity(qty)} ${unit}`
  }));

  const hasMixedUnits = quantityByUnit.length > 1;
  // Single unit matches the exact reference style (numeric total e.g. "1320")
  const totalQuantityDisplay = hasMixedUnits
    ? quantityByUnit.map((q) => q.formatted).join(', ')
    : formatQuantity(totalQtyAll);

  const hsnSummary = Array.from(hsnMap.values()).map((row) => ({
    hsn: row.hsn,
    taxableValue: row.taxableValue.toNumber(),
    taxRate: row.taxRate.toNumber(),
    cgstRate: row.cgstRate.toNumber(),
    cgstAmount: row.cgstAmount.toNumber(),
    sgstRate: row.sgstRate.toNumber(),
    sgstAmount: row.sgstAmount.toNumber(),
    igstRate: row.igstRate.toNumber(),
    igstAmount: row.igstAmount.toNumber(),
    totalTaxAmount: row.totalTaxAmount.toNumber()
  }));

  const receivedAmount = toDec(invoice?.receivedAmount, 0).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
  const balanceDue = grandTotal.minus(receivedAmount).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);

  let paymentStatus = 'Unpaid';
  if (grandTotal.isZero() && receivedAmount.isZero()) {
    paymentStatus = 'Zero';
  } else if (balanceDue.lte(0)) {
    paymentStatus = 'Paid';
  } else if (receivedAmount.gt(0)) {
    paymentStatus = 'Partial';
  }

  const hasNonZeroTax = totalTax.gt(0);
  const requiresStatutoryReview = isInterState && hasNonZeroTax;
  const hasTaxedAquaSupplementNotice = hasNonZeroTax;

  return {
    items,
    quantityByUnit,
    hasMixedUnits,
    totalQuantity: totalQtyAll.toNumber(),
    totalQuantityDisplay,
    totalTaxable: totalTaxable.toNumber(),
    totalTax: totalTax.toNumber(),
    grandTotal: grandTotal.toNumber(),
    receivedAmount: receivedAmount.toNumber(),
    balanceDue: balanceDue.toNumber(),
    paymentStatus,
    isInterState,
    hasNonZeroTax,
    requiresStatutoryReview,
    hasTaxedAquaSupplementNotice,
    hsnSummary,
    amountInWords: amountToIndianWords(grandTotal)
  };
}

/**
 * Generates the exact UPI payment URI matching the reference invoice QR format.
 */
export function buildUpiPaymentUri(settings, amount) {
  const upiId = String(settings?.upiId || '').trim();
  if (!upiId) return '';
  const payeeName = String(settings?.upiPayeeName || settings?.bankAccountHolder || settings?.companyName || '').trim();
  const mobile = String(settings?.upiMobile || settings?.mobile || '').replace(/\D/g, '');
  const dAmount = toDec(amount, 0).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);

  const parts = [`pa=${upiId}`];
  if (payeeName) parts.push(`pn=${encodeURIComponent(payeeName)}`);
  if (payeeName) parts.push(`tn=${encodeURIComponent(payeeName)}`);
  parts.push('cu=INR');
  parts.push('mode=02');
  if (mobile) parts.push(`mbbnumber=${mobile}`);
  if (dAmount.gt(0)) {
    parts.push(`am=${dAmount.toFixed(dAmount.isInteger() ? 0 : 2)}`);
  }
  return `upi://pay?${parts.join('&')}`;
}

/**
 * Builds a clean downloadable PDF filename, e.g. SR_Invoice_10_ANVS_NARESH_GUPTA.pdf
 */
export function getInvoicePdfFilename(invoice) {
  const invNo = String(invoice?.invoiceNumber || 'DRAFT')
    .trim()
    .replace(/[^a-zA-Z0-9_-]+/g, '_');
  const customer = String(invoice?.billTo?.name || 'Customer')
    .trim()
    .replace(/[^a-zA-Z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 40) || 'Customer';
  return `SR_Invoice_${invNo}_${customer}.pdf`;
}
