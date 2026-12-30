import React, { useEffect, useState, useCallback } from 'react';
import { Pencil, Save, X } from 'lucide-react';
import { adminApi } from './adminApi';
import { TAX_RATE_OPTIONS } from '../invoice/defaults';
import { formatIndianCurrency } from '../invoice/calculations';

export default function ProductsPage() {
  const [products, setProducts] = useState([]);
  const [editingProduct, setEditingProduct] = useState(null);
  const [rate, setRate] = useState('');
  const [taxRate, setTaxRate] = useState(0);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState({ type: '', text: '' });

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await adminApi.listProducts();
      setProducts(res.products || []);
    } catch (err) {
      setFeedback({ type: 'error', text: err.message });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const handleEdit = (p) => {
    setFeedback({ type: '', text: '' });
    setEditingProduct(p);
    setRate(p.rate === '' || p.rate === undefined ? '' : String(p.rate));
    setTaxRate(Number(p.taxRate ?? 0));
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!editingProduct || saving) return;
    setFeedback({ type: '', text: '' });

    if (rate !== '') {
      const r = Number(rate);
      if (!Number.isFinite(r) || r < 0) {
        setFeedback({ type: 'error', text: 'Selling rate must be a valid non-negative number.' });
        return;
      }
    }
    const t = Number(taxRate);
    if (!Number.isFinite(t) || t < 0 || t > 100) {
      setFeedback({ type: 'error', text: 'Tax rate must be between 0% and 100%.' });
      return;
    }

    setSaving(true);
    try {
      // Send ONLY permitted pricing fields (identities, HSN, units & stock are strictly locked)
      await adminApi.updateProduct(editingProduct.id, {
        rate: rate === '' ? null : Number(rate),
        taxRate: t
      });
      setFeedback({ type: 'success', text: `Pricing updated for ${editingProduct.name}.` });
      setEditingProduct(null);
      await load();
    } catch (err) {
      setFeedback({ type: 'error', text: err.message });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div>
      {feedback.text && (
        <div className={`admin-banner admin-banner-${feedback.type}`}>{feedback.text}</div>
      )}

      {editingProduct && (
        <div className="admin-card">
          <div className="admin-card-header">
            <h2 className="admin-card-title">Edit Pricing — {editingProduct.name}</h2>
            <button
              type="button"
              className="admin-btn admin-btn-outline admin-btn-sm"
              disabled={saving}
              onClick={() => setEditingProduct(null)}
            >
              <X size={14} /> Cancel
            </button>
          </div>
          <form onSubmit={handleSubmit} className="admin-form-grid">
            <div className="admin-field">
              <label className="admin-label">Product Name (fixed)</label>
              <input className="admin-input" disabled value={editingProduct.name} />
            </div>
            <div className="admin-field">
              <label className="admin-label">Description (fixed)</label>
              <input className="admin-input" disabled value={editingProduct.description || '-'} />
            </div>
            <div className="admin-field">
              <label className="admin-label">HSN Code (fixed)</label>
              <input className="admin-input" disabled value={editingProduct.hsn || ''} />
            </div>
            <div className="admin-field">
              <label className="admin-label">Unit &amp; Current Stock (read-only)</label>
              <input
                className="admin-input"
                disabled
                value={`${editingProduct.stockQtyDisplay ?? '0.000'} ${editingProduct.unit}`}
              />
            </div>
            <div className="admin-field">
              <label className="admin-label">Default Selling Rate (₹ per KGS)</label>
              <input
                type="number"
                step="any"
                min="0"
                className="admin-input"
                placeholder="Leave blank to enter per invoice"
                value={rate}
                onChange={(e) => setRate(e.target.value)}
              />
            </div>
            <div className="admin-field">
              <label className="admin-label">Default GST Rate</label>
              <select
                className="admin-select"
                value={taxRate}
                onChange={(e) => setTaxRate(Number(e.target.value))}
              >
                {TAX_RATE_OPTIONS.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
              </select>
            </div>
            <div className="admin-field-full">
              <button type="submit" className="admin-btn admin-btn-primary" disabled={saving}>
                <Save size={15} /> {saving ? 'Saving...' : 'Save Pricing'}
              </button>
            </div>
          </form>
        </div>
      )}

      <div className="admin-card">
        <div className="admin-card-header">
          <h2 className="admin-card-title">Fixed Products &amp; Pricing ({products.length})</h2>
        </div>

        <p style={{ fontSize: '0.82rem', color: '#667166', marginBottom: '0.85rem' }}>
          The five approved product identities, HSN codes, and KGS units are fixed. Only default selling rates and GST rates can be updated here. Manage inventory quantities in <strong>Stock Management</strong>.
        </p>

        {loading ? (
          <p style={{ fontSize: '0.88rem', color: '#667166' }}>Loading products...</p>
        ) : (
          <div className="admin-table-wrap">
            <table className="admin-table">
              <thead>
                <tr>
                  <th>Product Name</th>
                  <th>Description</th>
                  <th>HSN</th>
                  <th>Unit</th>
                  <th style={{ textAlign: 'right' }}>Current Stock</th>
                  <th>Default Rate</th>
                  <th>Tax Rate</th>
                  <th>Action</th>
                </tr>
              </thead>
              <tbody>
                {products.map((p) => {
                  const isNeg = Number(p.stockQty ?? 0) < 0;
                  return (
                    <tr key={p.id}>
                      <td><strong>{p.name}</strong></td>
                      <td>{p.description || '-'}</td>
                      <td>{p.hsn}</td>
                      <td>{p.unit}</td>
                      <td style={{ textAlign: 'right' }} className={isNeg ? 'admin-stock-neg' : undefined}>
                        {p.stockQtyDisplay ?? '0.000'}
                      </td>
                      <td>{p.rate === '' || p.rate === undefined ? '-' : formatIndianCurrency(p.rate)}</td>
                      <td>{p.taxRate}%</td>
                      <td>
                        <button
                          type="button"
                          className="admin-btn admin-btn-outline admin-btn-sm"
                          onClick={() => handleEdit(p)}
                          title="Edit Rate & GST"
                        >
                          <Pencil size={13} /> Edit Pricing
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
