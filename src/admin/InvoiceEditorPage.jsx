import React, { useEffect, useState, useRef } from 'react';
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
  ArrowLeft
} from 'lucide-react';
import { adminApi } from './adminApi';
import InvoiceSheet from '../invoice/InvoiceSheet';
import { downloadInvoicePdf, shareInvoiceViaWhatsApp } from './shareInvoice';
import {
  calculateInvoice,
  formatIndianCurrency,
  formatIndianNumber
} from '../invoice/calculations';
import {
  INDIAN_STATES,
  UNIT_OPTIONS,
  TAX_RATE_OPTIONS,
  INVOICE_PRODUCT_PRESETS
} from '../invoice/defaults';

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
    name: '',
    description: '',
    hsn: '',
    quantity: '',
    unit: 'KGS',
    rate: '',
    taxRate: 0
  };
}

export default function InvoiceEditorPage({ invoiceId, onNavigate }) {
  const isNew = !invoiceId;
  const [settings, setSettings] = useState(null);
  const [customers, setCustomers] = useState([]);
  const [catalogProducts, setCatalogProducts] = useState([]);
  const [invoice, setInvoice] = useState(null);
  const [shareLinks, setShareLinks] = useState([]);
  const [history, setHistory] = useState([]);
  const [mode, setMode] = useState('edit'); // 'edit' | 'preview'
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState({ type: '', text: '' });
  const [paymentInput, setPaymentInput] = useState('');
  const [cancelReason, setCancelReason] = useState('');
  const [showCancelBox, setShowCancelBox] = useState(false);
  const [shareDays, setShareDays] = useState(7);
  const [previewScale, setPreviewScale] = useState(1);
  const previewContainerRef = useRef(null);

  useEffect(() => {
    const load = async () => {
      setLoading(true);
      try {
        const [setRes, custRes, prodRes] = await Promise.all([
          adminApi.getSettings(),
          adminApi.listCustomers(),
          adminApi.listProducts()
        ]);
        const s = setRes.settings;
        setSettings(s);
        setCustomers(custRes.customers || []);
        setCatalogProducts(prodRes.products || []);

        if (isNew) {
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
        } else {
          const invRes = await adminApi.getInvoice(invoiceId);
          setInvoice(invRes.invoice);
          setPaymentInput(String(invRes.invoice.receivedAmount ?? 0));
          setShareLinks(invRes.shareLinks || []);
          setHistory(invRes.history || []);
          if (invRes.invoice.status === 'final' || invRes.invoice.status === 'cancelled') {
            setMode('preview');
          }
        }
      } catch (err) {
        setFeedback({ type: 'error', text: err.message });
      } finally {
        setLoading(false);
      }
    };
    load();
  }, [invoiceId, isNew]);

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

  if (loading || !invoice || !settings) {
    return <p style={{ fontSize: '0.88rem', color: '#667166' }}>Loading invoice editor...</p>;
  }

  const effectiveSettings = invoice.settingsSnapshot || settings;
  const isLocked = invoice.status === 'final' || invoice.status === 'cancelled';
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

  const addCatalogProduct = (productId) => {
    if (!productId) return;
    const saved = catalogProducts.find((p) => p.id === productId);
    const preset = saved || INVOICE_PRODUCT_PRESETS.find((p) => p.catalogId === productId);
    if (!preset) return;
    setInvoice((prev) => ({
      ...prev,
      items: [
        ...prev.items.filter((it) => it.name || it.rate || it.quantity),
        {
          name: preset.name,
          description: preset.description || '',
          hsn: saved ? (saved.hsn || '') : (preset.defaultHsn || ''),
          quantity: '',
          unit: saved ? (saved.unit || 'KGS') : (preset.defaultUnit || 'KGS'),
          rate: saved && saved.rate !== '' && saved.rate !== undefined ? saved.rate : '',
          taxRate: saved ? (saved.taxRate ?? 0) : (preset.defaultTaxRate ?? 0)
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
    const validItems = invoice.items.filter((it) => String(it.name || '').trim());
    if (validItems.length === 0) {
      setFeedback({ type: 'error', text: 'Add at least one product row with a name.' });
      return;
    }

    // Validate numeric inputs on both drafts and finalized invoices
    const rawRecv = invoice.receivedAmount === '' || invoice.receivedAmount === null || invoice.receivedAmount === undefined
      ? 0
      : Number(invoice.receivedAmount);
    if (!Number.isFinite(rawRecv) || rawRecv < 0) {
      setFeedback({ type: 'error', text: 'Received amount must be a valid non-negative number.' });
      return;
    }

    for (let i = 0; i < validItems.length; i++) {
      const it = validItems[i];
      const q = it.quantity === '' || it.quantity === null || it.quantity === undefined ? 0 : Number(it.quantity);
      const r = it.rate === '' || it.rate === null || it.rate === undefined ? 0 : Number(it.rate);
      const t = it.taxRate === '' || it.taxRate === null || it.taxRate === undefined ? 0 : Number(it.taxRate);
      if (!Number.isFinite(q) || q < 0) {
        setFeedback({ type: 'error', text: `Quantity for item #${i + 1} (${it.name}) must be a valid non-negative number.` });
        return;
      }
      if (!Number.isFinite(r) || r < 0) {
        setFeedback({ type: 'error', text: `Rate for item #${i + 1} (${it.name}) must be a valid non-negative number.` });
        return;
      }
      if (!Number.isFinite(t) || t < 0 || t > 100) {
        setFeedback({ type: 'error', text: `Tax rate for item #${i + 1} (${it.name}) must be between 0% and 100%.` });
        return;
      }
      if (targetStatus === 'final') {
        if (!String(it.hsn || '').trim()) {
          setFeedback({ type: 'error', text: `HSN code is required for item #${i + 1} (${it.name}) before finalizing.` });
          return;
        }
        if (q <= 0) {
          setFeedback({ type: 'error', text: `Quantity must be greater than zero for item #${i + 1} (${it.name}) before finalizing.` });
          return;
        }
      }
    }

    if (targetStatus === 'final') {
      const finalCalc = calculateInvoice({ ...invoice, items: validItems, receivedAmount: rawRecv }, effectiveSettings.state || 'Andhra Pradesh');
      if (rawRecv > finalCalc.grandTotal) {
        setFeedback({
          type: 'error',
          text: `Received amount (${formatIndianCurrency(rawRecv)}) cannot exceed the grand total (${formatIndianCurrency(finalCalc.grandTotal)}).`
        });
        return;
      }
    }

    if (
      targetStatus === 'final' &&
      !window.confirm(
        'Finalize this invoice? Once finalized, invoice contents are locked to preserve the audit trail (you can still record payments or cancel with a reason).'
      )
    ) {
      return;
    }

    setSaving(true);
    try {
      const payload = {
        ...invoice,
        items: validItems,
        status: targetStatus
      };
      const res = isNew
        ? await adminApi.createInvoice(payload)
        : await adminApi.updateInvoice(invoice.id, payload);
      setInvoice(res.invoice);
      setPaymentInput(String(res.invoice.receivedAmount ?? 0));
      setFeedback({
        type: 'success',
        text: targetStatus === 'final' ? 'Invoice finalized and locked.' : 'Draft saved.'
      });
      if (isNew) {
        onNavigate(`/admin/invoices/${res.invoice.id}`);
      } else {
        const refreshed = await adminApi.getInvoice(res.invoice.id);
        setHistory(refreshed.history || []);
        setShareLinks(refreshed.shareLinks || []);
      }
    } catch (err) {
      setFeedback({ type: 'error', text: err.message });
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
      setInvoice(res.invoice);
      const refreshed = await adminApi.getInvoice(invoice.id);
      setHistory(refreshed.history || []);
      setFeedback({ type: 'success', text: 'Payment record updated.' });
    } catch (err) {
      setFeedback({ type: 'error', text: err.message });
    }
  };

  const handleCancelInvoice = async () => {
    try {
      const res = await adminApi.cancelInvoice(invoice.id, cancelReason);
      setInvoice(res.invoice);
      setShowCancelBox(false);
      setCancelReason('');
      const refreshed = await adminApi.getInvoice(invoice.id);
      setHistory(refreshed.history || []);
      setShareLinks(refreshed.shareLinks || []);
      setFeedback({ type: 'warning', text: 'Invoice cancelled and recorded in audit log.' });
    } catch (err) {
      setFeedback({ type: 'error', text: err.message });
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
                    style={{ width: 'auto', minWidth: 200 }}
                    defaultValue=""
                    onChange={(e) => {
                      addCatalogProduct(e.target.value);
                      e.target.value = '';
                    }}
                  >
                    <option value="">+ Add from product catalogue</option>
                    {(catalogProducts.length > 0 ? catalogProducts : INVOICE_PRODUCT_PRESETS.map((p) => ({ id: p.catalogId, name: p.name }))).map((p) => (
                      <option key={p.id} value={p.id}>{p.name}</option>
                    ))}
                  </select>
                  <button type="button" className="admin-btn admin-btn-outline admin-btn-sm" onClick={addEmptyRow}>
                    <Plus size={14} /> Custom Row
                  </button>
                </div>
              )}
            </div>

            <div className="admin-table-wrap">
              <table className="admin-table admin-items-editor-table">
                <thead>
                  <tr>
                    <th style={{ width: 44 }}>S.NO.</th>
                    <th style={{ minWidth: 210 }}>ITEMS</th>
                    <th style={{ width: 110 }}>HSN</th>
                    <th style={{ width: 155 }}>QTY.</th>
                    <th style={{ width: 100 }}>RATE</th>
                    <th style={{ width: 130 }}>TAX</th>
                    <th style={{ width: 105, textAlign: 'right' }}>AMOUNT</th>
                    {!isLocked && <th style={{ width: 92 }}>ORDER</th>}
                  </tr>
                </thead>
                <tbody>
                  {invoice.items.map((item, idx) => {
                    const rowCalc = calc.items[idx] || { amount: 0, taxAmount: 0 };
                    return (
                      <tr key={idx}>
                        <td>{idx + 1}</td>
                        <td>
                          <input
                            className="admin-input"
                            disabled={isLocked}
                            placeholder="Product name"
                            value={item.name}
                            onChange={(e) => updateItem(idx, 'name', e.target.value)}
                            style={{ marginBottom: 4 }}
                          />
                          <input
                            className="admin-input"
                            disabled={isLocked}
                            placeholder="Secondary description (optional)"
                            value={item.description}
                            onChange={(e) => updateItem(idx, 'description', e.target.value)}
                            style={{ fontSize: '0.78rem', padding: '0.35rem 0.55rem' }}
                          />
                        </td>
                        <td>
                          <input
                            className="admin-input"
                            disabled={isLocked}
                            placeholder="Confirm HSN"
                            value={item.hsn}
                            onChange={(e) => updateItem(idx, 'hsn', e.target.value)}
                          />
                        </td>
                        <td>
                          <div style={{ display: 'flex', gap: 4 }}>
                            <input
                              type="number"
                              step="any"
                              min="0"
                              className="admin-input"
                              disabled={isLocked}
                              placeholder="0"
                              value={item.quantity}
                              onChange={(e) => updateItem(idx, 'quantity', e.target.value)}
                              style={{ width: '58%' }}
                            />
                            <select
                              className="admin-select"
                              disabled={isLocked}
                              value={item.unit}
                              onChange={(e) => updateItem(idx, 'unit', e.target.value)}
                              style={{ width: '42%', padding: '0.45rem 0.25rem' }}
                            >
                              {UNIT_OPTIONS.map((u) => (
                                <option key={u} value={u}>{u}</option>
                              ))}
                            </select>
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

          {invoice.status !== 'cancelled' && (
            <div className="admin-card">
              {!showCancelBox ? (
                <button
                  type="button"
                  className="admin-btn admin-btn-danger admin-btn-sm"
                  onClick={() => setShowCancelBox(true)}
                >
                  <Ban size={14} /> Cancel Invoice
                </button>
              ) : (
                <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', alignItems: 'center' }}>
                  <input
                    className="admin-input"
                    style={{ flex: 1, minWidth: 240 }}
                    placeholder="Reason for cancellation (required for audit trail)"
                    value={cancelReason}
                    onChange={(e) => setCancelReason(e.target.value)}
                  />
                  <button
                    type="button"
                    className="admin-btn admin-btn-danger admin-btn-sm"
                    disabled={!cancelReason.trim()}
                    onClick={handleCancelInvoice}
                  >
                    Confirm Cancel
                  </button>
                  <button
                    type="button"
                    className="admin-btn admin-btn-outline admin-btn-sm"
                    onClick={() => setShowCancelBox(false)}
                  >
                    Keep
                  </button>
                </div>
              )}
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
