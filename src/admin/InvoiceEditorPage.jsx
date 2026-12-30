import React, { useEffect, useState, useRef, useMemo } from 'react';
import Decimal from 'decimal.js';
import {
  Plus,
  Trash2,
  ArrowUp,
  ArrowDown,
  Save,
  CheckCircle2,
  Eye,
  Edit3,
  Download,
  Printer,
  Share2,
  Link2,
  Copy,
  Ban,
  AlertTriangle,
  ArrowLeft,
  RotateCcw,
  X
} from 'lucide-react';
import { adminApi } from './adminApi';
import {
  resolvePendingOpKey,
  clearPendingOpKey,
  isUncertainOutcomeError
} from './pendingOpKey';
import InvoiceSheet from '../invoice/InvoiceSheet';
import { downloadInvoicePdf, shareInvoiceViaWhatsApp } from './shareInvoice';
import {
  calculateInvoice,
  formatIndianCurrency,
  formatIndianNumber
} from '../invoice/calculations';
import {
  INDIAN_STATES,
  TAX_RATE_OPTIONS
} from '../invoice/defaults';

const DECIMAL_3_RE = /^\d+(\.\d{1,3})?$/;

function todayIso() {
  return new Date().toISOString().slice(0, 10);
}

function addDaysIso(dateStr, days) {
  const d = new Date(dateStr || todayIso());
  if (Number.isNaN(d.getTime())) return todayIso();
  d.setDate(d.getDate() + (Number(days) || 0));
  return d.toISOString().slice(0, 10);
}

function makeEmptyRow() {
  return {
    productId: '',
    name: '',
    description: '',
    hsn: '',
    quantity: '',
    unit: 'KGS',
    rate: '',
    taxRate: 0
  };
}

function makeFinalizeKey() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `inv-fin:${crypto.randomUUID()}`;
  }
  return `inv-fin:${Date.now()}-${Math.random().toString(36).slice(2, 12)}`;
}

function makeOpKey(prefix) {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}:${crypto.randomUUID()}`;
  }
  return `${prefix}:${Date.now()}-${Math.random().toString(36).slice(2, 12)}`;
}

function formatIst(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  return d.toLocaleString('en-IN', {
    timeZone: 'Asia/Kolkata',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true
  });
}

function computeProjectedStockWarnings(items, stockByProductId) {
  const aggregated = new Map();
  for (const it of items || []) {
    const pid = String(it?.productId || '').trim().toLowerCase();
    if (!pid) continue;
    const rawQty = String(it?.quantity ?? '').trim();
    if (!rawQty || !DECIMAL_3_RE.test(rawQty)) continue;
    const qtyDec = new Decimal(rawQty);
    if (!qtyDec.isFinite() || qtyDec.lte(0)) continue;
    const existing = aggregated.get(pid) || { qty: new Decimal(0), rowCount: 0 };
    existing.qty = existing.qty.plus(qtyDec).toDecimalPlaces(3);
    existing.rowCount += 1;
    aggregated.set(pid, existing);
  }

  const warnings = [];
  for (const [pid, entry] of aggregated.entries()) {
    const stock = stockByProductId.get(pid);
    if (!stock) continue;
    const availDec = new Decimal(stock.stockQtyDisplay ?? stock.stockQty ?? 0).toDecimalPlaces(3);
    const reqDec = entry.qty;
    if (reqDec.lte(availDec)) continue;

    const newBalDec = availDec.minus(reqDec).toDecimalPlaces(3);
    const existingShortageDec = availDec.lt(0) ? availDec.abs().toDecimalPlaces(3) : new Decimal(0);
    const totalShortageDec = reqDec.minus(availDec).toDecimalPlaces(3);
    const additionalShortageDec = totalShortageDec.minus(existingShortageDec).toDecimalPlaces(3);

    warnings.push({
      productId: stock.productId,
      productName: stock.name,
      unit: stock.unit || 'KGS',
      rowCount: entry.rowCount,
      availableQtyDisplay: availDec.toFixed(3),
      requestedQtyDisplay: reqDec.toFixed(3),
      existingShortageDisplay: existingShortageDec.toFixed(3),
      additionalShortageDisplay: additionalShortageDec.toFixed(3),
      totalShortageDisplay: totalShortageDec.toFixed(3),
      newBalanceDisplay: newBalDec.toFixed(3)
    });
  }
  return warnings;
}

function buildFinalizeFingerprint({ isNew, invoiceId, invoice, validItems }) {
  return JSON.stringify({
    mode: isNew ? 'create' : 'update',
    invoiceId: isNew ? null : String(invoiceId || '').toLowerCase(),
    invoiceNumber: String(invoice.invoiceNumber || '').trim() || 'AUTO',
    invoiceDate: String(invoice.invoiceDate || ''),
    dueDate: String(invoice.dueDate || ''),
    vehicleNumber: String(invoice.vehicleNumber || '').trim().toUpperCase(),
    billTo: {
      name: String(invoice.billTo?.name || '').trim(),
      address: String(invoice.billTo?.address || '').trim(),
      placeOfSupply: String(invoice.billTo?.placeOfSupply || '').trim(),
      mobile: String(invoice.billTo?.mobile || '').trim(),
      gstin: String(invoice.billTo?.gstin || '').trim().toUpperCase()
    },
    shipToSameAsBill: Boolean(invoice.shipToSameAsBill),
    shipTo: {
      name: String(invoice.shipTo?.name || '').trim(),
      address: String(invoice.shipTo?.address || '').trim()
    },
    receivedAmount: String(invoice.receivedAmount === '' ? '0' : invoice.receivedAmount),
    items: validItems.map((it) => ({
      productId: String(it.productId || '').toLowerCase(),
      description: String(it.description || '').trim(),
      quantity: new Decimal(String(it.quantity).trim()).toDecimalPlaces(3).toFixed(3),
      unit: String(it.unit || 'KGS').toUpperCase(),
      rate: new Decimal(it.rate === '' || it.rate === null || it.rate === undefined ? 0 : it.rate)
        .toDecimalPlaces(2, Decimal.ROUND_HALF_UP)
        .toFixed(2),
      taxRate: new Decimal(it.taxRate === '' || it.taxRate === null || it.taxRate === undefined ? 0 : it.taxRate)
        .toDecimalPlaces(2, Decimal.ROUND_HALF_UP)
        .toFixed(2)
    }))
  });
}

export default function InvoiceEditorPage({ invoiceId, onNavigate }) {
  const isRouteNew = !invoiceId;
  const [settings, setSettings] = useState(null);
  const [customers, setCustomers] = useState([]);
  const [catalogProducts, setCatalogProducts] = useState([]);
  const [stockList, setStockList] = useState([]);
  const [invoice, setInvoice] = useState(null);
  const [shareLinks, setShareLinks] = useState([]);
  const [history, setHistory] = useState([]);
  const [finalizedWarnings, setFinalizedWarnings] = useState([]);
  const [mode, setMode] = useState('edit'); // 'edit' | 'preview'
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState({ type: '', text: '' });
  const [paymentInput, setPaymentInput] = useState('');
  const [cancelReason, setCancelReason] = useState('');
  const [showCancelModal, setShowCancelModal] = useState(false);
  const [cancelMode, setCancelMode] = useState('no-restore'); // 'restore' | 'no-restore'
  const [cancelConfirmCondition, setCancelConfirmCondition] = useState(false);
  const [cancelEligibleQty, setCancelEligibleQty] = useState({});
  const [cancelling, setCancelling] = useState(false);
  const [cancelError, setCancelError] = useState('');

  const [returnable, setReturnable] = useState(null);
  const [showReturnModal, setShowReturnModal] = useState(false);
  const [returnQtys, setReturnQtys] = useState({});
  const [returnReason, setReturnReason] = useState('');
  const [returnPhysicalOk, setReturnPhysicalOk] = useState(false);
  const [returnResaleOk, setReturnResaleOk] = useState(false);
  const [returning, setReturning] = useState(false);
  const [returnError, setReturnError] = useState('');

  const [shareDays, setShareDays] = useState(7);
  const [previewScale, setPreviewScale] = useState(1);
  const previewContainerRef = useRef(null);
  const finalizeKeyRef = useRef({ fingerprint: '', key: '' });
  const returnKeyRef = useRef({ fingerprint: '', key: '' });
  const cancelKeyRef = useRef({ fingerprint: '', key: '' });

  const stockByProductId = useMemo(() => {
    const map = new Map();
    for (const s of stockList) {
      map.set(String(s.productId).toLowerCase(), s);
    }
    return map;
  }, [stockList]);

  const productById = useMemo(() => {
    const map = new Map();
    for (const p of catalogProducts) {
      map.set(String(p.id).toLowerCase(), p);
    }
    return map;
  }, [catalogProducts]);

  const refreshStock = async () => {
    try {
      const res = await adminApi.listStock();
      setStockList(res.stock || []);
    } catch {
      // Advisory refresh failure must not block editing
    }
  };

  const refreshReturnable = async (id) => {
    if (!id) {
      setReturnable(null);
      return;
    }
    try {
      const data = await adminApi.getInvoiceReturnable(id);
      setReturnable(data);
    } catch {
      // Keep UI usable if refresh fails
    }
  };

  useEffect(() => {
    finalizeKeyRef.current = { fingerprint: '', key: '' };
    returnKeyRef.current = { fingerprint: '', key: '' };
    cancelKeyRef.current = { fingerprint: '', key: '' };
    setFinalizedWarnings([]);
    setReturnable(null);
    setShowReturnModal(false);
    setShowCancelModal(false);
    setFeedback({ type: '', text: '' });

    const load = async () => {
      setLoading(true);
      try {
        const [setRes, custRes, prodRes, stockRes] = await Promise.all([
          adminApi.getSettings(),
          adminApi.listCustomers(),
          adminApi.listProducts(),
          adminApi.listStock()
        ]);
        const s = setRes.settings;
        setSettings(s);
        setCustomers(custRes.customers || []);
        setCatalogProducts(prodRes.products || []);
        setStockList(stockRes.stock || []);

        if (isRouteNew) {
          const invDate = todayIso();
          setInvoice({
            invoiceNumber: String(s.nextInvoiceNumber || 1),
            invoiceDate: invDate,
            dueDate: addDaysIso(invDate, s.defaultDueDays ?? 10),
            vehicleNumber: '',
            billTo: {
              name: '',
              address: '',
              placeOfSupply: s.defaultPlaceOfSupply || 'Andhra Pradesh',
              mobile: '',
              gstin: ''
            },
            shipToSameAsBill: true,
            shipTo: { name: '', address: '' },
            items: [makeEmptyRow()],
            receivedAmount: 0,
            status: 'draft'
          });
          setShareLinks([]);
          setHistory([]);
          setMode('edit');
        } else {
          const invRes = await adminApi.getInvoice(invoiceId);
          setInvoice({
            ...invRes.invoice,
            items: (invRes.invoice.items || []).map((it) => ({
              ...it,
              productId: it.productId || ''
            }))
          });
          setPaymentInput(String(invRes.invoice.receivedAmount ?? 0));
          setShareLinks(invRes.shareLinks || []);
          setHistory(invRes.history || []);
          if (invRes.invoice.status === 'final' || invRes.invoice.status === 'cancelled') {
            setMode('preview');
            await refreshReturnable(invRes.invoice.id);
          } else {
            setMode('edit');
            setReturnable(null);
          }
        }
      } catch (err) {
        setFeedback({ type: 'error', text: err.message });
      } finally {
        setLoading(false);
      }
    };
    load();
  }, [invoiceId, isRouteNew]);

  // Responsive scale for A4 preview on narrow screens
  useEffect(() => {
    if (mode !== 'preview') return undefined;
    const updateScale = () => {
      const el = previewContainerRef.current;
      if (!el) return;
      const available = el.clientWidth - 24;
      const a4Px = 594.96 * (96 / 72); // ~793.28 px
      setPreviewScale(available < a4Px ? Math.max(0.35, available / a4Px) : 1);
    };
    updateScale();
    window.addEventListener('resize', updateScale);
    return () => window.removeEventListener('resize', updateScale);
  }, [mode]);

  const effectiveSettings = invoice?.settingsSnapshot || settings;
  const isSaved = Boolean(invoice?.id);
  const isNew = !isSaved;
  const isLocked = invoice?.status === 'final' || invoice?.status === 'cancelled';

  const projectedWarnings = useMemo(() => {
    if (!invoice || isLocked) return [];
    return computeProjectedStockWarnings(invoice.items, stockByProductId);
  }, [invoice, isLocked, stockByProductId]);

  if (loading || !invoice || !settings) {
    return <p style={{ fontSize: '0.88rem', color: '#667166' }}>Loading invoice editor...</p>;
  }

  const calc = calculateInvoice(invoice, effectiveSettings.state || 'Andhra Pradesh');

  const updateField = (key, value) => setInvoice((prev) => ({ ...prev, [key]: value }));
  const updateBillTo = (key, value) =>
    setInvoice((prev) => ({ ...prev, billTo: { ...prev.billTo, [key]: value } }));
  const updateShipTo = (key, value) =>
    setInvoice((prev) => ({ ...prev, shipTo: { ...prev.shipTo, [key]: value } }));

  const handleSelectCustomer = (customerId) => {
    const c = customers.find((x) => x.id === customerId);
    if (!c) return;
    setInvoice((prev) => ({
      ...prev,
      billTo: {
        name: c.name || '',
        address: c.address || '',
        placeOfSupply: c.placeOfSupply || 'Andhra Pradesh',
        mobile: c.mobile || '',
        gstin: c.gstin || ''
      }
    }));
  };

  const updateItem = (idx, key, value) => {
    setInvoice((prev) => {
      const next = [...prev.items];
      next[idx] = { ...next[idx], [key]: value };
      return { ...prev, items: next };
    });
  };

  const selectProductForRow = (idx, productId) => {
    if (!productId) {
      setInvoice((prev) => {
        const next = [...prev.items];
        next[idx] = makeEmptyRow();
        return { ...prev, items: next };
      });
      return;
    }
    const saved = productById.get(String(productId).toLowerCase());
    if (!saved) return;
    setInvoice((prev) => {
      const next = [...prev.items];
      const existingQty = next[idx]?.quantity ?? '';
      next[idx] = {
        productId: saved.id,
        name: saved.name,
        description: saved.description || '',
        hsn: saved.hsn || '23099090',
        quantity: existingQty,
        unit: saved.unit || 'KGS',
        rate: saved.rate !== '' && saved.rate !== undefined && saved.rate !== null ? saved.rate : '',
        taxRate: saved.taxRate ?? 0
      };
      return { ...prev, items: next };
    });
  };

  const addCatalogProduct = (productId) => {
    if (!productId) return;
    const saved = productById.get(String(productId).toLowerCase());
    if (!saved) return;
    setInvoice((prev) => ({
      ...prev,
      items: [
        ...prev.items.filter((it) => it.productId || it.name || it.rate || it.quantity),
        {
          productId: saved.id,
          name: saved.name,
          description: saved.description || '',
          hsn: saved.hsn || '23099090',
          quantity: '',
          unit: saved.unit || 'KGS',
          rate: saved.rate !== '' && saved.rate !== undefined && saved.rate !== null ? saved.rate : '',
          taxRate: saved.taxRate ?? 0
        }
      ]
    }));
  };

  const addEmptyRow = () =>
    setInvoice((prev) => ({ ...prev, items: [...prev.items, makeEmptyRow()] }));

  const removeRow = (idx) =>
    setInvoice((prev) => ({
      ...prev,
      items: prev.items.length > 1 ? prev.items.filter((_, i) => i !== idx) : [makeEmptyRow()]
    }));

  const moveRow = (idx, dir) => {
    setInvoice((prev) => {
      const target = idx + dir;
      if (target < 0 || target >= prev.items.length) return prev;
      const next = [...prev.items];
      [next[idx], next[target]] = [next[target], next[idx]];
      return { ...prev, items: next };
    });
  };

  const saveInvoice = async (targetStatus) => {
    setFeedback({ type: '', text: '' });
    if (!String(invoice.invoiceNumber || '').trim()) {
      setFeedback({ type: 'error', text: 'Invoice number is required.' });
      return;
    }
    if (!String(invoice.billTo?.name || '').trim()) {
      setFeedback({ type: 'error', text: 'Bill To customer name is required.' });
      return;
    }

    const validItems = invoice.items.filter(
      (it) => String(it.productId || '').trim() || String(it.name || '').trim()
    );
    if (validItems.length === 0) {
      setFeedback({ type: 'error', text: 'Select at least one product from the fixed catalogue.' });
      return;
    }

    const rawRecv = invoice.receivedAmount === '' || invoice.receivedAmount === null || invoice.receivedAmount === undefined
      ? 0
      : Number(invoice.receivedAmount);
    if (!Number.isFinite(rawRecv) || rawRecv < 0) {
      setFeedback({ type: 'error', text: 'Received amount must be a valid non-negative number.' });
      return;
    }

    for (let i = 0; i < validItems.length; i++) {
      const it = validItems[i];
      const label = it.name || `item #${i + 1}`;
      if (targetStatus === 'final' && !String(it.productId || '').trim()) {
        setFeedback({
          type: 'error',
          text: `Item #${i + 1} (${label}) must be selected from the five-product catalogue before finalizing.`
        });
        return;
      }

      const qtyStr = String(it.quantity ?? '').trim();
      if (qtyStr === '') {
        if (targetStatus === 'final') {
          setFeedback({ type: 'error', text: `Quantity is required for item #${i + 1} (${label}).` });
          return;
        }
      } else {
        if (!DECIMAL_3_RE.test(qtyStr)) {
          setFeedback({
            type: 'error',
            text: `Quantity for item #${i + 1} (${label}) must be a non-negative number with at most 3 decimal places.`
          });
          return;
        }
        const qDec = new Decimal(qtyStr);
        if (targetStatus === 'final' && qDec.lte(0)) {
          setFeedback({
            type: 'error',
            text: `Quantity must be greater than zero for item #${i + 1} (${label}) before finalizing.`
          });
          return;
        }
      }

      const r = it.rate === '' || it.rate === null || it.rate === undefined ? 0 : Number(it.rate);
      const t = it.taxRate === '' || it.taxRate === null || it.taxRate === undefined ? 0 : Number(it.taxRate);
      if (!Number.isFinite(r) || r < 0) {
        setFeedback({ type: 'error', text: `Rate for item #${i + 1} (${label}) must be a valid non-negative number.` });
        return;
      }
      if (!Number.isFinite(t) || t < 0 || t > 100) {
        setFeedback({ type: 'error', text: `Tax rate for item #${i + 1} (${label}) must be between 0% and 100%.` });
        return;
      }
      if (targetStatus === 'final') {
        if (!String(it.hsn || '').trim()) {
          setFeedback({ type: 'error', text: `HSN code is required for item #${i + 1} (${label}) before finalizing.` });
          return;
        }
        if (String(it.unit || 'KGS').trim().toUpperCase() !== 'KGS') {
          setFeedback({ type: 'error', text: `Unit for item #${i + 1} (${label}) must be KGS.` });
          return;
        }
      }
    }

    if (targetStatus === 'final') {
      const finalCalc = calculateInvoice(
        { ...invoice, items: validItems, receivedAmount: rawRecv },
        effectiveSettings.state || 'Andhra Pradesh'
      );
      if (rawRecv > finalCalc.grandTotal) {
        setFeedback({
          type: 'error',
          text: `Received amount (${formatIndianCurrency(rawRecv)}) cannot exceed the grand total (${formatIndianCurrency(finalCalc.grandTotal)}).`
        });
        return;
      }

      const shortageMsg = projectedWarnings.length > 0
        ? `\n\nStock Shortage Warning (allowed):\n${projectedWarnings
            .map((w) => `- ${w.productName}: Requesting ${w.requestedQtyDisplay} KGS, Available ${w.availableQtyDisplay} KGS -> Projected Balance ${w.newBalanceDisplay} KGS`)
            .join('\n')}`
        : '';

      if (
        !window.confirm(
          `Finalize this invoice? Stock will be deducted atomically and invoice contents will be locked.${shortageMsg}`
        )
      ) {
        return;
      }
    }

    setSaving(true);
    try {
      const payload = {
        ...invoice,
        items: validItems,
        status: targetStatus
      };

      const finalizeSlot = `sr_idem:inv:fin:${isNew ? 'new' : invoice.id}`;
      if (targetStatus === 'final') {
        const fingerprint = buildFinalizeFingerprint({ isNew, invoiceId, invoice, validItems });
        const idempotencyKey = resolvePendingOpKey(finalizeSlot, 'inv-fin', fingerprint);
        finalizeKeyRef.current = { fingerprint, key: idempotencyKey };
        payload.idempotencyKey = idempotencyKey;
      }

      const res = isNew
        ? await adminApi.createInvoice(payload)
        : await adminApi.updateInvoice(invoice.id, payload);

      const wasNew = isNew;
      if (targetStatus === 'final') {
        clearPendingOpKey(finalizeSlot);
        finalizeKeyRef.current = { fingerprint: '', key: '' };
        setFinalizedWarnings(Array.isArray(res.stockWarnings) ? res.stockWarnings : []);
        setMode('preview');
      }

      setInvoice({
        ...res.invoice,
        items: (res.invoice.items || []).map((it) => ({
          ...it,
          productId: it.productId || ''
        }))
      });
      setPaymentInput(String(res.invoice.receivedAmount ?? 0));
      setFeedback({
        type: targetStatus === 'final' && res.stockWarnings?.length > 0 ? 'warning' : 'success',
        text:
          targetStatus === 'final'
            ? res.stockWarnings?.length > 0
              ? 'Invoice finalized and stock deducted. Review the stock shortage warning below.'
              : 'Invoice finalized, locked, and stock deducted.'
            : 'Draft saved (no stock deducted).'
      });

      await refreshStock();
      if (wasNew && targetStatus !== 'final') {
        onNavigate(`/admin/invoices/${res.invoice.id}`);
      } else {
        const refreshed = await adminApi.getInvoice(res.invoice.id);
        setHistory(refreshed.history || []);
        setShareLinks(refreshed.shareLinks || []);
        if (targetStatus === 'final') {
          await refreshReturnable(res.invoice.id);
        }
        if (wasNew && targetStatus === 'final') {
          window.history.replaceState({}, '', `/admin/invoices/${res.invoice.id}`);
        }
      }
    } catch (err) {
      // Keep pending key intact on uncertain/network/5xx outcomes (even across refreshes!)
      if (targetStatus === 'final' && err?.status && !isUncertainOutcomeError(err) && err.status !== 409) {
        clearPendingOpKey(`sr_idem:inv:fin:${isNew ? 'new' : invoice.id}`);
        finalizeKeyRef.current = { fingerprint: '', key: '' };
      }
      const uncertainHint =
        targetStatus === 'final' && isUncertainOutcomeError(err)
          ? ' Response outcome is uncertain. This finalization key is preserved — retry the exact same values, or check Invoice History before editing.'
          : '';
      setFeedback({ type: 'error', text: `${err.message}${uncertainHint}` });
      if (targetStatus === 'final') {
        await refreshStock();
      }
    } finally {
      setSaving(false);
    }
  };

  const handleRecordPayment = async () => {
    const amt = Number(paymentInput);
    if (!Number.isFinite(amt) || amt < 0) {
      setFeedback({ type: 'error', text: 'Received amount must be a valid non-negative number.' });
      return;
    }
    if (amt > calc.grandTotal) {
      setFeedback({
        type: 'error',
        text: `Received amount (${formatIndianCurrency(amt)}) cannot exceed the grand total (${formatIndianCurrency(calc.grandTotal)}).`
      });
      return;
    }
    try {
      const res = await adminApi.recordPayment(invoice.id, amt);
      setInvoice({
        ...res.invoice,
        items: (res.invoice.items || []).map((it) => ({ ...it, productId: it.productId || '' }))
      });
      const refreshed = await adminApi.getInvoice(invoice.id);
      setHistory(refreshed.history || []);
      setFeedback({ type: 'success', text: 'Payment record updated.' });
    } catch (err) {
      setFeedback({ type: 'error', text: err.message });
    }
  };

  const openReturnModal = () => {
    const defaults = {};
    for (const it of returnable?.items || []) {
      if (Number(it.remainingQtyDisplay) > 0) {
        defaults[it.productId] = '';
      }
    }
    setReturnQtys(defaults);
    setReturnReason('');
    setReturnPhysicalOk(false);
    setReturnResaleOk(false);
    setReturnError('');
    returnKeyRef.current = { fingerprint: '', key: '' };
    setShowReturnModal(true);
  };

  const handleSubmitReturn = async (e) => {
    e.preventDefault();
    setReturnError('');
    const reason = returnReason.trim();
    if (!reason) {
      setReturnError('A return reason is mandatory.');
      return;
    }
    if (!returnPhysicalOk || !returnResaleOk) {
      setReturnError('Confirm both physical receipt and resale-suitable condition before submitting.');
      return;
    }

    const items = [];
    for (const it of returnable?.items || []) {
      const remDec = new Decimal(it.remainingQtyDisplay || '0');
      if (remDec.lte(0)) continue;
      const raw = String(returnQtys[it.productId] ?? '').trim();
      if (!raw || raw === '0' || raw === '0.0' || raw === '0.00' || raw === '0.000') continue;
      if (!DECIMAL_3_RE.test(raw)) {
        setReturnError(`Return quantity for ${it.productName} must be a positive number with at most 3 decimal places.`);
        return;
      }
      const qDec = new Decimal(raw);
      if (qDec.lte(0)) continue;
      if (qDec.gt(remDec)) {
        setReturnError(
          `Return quantity (${qDec.toFixed(3)} KGS) for ${it.productName} exceeds remaining returnable quantity (${remDec.toFixed(3)} KGS).`
        );
        return;
      }
      items.push({ productId: it.productId, quantity: qDec.toFixed(3) });
    }

    if (items.length === 0) {
      setReturnError('Enter a positive return quantity for at least one product.');
      return;
    }

    const returnSlot = `sr_idem:inv:ret:${invoice.id}`;
    const fingerprint = JSON.stringify({
      invoiceId: invoice.id,
      items: [...items].sort((a, b) => a.productId.localeCompare(b.productId)),
      reason,
      physicallyReceived: true,
      resaleSuitable: true
    });
    const returnKey = resolvePendingOpKey(returnSlot, 'ret', fingerprint);
    returnKeyRef.current = { fingerprint, key: returnKey };

    setReturning(true);
    try {
      const res = await adminApi.recordGoodsReturn(invoice.id, {
        items,
        reason,
        physicallyReceived: true,
        resaleSuitable: true,
        idempotencyKey: returnKey
      });
      clearPendingOpKey(returnSlot);
      returnKeyRef.current = { fingerprint: '', key: '' };
      setShowReturnModal(false);
      if (res.returnable) setReturnable(res.returnable);
      await refreshStock();
      const refreshed = await adminApi.getInvoice(invoice.id);
      setHistory(refreshed.history || []);
      setFeedback({
        type: 'success',
        text: `${res.replayed ? 'Return already applied: ' : ''}Goods return recorded (${res.restoredItems.map((r) => `${r.productName} +${r.quantityDeltaDisplay} KGS`).join(', ')}). Stock balances updated.`
      });
    } catch (err) {
      if (err?.status && !isUncertainOutcomeError(err) && err.status !== 409) {
        clearPendingOpKey(returnSlot);
        returnKeyRef.current = { fingerprint: '', key: '' };
      }
      const uncertainHint = isUncertainOutcomeError(err)
        ? ' Response outcome is uncertain. This return key is preserved — retry the exact same values, or check Restoration History before changing values.'
        : '';
      setReturnError(`${err.message}${uncertainHint}`);
    } finally {
      setReturning(false);
    }
  };

  const openCancelModal = () => {
    const canRestore =
      invoice.status === 'final' &&
      Boolean(returnable?.hasStockDeductions) &&
      Number(returnable?.totalRemainingQtyDisplay || 0) > 0;
    const initEligible = {};
    for (const it of returnable?.items || []) {
      if (Number(it.remainingQtyDisplay) > 0) {
        initEligible[it.productId] = it.remainingQtyDisplay;
      }
    }
    setCancelEligibleQty(initEligible);
    setCancelMode(canRestore ? 'no-restore' : 'no-restore');
    setCancelConfirmCondition(false);
    setCancelReason('');
    setCancelError('');
    cancelKeyRef.current = { fingerprint: '', key: '' };
    setShowCancelModal(true);
  };

  const handleCancelInvoice = async (e) => {
    e?.preventDefault?.();
    setCancelError('');
    const reason = cancelReason.trim();
    if (!reason) {
      setCancelError('A cancellation reason is mandatory.');
      return;
    }

    const isDraft = invoice.status === 'draft';
    const restoreStock = !isDraft && cancelMode === 'restore';
    let eligibleItems = null;

    if (restoreStock) {
      if (!cancelConfirmCondition) {
        setCancelError(
          'Confirm that the eligible goods were never dispatched or have physically returned in resale-suitable condition.'
        );
        return;
      }
      const selected = [];
      for (const it of returnable?.items || []) {
        const remDec = new Decimal(it.remainingQtyDisplay || '0');
        if (remDec.lte(0)) continue;
        const raw = String(cancelEligibleQty[it.productId] ?? '').trim();
        if (!raw || raw === '0' || raw === '0.0' || raw === '0.00' || raw === '0.000') continue;
        if (!DECIMAL_3_RE.test(raw)) {
          setCancelError(`Eligible quantity for ${it.productName} must have at most 3 decimal places.`);
          return;
        }
        const qDec = new Decimal(raw);
        if (qDec.lte(0)) continue;
        if (qDec.gt(remDec)) {
          setCancelError(
            `Eligible restoration qty (${qDec.toFixed(3)} KGS) for ${it.productName} exceeds remaining returnable qty (${remDec.toFixed(3)} KGS).`
          );
          return;
        }
        selected.push({ productId: it.productId, quantity: qDec.toFixed(3) });
      }
      if (selected.length === 0) {
        setCancelError('Enter a positive eligible quantity for at least one product, or choose Option B (without restoring stock).');
        return;
      }
      eligibleItems = selected;
    }

    const payload = isDraft
      ? { reason }
      : {
          reason,
          restoreStock,
          stockConditionConfirmed: restoreStock ? true : false,
          ...(restoreStock ? { eligibleItems } : {})
        };

    const cancelSlot = `sr_idem:inv:cancel:${invoice.id}`;
    if (!isDraft) {
      const fingerprint = JSON.stringify({
        invoiceId: invoice.id,
        ...payload
      });
      const cancelKey = resolvePendingOpKey(cancelSlot, 'cancel', fingerprint);
      cancelKeyRef.current = { fingerprint, key: cancelKey };
      payload.idempotencyKey = cancelKey;
    }

    setCancelling(true);
    try {
      const res = await adminApi.cancelInvoice(invoice.id, payload);
      if (!isDraft) clearPendingOpKey(cancelSlot);
      cancelKeyRef.current = { fingerprint: '', key: '' };
      setInvoice({
        ...res.invoice,
        items: (res.invoice.items || []).map((it) => ({ ...it, productId: it.productId || '' }))
      });
      setShowCancelModal(false);
      setCancelReason('');
      await Promise.all([
        refreshStock(),
        refreshReturnable(invoice.id)
      ]);
      const refreshed = await adminApi.getInvoice(invoice.id);
      setHistory(refreshed.history || []);
      setShareLinks(refreshed.shareLinks || []);
      setFeedback({
        type: 'warning',
        text: res.restoreStock
          ? `${res.replayed ? 'Cancellation already applied: ' : ''}Invoice cancelled and stock restored (${res.restoredItems.map((r) => `${r.productName} +${r.quantityDeltaDisplay} KGS`).join(', ')}).`
          : `${res.replayed ? 'Cancellation already applied: ' : ''}Invoice cancelled without restoring stock and recorded in audit log.`
      });
    } catch (err) {
      if (!isDraft && err?.status && !isUncertainOutcomeError(err) && err.status !== 409) {
        clearPendingOpKey(cancelSlot);
        cancelKeyRef.current = { fingerprint: '', key: '' };
      }
      const uncertainHint = !isDraft && isUncertainOutcomeError(err)
        ? ' Response outcome is uncertain. This cancellation key is preserved — retry the exact same values, or refresh the invoice first.'
        : '';
      setCancelError(`${err.message}${uncertainHint}`);
    } finally {
      setCancelling(false);
    }
  };

  const handleDownload = async () => {
    try {
      const { filename } = await downloadInvoicePdf(invoice, effectiveSettings);
      setFeedback({ type: 'success', text: `Downloaded ${filename}` });
    } catch (err) {
      setFeedback({ type: 'error', text: err.message });
    }
  };

  const handleShareWhatsApp = async () => {
    try {
      const res = await shareInvoiceViaWhatsApp(invoice, effectiveSettings);
      if (res.mode !== 'cancelled') {
        setFeedback({ type: res.mode === 'manual-fallback' ? 'warning' : 'success', text: res.message });
      }
    } catch (err) {
      setFeedback({ type: 'error', text: err.message });
    }
  };

  const handleCreateShareLink = async () => {
    try {
      const res = await adminApi.createShareToken(invoice.id, shareDays);
      setShareLinks((prev) => [res.shareLink, ...prev]);
      const fullUrl = `${window.location.origin}/invoice/shared/${res.shareLink.token}`;
      if (navigator.clipboard) {
        await navigator.clipboard.writeText(fullUrl).catch(() => {});
      }
      setFeedback({
        type: 'success',
        text: `Private share link created and copied to clipboard (expires in ${shareDays} day(s)).`
      });
    } catch (err) {
      setFeedback({ type: 'error', text: err.message });
    }
  };

  const handleRevokeShareLink = async (token) => {
    try {
      await adminApi.revokeShareToken(token);
      setShareLinks((prev) => prev.map((l) => (l.token === token ? { ...l, revoked: true } : l)));
      setFeedback({ type: 'success', text: 'Share link revoked.' });
    } catch (err) {
      setFeedback({ type: 'error', text: err.message });
    }
  };

  return (
    <div>
      {feedback.text && (
        <div className={`admin-banner admin-banner-${feedback.type} admin-no-print`}>
          <span>{feedback.text}</span>
        </div>
      )}

      {/* Admin-only Post-Finalization Stock Shortage Warning (authoritative locked server balances) */}
      {finalizedWarnings.length > 0 && (
        <div className="admin-banner admin-banner-shortage admin-no-print">
          <AlertTriangle size={16} style={{ flexShrink: 0, marginTop: 2 }} />
          <div>
            <strong>Admin Stock Shortage Notice (Not included on customer PDF):</strong>
            <ul className="admin-warning-list">
              {finalizedWarnings.map((w) => (
                <li key={w.productId}>
                  <strong>{w.productName}</strong>: Available {w.availableQtyDisplay} {w.unit}, Deducted {w.requestedQtyDisplay} {w.unit} → New Balance{' '}
                  <strong>{w.newBalanceDisplay} {w.unit}</strong> (Existing shortage: {w.existingShortageDisplay} {w.unit}, Additional shortage: {w.additionalShortageDisplay} {w.unit}, Total shortage: {w.totalShortageDisplay} {w.unit})
                </li>
              ))}
            </ul>
          </div>
        </div>
      )}

      {/* Admin-only Projected Stock Shortage Warning (pre-finalization, advisory) */}
      {!isLocked && projectedWarnings.length > 0 && (
        <div className="admin-banner admin-banner-shortage admin-no-print">
          <AlertTriangle size={16} style={{ flexShrink: 0, marginTop: 2 }} />
          <div>
            <strong>Insufficient Stock Warning — Finalizing is still allowed (Admin only):</strong>
            <ul className="admin-warning-list">
              {projectedWarnings.map((w) => (
                <li key={w.productId}>
                  <strong>{w.productName}</strong>
                  {w.rowCount > 1 ? ` (aggregated across ${w.rowCount} rows)` : ''}: Available{' '}
                  {w.availableQtyDisplay} {w.unit}, Requested {w.requestedQtyDisplay} {w.unit} → Projected Balance{' '}
                  <strong>{w.newBalanceDisplay} {w.unit}</strong> (Existing shortage: {w.existingShortageDisplay} {w.unit}, Additional shortage: {w.additionalShortageDisplay} {w.unit}, Total shortage: {w.totalShortageDisplay} {w.unit})
                </li>
              ))}
            </ul>
          </div>
        </div>
      )}

      {/* Toolbar */}
      <div className="admin-editor-toolbar admin-no-print">
        <div className="admin-actions-row">
          <button
            type="button"
            className="admin-btn admin-btn-outline admin-btn-sm"
            onClick={() => onNavigate('/admin/invoices')}
          >
            <ArrowLeft size={14} /> Back
          </button>
          <span className={`admin-badge admin-badge-${invoice.status}`}>
            {invoice.status.toUpperCase()}
          </span>
          {!isNew && (
            <span className={`admin-badge admin-badge-${String(calc.paymentStatus).toLowerCase()}`}>
              {calc.paymentStatus}
            </span>
          )}
        </div>

        <div className="admin-actions-row">
          <button
            type="button"
            className={`admin-btn admin-btn-sm ${mode === 'edit' ? 'admin-btn-primary' : 'admin-btn-outline'}`}
            onClick={() => setMode('edit')}
          >
            <Edit3 size={14} /> Edit
          </button>
          <button
            type="button"
            className={`admin-btn admin-btn-sm ${mode === 'preview' ? 'admin-btn-primary' : 'admin-btn-outline'}`}
            onClick={() => setMode('preview')}
          >
            <Eye size={14} /> A4 Preview
          </button>

          {!isLocked && (
            <>
              <button
                type="button"
                className="admin-btn admin-btn-outline admin-btn-sm"
                disabled={saving}
                onClick={() => saveInvoice('draft')}
              >
                <Save size={14} /> Save Draft
              </button>
              <button
                type="button"
                className="admin-btn admin-btn-green admin-btn-sm"
                disabled={saving}
                onClick={() => saveInvoice('final')}
              >
                <CheckCircle2 size={14} /> Finalize
              </button>
            </>
          )}

          <button type="button" className="admin-btn admin-btn-outline admin-btn-sm" onClick={handleDownload}>
            <Download size={14} /> PDF
          </button>
          <button type="button" className="admin-btn admin-btn-outline admin-btn-sm" onClick={() => window.print()}>
            <Printer size={14} /> Print
          </button>
          <button
            type="button"
            className="admin-btn admin-btn-primary admin-btn-sm"
            disabled={invoice.status === 'cancelled'}
            onClick={handleShareWhatsApp}
          >
            <Share2 size={14} /> WhatsApp
          </button>
        </div>
      </div>

      {/* Statutory Review Flags */}
      {calc.requiresStatutoryReview && (
        <div className="admin-banner admin-banner-warning admin-no-print">
          <AlertTriangle size={16} style={{ flexShrink: 0, marginTop: 2 }} />
          <span>
            <strong>Inter-State Supply Flag:</strong> Place of Supply ({invoice.billTo.placeOfSupply}) differs from seller state ({effectiveSettings.state}) with non-zero tax. The invoice displays IGST instead of CGST/SGST — please review statutory format requirements before issuing.
          </span>
        </div>
      )}
      {calc.hasTaxedAquaSupplementNotice && (
        <div className="admin-banner admin-banner-warning admin-no-print">
          <AlertTriangle size={16} style={{ flexShrink: 0, marginTop: 2 }} />
          <span>
            <strong>Tax Notice Check:</strong> One or more items have non-zero GST, while the static Terms &amp; Conditions still say "All GST Expemted". Please verify tax applicability and update Terms in Settings if needed.
          </span>
        </div>
      )}

      {mode === 'preview' ? (
        <div ref={previewContainerRef} className="preview-stage">
          <div
            className="preview-scale-wrap"
            style={{
              transform: `scale(${previewScale})`,
              height: previewScale < 1 ? `${Math.round(841.92 * (96 / 72) * previewScale)}px` : 'auto'
            }}
          >
            <InvoiceSheet invoice={invoice} settings={effectiveSettings} />
          </div>
        </div>
      ) : (
        <div className="admin-no-print">
          {/* Invoice Details */}
          <div className="admin-card">
            <h2 className="admin-card-title" style={{ marginBottom: '0.85rem' }}>Invoice Details</h2>
            <div className="admin-form-grid-4">
              <div className="admin-field">
                <label className="admin-label">Invoice Number *</label>
                <input
                  className="admin-input"
                  disabled={isLocked}
                  value={invoice.invoiceNumber}
                  onChange={(e) => updateField('invoiceNumber', e.target.value)}
                />
              </div>
              <div className="admin-field">
                <label className="admin-label">Invoice Date *</label>
                <input
                  type="date"
                  className="admin-input"
                  disabled={isLocked}
                  value={invoice.invoiceDate}
                  onChange={(e) => updateField('invoiceDate', e.target.value)}
                />
              </div>
              <div className="admin-field">
                <label className="admin-label">Due Date</label>
                <input
                  type="date"
                  className="admin-input"
                  disabled={isLocked}
                  value={invoice.dueDate}
                  onChange={(e) => updateField('dueDate', e.target.value)}
                />
              </div>
              <div className="admin-field">
                <label className="admin-label">Vehicle Number</label>
                <input
                  className="admin-input"
                  disabled={isLocked}
                  placeholder="e.g. AP00 XX 0000"
                  value={invoice.vehicleNumber}
                  onChange={(e) => updateField('vehicleNumber', e.target.value.toUpperCase())}
                />
              </div>
            </div>
          </div>

          {/* Bill To / Ship To */}
          <div className="admin-form-grid">
            <div className="admin-card">
              <div className="admin-card-header">
                <h2 className="admin-card-title">Bill To</h2>
                {!isLocked && customers.length > 0 && (
                  <select
                    className="admin-select"
                    style={{ width: 'auto', minWidth: 180 }}
                    defaultValue=""
                    onChange={(e) => {
                      handleSelectCustomer(e.target.value);
                      e.target.value = '';
                    }}
                  >
                    <option value="">Select saved customer...</option>
                    {customers.map((c) => (
                      <option key={c.id} value={c.id}>{c.name}</option>
                    ))}
                  </select>
                )}
              </div>
              <div className="admin-form-grid">
                <div className="admin-field admin-field-full">
                  <label className="admin-label">Customer / Dealer Name *</label>
                  <input
                    className="admin-input"
                    disabled={isLocked}
                    value={invoice.billTo.name}
                    onChange={(e) => updateBillTo('name', e.target.value)}
                  />
                </div>
                <div className="admin-field admin-field-full">
                  <label className="admin-label">Complete Billing Address</label>
                  <textarea
                    className="admin-textarea"
                    disabled={isLocked}
                    value={invoice.billTo.address}
                    onChange={(e) => updateBillTo('address', e.target.value)}
                  />
                </div>
                <div className="admin-field">
                  <label className="admin-label">Place of Supply</label>
                  <select
                    className="admin-select"
                    disabled={isLocked}
                    value={invoice.billTo.placeOfSupply}
                    onChange={(e) => updateBillTo('placeOfSupply', e.target.value)}
                  >
                    {INDIAN_STATES.map((st) => (
                      <option key={st} value={st}>{st}</option>
                    ))}
                  </select>
                </div>
                <div className="admin-field">
                  <label className="admin-label">Mobile Number</label>
                  <input
                    className="admin-input"
                    disabled={isLocked}
                    value={invoice.billTo.mobile}
                    onChange={(e) => updateBillTo('mobile', e.target.value)}
                  />
                </div>
                <div className="admin-field admin-field-full">
                  <label className="admin-label">GSTIN (optional)</label>
                  <input
                    className="admin-input"
                    disabled={isLocked}
                    value={invoice.billTo.gstin}
                    onChange={(e) => updateBillTo('gstin', e.target.value.toUpperCase())}
                  />
                </div>
              </div>
            </div>

            <div className="admin-card">
              <div className="admin-card-header">
                <h2 className="admin-card-title">Ship To</h2>
                <label className="admin-checkbox-row">
                  <input
                    type="checkbox"
                    disabled={isLocked}
                    checked={Boolean(invoice.shipToSameAsBill)}
                    onChange={(e) => updateField('shipToSameAsBill', e.target.checked)}
                  />
                  <span>Same as billing address</span>
                </label>
              </div>
              {invoice.shipToSameAsBill ? (
                <div style={{ fontSize: '0.86rem', color: '#4a554a', lineHeight: 1.55 }}>
                  <div><strong>{invoice.billTo.name || '(Recipient name)'}</strong></div>
                  <div style={{ whiteSpace: 'pre-wrap' }}>{invoice.billTo.address || '(Same as billing address)'}</div>
                </div>
              ) : (
                <div className="admin-form-grid">
                  <div className="admin-field admin-field-full">
                    <label className="admin-label">Recipient Name</label>
                    <input
                      className="admin-input"
                      disabled={isLocked}
                      value={invoice.shipTo?.name || ''}
                      onChange={(e) => updateShipTo('name', e.target.value)}
                    />
                  </div>
                  <div className="admin-field admin-field-full">
                    <label className="admin-label">Complete Shipping Address</label>
                    <textarea
                      className="admin-textarea"
                      disabled={isLocked}
                      value={invoice.shipTo?.address || ''}
                      onChange={(e) => updateShipTo('address', e.target.value)}
                    />
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* Product Details */}
          <div className="admin-card">
            <div className="admin-card-header">
              <h2 className="admin-card-title">Product Details</h2>
              {!isLocked && (
                <div className="admin-actions-row">
                  <select
                    className="admin-select"
                    style={{ width: 'auto', minWidth: 220 }}
                    defaultValue=""
                    onChange={(e) => {
                      addCatalogProduct(e.target.value);
                      e.target.value = '';
                    }}
                  >
                    <option value="">+ Add from product catalogue</option>
                    {catalogProducts.map((p) => {
                      const s = stockByProductId.get(String(p.id).toLowerCase());
                      const balText = s ? `${s.stockQtyDisplay} KGS` : '';
                      return (
                        <option key={p.id} value={p.id}>
                          {p.name}{balText ? ` (${balText})` : ''}
                        </option>
                      );
                    })}
                  </select>
                  <button type="button" className="admin-btn admin-btn-outline admin-btn-sm" onClick={addEmptyRow}>
                    <Plus size={14} /> Add Row
                  </button>
                </div>
              )}
            </div>

            <div className="admin-table-wrap">
              <table className="admin-table admin-items-editor-table">
                <thead>
                  <tr>
                    <th style={{ width: 44 }}>S.NO.</th>
                    <th style={{ minWidth: 240 }}>ITEMS</th>
                    <th style={{ width: 105 }}>HSN</th>
                    <th style={{ width: 155 }}>QTY. (KGS)</th>
                    <th style={{ width: 100 }}>RATE</th>
                    <th style={{ width: 130 }}>TAX</th>
                    <th style={{ width: 105, textAlign: 'right' }}>AMOUNT</th>
                    {!isLocked && <th style={{ width: 92 }}>ORDER</th>}
                  </tr>
                </thead>
                <tbody>
                  {invoice.items.map((item, idx) => {
                    const rowCalc = calc.items[idx] || { amount: 0, taxAmount: 0 };
                    const pidLower = String(item.productId || '').toLowerCase();
                    const stockInfo = pidLower ? stockByProductId.get(pidLower) : null;
                    const rowWarning = pidLower
                      ? projectedWarnings.find((w) => String(w.productId).toLowerCase() === pidLower)
                      : null;
                    const isUnlinked = !pidLower && Boolean(String(item.name || '').trim());

                    let stockHintClass = 'admin-stock-hint';
                    if (stockInfo) {
                      if (stockInfo.status === 'Stock Shortage' || rowWarning) {
                        stockHintClass += ' is-shortage';
                      } else if (stockInfo.status === 'Low Stock') {
                        stockHintClass += ' is-low';
                      }
                    }

                    return (
                      <tr key={idx}>
                        <td>{idx + 1}</td>
                        <td>
                          {!isLocked ? (
                            <select
                              className="admin-select"
                              value={item.productId || ''}
                              onChange={(e) => selectProductForRow(idx, e.target.value)}
                              style={{ marginBottom: 4 }}
                            >
                              <option value="">Select catalogue product...</option>
                              {catalogProducts.map((p) => {
                                const s = stockByProductId.get(String(p.id).toLowerCase());
                                return (
                                  <option key={p.id} value={p.id}>
                                    {p.name}{s ? ` — ${s.stockQtyDisplay} KGS` : ''}
                                  </option>
                                );
                              })}
                            </select>
                          ) : (
                            <div style={{ fontWeight: 700, marginBottom: 2 }}>{item.name}</div>
                          )}
                          <input
                            className="admin-input"
                            disabled={isLocked}
                            placeholder="Secondary description (optional)"
                            value={item.description}
                            onChange={(e) => updateItem(idx, 'description', e.target.value)}
                            style={{ fontSize: '0.78rem', padding: '0.35rem 0.55rem' }}
                          />
                          {!isLocked && stockInfo && (
                            <div className={stockHintClass}>
                              Available: {stockInfo.stockQtyDisplay} {stockInfo.unit} ({stockInfo.status})
                              {rowWarning ? ` — Shortage: ${rowWarning.totalShortageDisplay} ${stockInfo.unit}` : ''}
                            </div>
                          )}
                          {!isLocked && isUnlinked && (
                            <div className="admin-stock-hint is-unlinked">
                              Unlinked legacy item ({item.name}) — select a catalogue product before finalizing.
                            </div>
                          )}
                        </td>
                        <td>
                          <input
                            className="admin-input"
                            disabled
                            value={item.hsn || (item.productId ? '23099090' : '')}
                            placeholder="Auto"
                          />
                        </td>
                        <td>
                          <div style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
                            <input
                              type="number"
                              step="0.001"
                              min="0"
                              className="admin-input"
                              disabled={isLocked}
                              placeholder="0.000"
                              value={item.quantity}
                              onChange={(e) => updateItem(idx, 'quantity', e.target.value)}
                              style={{ width: '68%' }}
                            />
                            <span style={{ fontSize: '0.78rem', fontWeight: 700, color: '#17391c' }}>
                              KGS
                            </span>
                          </div>
                        </td>
                        <td>
                          <input
                            type="number"
                            step="any"
                            min="0"
                            className="admin-input"
                            disabled={isLocked}
                            placeholder="0"
                            value={item.rate}
                            onChange={(e) => updateItem(idx, 'rate', e.target.value)}
                          />
                        </td>
                        <td>
                          <select
                            className="admin-select"
                            disabled={isLocked}
                            value={item.taxRate}
                            onChange={(e) => updateItem(idx, 'taxRate', Number(e.target.value))}
                          >
                            {TAX_RATE_OPTIONS.map((opt) => (
                              <option key={opt.value} value={opt.value}>{opt.label}</option>
                            ))}
                          </select>
                          <div style={{ fontSize: '0.73rem', color: '#667166', marginTop: 3, textAlign: 'right' }}>
                            ₹ {formatIndianNumber(rowCalc.taxAmount)}
                          </div>
                        </td>
                        <td style={{ textAlign: 'right', fontWeight: 700, paddingTop: 14 }}>
                          {formatIndianNumber(rowCalc.amount)}
                        </td>
                        {!isLocked && (
                          <td>
                            <div style={{ display: 'flex', gap: 3 }}>
                              <button
                                type="button"
                                className="admin-btn-icon"
                                disabled={idx === 0}
                                onClick={() => moveRow(idx, -1)}
                                title="Move Up"
                              >
                                <ArrowUp size={13} />
                              </button>
                              <button
                                type="button"
                                className="admin-btn-icon"
                                disabled={idx === invoice.items.length - 1}
                                onClick={() => moveRow(idx, 1)}
                                title="Move Down"
                              >
                                <ArrowDown size={13} />
                              </button>
                              <button
                                type="button"
                                className="admin-btn-icon"
                                onClick={() => removeRow(idx)}
                                title="Remove"
                                style={{ color: '#8f1d1d' }}
                              >
                                <Trash2 size={13} />
                              </button>
                            </div>
                          </td>
                        )}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>

          {/* Calculations Summary */}
          <div className="admin-card">
            <div className="admin-summary-box">
              <div>
                <div className="admin-label" style={{ marginBottom: 4 }}>Total Amount (in words)</div>
                <p style={{ fontSize: '0.88rem', color: '#17391c', fontWeight: 600, marginBottom: '0.9rem' }}>
                  {calc.amountInWords}
                </p>

                <div className="admin-field" style={{ maxWidth: 240 }}>
                  <label className="admin-label">Received Amount (₹)</label>
                  <input
                    type="number"
                    step="any"
                    min="0"
                    className="admin-input"
                    disabled={isLocked}
                    value={invoice.receivedAmount}
                    onChange={(e) => updateField('receivedAmount', e.target.value)}
                  />
                </div>
                <p style={{ fontSize: '0.75rem', color: '#667166', marginTop: 4 }}>
                  Outstanding Balance is tracked internally and is NOT added to the exported invoice PDF.
                </p>
              </div>

              <div>
                <div className="admin-summary-row">
                  <span>Total Quantity</span>
                  <strong>{calc.totalQuantityDisplay}</strong>
                </div>
                <div className="admin-summary-row">
                  <span>Taxable Value</span>
                  <span>{formatIndianCurrency(calc.totalTaxable)}</span>
                </div>
                {calc.isInterState ? (
                  <div className="admin-summary-row">
                    <span>IGST</span>
                    <span>{formatIndianCurrency(calc.totalTax)}</span>
                  </div>
                ) : (
                  <>
                    <div className="admin-summary-row">
                      <span>CGST</span>
                      <span>{formatIndianCurrency(calc.hsnSummary.reduce((s, r) => s + r.cgstAmount, 0))}</span>
                    </div>
                    <div className="admin-summary-row">
                      <span>SGST</span>
                      <span>{formatIndianCurrency(calc.hsnSummary.reduce((s, r) => s + r.sgstAmount, 0))}</span>
                    </div>
                  </>
                )}
                <div className="admin-summary-row">
                  <span>Total Tax</span>
                  <span>{formatIndianCurrency(calc.totalTax)}</span>
                </div>
                <div className="admin-summary-row is-grand">
                  <span>Grand Total</span>
                  <span>{formatIndianCurrency(calc.grandTotal)}</span>
                </div>
                <div className="admin-summary-row">
                  <span>Received Amount</span>
                  <span>{formatIndianCurrency(calc.receivedAmount)}</span>
                </div>
                <div className="admin-summary-row">
                  <span>Outstanding Balance (Internal)</span>
                  <strong>{formatIndianCurrency(calc.balanceDue)}</strong>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Existing invoice management: Payment, Private Share Links, Cancel, Audit Trail */}
      {!isNew && (
        <div className="admin-no-print" style={{ marginTop: '1rem' }}>
          <div className="admin-form-grid">
            {invoice.status !== 'cancelled' && (
              <div className="admin-card">
                <h2 className="admin-card-title" style={{ marginBottom: '0.7rem' }}>Record Payment (Internal)</h2>
                <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center' }}>
                  <input
                    type="number"
                    step="any"
                    min="0"
                    className="admin-input"
                    value={paymentInput}
                    onChange={(e) => setPaymentInput(e.target.value)}
                  />
                  <button type="button" className="admin-btn admin-btn-primary admin-btn-sm" onClick={handleRecordPayment}>
                    Update
                  </button>
                </div>
              </div>
            )}

            {invoice.status !== 'cancelled' && (
              <div className="admin-card">
                <h2 className="admin-card-title" style={{ marginBottom: '0.7rem' }}>Private Share Link</h2>
                <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center', marginBottom: '0.65rem' }}>
                  <select
                    className="admin-select"
                    value={shareDays}
                    onChange={(e) => setShareDays(Number(e.target.value))}
                    style={{ width: 'auto' }}
                  >
                    <option value={1}>1 day</option>
                    <option value={7}>7 days</option>
                    <option value={30}>30 days</option>
                    <option value={90}>90 days</option>
                  </select>
                  <button type="button" className="admin-btn admin-btn-outline admin-btn-sm" onClick={handleCreateShareLink}>
                    <Link2 size={14} /> Create Link
                  </button>
                </div>
                {shareLinks.length > 0 && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '0.35rem' }}>
                    {shareLinks.slice(0, 4).map((l) => {
                      const url = `${window.location.origin}/invoice/shared/${l.token}`;
                      return (
                        <div key={l.token} className="admin-audit-item">
                          <span style={{ wordBreak: 'break-all', fontSize: '0.74rem' }}>
                            {l.revoked ? <s>Revoked</s> : `Expires ${new Date(l.expiresAt).toLocaleDateString('en-IN')}`}
                          </span>
                          {!l.revoked && (
                            <div style={{ display: 'flex', gap: 4 }}>
                              <button
                                type="button"
                                className="admin-btn-icon"
                                title="Copy Link"
                                onClick={() => navigator.clipboard?.writeText(url)}
                              >
                                <Copy size={12} />
                              </button>
                              <button
                                type="button"
                                className="admin-btn-icon"
                                title="Revoke"
                                style={{ color: '#8f1d1d' }}
                                onClick={() => handleRevokeShareLink(l.token)}
                              >
                                <Ban size={12} />
                              </button>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Goods Returns & Stock Restoration (Admin-only, final or cancelled invoices) */}
          {(invoice.status === 'final' || invoice.status === 'cancelled') && (
            <div className="admin-card">
              <div className="admin-card-header">
                <h2 className="admin-card-title">Goods Returns &amp; Stock Restoration (Admin Only)</h2>
                {returnable?.hasStockDeductions && Number(returnable.totalRemainingQtyDisplay) > 0 && (
                  <button
                    type="button"
                    className="admin-btn admin-btn-green admin-btn-sm"
                    onClick={openReturnModal}
                  >
                    <RotateCcw size={14} /> Record Goods Return
                  </button>
                )}
              </div>

              {!returnable ? (
                <p style={{ fontSize: '0.84rem', color: '#667166' }}>Loading returnable stock summary...</p>
              ) : !returnable.hasStockDeductions ? (
                <p style={{ fontSize: '0.84rem', color: '#667166' }}>
                  Historical invoice — no recorded stock deductions exist for this invoice, so stock cannot be restored.
                </p>
              ) : (
                <>
                  <div className="admin-table-wrap">
                    <table className="admin-table">
                      <thead>
                        <tr>
                          <th>Product</th>
                          <th style={{ textAlign: 'right' }}>Originally Deducted</th>
                          <th style={{ textAlign: 'right' }}>Returned</th>
                          <th style={{ textAlign: 'right' }}>Cancel Restored</th>
                          <th style={{ textAlign: 'right' }}>Remaining Returnable</th>
                        </tr>
                      </thead>
                      <tbody>
                        {returnable.items.map((it) => (
                          <tr key={it.productId}>
                            <td style={{ fontWeight: 600 }}>{it.productName}</td>
                            <td style={{ textAlign: 'right' }}>{it.deductedQtyDisplay} KGS</td>
                            <td style={{ textAlign: 'right' }}>{it.returnedQtyDisplay} KGS</td>
                            <td style={{ textAlign: 'right' }}>{it.cancelRestoredQtyDisplay} KGS</td>
                            <td style={{ textAlign: 'right', fontWeight: 700, color: Number(it.remainingQtyDisplay) > 0 ? '#17391c' : '#667166' }}>
                              {it.remainingQtyDisplay} KGS
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  <p style={{ fontSize: '0.75rem', color: '#667166', marginTop: '0.5rem' }}>
                    Returns restore physically received, resale-suitable stock only. Original invoice totals, GST, payments, and PDF snapshots remain unchanged (no automatic refunds or credit notes).
                  </p>

                  {returnable.returnHistory?.length > 0 && (
                    <div style={{ marginTop: '0.9rem' }}>
                      <div className="admin-label" style={{ marginBottom: '0.4rem' }}>Restoration History</div>
                      <ul className="admin-audit-list">
                        {returnable.returnHistory.map((op) => (
                          <li key={op.returnOperationId} className="admin-audit-item" style={{ flexDirection: 'column', gap: '0.2rem' }}>
                            <div style={{ display: 'flex', justifyContent: 'space-between', gap: '0.5rem', flexWrap: 'wrap', width: '100%' }}>
                              <span>
                                <strong>{op.movementType === 'INVOICE_CANCEL_RESTORE' ? 'Cancellation Restore' : 'Goods Return'}</strong>
                                {' — '}{op.reason}
                              </span>
                              <span style={{ color: '#667166' }}>
                                {op.actor} • {formatIst(op.createdAt)}
                              </span>
                            </div>
                            <div style={{ fontSize: '0.76rem', color: '#17391c' }}>
                              {op.items.map((r) => `${r.productName}: +${r.quantityDeltaDisplay} KGS (${r.previousBalanceDisplay} → ${r.newBalanceDisplay})`).join(' | ')}
                            </div>
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                </>
              )}
            </div>
          )}

          {invoice.status !== 'cancelled' && (
            <div className="admin-card">
              <button
                type="button"
                className="admin-btn admin-btn-danger admin-btn-sm"
                onClick={openCancelModal}
              >
                <Ban size={14} /> Cancel Invoice
              </button>
            </div>
          )}

          {/* Goods Return Modal */}
          {showReturnModal && (
            <div className="admin-modal-backdrop admin-no-print" onClick={() => !returning && setShowReturnModal(false)}>
              <div className="admin-modal" style={{ maxWidth: 640 }} onClick={(e) => e.stopPropagation()}>
                <div className="admin-modal-header">
                  <h3 className="admin-modal-title">Record Physical Goods Return</h3>
                  <button type="button" className="admin-btn-icon" onClick={() => !returning && setShowReturnModal(false)}>
                    <X size={16} />
                  </button>
                </div>

                {returnError && (
                  <div className="admin-banner admin-banner-error" style={{ marginBottom: '0.75rem' }}>
                    <span>{returnError}</span>
                  </div>
                )}

                <form onSubmit={handleSubmitReturn}>
                  <div className="admin-table-wrap" style={{ marginBottom: '0.85rem' }}>
                    <table className="admin-table">
                      <thead>
                        <tr>
                          <th>Product</th>
                          <th style={{ textAlign: 'right' }}>Deducted</th>
                          <th style={{ textAlign: 'right' }}>Restored</th>
                          <th style={{ textAlign: 'right' }}>Remaining</th>
                          <th style={{ width: 130 }}>Return Qty (KGS)</th>
                        </tr>
                      </thead>
                      <tbody>
                        {(returnable?.items || [])
                          .filter((it) => Number(it.remainingQtyDisplay) > 0)
                          .map((it) => (
                            <tr key={it.productId}>
                              <td style={{ fontWeight: 600 }}>{it.productName}</td>
                              <td style={{ textAlign: 'right' }}>{it.deductedQtyDisplay}</td>
                              <td style={{ textAlign: 'right' }}>{it.restoredQtyDisplay}</td>
                              <td style={{ textAlign: 'right', fontWeight: 700 }}>{it.remainingQtyDisplay}</td>
                              <td>
                                <input
                                  type="number"
                                  step="0.001"
                                  min="0"
                                  max={it.remainingQtyDisplay}
                                  className="admin-input"
                                  placeholder="0.000"
                                  disabled={returning}
                                  value={returnQtys[it.productId] ?? ''}
                                  onChange={(e) =>
                                    setReturnQtys((prev) => ({ ...prev, [it.productId]: e.target.value }))
                                  }
                                />
                              </td>
                            </tr>
                          ))}
                      </tbody>
                    </table>
                  </div>

                  <div className="admin-field" style={{ marginBottom: '0.75rem' }}>
                    <label className="admin-label">Return Reason *</label>
                    <textarea
                      className="admin-textarea"
                      rows={2}
                      disabled={returning}
                      placeholder="e.g. Dealer returned unopened buckets"
                      value={returnReason}
                      onChange={(e) => setReturnReason(e.target.value)}
                    />
                  </div>

                  <div style={{ display: 'flex', flexDirection: 'column', gap: '0.45rem', marginBottom: '0.5rem' }}>
                    <label className="admin-checkbox-row">
                      <input
                        type="checkbox"
                        disabled={returning}
                        checked={returnPhysicalOk}
                        onChange={(e) => setReturnPhysicalOk(e.target.checked)}
                      />
                      <span>I confirm the returned goods have been physically received.</span>
                    </label>
                    <label className="admin-checkbox-row">
                      <input
                        type="checkbox"
                        disabled={returning}
                        checked={returnResaleOk}
                        onChange={(e) => setReturnResaleOk(e.target.checked)}
                      />
                      <span>I confirm the returned goods are in resale-suitable condition.</span>
                    </label>
                  </div>

                  <div className="admin-modal-footer">
                    <button
                      type="button"
                      className="admin-btn admin-btn-outline admin-btn-sm"
                      disabled={returning}
                      onClick={() => setShowReturnModal(false)}
                    >
                      Cancel
                    </button>
                    <button
                      type="submit"
                      className="admin-btn admin-btn-green admin-btn-sm"
                      disabled={returning}
                    >
                      {returning ? 'Submitting...' : 'Submit Return'}
                    </button>
                  </div>
                </form>
              </div>
            </div>
          )}

          {/* Cancel Invoice Modal */}
          {showCancelModal && (
            <div className="admin-modal-backdrop admin-no-print" onClick={() => !cancelling && setShowCancelModal(false)}>
              <div className="admin-modal" style={{ maxWidth: 620 }} onClick={(e) => e.stopPropagation()}>
                <div className="admin-modal-header">
                  <h3 className="admin-modal-title">Cancel Invoice #{invoice.invoiceNumber}</h3>
                  <button type="button" className="admin-btn-icon" onClick={() => !cancelling && setShowCancelModal(false)}>
                    <X size={16} />
                  </button>
                </div>

                {cancelError && (
                  <div className="admin-banner admin-banner-error" style={{ marginBottom: '0.75rem' }}>
                    <span>{cancelError}</span>
                  </div>
                )}

                <form onSubmit={handleCancelInvoice}>
                  {invoice.status === 'draft' ? (
                    <div className="admin-modal-meta">
                      <span>Draft invoice — no stock was deducted, so no stock movements will be created.</span>
                    </div>
                  ) : (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '0.6rem', marginBottom: '0.85rem' }}>
                      <label className="admin-checkbox-row" style={{ alignItems: 'flex-start', padding: '0.6rem 0.75rem', border: '1px solid #d7e8cf', borderRadius: 8, background: cancelMode === 'restore' ? '#f3f9ef' : '#ffffff' }}>
                        <input
                          type="radio"
                          name="cancelMode"
                          checked={cancelMode === 'restore'}
                          disabled={
                            cancelling ||
                            !returnable?.hasStockDeductions ||
                            Number(returnable?.totalRemainingQtyDisplay || 0) <= 0
                          }
                          onChange={() => setCancelMode('restore')}
                          style={{ marginTop: 3 }}
                        />
                        <span>
                          <strong>A. Cancel and restore eligible stock</strong>
                          <div style={{ fontSize: '0.78rem', color: '#556155', marginTop: 2 }}>
                            {!returnable?.hasStockDeductions
                              ? 'Unavailable — historical invoice has no recorded stock deductions.'
                              : Number(returnable?.totalRemainingQtyDisplay || 0) <= 0
                                ? 'Unavailable — all deducted stock has already been restored.'
                                : 'Restores eligible remaining quantities atomically as INVOICE_CANCEL_RESTORE movements.'}
                          </div>
                        </span>
                      </label>

                      {cancelMode === 'restore' && returnable?.hasStockDeductions && (
                        <div style={{ paddingLeft: '0.5rem' }}>
                          <div className="admin-table-wrap" style={{ marginBottom: '0.55rem' }}>
                            <table className="admin-table">
                              <thead>
                                <tr>
                                  <th>Product</th>
                                  <th style={{ textAlign: 'right' }}>Remaining</th>
                                  <th style={{ width: 130 }}>Restore Qty (KGS)</th>
                                </tr>
                              </thead>
                              <tbody>
                                {returnable.items
                                  .filter((it) => Number(it.remainingQtyDisplay) > 0)
                                  .map((it) => (
                                    <tr key={it.productId}>
                                      <td style={{ fontWeight: 600 }}>{it.productName}</td>
                                      <td style={{ textAlign: 'right' }}>{it.remainingQtyDisplay} KGS</td>
                                      <td>
                                        <input
                                          type="number"
                                          step="0.001"
                                          min="0"
                                          max={it.remainingQtyDisplay}
                                          className="admin-input"
                                          disabled={cancelling}
                                          value={cancelEligibleQty[it.productId] ?? ''}
                                          onChange={(e) =>
                                            setCancelEligibleQty((prev) => ({
                                              ...prev,
                                              [it.productId]: e.target.value
                                            }))
                                          }
                                        />
                                      </td>
                                    </tr>
                                  ))}
                              </tbody>
                            </table>
                          </div>
                          <label className="admin-checkbox-row">
                            <input
                              type="checkbox"
                              disabled={cancelling}
                              checked={cancelConfirmCondition}
                              onChange={(e) => setCancelConfirmCondition(e.target.checked)}
                            />
                            <span style={{ fontSize: '0.82rem' }}>
                              I confirm the eligible goods were never dispatched or have physically returned in resale-suitable condition.
                            </span>
                          </label>
                        </div>
                      )}

                      <label className="admin-checkbox-row" style={{ alignItems: 'flex-start', padding: '0.6rem 0.75rem', border: '1px solid #d7e8cf', borderRadius: 8, background: cancelMode === 'no-restore' ? '#f3f9ef' : '#ffffff' }}>
                        <input
                          type="radio"
                          name="cancelMode"
                          checked={cancelMode === 'no-restore'}
                          disabled={cancelling}
                          onChange={() => setCancelMode('no-restore')}
                          style={{ marginTop: 3 }}
                        />
                        <span>
                          <strong>B. Cancel without restoring stock</strong>
                          <div style={{ fontSize: '0.78rem', color: '#556155', marginTop: 2 }}>
                            No stock changes now. Eligible physical returns can still be recorded later using Record Goods Return.
                          </div>
                        </span>
                      </label>
                    </div>
                  )}

                  <div className="admin-field">
                    <label className="admin-label">Cancellation Reason *</label>
                    <textarea
                      className="admin-textarea"
                      rows={2}
                      disabled={cancelling}
                      placeholder="Mandatory reason for cancellation (recorded in audit trail)"
                      value={cancelReason}
                      onChange={(e) => setCancelReason(e.target.value)}
                    />
                  </div>

                  <p style={{ fontSize: '0.75rem', color: '#667166', marginTop: '0.5rem' }}>
                    Cancelling preserves the invoice number permanently and revokes all active private share links.
                  </p>

                  <div className="admin-modal-footer">
                    <button
                      type="button"
                      className="admin-btn admin-btn-outline admin-btn-sm"
                      disabled={cancelling}
                      onClick={() => setShowCancelModal(false)}
                    >
                      Keep Invoice
                    </button>
                    <button
                      type="submit"
                      className="admin-btn admin-btn-danger admin-btn-sm"
                      disabled={cancelling}
                    >
                      {cancelling ? 'Cancelling...' : 'Confirm Cancellation'}
                    </button>
                  </div>
                </form>
              </div>
            </div>
          )}

          {history.length > 0 && (
            <div className="admin-card">
              <h2 className="admin-card-title" style={{ marginBottom: '0.7rem' }}>Audit Trail</h2>
              <ul className="admin-audit-list">
                {history.map((h) => (
                  <li key={h.id} className="admin-audit-item">
                    <span><strong>{h.action}</strong> — {h.details}</span>
                    <span style={{ color: '#667166' }}>
                      {h.actor} • {new Date(h.at).toLocaleString('en-IN')}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
