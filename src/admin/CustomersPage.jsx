import React, { useEffect, useState, useCallback } from 'react';
import { Plus, Pencil, Trash2, Save, X } from 'lucide-react';
import { adminApi } from './adminApi';
import { INDIAN_STATES } from '../invoice/defaults';

const EMPTY_FORM = {
  name: '',
  address: '',
  placeOfSupply: 'Andhra Pradesh',
  mobile: '',
  gstin: ''
};

export default function CustomersPage() {
  const [customers, setCustomers] = useState([]);
  const [q, setQ] = useState('');
  const [editingId, setEditingId] = useState(null);
  const [form, setForm] = useState(EMPTY_FORM);
  const [showForm, setShowForm] = useState(false);
  const [feedback, setFeedback] = useState({ type: '', text: '' });

  const load = useCallback(async () => {
    try {
      const res = await adminApi.listCustomers(q);
      setCustomers(res.customers || []);
    } catch (err) {
      setFeedback({ type: 'error', text: err.message });
    }
  }, [q]);

  useEffect(() => {
    load();
  }, [load]);

  const handleSubmit = async (e) => {
    e.preventDefault();
    setFeedback({ type: '', text: '' });
    try {
      if (editingId) {
        await adminApi.updateCustomer(editingId, form);
        setFeedback({ type: 'success', text: 'Customer updated.' });
      } else {
        await adminApi.createCustomer(form);
        setFeedback({ type: 'success', text: 'Customer added.' });
      }
      setShowForm(false);
      setEditingId(null);
      setForm(EMPTY_FORM);
      load();
    } catch (err) {
      setFeedback({ type: 'error', text: err.message });
    }
  };

  const handleEdit = (c) => {
    setEditingId(c.id);
    setForm({
      name: c.name || '',
      address: c.address || '',
      placeOfSupply: c.placeOfSupply || 'Andhra Pradesh',
      mobile: c.mobile || '',
      gstin: c.gstin || ''
    });
    setShowForm(true);
  };

  const handleDelete = async (c) => {
    if (!window.confirm(`Remove customer "${c.name}" from directory?`)) return;
    try {
      await adminApi.deleteCustomer(c.id);
      setFeedback({ type: 'success', text: 'Customer removed.' });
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
            <h2 className="admin-card-title">{editingId ? 'Edit Customer' : 'Add Customer'}</h2>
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
              <label className="admin-label">Customer / Dealer Name *</label>
              <input
                className="admin-input"
                required
                value={form.name}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
              />
            </div>
            <div className="admin-field">
              <label className="admin-label">Mobile Number</label>
              <input
                className="admin-input"
                value={form.mobile}
                onChange={(e) => setForm({ ...form, mobile: e.target.value })}
              />
            </div>
            <div className="admin-field">
              <label className="admin-label">Place of Supply</label>
              <select
                className="admin-select"
                value={form.placeOfSupply}
                onChange={(e) => setForm({ ...form, placeOfSupply: e.target.value })}
              >
                {INDIAN_STATES.map((st) => <option key={st} value={st}>{st}</option>)}
              </select>
            </div>
            <div className="admin-field">
              <label className="admin-label">GSTIN (optional)</label>
              <input
                className="admin-input"
                value={form.gstin}
                onChange={(e) => setForm({ ...form, gstin: e.target.value.toUpperCase() })}
              />
            </div>
            <div className="admin-field admin-field-full">
              <label className="admin-label">Complete Address</label>
              <textarea
                className="admin-textarea"
                value={form.address}
                onChange={(e) => setForm({ ...form, address: e.target.value })}
              />
            </div>
            <div className="admin-field-full">
              <button type="submit" className="admin-btn admin-btn-primary">
                <Save size={15} /> Save Customer
              </button>
            </div>
          </form>
        </div>
      )}

      <div className="admin-card">
        <div className="admin-card-header">
          <h2 className="admin-card-title">Customers & Dealers ({customers.length})</h2>
          <div className="admin-actions-row">
            <input
              type="text"
              className="admin-input"
              style={{ width: 220 }}
              placeholder="Search customers..."
              value={q}
              onChange={(e) => setQ(e.target.value)}
            />
            <button
              type="button"
              className="admin-btn admin-btn-primary admin-btn-sm"
              onClick={() => { setEditingId(null); setForm(EMPTY_FORM); setShowForm(true); }}
            >
              <Plus size={14} /> Add Customer
            </button>
          </div>
        </div>

        {customers.length === 0 ? (
          <p style={{ color: '#667166', fontSize: '0.88rem' }}>
            No saved customers yet. Customers are also added automatically when you create an invoice.
          </p>
        ) : (
          <div className="admin-table-wrap">
            <table className="admin-table">
              <thead>
                <tr>
                  <th>Name</th>
                  <th>Mobile</th>
                  <th>Place of Supply</th>
                  <th>GSTIN</th>
                  <th>Address</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {customers.map((c) => (
                  <tr key={c.id}>
                    <td><strong>{c.name}</strong></td>
                    <td>{c.mobile || '-'}</td>
                    <td>{c.placeOfSupply}</td>
                    <td>{c.gstin || '-'}</td>
                    <td style={{ maxWidth: 280 }}>{c.address || '-'}</td>
                    <td>
                      <div className="admin-actions-row">
                        <button type="button" className="admin-btn-icon" onClick={() => handleEdit(c)} title="Edit">
                          <Pencil size={14} />
                        </button>
                        <button type="button" className="admin-btn-icon" onClick={() => handleDelete(c)} title="Delete">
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
