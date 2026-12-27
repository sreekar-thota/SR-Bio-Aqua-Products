import React, { useEffect, useState, useCallback } from 'react';
import { Eye, Save } from 'lucide-react';
import { adminApi } from './adminApi';
import { formatIndianCurrency, formatInvoiceDate } from '../invoice/calculations';

export default function PaymentsPage({ onNavigate }) {
  const [payments, setPayments] = useState([]);
  const [invoices, setInvoices] = useState([]);
  const [filter, setFilter] = useState('all'); // all | unpaid | partial | paid
  const [editingInvId, setEditingInvId] = useState(null);
  const [amountInput, setAmountInput] = useState('');
  const [modeInput, setModeInput] = useState('UPI');
  const [refInput, setRefInput] = useState('');
  const [feedback, setFeedback] = useState({ type: '', text: '' });
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await adminApi.listPayments();
      setPayments(res.payments || []);
      setInvoices(res.invoices || []);
    } catch (err) {
      setFeedback({ type: 'error', text: err.message });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const totalSales = invoices.reduce((s, i) => s + (i.totals?.grandTotal || 0), 0);
  const totalReceived = invoices.reduce((s, i) => s + (i.receivedAmount || 0), 0);
  const totalPending = Math.max(0, totalSales - totalReceived);

  const filteredInvoices = invoices.filter((inv) => {
    if (filter === 'all') return true;
    return String(inv.totals?.paymentStatus || 'unpaid').toLowerCase() === filter;
  });

  const handleSavePayment = async (invId) => {
    setFeedback({ type: '', text: '' });
    try {
      await adminApi.recordPayment(invId, Number(amountInput) || 0, {
        mode: modeInput,
        reference: refInput
      });
      setEditingInvId(null);
      setRefInput('');
      setFeedback({ type: 'success', text: 'Payment updated and logged.' });
      load();
    } catch (err) {
      setFeedback({ type: 'error', text: err.message });
    }
  };

  return (
    <div>
      {feedback.text && (
        <div className={`admin-banner admin-banner-${feedback.type}`}>{feedback.text}</div>
      )}

      <div className="admin-stats-grid" style={{ gridTemplateColumns: 'repeat(3, minmax(0, 1fr))' }}>
        <div className="admin-stat-card">
          <div className="admin-stat-label">Total Sales</div>
          <div className="admin-stat-value">{formatIndianCurrency(totalSales)}</div>
        </div>
        <div className="admin-stat-card">
          <div className="admin-stat-label">Received Amount</div>
          <div className="admin-stat-value">{formatIndianCurrency(totalReceived)}</div>
        </div>
        <div className="admin-stat-card">
          <div className="admin-stat-label">Pending Amount</div>
          <div className="admin-stat-value">{formatIndianCurrency(totalPending)}</div>
        </div>
      </div>

      <div className="admin-card">
        <div className="admin-card-header">
          <h2 className="admin-card-title">Invoice Payment Status</h2>
          <select
            className="admin-select"
            style={{ width: 'auto' }}
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
          >
            <option value="all">All Invoices</option>
            <option value="unpaid">Unpaid</option>
            <option value="partial">Partial</option>
            <option value="paid">Paid</option>
          </select>
        </div>

        {loading ? (
          <p style={{ fontSize: '0.88rem', color: '#667166' }}>Loading payment records...</p>
        ) : filteredInvoices.length === 0 ? (
          <p style={{ fontSize: '0.88rem', color: '#667166' }}>No matching invoice records yet.</p>
        ) : (
          <div className="admin-table-wrap">
            <table className="admin-table">
              <thead>
                <tr>
                  <th>Invoice No.</th>
                  <th>Customer</th>
                  <th>Date</th>
                  <th>Total</th>
                  <th>Received</th>
                  <th>Pending</th>
                  <th>Status</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {filteredInvoices.map((inv) => {
                  const isEditing = editingInvId === inv.id;
                  return (
                    <tr key={inv.id}>
                      <td><strong>{inv.invoiceNumber}</strong></td>
                      <td>{inv.billTo?.name}</td>
                      <td>{formatInvoiceDate(inv.invoiceDate)}</td>
                      <td>{formatIndianCurrency(inv.totals?.grandTotal || 0)}</td>
                      <td>
                        {isEditing ? (
                          <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
                            <input
                              type="number"
                              step="any"
                              min="0"
                              className="admin-input"
                              style={{ width: 95 }}
                              value={amountInput}
                              onChange={(e) => setAmountInput(e.target.value)}
                            />
                            <select
                              className="admin-select"
                              style={{ width: 85 }}
                              value={modeInput}
                              onChange={(e) => setModeInput(e.target.value)}
                            >
                              <option value="UPI">UPI</option>
                              <option value="Bank Transfer">Bank</option>
                              <option value="Cash">Cash</option>
                              <option value="Cheque">Cheque</option>
                            </select>
                            <input
                              className="admin-input"
                              style={{ width: 105 }}
                              placeholder="Ref / UTR"
                              value={refInput}
                              onChange={(e) => setRefInput(e.target.value)}
                            />
                          </div>
                        ) : (
                          formatIndianCurrency(inv.receivedAmount || 0)
                        )}
                      </td>
                      <td>{formatIndianCurrency(inv.totals?.balanceDue ?? 0)}</td>
                      <td>
                        <span className={`admin-badge admin-badge-${String(inv.totals?.paymentStatus || 'unpaid').toLowerCase()}`}>
                          {inv.totals?.paymentStatus || 'Unpaid'}
                        </span>
                      </td>
                      <td>
                        <div className="admin-actions-row">
                          {isEditing ? (
                            <>
                              <button
                                type="button"
                                className="admin-btn admin-btn-green admin-btn-sm"
                                onClick={() => handleSavePayment(inv.id)}
                              >
                                <Save size={13} /> Save
                              </button>
                              <button
                                type="button"
                                className="admin-btn admin-btn-outline admin-btn-sm"
                                onClick={() => setEditingInvId(null)}
                              >
                                Cancel
                              </button>
                            </>
                          ) : (
                            <>
                              <button
                                type="button"
                                className="admin-btn admin-btn-outline admin-btn-sm"
                                onClick={() => {
                                  setEditingInvId(inv.id);
                                  setAmountInput(String(inv.receivedAmount || 0));
                                }}
                              >
                                Update Payment
                              </button>
                              <button
                                type="button"
                                className="admin-btn-icon"
                                title="View Invoice"
                                onClick={() => onNavigate(`/admin/invoices/${inv.id}`)}
                              >
                                <Eye size={14} />
                              </button>
                            </>
                          )}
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

      <div className="admin-card">
        <h2 className="admin-card-title" style={{ marginBottom: '0.75rem' }}>Payment History Log</h2>
        {payments.length === 0 ? (
          <p style={{ fontSize: '0.88rem', color: '#667166' }}>No payment transactions recorded yet.</p>
        ) : (
          <div className="admin-table-wrap">
            <table className="admin-table">
              <thead>
                <tr>
                  <th>Date &amp; Time</th>
                  <th>Invoice</th>
                  <th>Customer</th>
                  <th>Change</th>
                  <th>New Total Received</th>
                  <th>Mode</th>
                  <th>Reference</th>
                  <th>By</th>
                </tr>
              </thead>
              <tbody>
                {payments.map((p) => (
                  <tr key={p.id}>
                    <td>{new Date(p.recordedAt).toLocaleString('en-IN')}</td>
                    <td><strong>{p.invoiceNumber}</strong></td>
                    <td>{p.customerName}</td>
                    <td>{formatIndianCurrency(p.amount)}</td>
                    <td>{formatIndianCurrency(p.newTotalReceived)}</td>
                    <td>{p.mode || '-'}</td>
                    <td>{p.reference || '-'}</td>
                    <td>{p.recordedBy}</td>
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
