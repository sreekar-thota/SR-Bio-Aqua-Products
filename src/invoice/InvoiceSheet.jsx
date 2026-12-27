import React, { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { INVOICE_SPEC } from './pdfLayoutSpec';
import { INVOICE_ASSET_URLS } from './invoiceAssets';
import {
  calculateInvoice,
  formatIndianNumber,
  formatInvoiceDate,
  formatQuantity,
  formatRatePercent,
  buildUpiPaymentUri
} from './calculations';
import './invoice.css';

/**
 * Exact A4 visual replica of the reference SR Bio Aqua Products invoice.
 * Used identically for live Preview AND A4 browser printing (@media print).
 * Coordinates use exact `pt` dimensions from `pdfLayoutSpec.js`.
 */
export default function InvoiceSheet({ invoice, settings }) {
  const calc = calculateInvoice(invoice, settings?.state || 'Andhra Pradesh');
  const upiUri = buildUpiPaymentUri(settings, calc.grandTotal);
  const [qrDataUrl, setQrDataUrl] = useState('');

  useEffect(() => {
    let active = true;
    if (!upiUri) {
      setQrDataUrl('');
      return undefined;
    }
    QRCode.toDataURL(upiUri, {
      width: 320,
      margin: 0,
      errorCorrectionLevel: 'M',
      color: { dark: '#000000', light: '#FFFFFF' }
    })
      .then((url) => {
        if (active) setQrDataUrl(url);
      })
      .catch(() => {
        if (active) setQrDataUrl('');
      });
    return () => {
      active = false;
    };
  }, [upiUri]);

  const billTo = invoice?.billTo || {};
  const shipTo = invoice?.shipToSameAsBill ? billTo : (invoice?.shipTo || billTo);
  const invNoDisplay = `${settings?.invoicePrefix || ''}${invoice?.invoiceNumber ?? ''}`;
  const termsLines = String(settings?.termsAndConditions || '').replace(/\r/g, '').split('\n');
  const hsnRows = calc.hsnSummary.length > 0 ? calc.hsnSummary : [{
    hsn: '-',
    taxableValue: 0,
    cgstRate: 0,
    cgstAmount: 0,
    sgstRate: 0,
    sgstAmount: 0,
    igstRate: 0,
    igstAmount: 0,
    totalTaxAmount: 0
  }];

  const s = INVOICE_SPEC;

  // Determine whether all items fit inside the fixed single-page body height
  const estimatedRowCount = calc.items.reduce((acc, it) => {
    const descLines = it.description ? Math.ceil(it.description.length / 40) : 1;
    const nameLines = Math.max(1, Math.ceil((it.name || '').length / 32));
    return acc + Math.max(1, (nameLines + descLines) / 2);
  }, 0);
  const itemsChunks = [];
  if (estimatedRowCount <= 9 && hsnRows.length <= 3) {
    itemsChunks.push({ items: calc.items, isLast: true, minBodyPt: s.itemsTable.bodyY1 - s.itemsTable.bodyY0 });
  } else {
    const perPage = 9;
    for (let i = 0; i < calc.items.length; i += perPage) {
      const slice = calc.items.slice(i, i + perPage);
      const isLast = i + perPage >= calc.items.length;
      itemsChunks.push({
        items: slice,
        isLast,
        minBodyPt: isLast ? s.itemsTable.bodyY1 - s.itemsTable.bodyY0 : 0
      });
    }
    if (itemsChunks.length === 0) {
      itemsChunks.push({ items: [], isLast: true, minBodyPt: s.itemsTable.bodyY1 - s.itemsTable.bodyY0 });
    }
  }

  return (
    <div className="srb-invoice-pages" aria-label="Invoice A4 Preview">
      {itemsChunks.map((chunk, pageIdx) => (
        <article className="srb-inv-page" key={pageIdx}>
          {/* Top Title Bar */}
          <div className="srb-inv-topbar">
            <span className="srb-inv-doc-title">{settings?.docTitle || 'TAX INVOICE'}</span>
            <span className="srb-inv-copy-badge">{settings?.copyLabel || 'ORIGINAL FOR RECIPIENT'}</span>
            {itemsChunks.length > 1 && (
              <span className="srb-inv-page-num">Page {pageIdx + 1} of {itemsChunks.length}</span>
            )}
          </div>

          {/* Outer Invoice Frame */}
          <div className="srb-inv-header-box">
            <div className="srb-inv-company-col">
              <img
                src={INVOICE_ASSET_URLS.logoUrl}
                alt="SR Bio Aqua Products Logo"
                className="srb-inv-logo"
              />
              <div className="srb-inv-company-text">
                <div className="srb-inv-company-name">{settings?.companyName || 'SR Bio Aqua Products'}</div>
                <div className="srb-inv-company-line">{settings?.addressLine1}</div>
                <div className="srb-inv-company-line">{settings?.addressLine2}</div>
                <div className="srb-inv-company-grid">
                  <div>
                    <div className="srb-inv-bold-lbl">GSTIN:</div>
                    <div>{settings?.gstin}</div>
                  </div>
                  <div>
                    <div className="srb-inv-bold-lbl">Mobile:</div>
                    <div>{settings?.mobile}</div>
                  </div>
                </div>
                <div className="srb-inv-company-line">
                  <strong className="srb-inv-bold-inline">Email:</strong> {settings?.email}
                </div>
                <div className="srb-inv-company-line">
                  <strong className="srb-inv-bold-inline">www:&nbsp;&nbsp;</strong>{settings?.website}
                </div>
              </div>
            </div>

            <div className="srb-inv-meta-col">
              <div className="srb-inv-meta-top">
                <div className="srb-inv-meta-cell">
                  <div className="srb-inv-meta-label">Invoice No.</div>
                  <div className="srb-inv-meta-value">{invNoDisplay}</div>
                </div>
                <div className="srb-inv-meta-cell">
                  <div className="srb-inv-meta-label">Invoice Date</div>
                  <div className="srb-inv-meta-value">{formatInvoiceDate(invoice?.invoiceDate)}</div>
                </div>
                <div className="srb-inv-meta-cell">
                  <div className="srb-inv-meta-label">Due Date</div>
                  <div className="srb-inv-meta-value">{formatInvoiceDate(invoice?.dueDate)}</div>
                </div>
              </div>
              <div className="srb-inv-meta-bottom">
                <div className="srb-inv-meta-label">Vehicle No.</div>
                <div className="srb-inv-meta-value">{invoice?.vehicleNumber || ''}</div>
              </div>
            </div>
          </div>

          {/* Bill To / Ship To */}
          <div className="srb-inv-party-box">
            <div className="srb-inv-party-col">
              <div className="srb-inv-party-heading">BILL TO</div>
              <div className="srb-inv-party-name">{billTo.name || ''}</div>
              <div className="srb-inv-party-addr-row">
                <span className="srb-inv-party-addr-label">Address:</span>
                <span className="srb-inv-party-addr-val">{billTo.address || ''}</span>
              </div>
              <div className="srb-inv-party-line">
                <span>Place of Supply:</span>{' '}
                <span>{billTo.placeOfSupply || ''}</span>
              </div>
              {(billTo.mobile || billTo.gstin) && (
                <div className="srb-inv-party-line srb-inv-party-mob">
                  {billTo.mobile && (
                    <span>
                      <span>Mobile:</span>&nbsp;&nbsp;{billTo.mobile}
                    </span>
                  )}
                  {billTo.gstin && (
                    <span className="srb-inv-party-gstin">GSTIN: {billTo.gstin}</span>
                  )}
                </div>
              )}
            </div>

            <div className="srb-inv-party-col srb-inv-party-right">
              <div className="srb-inv-party-heading">SHIP TO</div>
              <div className="srb-inv-party-name">{shipTo.name || ''}</div>
              <div className="srb-inv-party-addr-row">
                <span className="srb-inv-party-addr-label">Address:</span>
                <span className="srb-inv-party-addr-val">{shipTo.address || ''}</span>
              </div>
            </div>
          </div>

          {/* Items Table */}
          <table className="srb-inv-items-table">
            <colgroup>
              <col style={{ width: '51.738pt' }} />
              <col style={{ width: '160.459pt' }} />
              <col style={{ width: '75.731pt' }} />
              <col style={{ width: '74.232pt' }} />
              <col style={{ width: '49.487pt' }} />
              <col style={{ width: '42.74pt' }} />
              <col style={{ width: '80.979pt' }} />
            </colgroup>
            <thead>
              <tr>
                <th>S.NO.</th>
                <th>ITEMS</th>
                <th>HSN</th>
                <th>QTY.</th>
                <th>RATE</th>
                <th>TAX</th>
                <th>AMOUNT</th>
              </tr>
            </thead>
            <tbody>
              {chunk.items.map((item) => (
                <tr key={item.sNo} className="srb-inv-item-row">
                  <td className="srb-c-center">{item.sNo}</td>
                  <td className="srb-c-left">
                    <div className="srb-inv-item-name">{item.name}</div>
                    {item.description && <div className="srb-inv-item-desc">{item.description}</div>}
                  </td>
                  <td className="srb-c-right">{item.hsn}</td>
                  <td className="srb-c-right">{`${formatQuantity(item.quantity)} ${item.unit}`}</td>
                  <td className="srb-c-right">{formatIndianNumber(item.rate)}</td>
                  <td className="srb-c-right">
                    <div>{formatIndianNumber(item.taxAmount)}</div>
                    <div className="srb-inv-tax-pct">({formatRatePercent(item.taxRate)})</div>
                  </td>
                  <td className="srb-c-right">{formatIndianNumber(item.amount)}</td>
                </tr>
              ))}
              {/* Filler spacer row to keep exact original table height */}
              <tr className="srb-inv-spacer-row">
                <td />
                <td />
                <td />
                <td />
                <td />
                <td />
                <td />
              </tr>
            </tbody>
            {chunk.isLast && (
              <tfoot>
                <tr className="srb-inv-total-row">
                  <td />
                  <td className="srb-c-right">TOTAL</td>
                  <td />
                  <td className="srb-c-right">{calc.totalQuantityDisplay}</td>
                  <td />
                  <td className="srb-c-right">₹ {formatIndianNumber(calc.totalTax)}</td>
                  <td className="srb-c-right">₹ {formatIndianNumber(calc.grandTotal)}</td>
                </tr>
                <tr className="srb-inv-received-row">
                  <td />
                  <td className="srb-c-right">RECEIVED AMOUNT</td>
                  <td />
                  <td />
                  <td />
                  <td />
                  <td className="srb-c-right">₹ {formatIndianNumber(calc.receivedAmount)}</td>
                </tr>
              </tfoot>
            )}
          </table>

          {!chunk.isLast && (
            <div className="srb-inv-continued">Continued on next page...</div>
          )}

          {chunk.isLast && (
            <>
              {/* HSN/SAC Tax Summary Table */}
              <table className="srb-inv-hsn-table">
                <colgroup>
                  <col style={{ width: '101.225pt' }} />
                  <col style={{ width: '106.473pt' }} />
                  {!calc.isInterState ? (
                    <>
                      <col style={{ width: '29.993pt' }} />
                      <col style={{ width: '67.483pt' }} />
                      <col style={{ width: '29.243pt' }} />
                      <col style={{ width: '68.233pt' }} />
                    </>
                  ) : (
                    <>
                      <col style={{ width: '67.31pt' }} />
                      <col style={{ width: '127.642pt' }} />
                    </>
                  )}
                  <col style={{ width: '132.716pt' }} />
                </colgroup>
                <thead>
                  <tr>
                    <th rowSpan={2}>HSN/SAC</th>
                    <th rowSpan={2}>Taxable Value</th>
                    {!calc.isInterState ? (
                      <>
                        <th colSpan={2} className="srb-inv-hsn-group">CGST</th>
                        <th colSpan={2} className="srb-inv-hsn-group">SGST</th>
                      </>
                    ) : (
                      <th colSpan={2} className="srb-inv-hsn-group">IGST</th>
                    )}
                    <th rowSpan={2}>Total Tax Amount</th>
                  </tr>
                  <tr>
                    <th className="srb-inv-hsn-sub">Rate</th>
                    <th className="srb-inv-hsn-sub">Amount</th>
                    {!calc.isInterState && (
                      <>
                        <th className="srb-inv-hsn-sub">Rate</th>
                        <th className="srb-inv-hsn-sub">Amount</th>
                      </>
                    )}
                  </tr>
                </thead>
                <tbody>
                  {hsnRows.map((row, idx) => (
                    <tr key={`${row.hsn}-${idx}`}>
                      <td className="srb-c-right">{row.hsn}</td>
                      <td className="srb-c-right">{formatIndianNumber(row.taxableValue)}</td>
                      {!calc.isInterState ? (
                        <>
                          <td className="srb-c-right srb-hsn-small">{formatRatePercent(row.cgstRate)}</td>
                          <td className="srb-c-right srb-hsn-small">{formatIndianNumber(row.cgstAmount)}</td>
                          <td className="srb-c-right srb-hsn-small">{formatRatePercent(row.sgstRate)}</td>
                          <td className="srb-c-right srb-hsn-small">{formatIndianNumber(row.sgstAmount)}</td>
                        </>
                      ) : (
                        <>
                          <td className="srb-c-right srb-hsn-small">{formatRatePercent(row.igstRate)}</td>
                          <td className="srb-c-right srb-hsn-small">{formatIndianNumber(row.igstAmount)}</td>
                        </>
                      )}
                      <td className="srb-c-right">₹ {formatIndianNumber(row.totalTaxAmount)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>

              {/* Total Amount (in words) */}
              <div className="srb-inv-words-box">
                <div className="srb-inv-box-title">Total Amount (in words)</div>
                <div className="srb-inv-words-val">{calc.amountInWords}</div>
              </div>

              {/* Bank Details & Payment QR */}
              <div className="srb-inv-bank-box">
                <div className="srb-inv-bank-col">
                  <div className="srb-inv-box-title">Bank Details</div>
                  <div className="srb-inv-bank-row"><span>Name:</span><span>{settings?.bankAccountHolder}</span></div>
                  <div className="srb-inv-bank-row"><span>IFSC Code:</span><span>{settings?.bankIfsc}</span></div>
                  <div className="srb-inv-bank-row"><span>Account No:</span><span>{settings?.bankAccountNo}</span></div>
                  <div className="srb-inv-bank-row"><span>Bank:</span><span>{settings?.bankName}</span></div>
                </div>
                <div className="srb-inv-qr-col">
                  <div className="srb-inv-qr-text">
                    <div className="srb-inv-box-title">Payment QR Code</div>
                    <div className="srb-inv-upi-label">UPI ID:</div>
                    <div className="srb-inv-upi-id">{settings?.upiId}</div>
                    <img
                      src={INVOICE_ASSET_URLS.paymentLogosUrl}
                      alt="PhonePe, G Pay, Paytm, UPI"
                      className="srb-inv-pay-logos"
                    />
                  </div>
                  {qrDataUrl && (
                    <img
                      src={qrDataUrl}
                      alt={`UPI Payment QR Code for ${settings?.upiId}`}
                      className="srb-inv-qr-img"
                    />
                  )}
                </div>
              </div>

              {/* Terms and Conditions & Authorised Signatory */}
              <div className="srb-inv-terms-box">
                <div className="srb-inv-terms-col">
                  <div>
                    <div className="srb-inv-box-title">Terms and Conditions</div>
                    <div className="srb-inv-terms-lines">
                      {termsLines.map((line, i) => (
                        <div key={i} className={line === '' ? 'srb-inv-term-spacer' : ''}>
                          {line}
                        </div>
                      ))}
                    </div>
                  </div>
                  <div className="srb-inv-footer-note">{settings?.footerNote}</div>
                </div>
                <div className="srb-inv-sign-col">
                  <div>{settings?.signatoryLine1 || 'Authorised Signatory For'}</div>
                  <div>{settings?.signatoryLine2 || settings?.companyName || 'SR Bio Aqua Products'}</div>
                </div>
              </div>
            </>
          )}
        </article>
      ))}
    </div>
  );
}
