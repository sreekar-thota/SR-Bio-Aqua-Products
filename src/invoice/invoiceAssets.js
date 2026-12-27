import logoUrl from '../assets/invoice/sr-invoice-logo.jpeg';
import paymentLogosUrl from '../assets/invoice/payment-logos.png';
import robotoRegularUrl from '../assets/fonts/Roboto-Regular.ttf';
import robotoMediumUrl from '../assets/fonts/Roboto-Medium.ttf';
import robotoBoldUrl from '../assets/fonts/Roboto-Bold.ttf';

export const INVOICE_ASSET_URLS = {
  logoUrl,
  paymentLogosUrl,
  robotoRegularUrl,
  robotoMediumUrl,
  robotoBoldUrl
};

let cachedAssetsPromise = null;

async function fetchBytes(url) {
  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`Failed to load invoice asset: ${url}`);
  }
  return new Uint8Array(await res.arrayBuffer());
}

export function loadBrowserInvoiceAssets() {
  if (!cachedAssetsPromise) {
    cachedAssetsPromise = Promise.all([
      fetchBytes(robotoRegularUrl),
      fetchBytes(robotoMediumUrl),
      fetchBytes(robotoBoldUrl),
      fetchBytes(logoUrl),
      fetchBytes(paymentLogosUrl)
    ]).then(([regularFont, mediumFont, boldFont, logoBytes, paymentLogosBytes]) => ({
      fonts: { regular: regularFont, medium: mediumFont, bold: boldFont },
      logoBytes,
      paymentLogosBytes
    }));
  }
  return cachedAssetsPromise;
}
