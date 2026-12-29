/**
 * Default company profile and invoice template constants.
 * Values are preserved verbatim from the approved SR Bio Aqua Products reference invoice.
 * No sample customer or transaction data is stored here.
 */

export const DEFAULT_COMPANY_SETTINGS = {
  companyName: 'SR Bio Aqua Products',
  addressLine1: 'Velpur 534222 Tanuku West Godavari Dist,',
  addressLine2: 'Tanuku, Andhra Pradesh, 534222',
  state: 'Andhra Pradesh',
  gstin: '37AWHPC1012B2ZF',
  mobile: '9959713456',
  email: 'sales@srbioaquaproducts.com',
  website: 'srbioaquaproducts.com',

  bankAccountHolder: 'SR BIO AQUA PRODUCTS',
  bankIfsc: 'SBIN0040925',
  bankAccountNo: '44292675802',
  bankName: 'State Bank of India ,TANUKU',

  upiId: '44292675802@SBI',
  upiPayeeName: 'SR BIO AQUA PRODUCTS',
  upiMobile: '9959713456',

  docTitle: 'TAX INVOICE',
  copyLabel: 'ORIGINAL FOR RECIPIENT',

  // Verbatim text from reference invoice (do not alter spelling without owner approval)
  termsAndConditions: [
    '1. Goods once sold will not be taken back or exchanged',
    '2. All disputes are subject to Tanuku jurisdiction only',
    '',
    '3. Theses products are Aqua Feed Supplements - All GST Expemted'
  ].join('\n'),
  footerNote: 'All GST Expemted - Aqua Feed Supplyments',

  signatoryLine1: 'Authorised Signatory For',
  signatoryLine2: 'SR Bio Aqua Products',

  // Default invoice numbering & payment settings for admin convenience
  nextInvoiceNumber: 1,
  invoicePrefix: '',
  defaultDueDays: 10,
  defaultPlaceOfSupply: 'Andhra Pradesh'
};

export const INDIAN_STATES = [
  'Andhra Pradesh',
  'Arunachal Pradesh',
  'Assam',
  'Bihar',
  'Chhattisgarh',
  'Goa',
  'Gujarat',
  'Haryana',
  'Himachal Pradesh',
  'Jharkhand',
  'Karnataka',
  'Kerala',
  'Madhya Pradesh',
  'Maharashtra',
  'Manipur',
  'Meghalaya',
  'Mizoram',
  'Nagaland',
  'Odisha',
  'Punjab',
  'Rajasthan',
  'Sikkim',
  'Tamil Nadu',
  'Telangana',
  'Tripura',
  'Uttar Pradesh',
  'Uttarakhand',
  'West Bengal',
  'Andaman and Nicobar Islands',
  'Chandigarh',
  'Dadra and Nagar Haveli and Daman and Diu',
  'Delhi',
  'Jammu and Kashmir',
  'Ladakh',
  'Lakshadweep',
  'Puducherry'
];

export const UNIT_OPTIONS = ['KGS', 'PCS', 'BAGS', 'LTR', 'BTL', 'BOX', 'GM', 'TON', 'PKT', 'NOS'];

export const TAX_RATE_OPTIONS = [
  { value: 0, label: '0% (Exempt / Nil)' },
  { value: 5, label: '5% GST' },
  { value: 12, label: '12% GST' },
  { value: 18, label: '18% GST' },
  { value: 28, label: '28% GST' }
];

/**
 * Product catalog options mapped from the existing SR Bio Aqua Products catalog.
 * Confirmed HSN code 23099090 applies to these five default products.
 * Unrelated or newly added products do not inherit this HSN automatically.
 */
export const INVOICE_PRODUCT_PRESETS = [
  {
    catalogId: 'sr-minwin',
    name: 'SR MINWIN',
    description: 'Minerals',
    defaultHsn: '23099090',
    defaultUnit: 'KGS',
    defaultTaxRate: 0
  },
  {
    catalogId: 'aqua-proby',
    name: 'AQUA PROBY+',
    description: 'Probiotics',
    defaultHsn: '23099090',
    defaultUnit: 'KGS',
    defaultTaxRate: 0
  },
  {
    catalogId: 'zeolite-gold-plus',
    name: 'ZEOLITE Gold Plus',
    description: 'Water Quality Management',
    defaultHsn: '23099090',
    defaultUnit: 'KGS',
    defaultTaxRate: 0
  },
  {
    catalogId: 'oxy-tab',
    name: 'AQUA Oxy Tab',
    description: 'Oxygen Supplement Tablets',
    defaultHsn: '23099090',
    defaultUnit: 'KGS',
    defaultTaxRate: 0
  },
  {
    catalogId: 'oxy-granules',
    name: 'Oxy Granules',
    description: 'Granular Oxygen Supplement',
    defaultHsn: '23099090',
    defaultUnit: 'KGS',
    defaultTaxRate: 0
  }
];
