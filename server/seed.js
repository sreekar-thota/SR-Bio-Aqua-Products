import { pathToFileURL } from 'url';
import { query, closePool } from './db.js';
import { DEFAULT_COMPANY_SETTINGS, INVOICE_PRODUCT_PRESETS } from '../src/invoice/defaults.js';

/**
 * Idempotently seeds DEFAULT_COMPANY_SETTINGS and the 5 default product presets.
 * Never inserts sample customers, invoices, or payments.
 * Never overwrites existing rows on re-run (ON CONFLICT DO NOTHING).
 */
export async function seedDatabase() {
  const s = DEFAULT_COMPANY_SETTINGS;

  const settingsRes = await query(
    `INSERT INTO company_settings (
      singleton_key,
      company_name, address_line1, address_line2, state, gstin, mobile, email, website,
      bank_account_holder, bank_ifsc, bank_account_no, bank_name,
      upi_id, upi_payee_name, upi_mobile,
      doc_title, copy_label, terms_and_conditions, footer_note,
      signatory_line1, signatory_line2,
      next_invoice_number, invoice_prefix, default_due_days, default_place_of_supply
    ) VALUES (
      'default',
      $1, $2, $3, $4, $5, $6, $7, $8,
      $9, $10, $11, $12,
      $13, $14, $15,
      $16, $17, $18, $19,
      $20, $21,
      $22, $23, $24, $25
    )
    ON CONFLICT (singleton_key) DO NOTHING
    RETURNING id`,
    [
      s.companyName,
      s.addressLine1,
      s.addressLine2,
      s.state,
      s.gstin,
      s.mobile,
      s.email,
      s.website,
      s.bankAccountHolder,
      s.bankIfsc,
      s.bankAccountNo,
      s.bankName,
      s.upiId,
      s.upiPayeeName,
      s.upiMobile,
      s.docTitle,
      s.copyLabel,
      s.termsAndConditions,
      s.footerNote,
      s.signatoryLine1,
      s.signatoryLine2,
      s.nextInvoiceNumber,
      s.invoicePrefix,
      s.defaultDueDays,
      s.defaultPlaceOfSupply
    ]
  );

  let productsInserted = 0;
  for (const p of INVOICE_PRODUCT_PRESETS) {
    const res = await query(
      `INSERT INTO products (catalog_key, name, description, hsn, unit, rate, tax_rate, active)
       VALUES ($1, $2, $3, $4, $5, $6, $7, true)
       ON CONFLICT (catalog_key) DO NOTHING
       RETURNING id`,
      [
        p.catalogId,
        p.name,
        p.description || '',
        p.defaultHsn || '',
        p.defaultUnit || 'KGS',
        null,
        p.defaultTaxRate ?? 0
      ]
    );
    if (res.length > 0) productsInserted += 1;
  }

  return {
    settingsInserted: settingsRes.length,
    productsInserted,
    totalPresetProducts: INVOICE_PRODUCT_PRESETS.length
  };
}

// Run directly via: node server/seed.js
const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  try {
    const result = await seedDatabase();
    console.log(
      `Seed complete: company_settings inserted=${result.settingsInserted}, products inserted=${result.productsInserted}/${result.totalPresetProducts} (existing records preserved).`
    );
  } catch (err) {
    console.error('Seed failed:', err.message);
    process.exitCode = 1;
  } finally {
    await closePool();
  }
}
