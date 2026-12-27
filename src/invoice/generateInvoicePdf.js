import { PDFDocument, rgb } from 'pdf-lib';
import fontkit from '@pdf-lib/fontkit';
import QRCode from 'qrcode';
import { INVOICE_SPEC } from './pdfLayoutSpec.js';
import {
  calculateInvoice,
  formatIndianNumber,
  formatIndianCurrency,
  formatInvoiceDate,
  formatQuantity,
  formatRatePercent,
  buildUpiPaymentUri
} from './calculations.js';

function hexToRgb(hex) {
  const h = hex.replace('#', '');
  return rgb(
    parseInt(h.slice(0, 2), 16) / 255,
    parseInt(h.slice(2, 4), 16) / 255,
    parseInt(h.slice(4, 6), 16) / 255
  );
}

/** Word-wraps text to fit inside maxWidth using actual font metrics. */
export function wrapText(text, font, fontSize, maxWidth) {
  const str = String(text || '').replace(/\r/g, '');
  const paragraphs = str.split('\n');
  const lines = [];

  for (const para of paragraphs) {
    if (!para.trim()) {
      lines.push('');
      continue;
    }
    const words = para.split(/\s+/);
    let current = '';
    for (const word of words) {
      const candidate = current ? `${current} ${word}` : word;
      if (font.widthOfTextAtSize(candidate, fontSize) <= maxWidth) {
        current = candidate;
      } else {
        if (current) lines.push(current);
        // Break overly long single token if needed
        if (font.widthOfTextAtSize(word, fontSize) > maxWidth) {
          let chunk = '';
          for (const ch of word) {
            if (font.widthOfTextAtSize(chunk + ch, fontSize) <= maxWidth) {
              chunk += ch;
            } else {
              if (chunk) lines.push(chunk);
              chunk = ch;
            }
          }
          current = chunk;
        } else {
          current = word;
        }
      }
    }
    if (current) lines.push(current);
  }
  return lines;
}

function measureItemHeight(item, fontReg, fontSize = 8.25, descSize = 7.5) {
  const maxW = INVOICE_SPEC.itemsTable.anchors.itemsMaxRightX - INVOICE_SPEC.itemsTable.anchors.itemsLeftX;
  const nameLines = wrapText(item.name || '', fontReg, fontSize, maxW);
  const descLines = item.description ? wrapText(item.description, fontReg, descSize, maxW) : [];
  const baseH = 9.75 * nameLines.length + (descLines.length ? 9.0 * descLines.length + 0.75 : 0) + 10.4;
  return {
    nameLines,
    descLines,
    height: Math.max(INVOICE_SPEC.itemsTable.rowHeight, baseH)
  };
}

/**
 * Generates a high-resolution QR code PNG buffer (no excess white border, matching reference).
 */
export async function generateQrPngBytes(upiUri, size = 400) {
  if (!upiUri) return null;
  const dataUrl = await QRCode.toDataURL(upiUri, {
    width: size,
    margin: 0,
    errorCorrectionLevel: 'M',
    color: { dark: '#000000', light: '#FFFFFF' }
  });
  const base64 = dataUrl.split(',')[1];
  if (typeof Buffer !== 'undefined') {
    return new Uint8Array(Buffer.from(base64, 'base64'));
  }
  const bin = atob(base64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

/**
 * Coordinate-based vector PDF generator replicating the reference SR Bio Aqua Products invoice.
 * Works in both Browser and Node.js.
 */
export async function generateInvoicePdfBytes(invoice, settings, assets) {
  const spec = INVOICE_SPEC;
  const pageW = spec.page.width;
  const pageH = spec.page.height;
  const bw = spec.borderWidth;

  const pdfDoc = await PDFDocument.create();
  pdfDoc.registerFontkit(fontkit);

  const toStandaloneBytes = (input) => {
    if (!input) return null;
    if (input instanceof Uint8Array) {
      return new Uint8Array(input);
    }
    return new Uint8Array(input);
  };

  const fontReg = await pdfDoc.embedFont(toStandaloneBytes(assets.fonts.regular), { subset: true });
  const fontMed = await pdfDoc.embedFont(toStandaloneBytes(assets.fonts.medium), { subset: true });
  const fontBold = await pdfDoc.embedFont(toStandaloneBytes(assets.fonts.bold), { subset: true });

  const logoImg = assets.logoBytes ? await pdfDoc.embedJpg(toStandaloneBytes(assets.logoBytes)) : null;
  const payLogosImg = assets.paymentLogosBytes ? await pdfDoc.embedPng(toStandaloneBytes(assets.paymentLogosBytes)) : null;

  const calc = calculateInvoice(invoice, settings?.state || 'Andhra Pradesh');
  const upiUri = buildUpiPaymentUri(settings, calc.grandTotal);

  let qrBytes = assets.qrPngBytes || null;
  if (!qrBytes && upiUri) {
    qrBytes = await generateQrPngBytes(upiUri, 400);
  }
  const qrImg = qrBytes ? await pdfDoc.embedPng(qrBytes) : null;

  const colBlack = hexToRgb(spec.colors.black);
  const colWhite = hexToRgb(spec.colors.white);
  const colHeaderGreen = hexToRgb(spec.colors.headerGreen);
  const colBrandGreen = hexToRgb(spec.colors.brandGreen);
  const colBadgeGray = hexToRgb(spec.colors.badgeGray);

  // Drawing helpers converting top-down coordinates to pdf-lib bottom-up coordinates
  const fillRect = (page, x0, y0, x1, y1, color) => {
    page.drawRectangle({
      x: x0,
      y: pageH - y1,
      width: x1 - x0,
      height: y1 - y0,
      color
    });
  };

  const strokeRect = (page, x0, y0, x1, y1, color = colBlack, width = bw) => {
    page.drawRectangle({
      x: x0,
      y: pageH - y1,
      width: x1 - x0,
      height: y1 - y0,
      borderColor: color,
      borderWidth: width
    });
  };

  const hLine = (page, x0, x1, yTop, color = colBlack, thickness = bw) => {
    fillRect(page, x0, yTop, x1, yTop + thickness, color);
  };

  const vLine = (page, xLeft, y0, y1, color = colBlack, thickness = bw) => {
    fillRect(page, xLeft, y0, xLeft + thickness, y1, color);
  };

  const drawText = (page, text, x, baselineY, font, size, color = colBlack) => {
    if (!text && text !== 0) return;
    page.drawText(String(text), {
      x,
      y: pageH - baselineY,
      font,
      size,
      color
    });
  };

  const drawTextRight = (page, text, rightX, baselineY, font, size, color = colBlack) => {
    const str = String(text ?? '');
    const w = font.widthOfTextAtSize(str, size);
    drawText(page, str, rightX - w, baselineY, font, size, color);
  };

  const drawTextCenter = (page, text, centerX, baselineY, font, size, color = colBlack) => {
    const str = String(text ?? '');
    const w = font.widthOfTextAtSize(str, size);
    drawText(page, str, centerX - w / 2, baselineY, font, size, color);
  };

  const drawCurrencyRight = (page, value, rightX, baselineY, font, size, color = colBlack, opts = {}) => {
    const numStr = ` ${formatIndianNumber(value, opts)}`;
    const sym = '₹';
    const numW = font.widthOfTextAtSize(numStr, size);
    const symW = font.widthOfTextAtSize(sym, size);
    drawText(page, sym, rightX - numW - symW, baselineY, font, size, color);
    drawText(page, numStr, rightX - numW, baselineY, font, size, color);
  };

  // Pre-measure all item rows for pagination
  const measuredItems = calc.items.map((item) => ({
    item,
    ...measureItemHeight(item, fontReg)
  }));

  // Compute extra HSN rows beyond 1 to know if single page still fits cleanly
  const extraHsnRows = Math.max(0, calc.hsnSummary.length - 1);
  const singlePageBodyCapacity = spec.itemsTable.bodyY1 - spec.itemsTable.bodyY0; // 277.431 pt
  const totalItemsHeight = measuredItems.reduce((sum, m) => sum + m.height, 0);
  const fitsOnSinglePage = totalItemsHeight <= singlePageBodyCapacity && extraHsnRows <= 2;

  // Paginate items
  const pagesData = [];
  if (fitsOnSinglePage) {
    pagesData.push({
      items: measuredItems,
      isLastPage: true,
      bodyHeight: singlePageBodyCapacity
    });
  } else {
    // Controlled pagination: first page uses up to ~480pt for items, continuation pages up to ~480pt,
    // ensuring last page has room for summary blocks (270pt + extra HSN rows).
    const maxBodyWithSummary = singlePageBodyCapacity - extraHsnRows * spec.hsnTable.dataRowHeight;
    const maxBodyWithoutSummary = 500;
    let remaining = [...measuredItems];
    while (remaining.length > 0) {
      const remHeight = remaining.reduce((s, m) => s + m.height, 0);
      if (remHeight <= maxBodyWithSummary) {
        pagesData.push({
          items: remaining,
          isLastPage: true,
          bodyHeight: Math.max(singlePageBodyCapacity - extraHsnRows * spec.hsnTable.dataRowHeight, remHeight)
        });
        remaining = [];
      } else {
        const chunk = [];
        let acc = 0;
        while (remaining.length > 0 && acc + remaining[0].height <= maxBodyWithoutSummary) {
          const next = remaining.shift();
          chunk.push(next);
          acc += next.height;
        }
        if (chunk.length === 0) {
          // Force at least one row per page
          const next = remaining.shift();
          chunk.push(next);
          acc = next.height;
        }
        pagesData.push({
          items: chunk,
          isLastPage: false,
          bodyHeight: acc
        });
        if (remaining.length === 0) {
          // Summary needs its own final page
          pagesData.push({
            items: [],
            isLastPage: true,
            bodyHeight: 40
          });
        }
      }
    }
    if (pagesData.length === 0) {
      pagesData.push({ items: [], isLastPage: true, bodyHeight: singlePageBodyCapacity });
    }
  }

  // Draws top bar + header box + Bill To / Ship To
  const drawPageChrome = (page, pageNum, totalPages) => {
    // White page background
    fillRect(page, 0, 0, pageW, pageH, colWhite);

    // Top bar: TAX INVOICE + badge
    const docTitle = settings?.docTitle || 'TAX INVOICE';
    const copyLabel = settings?.copyLabel || 'ORIGINAL FOR RECIPIENT';
    drawText(page, docTitle, spec.topBar.titleText.x, spec.topBar.titleText.baselineY, fontBold, spec.topBar.titleText.size, colBlack);

    const badgeTextW = fontBold.widthOfTextAtSize(copyLabel, spec.topBar.badgeText.size);
    const badgeX0 = spec.topBar.badgeRect.x0;
    const badgeX1 = Math.max(spec.topBar.badgeRect.x1, badgeX0 + badgeTextW + 7);
    strokeRect(page, badgeX0, spec.topBar.badgeRect.y0, badgeX1, spec.topBar.badgeRect.y1, colBadgeGray, bw);
    drawText(page, copyLabel, spec.topBar.badgeText.x, spec.topBar.badgeText.baselineY, fontBold, spec.topBar.badgeText.size, colBadgeGray);

    if (totalPages > 1) {
      drawTextRight(page, `Page ${pageNum} of ${totalPages}`, spec.right, spec.topBar.titleText.baselineY, fontReg, 8, colBadgeGray);
    }

    // Header outer box
    const hb = spec.headerBox;
    strokeRect(page, spec.strokeLeft, hb.y0, spec.strokeRight, hb.y1, colBlack, bw);
    vLine(page, spec.midX, hb.fillY0, hb.fillY1, colBlack, bw);
    hLine(page, spec.midX + bw, spec.strokeRight - bw / 2, hb.splitY, colBlack, bw);

    // Company logo
    if (logoImg) {
      const l = hb.logo;
      page.drawImage(logoImg, {
        x: l.x0,
        y: pageH - l.y1,
        width: l.x1 - l.x0,
        height: l.y1 - l.y0
      });
    }

    // Company info (left column)
    drawText(page, settings?.companyName || 'SR Bio Aqua Products', hb.companyX, 50.237, fontBold, 11.997, colBrandGreen);
    drawText(page, settings?.addressLine1 || '', hb.companyX, 62.984, fontReg, 8.998, colBlack);
    drawText(page, settings?.addressLine2 || '', hb.companyX, 73.482, fontReg, 8.998, colBlack);

    drawText(page, 'GSTIN:', hb.companyX, 86.978, fontBold, 8.998, colBlack);
    drawText(page, settings?.gstin || '', hb.companyX, 97.476, fontReg, 8.998, colBlack);

    drawText(page, 'Mobile:', hb.mobileX, 86.978, fontBold, 8.998, colBlack);
    drawText(page, settings?.mobile || '', hb.mobileX, 97.476, fontReg, 8.998, colBlack);

    const emailLabel = 'Email:';
    drawText(page, emailLabel, hb.companyX, 107.973, fontBold, 8.998, colBlack);
    const emailLabelW = fontBold.widthOfTextAtSize(emailLabel, 8.998);
    drawText(page, ` ${settings?.email || ''}`, hb.companyX + emailLabelW, 107.973, fontReg, 8.998, colBlack);

    const wwwLabel = 'www:\u00A0\u00A0';
    drawText(page, wwwLabel, hb.companyX, 118.47, fontBold, 8.998, colBlack);
    const wwwLabelW = fontBold.widthOfTextAtSize(wwwLabel, 8.998);
    drawText(page, settings?.website || '', hb.companyX + wwwLabelW, 118.47, fontReg, 8.998, colBlack);

    // Invoice meta (right column)
    const invNoStr = `${settings?.invoicePrefix || ''}${invoice?.invoiceNumber ?? ''}`;
    const metaValues = {
      invoiceNo: invNoStr,
      invoiceDate: formatInvoiceDate(invoice?.invoiceDate || ''),
      dueDate: formatInvoiceDate(invoice?.dueDate || '')
    };
    for (const col of hb.metaCols) {
      drawTextCenter(page, col.label, col.centerX, 56.986, fontBold, 8.998, colBlack);
      drawTextCenter(page, metaValues[col.key], col.centerX, 67.483, fontReg, 8.998, colBlack);
    }

    drawText(page, 'Vehicle No.', 308.958, 101.225, fontBold, 8.998, colBlack);
    drawText(page, invoice?.vehicleNumber || '', hb.vehicleX, 111.722, fontReg, 8.998, colBlack);

    // Party Box: BILL TO / SHIP TO
    const pb = spec.partyBox;
    vLine(page, spec.left, pb.y0, pb.y1, colBlack, bw);
    vLine(page, spec.midX, pb.y0, pb.y1, colBlack, bw);
    vLine(page, spec.right - bw, pb.y0, pb.y1, colBlack, bw);

    // BILL TO
    const billTo = invoice?.billTo || {};
    drawText(page, 'BILL TO', pb.billX, 137.965, fontBold, 8.495, colBlack);
    drawText(page, billTo.name || '', pb.billX, 151.462, fontBold, 8.998, colBlack);

    drawText(page, 'Address:', pb.billX, 164.209, fontReg, 8.248, colBlack);
    const billAddrLines = wrapText(billTo.address || '', fontReg, 8.248, pb.billMaxRight - pb.billAddressValueX);
    let billY = 164.209;
    for (const line of billAddrLines.slice(0, 3)) {
      drawText(page, line, pb.billAddressValueX, billY, fontReg, 8.248, colBlack);
      billY += 10.497;
    }
    const posY = Math.max(197.201, billY + 1.5);
    const posLabel = 'Place of Supply:';
    drawText(page, posLabel, pb.billX, posY, fontReg, 8.248, colBlack);
    drawText(page, billTo.placeOfSupply || '', pb.billX + fontReg.widthOfTextAtSize(posLabel, 8.248) + 4.25, posY, fontReg, 8.248, colBlack);

    const mobY = posY + 11.997;
    if (billTo.gstin && !billTo.mobile) {
      drawText(page, 'GSTIN:', pb.billX, mobY, fontReg, 8.248, colBlack);
      drawText(page, billTo.gstin, pb.billX + fontReg.widthOfTextAtSize('GSTIN:', 8.248) + 6, mobY, fontReg, 8.248, colBlack);
    } else if (billTo.mobile) {
      const mLabel = 'Mobile:';
      drawText(page, mLabel, pb.billX, mobY, fontReg, 8.248, colBlack);
      drawText(page, billTo.mobile, pb.billX + fontReg.widthOfTextAtSize(mLabel, 8.248) + 6.3, mobY, fontReg, 8.248, colBlack);
      if (billTo.gstin) {
        drawText(page, `GSTIN: ${billTo.gstin}`, pb.billX + 105, mobY, fontReg, 8.248, colBlack);
      }
    }

    // SHIP TO
    const shipTo = invoice?.shipToSameAsBill ? billTo : (invoice?.shipTo || billTo);
    drawText(page, 'SHIP TO', pb.shipX, 137.965, fontBold, 8.495, colBlack);
    drawText(page, shipTo.name || '', pb.shipX, 151.462, fontBold, 8.998, colBlack);
    drawText(page, 'Address:', pb.shipX, 164.209, fontReg, 8.248, colBlack);
    const shipAddrLines = wrapText(shipTo.address || '', fontReg, 8.248, pb.shipMaxRight - pb.shipAddressValueX);
    let shipY = 164.209;
    for (const line of shipAddrLines.slice(0, 4)) {
      drawText(page, line, pb.shipAddressValueX, shipY, fontReg, 8.248, colBlack);
      shipY += 10.497;
    }
  };

  // Renders each page
  for (let pIdx = 0; pIdx < pagesData.length; pIdx++) {
    const pData = pagesData[pIdx];
    const page = pdfDoc.addPage([pageW, pageH]);
    drawPageChrome(page, pIdx + 1, pagesData.length);

    const it = spec.itemsTable;
    const cols = it.cols;
    const anc = it.anchors;

    // Header fill & borders
    for (const col of cols) {
      fillRect(page, col.x0, it.headerY0, col.x1, it.headerY1, colHeaderGreen);
    }
    hLine(page, spec.left, spec.right, it.headerY0, colBlack, bw);
    hLine(page, spec.left, spec.right, it.headerY1, colBlack, bw);

    const bodyY0 = it.bodyY0;
    const bodyY1 = bodyY0 + pData.bodyHeight;

    // Vertical column borders through header + body
    const vXs = [cols[0].x0, cols[1].x0 - bw, cols[2].x0, cols[3].x0 - bw, cols[4].x0 - bw, cols[5].x0, cols[6].x0, cols[6].x1 - bw];
    for (const vx of vXs) {
      vLine(page, vx, it.headerY0, bodyY1 + bw, colBlack, bw);
    }

    // Header text (centered in each column)
    for (const col of cols) {
      drawTextCenter(page, col.label, (col.x0 + col.x1) / 2, 233.941, fontBold, 8.495, colBlack);
    }

    // Product rows
    let curY = bodyY0;
    for (let rIdx = 0; rIdx < pData.items.length; rIdx++) {
      const entry = pData.items[rIdx];
      const { item, nameLines, descLines, height } = entry;
      const effectiveHeight =
        pData.items.length <= 9 && rIdx === 1 && height === it.rowHeight ? 29.242 : height;
      const baseTextY = curY + 12.747; // 242.189 + 12.747 = 254.936

      drawTextCenter(page, String(item.sNo), anc.sNoCenterX, baseTextY, fontReg, 8.248, colBlack);

      let ny = baseTextY;
      for (const nLine of nameLines) {
        drawText(page, nLine, anc.itemsLeftX, ny, fontReg, 8.248, colBlack);
        ny += 9.748;
      }
      if (descLines.length > 0) {
        for (const dLine of descLines) {
          drawText(page, dLine, anc.itemsLeftX, ny, fontReg, 7.498, colBlack);
          ny += 9.0;
        }
      }

      if (item.hsn) {
        drawTextRight(page, item.hsn, anc.hsnRightX, baseTextY, fontReg, 8.248, colBlack);
      }

      const qtyText = `${formatQuantity(item.quantity)} ${item.unit}`;
      drawTextRight(page, qtyText, anc.qtyRightX, baseTextY, fontReg, 8.248, colBlack);

      drawTextRight(page, formatIndianNumber(item.rate), anc.rateRightX, baseTextY, fontReg, 8.248, colBlack);

      drawTextRight(page, formatIndianNumber(item.taxAmount), anc.taxRightX, baseTextY, fontReg, 8.248, colBlack);
      drawTextRight(page, `(${formatRatePercent(item.taxRate)})`, anc.taxRightX, baseTextY + 8.248, fontReg, 7.498, colBlack);

      drawTextRight(page, formatIndianNumber(item.amount), anc.amountRightX, baseTextY, fontReg, 8.248, colBlack);

      curY += effectiveHeight;
    }

    // Bottom line of body
    hLine(page, spec.left, spec.right, bodyY1, colBlack, bw);

    if (!pData.isLastPage) {
      drawTextRight(page, 'Continued on next page...', anc.amountRightX, bodyY1 + 14, fontReg, 8, colBadgeGray);
      continue;
    }

    // Shift summary slightly if multi-page extra HSN rows exist (zero shift on standard single-page invoice)
    const isStandardY = bodyY1 <= it.bodyY1 + 0.01 && extraHsnRows === 0;
    const totalY0 = isStandardY ? it.totalY0 : bodyY1 + bw;
    const totalY1 = totalY0 + 21.744;
    const recvY0 = totalY1;
    const recvY1 = recvY0 + 21.745;

    // TOTAL row
    for (const col of cols) {
      fillRect(page, col.x0, totalY0, col.x1, totalY1, colHeaderGreen);
    }
    for (const vx of vXs) {
      vLine(page, vx, totalY0, recvY1 + bw, colBlack, bw);
    }
    hLine(page, spec.left, spec.right, totalY0 - bw, colBlack, bw);
    hLine(page, spec.left, spec.right, totalY1 - bw, colBlack, bw);
    hLine(page, spec.left, spec.right, recvY1 - bw, colBlack, bw);

    const totalBaseY = totalY0 + 13.496; // 520.37 + 13.496 = 533.866
    drawTextRight(page, 'TOTAL', anc.totalLabelRightX, totalBaseY, fontBold, 8.495, colBlack);
    drawTextRight(page, calc.totalQuantityDisplay, anc.totalQtyRightX, totalBaseY, fontBold, 8.495, colBlack);
    drawCurrencyRight(page, calc.totalTax, anc.totalTaxRightX, totalBaseY, fontBold, 8.495, colBlack);
    drawCurrencyRight(page, calc.grandTotal, anc.totalAmountRightX, totalBaseY, fontBold, 8.495, colBlack);

    // RECEIVED AMOUNT row
    const recvBaseY = recvY0 + 13.497; // 542.114 + 13.497 = 555.611
    drawTextRight(page, 'RECEIVED AMOUNT', anc.totalLabelRightX, recvBaseY, fontBold, 8.495, colBlack);
    drawCurrencyRight(page, calc.receivedAmount, anc.totalAmountRightX, recvBaseY, fontBold, 8.495, colBlack);

    // HSN/SAC Tax Summary Table
    const ht = spec.hsnTable;
    const hY0 = isStandardY ? ht.y0 : recvY1 + 6;
    const hSubY = hY0 + 11.997;
    const hHdrY1 = hY0 + 23.994;
    const hRows = calc.hsnSummary.length > 0 ? calc.hsnSummary : [{
      hsn: '-',
      taxableValue: 0,
      cgstRate: 0, cgstAmount: 0,
      sgstRate: 0, sgstAmount: 0,
      igstRate: 0, igstAmount: 0,
      totalTaxAmount: 0
    }];
    const hDataY1 = hHdrY1 + bw + hRows.length * ht.dataRowHeight;

    // Header fills
    for (const c of ht.cols) {
      fillRect(page, c.x0, hY0, c.x1, hHdrY1, colHeaderGreen);
    }

    // Header borders
    hLine(page, spec.left, spec.right, hY0, colBlack, bw);
    hLine(page, spec.left, spec.right, hHdrY1, colBlack, bw);
    if (!calc.isInterState) {
      hLine(page, 239.19, 334.416, hSubY, colBlack, bw);
      hLine(page, 336.666, 431.142, hSubY, colBlack, bw);
    } else {
      hLine(page, 239.19, 431.142, hSubY, colBlack, bw);
    }

    const hVXs = [29.992, 131.217, 237.69, 431.892, 564.608];
    if (!calc.isInterState) {
      hVXs.splice(3, 0, 335.166);
    }
    for (const vx of hVXs) {
      vLine(page, vx, hY0, hDataY1, colBlack, bw);
    }
    if (!calc.isInterState) {
      vLine(page, 267.683, hSubY + bw, hDataY1, colBlack, bw);
      vLine(page, 364.409, hSubY + bw, hDataY1, colBlack, bw);
    } else {
      vLine(page, 305.0, hSubY + bw, hDataY1, colBlack, bw);
    }
    hLine(page, spec.left, spec.right, hDataY1 - bw, colBlack, bw);

    // HSN Header Text
    drawTextCenter(page, 'HSN/SAC', (ht.cols[0].x0 + ht.cols[0].x1) / 2, hY0 + 14.996, fontBold, 8.495, colBlack);
    drawTextCenter(page, 'Taxable Value', (ht.cols[1].x0 + ht.cols[1].x1) / 2, hY0 + 14.996, fontBold, 8.495, colBlack);
    if (!calc.isInterState) {
      drawTextCenter(page, 'CGST', (ht.cols[2].x0 + ht.cols[2].x1) / 2, hY0 + 9.748, fontBold, 8.495, colBlack);
      drawTextCenter(page, 'Rate', (237.69 + 267.683) / 2, hY0 + 20.995, fontBold, 8.495, colBlack);
      drawTextCenter(page, 'Amount', (267.683 + 335.166) / 2, hY0 + 20.995, fontBold, 8.495, colBlack);
      drawTextCenter(page, 'SGST', (ht.cols[3].x0 + ht.cols[3].x1) / 2, hY0 + 9.748, fontBold, 8.495, colBlack);
      drawTextCenter(page, 'Rate', (335.166 + 364.409) / 2, hY0 + 20.995, fontBold, 8.495, colBlack);
      drawTextCenter(page, 'Amount', (364.409 + 432.642) / 2, hY0 + 20.995, fontBold, 8.495, colBlack);
    } else {
      drawTextCenter(page, 'IGST', (237.69 + 432.642) / 2, hY0 + 9.748, fontBold, 8.495, colBlack);
      drawTextCenter(page, 'Rate', (237.69 + 305.0) / 2, hY0 + 20.995, fontBold, 8.495, colBlack);
      drawTextCenter(page, 'Amount', (305.0 + 432.642) / 2, hY0 + 20.995, fontBold, 8.495, colBlack);
    }
    drawTextCenter(page, 'Total Tax Amount', (ht.cols[4].x0 + ht.cols[4].x1) / 2, hY0 + 14.996, fontBold, 8.495, colBlack);

    // HSN Data Rows
    const ha = ht.anchors;
    for (let i = 0; i < hRows.length; i++) {
      const r = hRows[i];
      const ry = hHdrY1 + 10.498 + i * ht.dataRowHeight;
      drawTextRight(page, r.hsn, ha.hsnRightX, ry, fontReg, 8.998, colBlack);
      drawTextRight(page, formatIndianNumber(r.taxableValue), ha.taxableRightX, ry, fontReg, 8.998, colBlack);
      if (!calc.isInterState) {
        drawTextRight(page, formatRatePercent(r.cgstRate), ha.cgstRateRightX, ry, fontReg, 8.495, colBlack);
        drawTextRight(page, formatIndianNumber(r.cgstAmount), ha.cgstAmtRightX, ry, fontReg, 8.495, colBlack);
        drawTextRight(page, formatRatePercent(r.sgstRate), ha.sgstRateRightX, ry, fontReg, 8.495, colBlack);
        drawTextRight(page, formatIndianNumber(r.sgstAmount), ha.sgstAmtRightX, ry, fontReg, 8.495, colBlack);
      } else {
        drawTextRight(page, formatRatePercent(r.igstRate), 301.0, ry, fontReg, 8.495, colBlack);
        drawTextRight(page, formatIndianNumber(r.igstAmount), ha.sgstAmtRightX, ry, fontReg, 8.495, colBlack);
      }
      drawCurrencyRight(page, r.totalTaxAmount, ha.totalTaxRightX, ry, fontReg, 8.998, colBlack);
    }

    // Bottom blocks offset (0 on standard single-page invoice)
    const yShift = isStandardY ? 0 : hDataY1 - 608.847;

    // Total Amount (in words) box
    const wb = spec.wordsBox;
    strokeRect(page, spec.strokeLeft, wb.y0 + yShift, spec.strokeRight, wb.y1 + yShift, colBlack, bw);
    drawText(page, 'Total Amount (in words)', wb.textX, wb.labelBaselineY + yShift, fontBold, 8.998, colBlack);
    const wordLines = wrapText(calc.amountInWords, fontReg, 8.248, spec.right - wb.textX - 8);
    drawText(page, wordLines[0] || '', wb.textX, wb.valueBaselineY + yShift, fontReg, 8.248, colBlack);

    // Bank Details & Payment QR Code box
    const bb = spec.bankBox;
    hLine(page, spec.left, spec.right, bb.y0 + yShift, colBlack, bw);
    vLine(page, spec.left, bb.y0 + yShift, spec.termsBox.y1 + yShift, colBlack, bw);
    vLine(page, spec.midX, bb.y0 + yShift + bw, bb.y1 + yShift + bw, colBlack, bw);
    vLine(page, spec.right - bw, bb.y0 + yShift + bw, bb.y1 + yShift + bw, colBlack, bw);
    hLine(page, spec.left + bw, spec.midX + bw, bb.y1 + yShift, colBlack, bw);
    hLine(page, spec.midX + bw, spec.right, bb.y1 + yShift, colBlack, bw);

    drawText(page, 'Bank Details', bb.labelX, 656.086 + yShift, fontBold, 8.998, colBlack);
    const bankRows = [
      ['Name:', settings?.bankAccountHolder || '', 668.832],
      ['IFSC Code:', settings?.bankIfsc || '', 681.579],
      ['Account No:', settings?.bankAccountNo || '', 694.326],
      ['Bank:', settings?.bankName || '', 707.073]
    ];
    for (const [label, val, baseY] of bankRows) {
      drawText(page, label, bb.labelX, baseY + yShift, fontReg, 8.248, colBlack);
      drawText(page, val, bb.valueX, baseY + yShift, fontReg, 8.248, colBlack);
    }

    drawText(page, 'Payment QR Code', bb.qrColX, 656.086 + yShift, fontBold, 8.998, colBlack);
    drawText(page, 'UPI ID:', bb.qrColX, 671.832 + yShift, fontReg, 8.248, colBlack);
    drawText(page, settings?.upiId || '', bb.qrColX, 681.579 + yShift, fontReg, 8.248, colBlack);

    if (payLogosImg) {
      const pl = bb.paymentLogos;
      page.drawImage(payLogosImg, {
        x: pl.x0,
        y: pageH - (pl.y1 + yShift),
        width: pl.x1 - pl.x0,
        height: pl.y1 - pl.y0
      });
    }
    if (qrImg) {
      const qr = bb.qrCode;
      page.drawImage(qrImg, {
        x: qr.x0,
        y: pageH - (qr.y1 + yShift),
        width: qr.x1 - qr.x0,
        height: qr.y1 - qr.y0
      });
    }

    // Terms & Conditions / Authorised Signatory box
    const tb = spec.termsBox;
    vLine(page, spec.midX, bb.y1 + yShift + bw, tb.y1 + yShift, colBlack, bw);
    vLine(page, spec.right - bw, bb.y1 + yShift + bw, tb.y1 + yShift, colBlack, bw);
    hLine(page, spec.left + bw, spec.midX + bw, tb.y1 + yShift - bw, colBlack, bw);
    hLine(page, spec.midX + bw, spec.right, tb.y1 + yShift - bw, colBlack, bw);

    drawText(page, 'Terms and Conditions', tb.textX, tb.titleBaselineY + yShift, fontBold, 8.998, colBlack);
    const termsLines = String(settings?.termsAndConditions || '').replace(/\r/g, '').split('\n');
    let ty = tb.firstLineBaselineY + yShift;
    for (const tLine of termsLines) {
      if (ty > tb.footerBaselineY + yShift - 12) break;
      if (tLine !== '') {
        const wrapped = wrapText(tLine, fontReg, 8.248, spec.midX - tb.textX - 6);
        for (const wl of wrapped) {
          drawText(page, wl, tb.textX, ty, fontReg, 8.248, colBlack);
          ty += tb.lineStep;
        }
      } else {
        ty += tb.lineStep;
      }
    }
    drawText(page, settings?.footerNote || '', tb.textX, tb.footerBaselineY + yShift, fontReg, 8.248, colBlack);

    // Authorised Signatory
    drawTextCenter(page, settings?.signatoryLine1 || 'Authorised Signatory For', tb.signatoryCenterX, tb.signatoryLine1Y + yShift, fontReg, 8.248, colBlack);
    drawTextCenter(page, settings?.signatoryLine2 || settings?.companyName || 'SR Bio Aqua Products', tb.signatoryCenterX, tb.signatoryLine2Y + yShift, fontReg, 8.248, colBlack);
  }

  return pdfDoc.save();
}

/**
 * Browser helper: loads cached Roboto TTFs + invoice images and returns PDF Uint8Array.
 */
export async function generateInvoicePdf(invoice, settings) {
  const { loadBrowserInvoiceAssets } = await import('./invoiceAssets.js');
  const assets = await loadBrowserInvoiceAssets();
  return generateInvoicePdfBytes(invoice, settings, assets);
}
