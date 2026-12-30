import React, { useEffect, useState, useCallback } from 'react';
import { Eye, Download, Share2, Search, FilePlus2, Trash2, X, AlertTriangle } from 'lucide-react';
import { adminApi } from './adminApi';
import { downloadInvoicePdf, shareInvoiceViaWhatsApp } from './shareInvoice';
import { formatIndianCurrency, formatInvoiceDate } from '../invoice/calculations';
import {
  resolvePendingOpKey,
  clearPendingOpKey,
  isUncertainOutcomeError
} from './pendingOpKey';

export default function InvoicesPage({ onNavigate }) {
  const [invoices, setInvoices] = useState([]);
  const [settings, setSettings] = useState(null);
  const [q, setQ] = useState('');
  const [dateFilter, setDateFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [loading, setLoading] = useState(true);
  const [feedback, setFeedback] = useState({ type: '', text: '' });
  const [deleteTarget, setDeleteTarget] = useState(null);
  const [deleteReason, setDeleteReason] = useState('');
  const [deleteConfirmed, setDeleteConfirmed] = useState(false);
  const [deleteError, setDeleteError] = useState('');
  const [deleting, setDeleting] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [invRes, setRes] = await Promise.all([
        adminApi.listInvoices({ q, date: dateFilter, status: statusFilter }),
        adminApi.getSettings()
      ]);
      setInvoices(invRes.invoices || []);
      setSettings(setRes.settings || null);
    } catch (err) {
      setFeedback({ type: 'error', text: err.message });
    } finally {
      setLoading(false);
    }
  }, [q, dateFilter, statusFilter]);

  useEffect(() => {
    load();
  }, [load]);

  const handleDownload = async (inv) => {
    try {
      await downloadInvoicePdf(inv, inv.settingsSnapshot || settings);
      setFeedback({ type: 'success', text: `Downloaded PDF for Invoice #${inv.invoiceNumber}.` });
    } catch (err) {
      setFeedback({ type: 'error', text: err.message });
    }
  };

  const handleShare = async (inv) => {
    try {
      const res = await shareInvoiceViaWhatsApp(inv, inv.settingsSnapshot || settings);
      if (res.mode !== 'cancelled') {
        setFeedback({ type: res.mode === 'manual-fallback' ? 'warning' : 'success', text: res.message });
      }
    } catch (err) {
      setFeedback({ type: 'error', text: err.message });
    }
  };

  const openDeleteModal = (inv) => {
    setDeleteTarget(inv);
    setDeleteReason('');
    setDeleteConfirmed(false);
    setDeleteError('');
  };

  const closeDeleteModal = () => {
    if (deleting) return;
    setDeleteTarget(null);
    setDeleteError('');
  };

  const handleConfirmDelete = async (e) => {
    e.preventDefault();
    if (!deleteTarget || deleting) return;
    setDeleteError('');
    const reason = deleteReason.trim();
    if (!reason) {
      setDeleteError('A deletion reason is mandatory.');
      return;
    }
    if (!deleteConfirmed) {
      setDeleteError('Please confirm non-retention eligibility and permanent deletion.');
      return;
    }

    const slot = `sr_idem:inv:del:${deleteTarget.id}`;
    const fingerprint = JSON.stringify({
      invoiceId: deleteTarget.id,
      reason,
      confirmPermanentDelete: true
    });
    const idempotencyKey = resolvePendingOpKey(slot, 'del', fingerprint);

    setDeleting(true);
    try {
      const res = await adminApi.deleteInvoice(deleteTarget.id, {
        reason,
        confirmPermanentDelete: true,
        idempotencyKey
      });
      clearPendingOpKey(slot);
      setInvoices((prev) => prev.filter((x) => x.id !== deleteTarget.id));
      setDeleteTarget(null);
      setFeedback({
        type: 'success',
        text: `${res.replayed ? 'Deletion already applied: ' : ''}Cancelled Invoice #${res.invoiceNumber} permanently deleted. Its invoice number remains reserved and stock balances were not modified.`
      });
    } catch (err) {
      if (err?.status && !isUncertainOutcomeError(err) && err.status !== 409) {
        clearPendingOpKey(slot);
      }
      const uncertainHint = isUncertainOutcomeError(err)
        ? ' Response outcome is uncertain. This deletion key is preserved — retry the exact same values, or refresh Invoice History first.'
        : '';
      setDeleteError(`${err?.message || 'Failed to delete invoice.'}${uncertainHint}`);
    } finally {
      setDeleting(false);
    }
  };

  return (
    <div>
      {feedback.text && (
        <div className={`admin-banner admin-banner-${feedback.type}`}>
          <span>{feedback.text}</span>
        </div>
      )}

      <div className="admin-card">
        <div className="admin-card-header">
          <h2 className="admin-card-title">Invoice History</h2>
          <button
            type="button"
            className="admin-btn admin-btn-primary admin-btn-sm"
            onClick={() => onNavigate('/admin/invoices/new')}
          >
            <FilePlus2 size={14} />
            <span>New Invoice</span>
          </button>
        </div>

        <div className="admin-filter-bar">
          <div className="admin-field admin-search-input">
            <label className="admin-label" htmlFor="inv-search">Search Customer / Invoice No.</label>
            <div style={{ position: 'relative' }}>
              <Search
                size={15}
                style={{ position: 'absolute', left: 9, top: '50%', transform: 'translateY(-50%)', color: '#667166' }}
              />
              <input
                id="inv-search"
                type="text"
                className="admin-input"
                style={{ paddingLeft: 30 }}
                value={q}
                onChange={(e) => setQ(e.target.value)}
                placeholder="Search by customer name, invoice no., mobile..."
              />
            </div>
          </div>

          <div className="admin-field">
            <label className="admin-label" htmlFor="inv-date">Invoice Date</label>
            <input
              id="inv-date"
              type="date"
              className="admin-input"
              value={dateFilter}
              onChange={(e) => setDateFilter(e.target.value)}
            />
          </div>

          <div className="admin-field">
            <label className="admin-label" htmlFor="inv-status">Status</label>
            <select
              id="inv-status"
              className="admin-select"
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
            >
              <option value="">All</option>
              <option value="draft">Draft</option>
              <option value="final">Finalized</option>
              <option value="cancelled">Cancelled</option>
            </select>
          </div>

          {(q || dateFilter || statusFilter) && (
            <button
              type="button"
              className="admin-btn admin-btn-outline admin-btn-sm"
              onClick={() => {
                setQ('');
                setDateFilter('');
                setStatusFilter('');
              }}
            >
              Clear
            </button>
          )}
        </div>

        {loading ? (
          <p style={{ fontSize: '0.88rem', color: '#667166' }}>Loading invoices...</p>
        ) : invoices.length === 0 ? (
          <p style={{ fontSize: '0.88rem', color: '#667166', padding: '1rem 0' }}>
            No invoices found matching your filter.
          </p>
        ) : (
          <div className="admin-table-wrap">
            <table className="admin-table">
              <thead>
                <tr>
                  <th>Invoice No.</th>
                  <th>Customer</th>
                  <th>Invoice Date</th>
                  <th>Due Date</th>
                  <th>Total</th>
                  <th>Received</th>
                  <th>Balance</th>
                  <th>Payment</th>
                  <th>Status</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {invoices.map((inv) => (
                  <tr key={inv.id}>
                    <td><strong>{inv.invoiceNumber}</strong></td>
                    <td>{inv.billTo?.name}</td>
                    <td>{formatInvoiceDate(inv.invoiceDate)}</td>
                    <td>{formatInvoiceDate(inv.dueDate)}</td>
                    <td>{formatIndianCurrency(inv.totals?.grandTotal || 0)}</td>
                    <td>{formatIndianCurrency(inv.receivedAmount || 0)}</td>
                    <td>{formatIndianCurrency(inv.totals?.balanceDue ?? 0)}</td>
                    <td>
                      <span className={`admin-badge admin-badge-${String(inv.totals?.paymentStatus || 'unpaid').toLowerCase()}`}>
                        {inv.totals?.paymentStatus || 'Unpaid'}
                      </span>
                    </td>
                    <td>
                      <span className={`admin-badge admin-badge-${inv.status}`}>
                        {inv.status}
                      </span>
                    </td>
                    <td>
                      <div className="admin-actions-row">
                        <button
                          type="button"
                          className="admin-btn-icon"
                          title="View / Edit Invoice"
                          onClick={() => onNavigate(`/admin/invoices/${inv.id}`)}
                        >
                          <Eye size={14} />
                        </button>
                        <button
                          type="button"
                          className="admin-btn-icon"
                          title="Download PDF"
                          onClick={() => handleDownload(inv)}
                        >
                          <Download size={14} />
                        </button>
                        <button
                          type="button"
                          className="admin-btn-icon"
                          title="Share via WhatsApp"
                          disabled={inv.status === 'cancelled'}
                          onClick={() => handleShare(inv)}
                        >
                          <Share2 size={14} />
                        </button>
                        {inv.status === 'cancelled' && (
                          <button
                            type="button"
                            className="admin-btn-icon admin-btn-icon-danger"
                            title="Permanently Delete Cancelled Invoice"
                            aria-label={`Permanently delete cancelled invoice ${inv.invoiceNumber}`}
                            onClick={() => openDeleteModal(inv)}
                          >
                            <Trash2 size={14} />
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Permanent Cancelled Invoice Deletion Modal */}
      {deleteTarget && (
        <div
          className="admin-modal-backdrop"
          role="dialog"
          aria-modal="true"
          onClick={(e) => { if (e.target === e.currentTarget) closeDeleteModal(); }}
        >
          <div className="admin-modal">
            <div className="admin-modal-header">
              <h3 className="admin-modal-title">Permanently Delete Invoice #{deleteTarget.invoiceNumber}</h3>
              <button
                type="button"
                className="admin-btn-icon"
                disabled={deleting}
                onClick={closeDeleteModal}
                aria-label="Close modal"
              >
                <X size={16} />
              </button>
            </div>

            <form onSubmit={handleConfirmDelete}>
              <div className="admin-modal-meta" style={{ flexDirection: 'column', gap: '0.25rem' }}>
                <div><strong>Invoice No.:</strong> #{deleteTarget.invoiceNumber}</div>
                <div><strong>Customer:</strong> {deleteTarget.billTo?.name || '-'}</div>
                <div><strong>Total:</strong> {formatIndianCurrency(deleteTarget.totals?.grandTotal || 0)}</div>
                <div>
                  <strong>Status:</strong>{' '}
                  <span className="admin-badge admin-badge-cancelled">cancelled</span>
                </div>
              </div>

              <div className="admin-banner admin-banner-error" style={{ marginBottom: '0.85rem' }}>
                <AlertTriangle size={16} style={{ flexShrink: 0, marginTop: 2 }} />
                <span>
                  <strong>Permanent &amp; irreversible action.</strong> Deleting removes this cancelled invoice, its line items, and share links. Its invoice number stays permanently reserved and cannot be reused. Existing stock balances and immutable stock movements remain untouched.
                </span>
              </div>

              {deleteError && <div className="admin-banner admin-banner-error">{deleteError}</div>}

              <div className="admin-field" style={{ marginBottom: '0.85rem' }}>
                <label className="admin-label" htmlFor="del-inv-reason">Deletion Reason *</label>
                <textarea
                  id="del-inv-reason"
                  className="admin-textarea"
                  rows={2}
                  disabled={deleting}
                  maxLength={500}
                  placeholder="Mandatory: e.g. Erroneous test invoice created during setup"
                  value={deleteReason}
                  onChange={(e) => setDeleteReason(e.target.value)}
                  autoFocus
                />
              </div>

              <label className="admin-checkbox-row" style={{ alignItems: 'flex-start' }}>
                <input
                  type="checkbox"
                  disabled={deleting}
                  checked={deleteConfirmed}
                  onChange={(e) => setDeleteConfirmed(e.target.checked)}
                  style={{ marginTop: 3 }}
                />
                <span style={{ fontSize: '0.8rem', lineHeight: 1.4 }}>
                  I confirm this cancelled invoice is an erroneous/test record with no payment, refund, tax reporting, or statutory/accounting retention obligation, and I understand permanent deletion cannot be undone.
                </span>
              </label>

              <div className="admin-modal-footer">
                <button
                  type="button"
                  className="admin-btn admin-btn-outline admin-btn-sm"
                  disabled={deleting}
                  onClick={closeDeleteModal}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="admin-btn admin-btn-danger admin-btn-sm"
                  disabled={deleting}
                >
                  {deleting ? 'Deleting...' : 'Permanently Delete'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
