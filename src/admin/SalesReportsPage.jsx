import React, { useEffect, useState, useMemo } from 'react';
import { Download } from 'lucide-react';
import { adminApi } from './adminApi';
import { formatIndianCurrency } from '../invoice/calculations';
import { triggerBlobDownload } from './shareInvoice';

export default function SalesReportsPage() {
  const [invoices, setInvoices] = useState([]);
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    adminApi
      .listInvoices()
      .then((res) => setInvoices((res.invoices || []).filter((i) => i.status !== 'cancelled')))
      .catch((err) => setError(err.message))
      .finally(() => setLoading(false));
  }, []);

  const filtered = useMemo(() => {
    return invoices.filter((inv) => {
      if (fromDate && inv.invoiceDate < fromDate) return false;
      if (toDate && inv.invoiceDate > toDate) return false;
      return true;
    });
  }, [invoices, fromDate, toDate]);

  const metrics = useMemo(() => {
    let totalSales = 0;
    let totalTaxable = 0;
    let totalTax = 0;
    let totalReceived = 0;
    const byMonth = new Map();
    const byCustomer = new Map();
    const byProduct = new Map();

    for (const inv of filtered) {
      const grand = inv.totals?.grandTotal || 0;
      const taxable = inv.totals?.totalTaxable || 0;
      const tax = inv.totals?.totalTax || 0;
      const recv = inv.receivedAmount || 0;
      totalSales += grand;
      totalTaxable += taxable;
      totalTax += tax;
      totalReceived += recv;

      const monthKey = (inv.invoiceDate || 'Unknown').slice(0, 7);
      const m = byMonth.get(monthKey) || { month: monthKey, count: 0, sales: 0, received: 0 };
      m.count += 1;
      m.sales += grand;
      m.received += recv;
      byMonth.set(monthKey, m);

      const custKey = inv.billTo?.name || 'Unknown';
      const c = byCustomer.get(custKey) || { name: custKey, count: 0, sales: 0, received: 0 };
      c.count += 1;
      c.sales += grand;
      c.received += recv;
      byCustomer.set(custKey, c);

      for (const item of inv.items || []) {
        const pKey = `${item.name || 'Item'} (${item.unit || 'KGS'})`;
        const p = byProduct.get(pKey) || { name: item.name || 'Item', unit: item.unit || 'KGS', qty: 0, sales: 0 };
        const q = Number(item.quantity) || 0;
        const r = Number(item.rate) || 0;
        const t = Number(item.taxRate) || 0;
        p.qty += q;
        p.sales += q * r * (1 + t / 100);
        byProduct.set(pKey, p);
      }
    }

    return {
      totalSales,
      totalTaxable,
      totalTax,
      totalReceived,
      totalPending: Math.max(0, totalSales - totalReceived),
      byMonth: Array.from(byMonth.values()).sort((a, b) => b.month.localeCompare(a.month)),
      byCustomer: Array.from(byCustomer.values()).sort((a, b) => b.sales - a.sales),
      byProduct: Array.from(byProduct.values()).sort((a, b) => b.sales - a.sales)
    };
  }, [filtered]);

  const handleExportCsv = () => {
    const header = ['Invoice No', 'Date', 'Due Date', 'Customer', 'Place of Supply', 'Taxable Value', 'Tax', 'Grand Total', 'Received', 'Pending', 'Status'];
    const rows = filtered.map((inv) => [
      inv.invoiceNumber,
      inv.invoiceDate,
      inv.dueDate,
      inv.billTo?.name || '',
      inv.billTo?.placeOfSupply || '',
      inv.totals?.totalTaxable ?? 0,
      inv.totals?.totalTax ?? 0,
      inv.totals?.grandTotal ?? 0,
      inv.receivedAmount ?? 0,
      inv.totals?.balanceDue ?? 0,
      inv.status
    ]);
    const csv = [header, ...rows]
      .map((r) => r.map((v) => `"${String(v ?? '').replace(/"/g, '""')}"`).join(','))
      .join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    triggerBlobDownload(blob, `SR_Sales_Report_${new Date().toISOString().slice(0, 10)}.csv`);
  };

  return (
    <div>
      {error && <div className="admin-banner admin-banner-error">{error}</div>}

      <div className="admin-card">
        <div className="admin-card-header">
          <h2 className="admin-card-title">Sales Report Filter</h2>
          <button
            type="button"
            className="admin-btn admin-btn-outline admin-btn-sm"
            disabled={filtered.length === 0}
            onClick={handleExportCsv}
          >
            <Download size={14} /> Export CSV
          </button>
        </div>
        <div className="admin-filter-bar" style={{ marginBottom: 0 }}>
          <div className="admin-field">
            <label className="admin-label">From Date</label>
            <input type="date" className="admin-input" value={fromDate} onChange={(e) => setFromDate(e.target.value)} />
          </div>
          <div className="admin-field">
            <label className="admin-label">To Date</label>
            <input type="date" className="admin-input" value={toDate} onChange={(e) => setToDate(e.target.value)} />
          </div>
          {(fromDate || toDate) && (
            <button
              type="button"
              className="admin-btn admin-btn-outline admin-btn-sm"
              onClick={() => { setFromDate(''); setToDate(''); }}
            >
              Clear Dates
            </button>
          )}
        </div>
      </div>

      <div className="admin-stats-grid">
        <div className="admin-stat-card">
          <div className="admin-stat-label">Total Invoices</div>
          <div className="admin-stat-value">{filtered.length}</div>
        </div>
        <div className="admin-stat-card">
          <div className="admin-stat-label">Total Sales</div>
          <div className="admin-stat-value">{formatIndianCurrency(metrics.totalSales)}</div>
        </div>
        <div className="admin-stat-card">
          <div className="admin-stat-label">Received Amount</div>
          <div className="admin-stat-value">{formatIndianCurrency(metrics.totalReceived)}</div>
        </div>
        <div className="admin-stat-card">
          <div className="admin-stat-label">Pending Amount</div>
          <div className="admin-stat-value">{formatIndianCurrency(metrics.totalPending)}</div>
        </div>
      </div>

      {loading ? (
        <p style={{ fontSize: '0.88rem', color: '#667166' }}>Generating report from stored invoices...</p>
      ) : filtered.length === 0 ? (
        <div className="admin-card">
          <p style={{ fontSize: '0.88rem', color: '#667166' }}>
            No stored invoices found in the selected date range. Sales figures appear automatically as real invoices are saved.
          </p>
        </div>
      ) : (
        <div className="admin-form-grid">
          <div className="admin-card">
            <h2 className="admin-card-title" style={{ marginBottom: '0.75rem' }}>Monthly Summary</h2>
            <div className="admin-table-wrap">
              <table className="admin-table">
                <thead>
                  <tr><th>Month</th><th>Invoices</th><th>Sales</th><th>Received</th></tr>
                </thead>
                <tbody>
                  {metrics.byMonth.map((m) => (
                    <tr key={m.month}>
                      <td><strong>{m.month}</strong></td>
                      <td>{m.count}</td>
                      <td>{formatIndianCurrency(m.sales)}</td>
                      <td>{formatIndianCurrency(m.received)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          <div className="admin-card">
            <h2 className="admin-card-title" style={{ marginBottom: '0.75rem' }}>Customer Summary</h2>
            <div className="admin-table-wrap">
              <table className="admin-table">
                <thead>
                  <tr><th>Customer</th><th>Invoices</th><th>Sales</th><th>Pending</th></tr>
                </thead>
                <tbody>
                  {metrics.byCustomer.map((c) => (
                    <tr key={c.name}>
                      <td><strong>{c.name}</strong></td>
                      <td>{c.count}</td>
                      <td>{formatIndianCurrency(c.sales)}</td>
                      <td>{formatIndianCurrency(Math.max(0, c.sales - c.received))}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          <div className="admin-card admin-field-full">
            <h2 className="admin-card-title" style={{ marginBottom: '0.75rem' }}>Product-Wise Sales</h2>
            <div className="admin-table-wrap">
              <table className="admin-table">
                <thead>
                  <tr><th>Product</th><th>Total Quantity</th><th>Sales Value</th></tr>
                </thead>
                <tbody>
                  {metrics.byProduct.map((p) => (
                    <tr key={`${p.name}-${p.unit}`}>
                      <td><strong>{p.name}</strong></td>
                      <td>{p.qty} {p.unit}</td>
                      <td>{formatIndianCurrency(p.sales)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
