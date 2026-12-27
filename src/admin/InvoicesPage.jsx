import React, { useEffect, useState, useCallback } from 'react';
import { Eye, Download, Share2, Search, FilePlus2 } from 'lucide-react';
import { adminApi } from './adminApi';
import { downloadInvoicePdf, shareInvoiceViaWhatsApp } from './shareInvoice';
import { formatIndianCurrency, formatInvoiceDate } from '../invoice/calculations';

export default function InvoicesPage({ onNavigate }) {
  const [invoices, setInvoices] = useState([]);
  const [settings, setSettings] = useState(null);
  const [q, setQ] = useState('');
  const [dateFilter, setDateFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [loading, setLoading] = useState(true);
  const [feedback, setFeedback] = useState({ type: '', text: '' });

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
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
