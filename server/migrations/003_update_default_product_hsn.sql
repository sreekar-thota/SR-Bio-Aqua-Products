-- ============================================================================
-- Migration 003: Update Confirmed HSN Codes for Five Default Products
-- STATUS: PREPARED ONLY — DO NOT EXECUTE ON PRODUCTION WITHOUT SEPARATE APPROVAL.
--
-- Confirmed HSN codes:
--   sr-minwin         (SR MINWIN)         -> 23099090
--   aqua-proby        (AQUA PROBY+)       -> 23099090
--   zeolite-gold-plus (ZEOLITE Gold Plus) -> 23099090
--   oxy-tab           (AQUA Oxy Tab)      -> 23099090
--   oxy-granules      (Oxy Granules)      -> 23099090
--
-- Safety:
--   - Matched strictly by verified catalog_key values.
--   - Updates ONLY rows whose hsn is currently blank ('').
--   - Preserves product names, descriptions, rates, units, and GST tax_rate.
--   - Does NOT touch unrelated/custom products or finalized historical invoices.
--   - Wrapped in a single atomic transaction.
-- ============================================================================

BEGIN;

UPDATE products
SET hsn = '23099090'
WHERE catalog_key IN (
  'sr-minwin',
  'aqua-proby',
  'zeolite-gold-plus',
  'oxy-tab',
  'oxy-granules'
)
AND trim(COALESCE(hsn, '')) = '';

COMMIT;
