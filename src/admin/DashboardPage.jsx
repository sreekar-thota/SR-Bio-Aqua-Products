import React, { useEffect, useState } from 'react';
import { FilePlus2, Eye, ArrowRight } from 'lucide-react';
import { adminApi } from './adminApi';
import { formatIndianCurrency, formatInvoiceDate } from '../invoice/calculations';

export default function DashboardPage({ onNavigate }) {
  const [invoices, setInvoices] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    adminApi
      .listInvoices()
      .then((res) => setInvoices(res.invoices || []))
      .catch((err) => setError(err.message))
      .finally(() => setLoading(false));
  }, []);

  const activeInvoices = invoices.filter((i) => i.status !== 'cancelled');
  const totalBilled = activeInvoices.reduce((s, i) => s + (i.totals?.grandTotal || 0), 0);
  const totalReceived = activeInvoices.reduce((s, i) => s + (i.receivedAmount || 0), 0);
  const totalOutstanding = Math.max(0, totalBilled - totalReceived);

  const recent = invoices.slice(0, 6);

  return (
    <div>
      {error && <div className="admin-banner admin-banner-error">{error}</div>}

      <div className="admin-stats-grid">
        <div className="admin-stat-card">
          <div className="admin-stat-label">Total Invoices</div>
          <div className="admin-stat-value">{activeInvoices.length}</div>
        </div>
        <div className="admin-stat-card">
          <div className="admin-stat-label">Total Sales</div>
          <div className="admin-stat-value">{formatIndianCurrency(totalBilled)}</div>
        </div>
        <div className="admin-stat-card">
          <div className="admin-stat-label">Received Amount</div>
          <div className="admin-stat-value">{formatIndianCurrency(totalReceived)}</div>
        </div>
        <div className="admin-stat-card">
          <div className="admin-stat-label">Pending Amount</div>
          <div className="admin-stat-value">{formatIndianCurrency(totalOutstanding)}</div>
        </div>
      </div>

      <div className="admin-card">
        <div className="admin-card-header">
          <h2 className="admin-card-title">Recent Invoices</h2>
          <div className="admin-actions-row">
            <button
              type="button"
              className="admin-btn admin-btn-outline admin-btn-sm"
              onClick={() => onNavigate('/admin/invoices')}
            >
              <span>View All</span>
              <ArrowRight size={14} />
            </button>
            <button
              type="button"
              className="admin-btn admin-btn-primary admin-btn-sm"
              onClick={() => onNavigate('/admin/invoices/new')}
            >
              <FilePlus2 size={14} />
              <span>Create Invoice</span>
            </button>
          </div>
        </div>

        {loading ? (
          <p style={{ fontSize: '0.88rem', color: '#667166' }}>Loading dashboard...</p>
        ) : recent.length === 0 ? (
          <div style={{ padding: '1.5rem 0', textAlign: 'center', color: '#667166', fontSize: '0.9rem' }}>
            <p style={{ marginBottom: '0.85rem' }}>No invoices created yet.</p>
            <button
              type="button"
              className="admin-btn admin-btn-primary"
              onClick={() => onNavigate('/admin/invoices/new')}
            >
              <FilePlus2 size={16} />
              <span>Create Your First Invoice</span>
            </button>
          </div>
        ) : (
          <div className="admin-table-wrap">
            <table className="admin-table">
              <thead>
                <tr>
                  <th>Invoice No.</th>
                  <th>Customer</th>
                  <th>Date</th>
                  <th>Total</th>
                  <th>Payment</th>
                  <th>Status</th>
                  <th>Action</th>
                </tr>
              </thead>
              <tbody>
                {recent.map((inv) => (
                  <tr key={inv.id}>
                    <td><strong>{inv.invoiceNumber}</strong></td>
                    <td>{inv.billTo?.name}</td>
                    <td>{formatInvoiceDate(inv.invoiceDate)}</td>
                    <td>{formatIndianCurrency(inv.totals?.grandTotal || 0)}</td>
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
                      <button
                        type="button"
                        className="admin-btn admin-btn-outline admin-btn-sm"
                        onClick={() => onNavigate(`/admin/invoices/${inv.id}`)}
                      >
                        <Eye size={13} />
                        <span>View</span>
                      </button>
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
