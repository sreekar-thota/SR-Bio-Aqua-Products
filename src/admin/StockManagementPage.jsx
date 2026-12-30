import React, { useEffect, useState, useCallback, useRef } from 'react';
import Decimal from 'decimal.js';
import { Plus, SlidersHorizontal, Bell, X, AlertTriangle, RefreshCw, RotateCcw, Trash2, ShieldAlert } from 'lucide-react';
import { adminApi } from './adminApi';
import {
  resolvePendingOpKey,
  clearPendingOpKey,
  isUncertainOutcomeError
} from './pendingOpKey';

const DECIMAL_3_RE = /^\d+(\.\d{1,3})?$/;
const NUMERIC_MAX = new Decimal('9999999999999.999');
const PAGE_SIZE = 10;

const MOVEMENT_LABELS = {
  STOCK_IN: { label: 'Stock In', cls: 'admin-badge-instock' },
  STOCK_ADD_REVERSAL: { label: 'Stock Add Reversal', cls: 'admin-badge-shortage' },
  ADJUSTMENT_IN: { label: 'Adjustment (+)', cls: 'admin-badge-instock' },
  ADJUSTMENT_OUT: { label: 'Adjustment (-)', cls: 'admin-badge-lowstock' },
  INVOICE_DEDUCTION: { label: 'Invoice Deduction', cls: 'admin-badge-shortage' },
  INVOICE_CANCEL_RESTORE: { label: 'Cancel Restore', cls: 'admin-badge-paid' },
  GOODS_RETURN_RESTORE: { label: 'Goods Return', cls: 'admin-badge-paid' }
};

function makeIdempotencyKey(prefix) {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}:${crypto.randomUUID()}`;
  }
  return `${prefix}:${Date.now()}-${Math.random().toString(36).slice(2, 12)}`;
}

function formatIstDateTime(isoStr) {
  if (!isoStr) return '-';
  try {
    return new Intl.DateTimeFormat('en-IN', {
      timeZone: 'Asia/Kolkata',
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: true
    }).format(new Date(isoStr));
  } catch {
    return isoStr;
  }
}

function getStatusBadgeClass(status) {
  if (status === 'Stock Shortage') return 'admin-badge-shortage';
  if (status === 'Low Stock') return 'admin-badge-lowstock';
  if (status === 'Out of Stock') return 'admin-badge-outofstock';
  return 'admin-badge-instock';
}

function parseStrictInput(raw, label, { allowZero = false } = {}) {
  const s = String(raw ?? '').trim();
  if (!s) return { error: `${label} is required.` };
  if (!DECIMAL_3_RE.test(s)) {
    return { error: `${label} must be a non-negative number with at most 3 decimal places.` };
  }
  const d = new Decimal(s);
  if (!d.isFinite() || d.gt(NUMERIC_MAX)) {
    return { error: `${label} exceeds the supported numeric limit.` };
  }
  if (!allowZero && d.lte(0)) {
    return { error: `${label} must be greater than zero.` };
  }
  return { dec: d.toDecimalPlaces(3) };
}

function formatSigned3(val) {
  const d = new Decimal(val ?? 0).toDecimalPlaces(3);
  return d.gt(0) ? `+${d.toFixed(3)}` : d.toFixed(3);
}

export default function StockManagementPage({ onNavigate, onAuthExpired }) {
  const [stockItems, setStockItems] = useState([]);
  const [stockLoading, setStockLoading] = useState(true);
  const [stockError, setStockError] = useState('');

  const [movements, setMovements] = useState([]);
  const [movTotal, setMovTotal] = useState(0);
  const [movOffset, setMovOffset] = useState(0);
  const [movLoading, setMovLoading] = useState(true);
  const [movError, setMovError] = useState('');

  const [filters, setFilters] = useState({
    productId: '',
    type: '',
    invoiceRef: '',
    from: '',
    to: ''
  });

  const [feedback, setFeedback] = useState({ type: '', text: '' });

  // Active modal state: null | { mode: 'add' | 'adjust' | 'threshold' | 'undo', product } | { mode: 'delete-mov', movement } | { mode: 'reset-test' }
  const [modal, setModal] = useState(null);
  const [formQty, setFormQty] = useState('');
  const [formDir, setFormDir] = useState('in');
  const [formReason, setFormReason] = useState('');
  const [formThreshold, setFormThreshold] = useState('');
  const [formConfirmEligible, setFormConfirmEligible] = useState(false);
  const [formPassword, setFormPassword] = useState('');
  const [formTypedReset, setFormTypedReset] = useState('');
  const [resetPreview, setResetPreview] = useState(null);
  const [resetLoading, setResetLoading] = useState(false);
  const [selectedResetIds, setSelectedResetIds] = useState([]);
  const [formError, setFormError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  // Stable idempotency key kept for retries of the exact same payload
  const idemKeyRef = useRef({ key: '', sig: '' });

  const handleApiError = useCallback(
    (err, fallbackSetter) => {
      if (err?.status === 401 && typeof onAuthExpired === 'function') {
        onAuthExpired();
        return;
      }
      fallbackSetter(err?.message || 'An unexpected error occurred.');
    },
    [onAuthExpired]
  );

  const loadStock = useCallback(async () => {
    setStockLoading(true);
    setStockError('');
    try {
      const res = await adminApi.listStock();
      setStockItems(res.stock || []);
    } catch (err) {
      handleApiError(err, setStockError);
    } finally {
      setStockLoading(false);
    }
  }, [handleApiError]);

  const loadMovements = useCallback(async () => {
    setMovLoading(true);
    setMovError('');
    try {
      const res = await adminApi.listStockMovements({
        ...filters,
        limit: PAGE_SIZE,
        offset: movOffset
      });
      setMovements(res.movements || []);
      setMovTotal(res.total || 0);
    } catch (err) {
      handleApiError(err, setMovError);
    } finally {
      setMovLoading(false);
    }
  }, [filters, movOffset, handleApiError]);

  useEffect(() => {
    loadStock();
  }, [loadStock]);

  useEffect(() => {
    loadMovements();
  }, [loadMovements]);

  const openModal = (mode, product) => {
    setFormError('');
    setFormQty('');
    setFormDir('in');
    setFormReason('');
    setFormConfirmEligible(false);
    setFormThreshold(product.lowStockThresholdDisplay || '0.000');
    idemKeyRef.current = { key: '', sig: '' };
    setModal({ mode, product });
  };

  const openDeleteMovementModal = (movement) => {
    setFormError('');
    setFormReason('');
    setFormConfirmEligible(false);
    idemKeyRef.current = { key: '', sig: '' };
    setModal({ mode: 'delete-mov', movement });
  };

  const loadResetPreview = useCallback(
    async (idsOrNull = null) => {
      setResetLoading(true);
      setFormError('');
      try {
        const res = await adminApi.previewResetTestData(idsOrNull);
        setResetPreview(res);
        setSelectedResetIds(res.selectedMovementIds || []);
      } catch (err) {
        if (err?.status === 401 && typeof onAuthExpired === 'function') {
          onAuthExpired();
          return;
        }
        setFormError(err?.message || 'Failed to load reset preview.');
      } finally {
        setResetLoading(false);
      }
    },
    [onAuthExpired]
  );

  const openResetTestModal = () => {
    setFormError('');
    setFormReason('');
    setFormConfirmEligible(false);
    setFormPassword('');
    setFormTypedReset('');
    setResetPreview(null);
    setSelectedResetIds([]);
    idemKeyRef.current = { key: '', sig: '' };
    setModal({ mode: 'reset-test' });
    loadResetPreview(null);
  };

  const handleToggleResetMovement = (mov) => {
    if (!resetPreview || resetLoading || submitting) return;
    const allEligible = resetPreview.eligibleMovements || [];
    const currentSet = new Set(selectedResetIds);
    const shouldAdd = !currentSet.has(mov.id);

    const groupIds = new Set([mov.id]);
    if (mov.dependencyGroupKey) {
      for (const m of allEligible) {
        if (m.dependencyGroupKey === mov.dependencyGroupKey) groupIds.add(m.id);
      }
    }
    if (mov.reversalMovementId) groupIds.add(mov.reversalMovementId);
    if (mov.reversedMovementId) groupIds.add(mov.reversedMovementId);

    for (const gid of groupIds) {
      if (shouldAdd) currentSet.add(gid);
      else currentSet.delete(gid);
    }

    const nextIds = allEligible.filter((m) => currentSet.has(m.id)).map((m) => m.id);
    setSelectedResetIds(nextIds);
    loadResetPreview(nextIds);
  };

  const closeModal = () => {
    if (submitting) return;
    setModal(null);
    setFormError('');
    setFormPassword('');
    setFormTypedReset('');
    setResetPreview(null);
    idemKeyRef.current = { key: '', sig: '' };
  };

  const getStableIdemKey = (slot, prefix, payloadSig) => {
    const key = resolvePendingOpKey(slot, prefix, payloadSig);
    idemKeyRef.current = { key, sig: payloadSig };
    return key;
  };

  const getProjected = () => {
    if (!modal || modal.mode === 'threshold' || modal.mode === 'reset-test') return null;
    if (modal.mode === 'delete-mov') {
      if (!modal.movement) return null;
      return new Decimal(modal.movement.projectedStockAfterDeletionDisplay || 0).toDecimalPlaces(3);
    }
    if (!modal.product) return null;
    const cur = new Decimal(modal.product.stockQtyDisplay || 0).toDecimalPlaces(3);
    if (modal.mode === 'undo') {
      const target = modal.product.lastReversibleStockIn;
      if (!target) return null;
      return cur.minus(new Decimal(target.quantityDisplay)).toDecimalPlaces(3);
    }
    const s = String(formQty || '').trim();
    if (!s || !DECIMAL_3_RE.test(s)) return null;
    const q = new Decimal(s);
    if (!q.isFinite() || q.lte(0) || q.gt(NUMERIC_MAX)) return null;
    if (modal.mode === 'add') return cur.plus(q).toDecimalPlaces(3);
    return (formDir === 'in' ? cur.plus(q) : cur.minus(q)).toDecimalPlaces(3);
  };

  const handleSubmitModal = async (e) => {
    e.preventDefault();
    if (!modal || submitting) return;
    setFormError('');
    setFeedback({ type: '', text: '' });

    try {
      if (modal.mode === 'threshold') {
        const parsed = parseStrictInput(formThreshold, 'Low-stock threshold', { allowZero: true });
        if (parsed.error) {
          setFormError(parsed.error);
          return;
        }
        setSubmitting(true);
        const res = await adminApi.updateStockThreshold(modal.product.productId, parsed.dec.toFixed(3));
        setFeedback({
          type: 'success',
          text: `Low-stock threshold for ${res.stock.name} updated to ${res.stock.lowStockThresholdDisplay} KGS.`
        });
        setModal(null);
        await loadStock();
        return;
      }

      if (modal.mode === 'reset-test') {
        const trimmedReason = formReason.trim();
        if (!resetPreview?.canReset || selectedResetIds.length === 0) {
          setFormError('Select a valid eligible movement group with no blocking issues.');
          return;
        }
        if (!trimmedReason) {
          setFormError('A reset reason is mandatory.');
          return;
        }
        if (!formConfirmEligible) {
          setFormError('Please confirm the selected records are test-only and not subject to retention.');
          return;
        }
        if (!formPassword) {
          setFormError('Current administrator password is required.');
          return;
        }
        if (formTypedReset.trim() !== 'RESET TEST DATA') {
          setFormError('Please type RESET TEST DATA exactly to confirm.');
          return;
        }
        const opSlot = 'sr_idem:stock:reset';
        const sig = JSON.stringify({
          m: 'reset-test',
          ids: [...selectedResetIds].sort(),
          r: trimmedReason,
          h: resetPreview.previewHash
        });
        const idempotencyKey = getStableIdemKey(opSlot, 'rst', sig);
        const pwdToSend = formPassword;
        setFormPassword('');
        setSubmitting(true);
        const res = await adminApi.resetTestData({
          movementIds: selectedResetIds,
          reason: trimmedReason,
          confirmEligibleTestOnly: true,
          confirmPermanentReset: true,
          typedConfirmation: formTypedReset.trim(),
          previewHash: resetPreview.previewHash,
          confirmPassword: pwdToSend,
          idempotencyKey
        });
        clearPendingOpKey(opSlot);
        idemKeyRef.current = { key: '', sig: '' };
        setModal(null);
        setResetPreview(null);
        setFormTypedReset('');
        setMovOffset(0);
        setFeedback({
          type: 'success',
          text: `${res.replayed ? 'Reset already applied: ' : ''}Reset ${res.deletedCount} eligible test movement(s) and created immutable tombstones.`
        });
        await Promise.all([loadStock(), loadMovements()]);
        return;
      }

      if (modal.mode === 'delete-mov') {
        const mov = modal.movement;
        const trimmedReason = formReason.trim();
        if (!trimmedReason) {
          setFormError('A deletion reason is mandatory.');
          return;
        }
        if (!formConfirmEligible) {
          setFormError('Please confirm this record is erroneous or test-only and permanent deletion is intended.');
          return;
        }
        const opSlot = `sr_idem:mov:del:${mov.id}`;
        const sig = JSON.stringify({
          m: 'delete-mov',
          id: mov.id,
          r: trimmedReason,
          cur: mov.currentStockDisplay,
          proj: mov.projectedStockAfterDeletionDisplay
        });
        const idempotencyKey = getStableIdemKey(opSlot, 'mdel', sig);
        setSubmitting(true);
        const res = await adminApi.deleteStockMovement(mov.id, {
          reason: trimmedReason,
          confirmPermanentDelete: true,
          confirmEligibleRecord: true,
          expectedCurrentStock: mov.currentStockDisplay,
          expectedProjectedStock: mov.projectedStockAfterDeletionDisplay,
          idempotencyKey
        });
        clearPendingOpKey(opSlot);
        idemKeyRef.current = { key: '', sig: '' };
        setModal(null);
        setMovOffset(0);
        setFeedback({
          type: res.isShortage ? 'warning' : 'success',
          text: `${res.replayed ? 'Deletion already completed: ' : ''}Permanently deleted ${MOVEMENT_LABELS[mov.movementType]?.label || mov.movementType} (${formatSigned3(mov.quantityDeltaDisplay)} KGS) on ${mov.productName}. Updated balance: ${res.newStockDisplay} KGS.`
        });
        await Promise.all([loadStock(), loadMovements()]);
        return;
      }

      if (modal.mode === 'undo') {
        const target = modal.product.lastReversibleStockIn;
        if (!target) {
          setFormError('No eligible unreversed stock addition exists for this product.');
          return;
        }
        const trimmedReason = formReason.trim();
        if (!trimmedReason) {
          setFormError('A reason is mandatory to reverse a stock addition.');
          return;
        }
        const opSlot = `sr_idem:stock:undo:${modal.product.productId}:${target.movementId}`;
        const sig = JSON.stringify({ m: 'undo', p: modal.product.productId, t: target.movementId, r: trimmedReason });
        const idempotencyKey = getStableIdemKey(opSlot, 'rev', sig);
        setSubmitting(true);
        const res = await adminApi.undoLastAddStock({
          productId: modal.product.productId,
          targetMovementId: target.movementId,
          reason: trimmedReason,
          idempotencyKey
        });
        clearPendingOpKey(opSlot);
        idemKeyRef.current = { key: '', sig: '' };
        setModal(null);
        setMovOffset(0);
        setFeedback({
          type: res.stockWarning ? 'warning' : 'success',
          text: `${res.replayed ? 'Reversal already applied: ' : ''}Reversed +${target.quantityDisplay} KGS addition on ${modal.product.name}. New balance: ${res.stock.stockQtyDisplay} KGS.`
        });
        await Promise.all([loadStock(), loadMovements()]);
        return;
      }

      const parsedQty = parseStrictInput(formQty, 'Quantity', { allowZero: false });
      if (parsedQty.error) {
        setFormError(parsedQty.error);
        return;
      }
      const trimmedReason = formReason.trim();
      if (modal.mode === 'adjust' && !trimmedReason) {
        setFormError('A reason is required for stock adjustments.');
        return;
      }

      const projected = getProjected();
      if (projected && projected.abs().gt(NUMERIC_MAX)) {
        setFormError('Resulting balance exceeds the supported numeric limit.');
        return;
      }

      setSubmitting(true);
      const opSlot = modal.mode === 'add'
        ? `sr_idem:stock:add:${modal.product.productId}`
        : `sr_idem:stock:adj:${modal.product.productId}`;
      if (modal.mode === 'add') {
        const sig = JSON.stringify({ m: 'add', p: modal.product.productId, q: parsedQty.dec.toFixed(3), r: trimmedReason });
        const idempotencyKey = getStableIdemKey(opSlot, 'add', sig);
        const res = await adminApi.addStock({
          productId: modal.product.productId,
          quantity: parsedQty.dec.toFixed(3),
          reason: trimmedReason,
          idempotencyKey
        });
        setFeedback({
          type: 'success',
          text: `${res.replayed ? 'Operation already applied: ' : ''}Added ${parsedQty.dec.toFixed(3)} KGS to ${modal.product.name}. New balance: ${res.stock.stockQtyDisplay} KGS.`
        });
      } else {
        const sig = JSON.stringify({ m: 'adj', p: modal.product.productId, d: formDir, q: parsedQty.dec.toFixed(3), r: trimmedReason });
        const idempotencyKey = getStableIdemKey(opSlot, 'adj', sig);
        const res = await adminApi.adjustStock({
          productId: modal.product.productId,
          direction: formDir,
          quantity: parsedQty.dec.toFixed(3),
          reason: trimmedReason,
          idempotencyKey
        });
        setFeedback({
          type: 'success',
          text: `${res.replayed ? 'Operation already applied: ' : ''}Adjusted ${modal.product.name} (${formDir === 'in' ? '+' : '-'}${parsedQty.dec.toFixed(3)} KGS). New balance: ${res.stock.stockQtyDisplay} KGS.`
        });
      }

      clearPendingOpKey(opSlot);
      idemKeyRef.current = { key: '', sig: '' };
      setModal(null);
      setMovOffset(0);
      await Promise.all([loadStock(), loadMovements()]);
    } catch (err) {
      if (err?.status === 401 && typeof onAuthExpired === 'function') {
        onAuthExpired();
        return;
      }
      if (modal?.mode === 'reset-test') {
        setFormPassword('');
      }
      if (modal?.mode !== 'threshold' && err?.status && !isUncertainOutcomeError(err) && err.status !== 409) {
        const opSlot = modal.mode === 'reset-test'
          ? 'sr_idem:stock:reset'
          : modal.mode === 'delete-mov'
            ? `sr_idem:mov:del:${modal.movement.id}`
            : modal.mode === 'add'
              ? `sr_idem:stock:add:${modal.product.productId}`
              : modal.mode === 'undo'
                ? `sr_idem:stock:undo:${modal.product.productId}:${modal.product.lastReversibleStockIn?.movementId || ''}`
                : `sr_idem:stock:adj:${modal.product.productId}`;
        clearPendingOpKey(opSlot);
      }
      const uncertainHint =
        isUncertainOutcomeError(err) && modal?.mode !== 'threshold'
          ? ' Response outcome is uncertain. This operation key is preserved across retries and refreshes — retry the exact same values, or check Movement History before changing values.'
          : '';
      setFormError(`${err?.message || 'Request failed.'}${uncertainHint}`);
    } finally {
      setSubmitting(false);
    }
  };

  const handleFilterChange = (key, val) => {
    setMovOffset(0);
    setFilters((prev) => ({ ...prev, [key]: val }));
  };

  const clearFilters = () => {
    setMovOffset(0);
    setFilters({ productId: '', type: '', invoiceRef: '', from: '', to: '' });
  };

  const totalProducts = stockItems.length;
  const lowCount = stockItems.filter((s) => s.status === 'Low Stock').length;
  const outCount = stockItems.filter((s) => s.status === 'Out of Stock').length;
  const shortageCount = stockItems.filter((s) => s.status === 'Stock Shortage').length;
  const hasFilters = Boolean(filters.productId || filters.type || filters.invoiceRef || filters.from || filters.to);
  const projectedBalance = getProjected();

  return (
    <div>
      {feedback.text && (
        <div className={`admin-banner admin-banner-${feedback.type}`}>
          <span>{feedback.text}</span>
        </div>
      )}

      {/* Summary Cards */}
      <div className="admin-stats-grid">
        <div className="admin-stat-card">
          <div className="admin-stat-label">Total Products</div>
          <div className="admin-stat-value">{totalProducts}</div>
        </div>
        <div className={`admin-stat-card ${lowCount > 0 ? 'is-low' : ''}`}>
          <div className="admin-stat-label">Low Stock</div>
          <div className="admin-stat-value">{lowCount}</div>
        </div>
        <div className="admin-stat-card">
          <div className="admin-stat-label">Out of Stock</div>
          <div className="admin-stat-value">{outCount}</div>
        </div>
        <div className={`admin-stat-card ${shortageCount > 0 ? 'is-shortage' : ''}`}>
          <div className="admin-stat-label">Stock Shortage</div>
          <div className="admin-stat-value">{shortageCount}</div>
        </div>
      </div>

      {/* Inventory Balances Table */}
      <div className="admin-card">
        <div className="admin-card-header">
          <h2 className="admin-card-title">Current Inventory (5 Fixed Products)</h2>
          <div className="admin-actions-row">
            <button
              type="button"
              className="admin-btn admin-btn-danger admin-btn-sm"
              onClick={openResetTestModal}
            >
              <ShieldAlert size={14} /> Reset Test Data
            </button>
            <button
              type="button"
              className="admin-btn admin-btn-outline admin-btn-sm"
              disabled={stockLoading}
              onClick={() => { loadStock(); loadMovements(); }}
            >
              <RefreshCw size={14} /> Refresh
            </button>
          </div>
        </div>

        {stockError && <div className="admin-banner admin-banner-error">{stockError}</div>}

        {stockLoading ? (
          <p style={{ fontSize: '0.88rem', color: '#667166' }}>Loading inventory...</p>
        ) : (
          <div className="admin-table-wrap">
            <table className="admin-table">
              <thead>
                <tr>
                  <th>Product Name</th>
                  <th style={{ textAlign: 'right' }}>Current Stock</th>
                  <th>Unit</th>
                  <th style={{ textAlign: 'right' }}>Low-Stock Threshold</th>
                  <th>Status</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {stockItems.map((item) => {
                  const isNeg = new Decimal(item.stockQtyDisplay || 0).lt(0);
                  return (
                    <tr key={item.productId}>
                      <td>
                        <strong>{item.name}</strong>
                        <div style={{ fontSize: '0.73rem', color: '#667166' }}>HSN: {item.hsn}</div>
                      </td>
                      <td style={{ textAlign: 'right' }} className={isNeg ? 'admin-stock-neg' : undefined}>
                        {item.stockQtyDisplay}
                      </td>
                      <td>{item.unit}</td>
                      <td style={{ textAlign: 'right' }}>{item.lowStockThresholdDisplay}</td>
                      <td>
                        <span className={`admin-badge ${getStatusBadgeClass(item.status)}`}>
                          {item.status}
                        </span>
                      </td>
                      <td>
                        <div className="admin-actions-row">
                          <button
                            type="button"
                            className="admin-btn admin-btn-primary admin-btn-sm"
                            onClick={() => openModal('add', item)}
                          >
                            <Plus size={13} /> Add Stock
                          </button>
                          <button
                            type="button"
                            className="admin-btn admin-btn-outline admin-btn-sm"
                            disabled={!item.lastReversibleStockIn}
                            title={
                              item.lastReversibleStockIn
                                ? `Undo latest unreversed addition (+${item.lastReversibleStockIn.quantityDisplay} KGS)`
                                : 'No eligible unreversed stock addition available'
                            }
                            onClick={() => openModal('undo', item)}
                          >
                            <RotateCcw size={13} /> Undo Last Add
                          </button>
                          <button
                            type="button"
                            className="admin-btn admin-btn-outline admin-btn-sm"
                            onClick={() => openModal('adjust', item)}
                          >
                            <SlidersHorizontal size={13} /> Adjust
                          </button>
                          <button
                            type="button"
                            className="admin-btn admin-btn-outline admin-btn-sm"
                            onClick={() => openModal('threshold', item)}
                          >
                            <Bell size={13} /> Threshold
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Immutable Stock Movement History */}
      <div className="admin-card">
        <div className="admin-card-header">
          <h2 className="admin-card-title">Stock Movement History ({movTotal})</h2>
          {hasFilters && (
            <button type="button" className="admin-btn admin-btn-outline admin-btn-sm" onClick={clearFilters}>
              Clear Filters
            </button>
          )}
        </div>

        <div className="admin-filter-bar">
          <div className="admin-field" style={{ minWidth: 160, flex: 1 }}>
            <label className="admin-label" htmlFor="stk-f-prod">Product</label>
            <select
              id="stk-f-prod"
              className="admin-select"
              value={filters.productId}
              onChange={(e) => handleFilterChange('productId', e.target.value)}
            >
              <option value="">All Products</option>
              {stockItems.map((p) => (
                <option key={p.productId} value={p.productId}>{p.name}</option>
              ))}
            </select>
          </div>
          <div className="admin-field" style={{ minWidth: 155, flex: 1 }}>
            <label className="admin-label" htmlFor="stk-f-type">Movement Type</label>
            <select
              id="stk-f-type"
              className="admin-select"
              value={filters.type}
              onChange={(e) => handleFilterChange('type', e.target.value)}
            >
              <option value="">All Types</option>
              <option value="STOCK_IN">Stock In</option>
              <option value="STOCK_ADD_REVERSAL">Stock Add Reversal</option>
              <option value="ADJUSTMENT_IN">Adjustment (+)</option>
              <option value="ADJUSTMENT_OUT">Adjustment (-)</option>
              <option value="INVOICE_DEDUCTION">Invoice Deduction</option>
              <option value="INVOICE_CANCEL_RESTORE">Cancel Restore</option>
              <option value="GOODS_RETURN_RESTORE">Goods Return</option>
            </select>
          </div>
          <div className="admin-field" style={{ minWidth: 145, flex: 1 }}>
            <label className="admin-label" htmlFor="stk-f-inv">Invoice Ref.</label>
            <input
              id="stk-f-inv"
              type="text"
              className="admin-input"
              placeholder="Invoice no..."
              value={filters.invoiceRef}
              onChange={(e) => handleFilterChange('invoiceRef', e.target.value)}
            />
          </div>
          <div className="admin-field" style={{ minWidth: 135 }}>
            <label className="admin-label" htmlFor="stk-f-from">From Date</label>
            <input
              id="stk-f-from"
              type="date"
              className="admin-input"
              value={filters.from}
              onChange={(e) => handleFilterChange('from', e.target.value)}
            />
          </div>
          <div className="admin-field" style={{ minWidth: 135 }}>
            <label className="admin-label" htmlFor="stk-f-to">To Date</label>
            <input
              id="stk-f-to"
              type="date"
              className="admin-input"
              value={filters.to}
              onChange={(e) => handleFilterChange('to', e.target.value)}
            />
          </div>
        </div>

        {movError && <div className="admin-banner admin-banner-error">{movError}</div>}

        {movLoading ? (
          <p style={{ fontSize: '0.88rem', color: '#667166' }}>Loading movement history...</p>
        ) : movements.length === 0 ? (
          <p style={{ fontSize: '0.88rem', color: '#667166', padding: '0.75rem 0' }}>
            No stock movements recorded{hasFilters ? ' matching your filters' : ' yet'}.
          </p>
        ) : (
          <>
            <div className="admin-table-wrap">
              <table className="admin-table">
                <thead>
                  <tr>
                    <th>Date &amp; Time (IST)</th>
                    <th>Product</th>
                    <th>Type</th>
                    <th style={{ textAlign: 'right' }}>Change</th>
                    <th style={{ textAlign: 'right' }}>Previous</th>
                    <th style={{ textAlign: 'right' }}>New Balance</th>
                    <th>Invoice Ref.</th>
                    <th>Actor</th>
                    <th>Reason</th>
                    <th style={{ textAlign: 'center' }}>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {movements.map((m) => {
                    const meta = MOVEMENT_LABELS[m.movementType] || { label: m.movementType, cls: 'admin-badge-draft' };
                    const isNegDelta = new Decimal(m.quantityDeltaDisplay || 0).lt(0);
                    const isNegNew = new Decimal(m.newBalanceDisplay || 0).lt(0);
                    return (
                      <tr key={m.id}>
                        <td style={{ whiteSpace: 'nowrap', fontSize: '0.78rem' }}>{formatIstDateTime(m.createdAt)}</td>
                        <td><strong>{m.productName}</strong></td>
                        <td>
                          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, alignItems: 'center' }}>
                            <span className={`admin-badge ${meta.cls}`}>{meta.label}</span>
                            {m.movementType === 'STOCK_IN' && m.isReversed && (
                              <span className="admin-badge admin-badge-draft">Reversed</span>
                            )}
                          </div>
                        </td>
                        <td style={{ textAlign: 'right', fontWeight: 700, color: isNegDelta ? '#8f1d1d' : '#17391c' }}>
                          {formatSigned3(m.quantityDeltaDisplay)}
                        </td>
                        <td style={{ textAlign: 'right' }}>{m.previousBalanceDisplay}</td>
                        <td style={{ textAlign: 'right' }} className={isNegNew ? 'admin-stock-neg' : undefined}>
                          {m.newBalanceDisplay}
                        </td>
                        <td>
                          {m.invoiceId ? (
                            m.invoiceDeleted ? (
                              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, color: '#667166' }}>
                                <span>#{m.invoiceNumber || m.invoiceId.slice(0, 8)}</span>
                                <span className="admin-badge admin-badge-cancelled">Deleted</span>
                              </span>
                            ) : (
                              <button
                                type="button"
                                className="admin-link-btn"
                                onClick={() => onNavigate(`/admin/invoices/${m.invoiceId}`)}
                              >
                                #{m.invoiceNumber || m.invoiceId.slice(0, 8)}
                              </button>
                            )
                          ) : (
                            <span style={{ color: '#667166' }}>-</span>
                          )}
                        </td>
                        <td style={{ fontSize: '0.78rem' }}>{m.actor}</td>
                        <td style={{ fontSize: '0.78rem', maxWidth: 220 }}>{m.reason || '-'}</td>
                        <td style={{ textAlign: 'center' }}>
                          {m.canDelete ? (
                            <button
                              type="button"
                              className="admin-btn-icon admin-btn-icon-danger"
                              title="Permanently delete latest eligible movement"
                              aria-label={`Delete movement for ${m.productName}`}
                              onClick={() => openDeleteMovementModal(m)}
                            >
                              <Trash2 size={14} />
                            </button>
                          ) : (
                            <button
                              type="button"
                              className="admin-btn-icon"
                              disabled
                              title={m.deleteBlockReason || 'This movement cannot be deleted individually.'}
                              aria-label={m.deleteBlockReason || 'Movement protected'}
                              style={{ opacity: 0.4, cursor: 'not-allowed' }}
                            >
                              <Trash2 size={14} />
                            </button>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            <div className="admin-pagination">
              <span>
                Showing {movOffset + 1}–{Math.min(movOffset + movements.length, movTotal)} of {movTotal}
              </span>
              <div className="admin-actions-row">
                <button
                  type="button"
                  className="admin-btn admin-btn-outline admin-btn-sm"
                  disabled={movOffset === 0}
                  onClick={() => setMovOffset((o) => Math.max(0, o - PAGE_SIZE))}
                >
                  Previous
                </button>
                <button
                  type="button"
                  className="admin-btn admin-btn-outline admin-btn-sm"
                  disabled={movOffset + PAGE_SIZE >= movTotal}
                  onClick={() => setMovOffset((o) => o + PAGE_SIZE)}
                >
                  Next
                </button>
              </div>
            </div>
          </>
        )}
      </div>

      {/* Add / Adjust / Threshold Modal */}
      {modal && (
        <div
          className="admin-modal-backdrop"
          role="dialog"
          aria-modal="true"
          onClick={(e) => { if (e.target === e.currentTarget) closeModal(); }}
        >
          <div className="admin-modal">
            <div className="admin-modal-header">
              <h3 className="admin-modal-title">
                {modal.mode === 'add' && `Add Stock — ${modal.product.name}`}
                {modal.mode === 'undo' && `Undo Last Stock Addition — ${modal.product.name}`}
                {modal.mode === 'adjust' && `Adjust Stock — ${modal.product.name}`}
                {modal.mode === 'threshold' && `Edit Threshold — ${modal.product.name}`}
                {modal.mode === 'delete-mov' && `Permanently Delete Movement — ${modal.movement.productName}`}
                {modal.mode === 'reset-test' && 'Reset Eligible Test Stock Data'}
              </h3>
              <button
                type="button"
                className="admin-btn-icon"
                disabled={submitting}
                onClick={closeModal}
                aria-label="Close modal"
              >
                <X size={16} />
              </button>
            </div>

            <form onSubmit={handleSubmitModal}>
              {modal.mode === 'reset-test' ? (
                <div className="admin-modal-meta">
                  <span>
                    Selected Movements:{' '}
                    <strong>{selectedResetIds.length}</strong> of {resetPreview?.eligibleCount ?? 0} eligible
                  </span>
                  <span className="admin-badge admin-badge-shortage">Irreversible</span>
                </div>
              ) : modal.mode === 'delete-mov' ? (
                <div className="admin-modal-meta">
                  <span>
                    Current Stock:{' '}
                    <strong className={new Decimal(modal.movement.currentStockDisplay || 0).lt(0) ? 'admin-stock-neg' : undefined}>
                      {modal.movement.currentStockDisplay} KGS
                    </strong>
                  </span>
                  <span className="admin-badge admin-badge-shortage">Irreversible</span>
                </div>
              ) : (
                <div className="admin-modal-meta">
                  <span>
                    Current Stock:{' '}
                    <strong className={new Decimal(modal.product.stockQtyDisplay || 0).lt(0) ? 'admin-stock-neg' : undefined}>
                      {modal.product.stockQtyDisplay} KGS
                    </strong>
                  </span>
                  <span className={`admin-badge ${getStatusBadgeClass(modal.product.status)}`}>
                    {modal.product.status}
                  </span>
                </div>
              )}

              {formError && <div className="admin-banner admin-banner-error">{formError}</div>}

              {modal.mode === 'reset-test' ? (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '0.8rem' }}>
                  <div className="admin-banner admin-banner-error" style={{ marginBottom: 0 }}>
                    <AlertTriangle size={16} style={{ flexShrink: 0, marginTop: 2 }} />
                    <span>
                      <strong>Permanent group reset:</strong> Moves only explicitly selected test movements into immutable tombstones and recalculates stock. Existing tombstones, deleted invoice identities, customers, and invoice numbering are preserved.
                    </span>
                  </div>

                  {resetLoading && !resetPreview ? (
                    <p style={{ fontSize: '0.85rem', color: '#667166', margin: 0 }}>Loading reset preview...</p>
                  ) : resetPreview ? (
                    <>
                      <div className="admin-field">
                        <span className="admin-label">Eligible Test Movements ({resetPreview.eligibleCount || 0})</span>
                        {(resetPreview.eligibleMovements || []).length === 0 ? (
                          <p style={{ fontSize: '0.82rem', color: '#667166', margin: '0.25rem 0 0' }}>
                            No eligible test movements are available to reset.
                          </p>
                        ) : (
                          <div style={{ maxHeight: 175, overflowY: 'auto', border: '1px solid #d7e8cf', borderRadius: 6, padding: '0.4rem 0.55rem', display: 'flex', flexDirection: 'column', gap: '0.35rem' }}>
                            {(resetPreview.eligibleMovements || []).map((em) => {
                              const checked = selectedResetIds.includes(em.id);
                              return (
                                <label key={em.id} className="admin-checkbox-row" style={{ alignItems: 'flex-start', justifyContent: 'space-between', fontSize: '0.78rem', gap: '0.5rem' }}>
                                  <span style={{ display: 'flex', alignItems: 'flex-start', gap: '0.4rem' }}>
                                    <input
                                      type="checkbox"
                                      checked={checked}
                                      disabled={resetLoading || submitting}
                                      onChange={() => handleToggleResetMovement(em)}
                                      style={{ marginTop: 2 }}
                                    />
                                    <span>
                                      <strong>{em.productName}</strong> — {MOVEMENT_LABELS[em.movementType]?.label || em.movementType} ({formatSigned3(em.quantityDeltaDisplay)} KGS)
                                      {em.invoiceId && (
                                        <span style={{ color: '#667166' }}>
                                          {' '}[Deleted Inv #{em.invoiceNumber || em.invoiceId.slice(0, 8)} — auto-grouped]
                                        </span>
                                      )}
                                    </span>
                                  </span>
                                </label>
                              );
                            })}
                          </div>
                        )}
                      </div>

                      {(resetPreview.perProductBeforeAfter || []).some((p) => p.affected) && (
                        <div className="admin-modal-meta" style={{ flexDirection: 'column', gap: '0.25rem', marginBottom: 0 }}>
                          <strong>Projected Stock Balances:</strong>
                          {(resetPreview.perProductBeforeAfter || [])
                            .filter((p) => p.affected)
                            .map((p) => (
                              <div key={p.productId} style={{ fontSize: '0.8rem' }}>
                                {p.productName}: {p.currentStockDisplay} KGS → <strong>{p.projectedStockDisplay} KGS</strong>
                              </div>
                            ))}
                        </div>
                      )}

                      {(resetPreview.protectedRecords || []).length > 0 && (
                        <div className="admin-banner admin-banner-warning" style={{ marginBottom: 0, flexDirection: 'column', gap: '0.25rem' }}>
                          <strong>Protected Movements ({resetPreview.protectedRecords.length}):</strong>
                          {resetPreview.protectedRecords.slice(0, 4).map((pr) => (
                            <div key={pr.id} style={{ fontSize: '0.76rem' }}>
                              {pr.productName} ({MOVEMENT_LABELS[pr.movementType]?.label || pr.movementType}): {pr.blockingReason}
                            </div>
                          ))}
                        </div>
                      )}

                      {(resetPreview.blockingReasons || []).length > 0 && (
                        <div className="admin-banner admin-banner-error" style={{ marginBottom: 0, flexDirection: 'column', gap: '0.2rem' }}>
                          {resetPreview.blockingReasons.map((br, idx) => (
                            <div key={idx} style={{ fontSize: '0.78rem' }}>{br}</div>
                          ))}
                        </div>
                      )}
                    </>
                  ) : null}

                  <div className="admin-field">
                    <label className="admin-label" htmlFor="modal-reset-reason">Reset Reason *</label>
                    <textarea
                      id="modal-reset-reason"
                      className="admin-textarea"
                      placeholder="Mandatory: e.g. Remove initial Phase 9/10 verification test records..."
                      value={formReason}
                      onChange={(e) => setFormReason(e.target.value)}
                      maxLength={500}
                    />
                  </div>

                  <div className="admin-field">
                    <label className="admin-label" htmlFor="modal-reset-pwd">Current Admin Password *</label>
                    <input
                      id="modal-reset-pwd"
                      type="password"
                      className="admin-input"
                      autoComplete="current-password"
                      placeholder="Re-enter your admin password"
                      value={formPassword}
                      onChange={(e) => setFormPassword(e.target.value)}
                    />
                  </div>

                  <div className="admin-field">
                    <label className="admin-label" htmlFor="modal-reset-typed">Type RESET TEST DATA to confirm *</label>
                    <input
                      id="modal-reset-typed"
                      type="text"
                      className="admin-input"
                      placeholder="RESET TEST DATA"
                      value={formTypedReset}
                      onChange={(e) => setFormTypedReset(e.target.value)}
                    />
                  </div>

                  <label className="admin-checkbox-row" style={{ alignItems: 'flex-start' }}>
                    <input
                      type="checkbox"
                      checked={formConfirmEligible}
                      onChange={(e) => setFormConfirmEligible(e.target.checked)}
                      style={{ marginTop: 3 }}
                    />
                    <span style={{ fontSize: '0.78rem', lineHeight: 1.35 }}>
                      I confirm the selected movements are test-only records not subject to accounting, tax, or statutory retention.
                    </span>
                  </label>
                </div>
              ) : modal.mode === 'delete-mov' ? (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '0.85rem' }}>
                  <div className="admin-banner admin-banner-error" style={{ marginBottom: 0 }}>
                    <AlertTriangle size={16} style={{ flexShrink: 0, marginTop: 2 }} />
                    <span>
                      <strong>Permanent action:</strong> This removes the latest ledger row and stores a permanent deletion tombstone. Deleted movement IDs and keys can never be reused or restored.
                    </span>
                  </div>

                  <div className="admin-modal-meta" style={{ flexDirection: 'column', gap: '0.25rem', marginBottom: 0 }}>
                    <div><strong>Product:</strong> {modal.movement.productName}</div>
                    <div>
                      <strong>Movement Type:</strong>{' '}
                      {MOVEMENT_LABELS[modal.movement.movementType]?.label || modal.movement.movementType}
                    </div>
                    <div>
                      <strong>Quantity Change:</strong>{' '}
                      <strong style={{ color: new Decimal(modal.movement.quantityDeltaDisplay || 0).lt(0) ? '#8f1d1d' : '#17391c' }}>
                        {formatSigned3(modal.movement.quantityDeltaDisplay)} KGS
                      </strong>
                    </div>
                    <div><strong>Recorded On (IST):</strong> {formatIstDateTime(modal.movement.createdAt)}</div>
                    <div><strong>Current Stock:</strong> {modal.movement.currentStockDisplay} KGS</div>
                  </div>

                  {projectedBalance && (
                    <div
                      className={`admin-banner ${projectedBalance.lt(0) ? 'admin-banner-error' : 'admin-banner-success'}`}
                      style={{ marginBottom: 0 }}
                    >
                      {projectedBalance.lt(0) && <AlertTriangle size={16} style={{ flexShrink: 0, marginTop: 2 }} />}
                      <span>
                        Projected Stock After Deletion:{' '}
                        <strong className={projectedBalance.lt(0) ? 'admin-stock-neg' : undefined}>
                          {projectedBalance.toFixed(3)} KGS
                        </strong>
                        {projectedBalance.lt(0) && ' — Stock Shortage warning (negative balance allowed).'}
                      </span>
                    </div>
                  )}

                  <div className="admin-field">
                    <label className="admin-label" htmlFor="modal-del-reason">Deletion Reason *</label>
                    <textarea
                      id="modal-del-reason"
                      className="admin-textarea"
                      placeholder="Mandatory: e.g. Erroneous test entry, duplicate adjustment..."
                      value={formReason}
                      onChange={(e) => setFormReason(e.target.value)}
                      maxLength={500}
                      autoFocus
                    />
                  </div>

                  <label className="admin-checkbox-row" style={{ alignItems: 'flex-start' }}>
                    <input
                      type="checkbox"
                      checked={formConfirmEligible}
                      onChange={(e) => setFormConfirmEligible(e.target.checked)}
                      style={{ marginTop: 3 }}
                    />
                    <span style={{ fontSize: '0.8rem', lineHeight: 1.35 }}>
                      I confirm this entry is erroneous or test-only (not required for statutory retention) and I want to permanently delete it.
                    </span>
                  </label>
                </div>
              ) : modal.mode === 'threshold' ? (
                <div className="admin-field">
                  <label className="admin-label" htmlFor="modal-thr">Low-Stock Threshold (KGS)</label>
                  <input
                    id="modal-thr"
                    type="text"
                    inputMode="decimal"
                    className="admin-input"
                    placeholder="e.g. 25.000"
                    value={formThreshold}
                    onChange={(e) => setFormThreshold(e.target.value)}
                    autoFocus
                  />
                  <span style={{ fontSize: '0.75rem', color: '#667166' }}>
                    0 or positive number, up to 3 decimal places. Does not alter stock balance.
                  </span>
                </div>
              ) : modal.mode === 'undo' ? (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '0.85rem' }}>
                  {modal.product.lastReversibleStockIn && (
                    <div className="admin-modal-meta" style={{ flexDirection: 'column', gap: '0.25rem', marginBottom: 0 }}>
                      <div>
                        <strong>Original Added Quantity:</strong> +{modal.product.lastReversibleStockIn.quantityDisplay} KGS
                      </div>
                      <div>
                        <strong>Added On (IST):</strong> {formatIstDateTime(modal.product.lastReversibleStockIn.createdAt)}
                      </div>
                      <div>
                        <strong>Added By:</strong> {modal.product.lastReversibleStockIn.actor || '-'}
                      </div>
                      {modal.product.lastReversibleStockIn.reason && (
                        <div>
                          <strong>Original Note:</strong> {modal.product.lastReversibleStockIn.reason}
                        </div>
                      )}
                    </div>
                  )}

                  {projectedBalance && (
                    <div
                      className={`admin-banner ${projectedBalance.lt(0) ? 'admin-banner-error' : 'admin-banner-success'}`}
                      style={{ marginBottom: 0 }}
                    >
                      {projectedBalance.lt(0) && <AlertTriangle size={16} style={{ flexShrink: 0, marginTop: 2 }} />}
                      <span>
                        Projected Stock Balance:{' '}
                        <strong className={projectedBalance.lt(0) ? 'admin-stock-neg' : undefined}>
                          {projectedBalance.toFixed(3)} KGS
                        </strong>
                        {projectedBalance.lt(0) && ' — Stock Shortage warning (allowed; new stock additions will offset it).'}
                      </span>
                    </div>
                  )}

                  <div className="admin-field">
                    <label className="admin-label" htmlFor="modal-reason">Reversal Reason *</label>
                    <textarea
                      id="modal-reason"
                      className="admin-textarea"
                      placeholder="Mandatory: e.g. Duplicate stock entry, wrong quantity entered..."
                      value={formReason}
                      onChange={(e) => setFormReason(e.target.value)}
                      maxLength={500}
                      autoFocus
                    />
                  </div>
                  <p style={{ fontSize: '0.74rem', color: '#667166', margin: 0 }}>
                    Creates a new immutable <strong>Stock Add Reversal</strong> movement linked to the original addition. The original movement is never edited or deleted.
                  </p>
                </div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '0.85rem' }}>
                  {modal.mode === 'adjust' && (
                    <div className="admin-field">
                      <label className="admin-label" htmlFor="modal-dir">Adjustment Direction *</label>
                      <select
                        id="modal-dir"
                        className="admin-select"
                        value={formDir}
                        onChange={(e) => setFormDir(e.target.value)}
                      >
                        <option value="in">Increase (+ Add to Stock)</option>
                        <option value="out">Decrease (- Deduct from Stock)</option>
                      </select>
                    </div>
                  )}

                  <div className="admin-field">
                    <label className="admin-label" htmlFor="modal-qty">
                      Quantity (KGS) *
                    </label>
                    <input
                      id="modal-qty"
                      type="text"
                      inputMode="decimal"
                      className="admin-input"
                      placeholder="e.g. 100.000"
                      value={formQty}
                      onChange={(e) => setFormQty(e.target.value)}
                      autoFocus
                    />
                    <span style={{ fontSize: '0.75rem', color: '#667166' }}>
                      Up to 3 decimal places. Excess decimals are rejected (never rounded).
                    </span>
                  </div>

                  <div className="admin-field">
                    <label className="admin-label" htmlFor="modal-reason">
                      {modal.mode === 'adjust' ? 'Adjustment Reason *' : 'Reason / Supplier Reference (optional)'}
                    </label>
                    <textarea
                      id="modal-reason"
                      className="admin-textarea"
                      placeholder={
                        modal.mode === 'adjust'
                          ? 'Mandatory: e.g. Physical count mismatch, damaged bag...'
                          : 'e.g. Batch received from supplier, PO #123...'
                      }
                      value={formReason}
                      onChange={(e) => setFormReason(e.target.value)}
                      maxLength={500}
                    />
                  </div>

                  {projectedBalance && (
                    <div
                      className={`admin-banner ${projectedBalance.lt(0) ? 'admin-banner-error' : 'admin-banner-success'}`}
                      style={{ marginBottom: 0 }}
                    >
                      {projectedBalance.lt(0) && <AlertTriangle size={16} style={{ flexShrink: 0, marginTop: 2 }} />}
                      <span>
                        Projected Stock Balance:{' '}
                        <strong className={projectedBalance.lt(0) ? 'admin-stock-neg' : undefined}>
                          {projectedBalance.toFixed(3)} KGS
                        </strong>
                        {projectedBalance.lt(0) && ' — Stock Shortage warning (allowed; new stock additions will offset it).'}
                      </span>
                    </div>
                  )}
                </div>
              )}

              <div className="admin-modal-footer">
                <button
                  type="button"
                  className="admin-btn admin-btn-outline"
                  disabled={submitting}
                  onClick={closeModal}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className={`admin-btn ${modal.mode === 'undo' || modal.mode === 'delete-mov' || modal.mode === 'reset-test' ? 'admin-btn-danger' : 'admin-btn-primary'}`}
                  disabled={
                    submitting ||
                    (modal.mode === 'delete-mov' && !formConfirmEligible) ||
                    (modal.mode === 'reset-test' && (
                      resetLoading ||
                      !resetPreview?.canReset ||
                      selectedResetIds.length === 0 ||
                      !formReason.trim() ||
                      !formConfirmEligible ||
                      !formPassword ||
                      formTypedReset.trim() !== 'RESET TEST DATA'
                    ))
                  }
                >
                  {submitting
                    ? modal.mode === 'delete-mov'
                      ? 'Deleting...'
                      : modal.mode === 'reset-test'
                        ? 'Resetting...'
                        : 'Saving...'
                    : modal.mode === 'add'
                      ? 'Add Stock'
                      : modal.mode === 'undo'
                        ? 'Confirm Undo Add'
                        : modal.mode === 'delete-mov'
                          ? 'Delete Permanently'
                          : modal.mode === 'reset-test'
                            ? 'Reset Test Data'
                            : modal.mode === 'adjust'
                              ? 'Save Adjustment'
                              : 'Save Threshold'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
