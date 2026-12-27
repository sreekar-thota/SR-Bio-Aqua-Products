import { generateInvoicePdf } from '../invoice/generateInvoicePdf';
import {
  calculateInvoice,
  formatIndianCurrency,
  getInvoicePdfFilename
} from '../invoice/calculations';

export function triggerBlobDownload(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

export async function downloadInvoicePdf(invoice, settings) {
  const bytes = await generateInvoicePdf(invoice, settings);
  const blob = new Blob([bytes], { type: 'application/pdf' });
  const filename = getInvoicePdfFilename(invoice);
  triggerBlobDownload(blob, filename);
  return { blob, filename };
}

/**
 * Shares the generated PDF file via the native Web Share API when supported.
 * Otherwise downloads the PDF, opens WhatsApp with a prefilled message, and clearly
 * reports that the administrator must attach the downloaded PDF manually.
 */
export async function shareInvoiceViaWhatsApp(invoice, settings) {
  const bytes = await generateInvoicePdf(invoice, settings);
  const filename = getInvoicePdfFilename(invoice);
  const blob = new Blob([bytes], { type: 'application/pdf' });
  const pdfFile = new File([blob], filename, { type: 'application/pdf' });

  const calc = calculateInvoice(invoice, settings?.state || 'Andhra Pradesh');
  const invNo = `${settings?.invoicePrefix || ''}${invoice?.invoiceNumber || ''}`;
  const customerName = invoice?.billTo?.name || 'Customer';
  const msg = `Dear ${customerName}, please find attached Tax Invoice #${invNo} from ${settings?.companyName || 'SR Bio Aqua Products'} for ${formatIndianCurrency(calc.grandTotal)}. Thank you for your business.`;

  if (
    typeof navigator !== 'undefined' &&
    typeof navigator.canShare === 'function' &&
    navigator.canShare({ files: [pdfFile] }) &&
    typeof navigator.share === 'function'
  ) {
    try {
      await navigator.share({
        title: `Invoice #${invNo} - ${settings?.companyName || 'SR Bio Aqua Products'}`,
        text: msg,
        files: [pdfFile]
      });
      return {
        mode: 'native-share',
        message: 'Share sheet opened with the PDF file attached.'
      };
    } catch (err) {
      if (err?.name === 'AbortError') {
        return { mode: 'cancelled', message: 'Sharing cancelled.' };
      }
      // Fall through to manual fallback
    }
  }

  // Fallback when direct PDF sharing is unavailable
  triggerBlobDownload(blob, filename);
  const phoneDigits = String(invoice?.billTo?.mobile || '').replace(/\D/g, '');
  const waPhone = phoneDigits.length === 10 ? `91${phoneDigits}` : phoneDigits;
  const waUrl = waPhone
    ? `https://wa.me/${waPhone}?text=${encodeURIComponent(msg)}`
    : `https://wa.me/?text=${encodeURIComponent(msg)}`;
  window.open(waUrl, '_blank', 'noopener,noreferrer');

  return {
    mode: 'manual-fallback',
    filename,
    message: `Direct PDF sharing is not supported in this browser. "${filename}" has been downloaded and WhatsApp has been opened with a prefilled message — please attach the downloaded PDF manually.`
  };
}
