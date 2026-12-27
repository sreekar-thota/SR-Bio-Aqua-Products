import React, { useEffect, useState, useCallback } from 'react';
import { Plus, Pencil, Trash2, Save, X } from 'lucide-react';
import { adminApi } from './adminApi';
import { UNIT_OPTIONS, TAX_RATE_OPTIONS } from '../invoice/defaults';
import { formatIndianCurrency } from '../invoice/calculations';

const EMPTY_FORM = {
  name: '',
  description: '',
  hsn: '',
  unit: 'KGS',
  rate: '',
  taxRate: 0
};

export default function ProductsPage() {
  const [products, setProducts] = useState([]);
  const [showForm, setShowForm] = useState(false);
  const [editingId, setEditingId] = useState(null);
  const [form, setForm] = useState(EMPTY_FORM);
  const [loading, setLoading] = useState(true);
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

  const handleSubmit = async (e) => {
    e.preventDefault();
    setFeedback({ type: '', text: '' });
    try {
      if (editingId) {
        await adminApi.updateProduct(editingId, form);
        setFeedback({ type: 'success', text: 'Product updated.' });
      } else {
        await adminApi.createProduct(form);
        setFeedback({ type: 'success', text: 'Product added.' });
      }
      setShowForm(false);
      setEditingId(null);
      setForm(EMPTY_FORM);
      load();
    } catch (err) {
      setFeedback({ type: 'error', text: err.message });
    }
  };

  const handleEdit = (p) => {
    setEditingId(p.id);
    setForm({
      name: p.name || '',
      description: p.description || '',
      hsn: p.hsn || '',
      unit: p.unit || 'KGS',
      rate: p.rate === '' || p.rate === undefined ? '' : p.rate,
      taxRate: p.taxRate ?? 0
    });
    setShowForm(true);
  };

  const handleDelete = async (p) => {
    if (!window.confirm(`Delete "${p.name}" from invoice products?`)) return;
    try {
      await adminApi.deleteProduct(p.id);
      setFeedback({ type: 'success', text: 'Product removed.' });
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

      {showForm && (
        <div className="admin-card">
          <div className="admin-card-header">
            <h2 className="admin-card-title">{editingId ? 'Edit Product & Pricing' : 'Add Product'}</h2>
            <button
              type="button"
              className="admin-btn admin-btn-outline admin-btn-sm"
              onClick={() => { setShowForm(false); setEditingId(null); setForm(EMPTY_FORM); }}
            >
              <X size={14} /> Cancel
            </button>
          </div>
          <form onSubmit={handleSubmit} className="admin-form-grid">
            <div className="admin-field">
              <label className="admin-label">Product Name *</label>
              <input
                className="admin-input"
                required
                value={form.name}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
              />
            </div>
            <div className="admin-field">
              <label className="admin-label">Secondary Description (appears under name)</label>
              <input
                className="admin-input"
                value={form.description}
                onChange={(e) => setForm({ ...form, description: e.target.value })}
              />
            </div>
            <div className="admin-field">
              <label className="admin-label">Default HSN Code (confirm before issuing)</label>
              <input
                className="admin-input"
                placeholder="e.g. 23099090"
                value={form.hsn}
                onChange={(e) => setForm({ ...form, hsn: e.target.value })}
              />
            </div>
            <div className="admin-field">
              <label className="admin-label">Default Unit</label>
              <select
                className="admin-select"
                value={form.unit}
                onChange={(e) => setForm({ ...form, unit: e.target.value })}
              >
                {UNIT_OPTIONS.map((u) => <option key={u} value={u}>{u}</option>)}
              </select>
            </div>
            <div className="admin-field">
              <label className="admin-label">Default Rate (₹ per unit)</label>
              <input
                type="number"
                step="any"
                min="0"
                className="admin-input"
                placeholder="Leave blank to enter per invoice"
                value={form.rate}
                onChange={(e) => setForm({ ...form, rate: e.target.value })}
              />
            </div>
            <div className="admin-field">
              <label className="admin-label">Default Tax Rate</label>
              <select
                className="admin-select"
                value={form.taxRate}
                onChange={(e) => setForm({ ...form, taxRate: Number(e.target.value) })}
              >
                {TAX_RATE_OPTIONS.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
              </select>
            </div>
            <div className="admin-field-full">
              <button type="submit" className="admin-btn admin-btn-primary">
                <Save size={15} /> Save Product
              </button>
            </div>
          </form>
        </div>
      )}

      <div className="admin-card">
        <div className="admin-card-header">
          <h2 className="admin-card-title">Invoice Products &amp; Pricing ({products.length})</h2>
          <button
            type="button"
            className="admin-btn admin-btn-primary admin-btn-sm"
            onClick={() => { setEditingId(null); setForm(EMPTY_FORM); setShowForm(true); }}
          >
            <Plus size={14} /> Add Product
          </button>
        </div>

        <p style={{ fontSize: '0.82rem', color: '#667166', marginBottom: '0.85rem' }}>
          Changes here update only the invoice builder presets — the public website product catalogue remains untouched.
        </p>

        {loading ? (
          <p style={{ fontSize: '0.88rem', color: '#667166' }}>Loading products...</p>
        ) : products.length === 0 ? (
          <p style={{ fontSize: '0.88rem', color: '#667166' }}>No products configured yet.</p>
        ) : (
          <div className="admin-table-wrap">
            <table className="admin-table">
              <thead>
                <tr>
                  <th>Product Name</th>
                  <th>Description</th>
                  <th>HSN</th>
                  <th>Unit</th>
                  <th>Default Rate</th>
                  <th>Tax Rate</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {products.map((p) => (
                  <tr key={p.id}>
                    <td><strong>{p.name}</strong></td>
                    <td>{p.description || '-'}</td>
                    <td>{p.hsn || <span style={{ color: '#8f6b00' }}>Not set</span>}</td>
                    <td>{p.unit}</td>
                    <td>{p.rate === '' || p.rate === undefined ? '-' : formatIndianCurrency(p.rate)}</td>
                    <td>{p.taxRate}%</td>
                    <td>
                      <div className="admin-actions-row">
                        <button type="button" className="admin-btn-icon" onClick={() => handleEdit(p)} title="Edit">
                          <Pencil size={14} />
                        </button>
                        <button type="button" className="admin-btn-icon" onClick={() => handleDelete(p)} title="Delete" style={{ color: '#8f1d1d' }}>
                          <Trash2 size={14} />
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
