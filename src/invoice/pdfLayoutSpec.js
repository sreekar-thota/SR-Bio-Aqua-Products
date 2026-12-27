/**
 * Exact coordinate specification extracted programmatically from the reference A4 invoice PDF
 * (`594.96 x 841.92 pt`, borders `0.7498 pt`, fills `#dff0ca`, title `#407400`, badge `#868597`).
 * All Y coordinates are top-down PDF points (y=0 at top edge of A4 page).
 */

export const INVOICE_SPEC = {
  page: {
    width: 594.96,
    height: 841.92
  },
  colors: {
    white: '#ffffff',
    black: '#000000',
    headerGreen: '#dff0ca',
    brandGreen: '#407400',
    badgeGray: '#868597'
  },
  borderWidth: 0.7498,
  left: 29.992,
  right: 565.358,
  midX: 297.675, // Divider between left/right header, bill/ship, bank/qr, terms/signatory
  get contentWidth() {
    return this.right - this.left; // 535.366 pt
  },
  strokeLeft: 30.367,
  strokeRight: 564.983,

  // Top title bar
  topBar: {
    titleText: { x: 28.329, baselineY: 23.994, size: 9.913 },
    badgeRect: { x0: 94.851, y0: 13.872, x1: 220.82, y1: 28.868 },
    badgeText: { x: 98.343, baselineY: 23.994, size: 9.913 }
  },

  // Company & Invoice Meta box
  headerBox: {
    y0: 36.366,
    y1: 124.094,
    fillY0: 36.741,
    fillY1: 123.719,
    splitY: 82.479, // Between Invoice No/Date/Due and Vehicle No
    logo: { x0: 38.99, y0: 45.739, x1: 98.975, y1: 110.972 },
    companyX: 110.457,
    mobileX: 220.21,
    // Meta column centers (right half: 298.425..564.608)
    metaCols: [
      { key: 'invoiceNo', label: 'Invoice No.', centerX: 342.495 },
      { key: 'invoiceDate', label: 'Invoice Date', centerX: 431.409 },
      { key: 'dueDate', label: 'Due Date', centerX: 520.304 }
    ],
    vehicleX: 303.779
  },

  // Bill To / Ship To box
  partyBox: {
    y0: 124.469,
    y1: 219.695,
    billX: 36.237,
    billAddressValueX: 72.767,
    billMaxRight: 291.5,
    shipX: 303.709,
    shipAddressValueX: 340.239,
    shipMaxRight: 558.5
  },

  // Main Items Table
  itemsTable: {
    headerY0: 219.695,
    headerY1: 241.439,
    bodyY0: 242.189,
    bodyY1: 519.62, // Fixed minimum body bottom on single-page invoice (277.431 pt)
    totalY0: 520.37,
    totalY1: 541.364,
    receivedY0: 542.114,
    receivedY1: 563.109,
    rowHeight: 29.992,
    cols: [
      { key: 'sNo', label: 'S.NO.', x0: 29.992, x1: 81.73 },
      { key: 'items', label: 'ITEMS', x0: 81.73, x1: 242.189 },
      { key: 'hsn', label: 'HSN', x0: 242.189, x1: 317.92 },
      { key: 'qty', label: 'QTY.', x0: 317.92, x1: 392.152 },
      { key: 'rate', label: 'RATE', x0: 392.152, x1: 441.639 },
      { key: 'tax', label: 'TAX', x0: 441.639, x1: 484.379 },
      { key: 'amount', label: 'AMOUNT', x0: 484.379, x1: 565.358 }
    ],
    // Exact inner horizontal anchors matching reference PDF spans
    anchors: {
      sNoCenterX: 55.81,
      itemsLeftX: 86.966,
      itemsMaxRightX: 237.0,
      hsnRightX: 312.358,
      qtyRightX: 386.446,
      rateRightX: 436.347,
      taxRightX: 478.95,
      amountRightX: 559.615,
      totalLabelRightX: 236.642,
      totalQtyRightX: 386.298,
      totalTaxRightX: 478.789,
      totalAmountRightX: 559.448
    }
  },

  // HSN/SAC Tax Summary Table
  hsnTable: {
    y0: 569.857,
    subHeaderY: 581.854,
    headerY1: 593.851,
    dataRowHeight: 14.247,
    cols: [
      { x0: 29.992, x1: 131.217 }, // HSN/SAC
      { x0: 131.217, x1: 237.69 }, // Taxable Value
      { x0: 237.69, x1: 335.166, subX: 267.683 }, // CGST (Rate | Amount)
      { x0: 335.166, x1: 432.642, subX: 364.409 }, // SGST (Rate | Amount)
      { x0: 432.642, x1: 565.358 } // Total Tax Amount
    ],
    anchors: {
      hsnRightX: 125.488,
      taxableRightX: 232.008,
      cgstRateRightX: 265.975,
      cgstAmtRightX: 331.997,
      sgstRateRightX: 363.135,
      sgstAmtRightX: 429.156,
      totalTaxRightX: 559.105
    }
  },

  // Total Amount (in words) box
  wordsBox: {
    y0: 614.471,
    y1: 644.464,
    textX: 36.237,
    labelBaselineY: 626.093,
    valueBaselineY: 638.84
  },

  // Bank Details & Payment QR Code box
  bankBox: {
    y0: 644.089,
    y1: 712.321,
    labelX: 36.237,
    valueX: 116.244,
    qrColX: 301.05,
    paymentLogos: { x0: 301.424, y0: 689.827, x1: 416.146, y1: 697.325 },
    qrCode: { x0: 508.373, y0: 650.087, x1: 559.36, y1: 701.074 }
  },

  // Terms & Conditions / Authorised Signatory box
  termsBox: {
    y0: 712.321,
    y1: 797.8,
    textX: 36.237,
    titleBaselineY: 724.318,
    firstLineBaselineY: 736.315,
    lineStep: 9.748,
    footerBaselineY: 794.801,
    signatoryCenterX: 431.517,
    signatoryLine1Y: 768.557,
    signatoryLine2Y: 778.305
  }
};
