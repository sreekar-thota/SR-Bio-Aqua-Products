import React, { useEffect, useState } from 'react';
import { Download, Printer } from 'lucide-react';
import { adminApi } from './adminApi';
import InvoiceSheet from '../invoice/InvoiceSheet';
import { downloadInvoicePdf } from './shareInvoice';

export default function SharedInvoicePage({ token }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    adminApi
      .getSharedInvoice(token)
      .then((res) => setData(res))
      .catch((err) => setError(err.message))
      .finally(() => setLoading(false));
  }, [token]);

  if (loading) {
    return (
      <div className="shared-inv-screen" style={{ textAlign: 'center', paddingTop: '4rem' }}>
        <p style={{ color: '#17391c' }}>Loading invoice...</p>
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className="shared-inv-screen">
        <div className="shared-inv-bar">
          <strong style={{ color: '#8f1d1d' }}>{error || 'Invoice link is unavailable.'}</strong>
        </div>
      </div>
    );
  }

  return (
    <div className="shared-inv-screen">
      <div className="shared-inv-bar admin-no-print">
        <div>
          <strong style={{ color: '#17391c' }}>
            Invoice #{data.invoice.invoiceNumber} — {data.settings.companyName}
          </strong>
          {data.expiresAt && (
            <div style={{ fontSize: '0.78rem', color: '#667166' }}>
              Link expires: {new Date(data.expiresAt).toLocaleDateString('en-IN')}
            </div>
          )}
        </div>
        <div className="admin-actions-row">
          <button
            type="button"
            className="admin-btn admin-btn-outline admin-btn-sm"
            onClick={() => window.print()}
          >
            <Printer size={14} /> Print
          </button>
          <button
            type="button"
            className="admin-btn admin-btn-primary admin-btn-sm"
            onClick={() => downloadInvoicePdf(data.invoice, data.settings)}
          >
            <Download size={14} /> Download PDF
          </button>
        </div>
      </div>

      <div className="preview-stage">
        <div className="preview-scale-wrap">
          <InvoiceSheet invoice={data.invoice} settings={data.settings} />
        </div>
      </div>
    </div>
  );
}
