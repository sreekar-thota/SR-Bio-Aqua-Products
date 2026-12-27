import React, { useEffect, useState } from 'react';
import { Save, AlertTriangle } from 'lucide-react';
import { adminApi } from './adminApi';
import { INDIAN_STATES } from '../invoice/defaults';

export default function SettingsPage() {
  const [settings, setSettings] = useState(null);
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState({ type: '', text: '' });

  useEffect(() => {
    adminApi
      .getSettings()
      .then((res) => setSettings(res.settings))
      .catch((err) => setFeedback({ type: 'error', text: err.message }));
  }, []);

  const handleSave = async (e) => {
    e.preventDefault();
    setSaving(true);
    setFeedback({ type: '', text: '' });
    try {
      const res = await adminApi.saveSettings(settings);
      setSettings(res.settings);
      setFeedback({ type: 'success', text: 'Company and invoice settings saved.' });
    } catch (err) {
      setFeedback({ type: 'error', text: err.message });
    } finally {
      setSaving(false);
    }
  };

  if (!settings) {
    return <p style={{ fontSize: '0.88rem', color: '#667166' }}>Loading settings...</p>;
  }

  const update = (key, value) => setSettings((prev) => ({ ...prev, [key]: value }));

  return (
    <form onSubmit={handleSave}>
      {feedback.text && (
        <div className={`admin-banner admin-banner-${feedback.type}`}>{feedback.text}</div>
      )}

      <div className="admin-banner admin-banner-warning">
        <AlertTriangle size={16} style={{ flexShrink: 0, marginTop: 2 }} />
        <span>
          Default values below are copied verbatim from the reference eBook invoice. Please verify all bank details, IFSC code, account number, UPI ID, and static terms with the business owner before issuing production invoices.
        </span>
      </div>

      <div className="admin-card">
        <h2 className="admin-card-title" style={{ marginBottom: '0.85rem' }}>Company Details</h2>
        <div className="admin-form-grid">
          <div className="admin-field">
            <label className="admin-label">Company Name</label>
            <input className="admin-input" value={settings.companyName} onChange={(e) => update('companyName', e.target.value)} />
          </div>
          <div className="admin-field">
            <label className="admin-label">GSTIN</label>
            <input className="admin-input" value={settings.gstin} onChange={(e) => update('gstin', e.target.value)} />
          </div>
          <div className="admin-field">
            <label className="admin-label">Address Line 1</label>
            <input className="admin-input" value={settings.addressLine1} onChange={(e) => update('addressLine1', e.target.value)} />
          </div>
          <div className="admin-field">
            <label className="admin-label">Address Line 2</label>
            <input className="admin-input" value={settings.addressLine2} onChange={(e) => update('addressLine2', e.target.value)} />
          </div>
          <div className="admin-field">
            <label className="admin-label">Seller State (for CGST/SGST vs IGST)</label>
            <select className="admin-select" value={settings.state} onChange={(e) => update('state', e.target.value)}>
              {INDIAN_STATES.map((st) => <option key={st} value={st}>{st}</option>)}
            </select>
          </div>
          <div className="admin-field">
            <label className="admin-label">Mobile Number</label>
            <input className="admin-input" value={settings.mobile} onChange={(e) => update('mobile', e.target.value)} />
          </div>
          <div className="admin-field">
            <label className="admin-label">Email Address</label>
            <input className="admin-input" value={settings.email} onChange={(e) => update('email', e.target.value)} />
          </div>
          <div className="admin-field">
            <label className="admin-label">Website</label>
            <input className="admin-input" value={settings.website} onChange={(e) => update('website', e.target.value)} />
          </div>
        </div>
      </div>

      <div className="admin-card">
        <h2 className="admin-card-title" style={{ marginBottom: '0.85rem' }}>Bank & Payment QR Details</h2>
        <div className="admin-form-grid">
          <div className="admin-field">
            <label className="admin-label">Account Holder Name</label>
            <input className="admin-input" value={settings.bankAccountHolder} onChange={(e) => update('bankAccountHolder', e.target.value)} />
          </div>
          <div className="admin-field">
            <label className="admin-label">IFSC Code</label>
            <input className="admin-input" value={settings.bankIfsc} onChange={(e) => update('bankIfsc', e.target.value)} />
          </div>
          <div className="admin-field">
            <label className="admin-label">Account Number</label>
            <input className="admin-input" value={settings.bankAccountNo} onChange={(e) => update('bankAccountNo', e.target.value)} />
          </div>
          <div className="admin-field">
            <label className="admin-label">Bank Name</label>
            <input className="admin-input" value={settings.bankName} onChange={(e) => update('bankName', e.target.value)} />
          </div>
          <div className="admin-field">
            <label className="admin-label">UPI ID</label>
            <input className="admin-input" value={settings.upiId} onChange={(e) => update('upiId', e.target.value)} />
          </div>
          <div className="admin-field">
            <label className="admin-label">UPI Mobile Number</label>
            <input className="admin-input" value={settings.upiMobile} onChange={(e) => update('upiMobile', e.target.value)} />
          </div>
        </div>
      </div>

      <div className="admin-card">
        <h2 className="admin-card-title" style={{ marginBottom: '0.85rem' }}>Invoice Template Text & Numbering</h2>
        <div className="admin-form-grid">
          <div className="admin-field">
            <label className="admin-label">Next Invoice Number</label>
            <input type="number" min="1" className="admin-input" value={settings.nextInvoiceNumber} onChange={(e) => update('nextInvoiceNumber', e.target.value)} />
          </div>
          <div className="admin-field">
            <label className="admin-label">Invoice Prefix (optional)</label>
            <input className="admin-input" value={settings.invoicePrefix} onChange={(e) => update('invoicePrefix', e.target.value)} />
          </div>
          <div className="admin-field">
            <label className="admin-label">Default Due Days</label>
            <input type="number" min="0" className="admin-input" value={settings.defaultDueDays} onChange={(e) => update('defaultDueDays', e.target.value)} />
          </div>
          <div className="admin-field">
            <label className="admin-label">Default Place of Supply</label>
            <select className="admin-select" value={settings.defaultPlaceOfSupply} onChange={(e) => update('defaultPlaceOfSupply', e.target.value)}>
              {INDIAN_STATES.map((st) => <option key={st} value={st}>{st}</option>)}
            </select>
          </div>
          <div className="admin-field admin-field-full">
            <label className="admin-label">Terms and Conditions</label>
            <textarea className="admin-textarea" rows={5} value={settings.termsAndConditions} onChange={(e) => update('termsAndConditions', e.target.value)} />
          </div>
          <div className="admin-field admin-field-full">
            <label className="admin-label">Footer Note</label>
            <input className="admin-input" value={settings.footerNote} onChange={(e) => update('footerNote', e.target.value)} />
          </div>
          <div className="admin-field">
            <label className="admin-label">Authorised Signatory Line 1</label>
            <input className="admin-input" value={settings.signatoryLine1} onChange={(e) => update('signatoryLine1', e.target.value)} />
          </div>
          <div className="admin-field">
            <label className="admin-label">Authorised Signatory Line 2</label>
            <input className="admin-input" value={settings.signatoryLine2} onChange={(e) => update('signatoryLine2', e.target.value)} />
          </div>
        </div>
      </div>

      <button type="submit" className="admin-btn admin-btn-primary" disabled={saving}>
        <Save size={16} />
        <span>{saving ? 'Saving...' : 'Save Settings'}</span>
      </button>
    </form>
  );
}
