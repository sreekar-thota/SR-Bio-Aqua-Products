-- ============================================================================
-- Migration 004: Stock Management & Immutable Movement Ledger (Phase 9)
--
-- Scope:
--   - Extends products with signed stock_qty and nonnegative low_stock_threshold
--     (initializes all 5 existing fixed products to 0.000 KGS).
--   - Extends invoices with stock_deducted_at TIMESTAMPTZ (historical rows stay NULL).
--   - Creates append-only stock_movements ledger (supports signed negative balances,
--     multiple partial/full goods returns, and unique deduction per invoice+product).
--   - Creates append-only stock_idempotency registry.
--
-- Role Grants (run explicitly per environment after this migration):
--   Production role (sr_bio_app):
--     REVOKE ALL ON TABLE public.stock_movements FROM sr_bio_app;
--     REVOKE ALL ON TABLE public.stock_idempotency FROM sr_bio_app;
--     GRANT SELECT, INSERT ON TABLE public.stock_movements TO sr_bio_app;
--     GRANT SELECT, INSERT ON TABLE public.stock_idempotency TO sr_bio_app;
--
--   Testing role (sr_bio_app_test):
--     REVOKE ALL ON TABLE public.stock_movements FROM sr_bio_app_test;
--     REVOKE ALL ON TABLE public.stock_idempotency FROM sr_bio_app_test;
--     GRANT SELECT, INSERT ON TABLE public.stock_movements TO sr_bio_app_test;
--     GRANT SELECT, INSERT ON TABLE public.stock_idempotency TO sr_bio_app_test;
--
-- Safe to re-run (idempotent). Never resets existing stock quantities.
-- ============================================================================

BEGIN;

-- 1. Extend products: signed stock_qty allowed; threshold must be >= 0
ALTER TABLE products
  ADD COLUMN IF NOT EXISTS stock_qty NUMERIC(16, 3) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS low_stock_threshold NUMERIC(16, 3) NOT NULL DEFAULT 0;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.products'::regclass
      AND conname = 'chk_products_low_stock_threshold_nonneg'
  ) THEN
    ALTER TABLE products
      ADD CONSTRAINT chk_products_low_stock_threshold_nonneg
      CHECK (low_stock_threshold >= 0);
  END IF;
END $$;

-- 2. Extend invoices: track whether stock deduction has occurred
ALTER TABLE invoices
  ADD COLUMN IF NOT EXISTS stock_deducted_at TIMESTAMPTZ;

-- 3. Immutable append-only stock movement ledger (signed balances permitted)
CREATE TABLE IF NOT EXISTS stock_movements (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  product_id UUID NOT NULL REFERENCES products(id) ON DELETE RESTRICT,
  invoice_id UUID REFERENCES invoices(id) ON DELETE RESTRICT,
  invoice_number TEXT NOT NULL DEFAULT '',
  return_operation_id UUID,
  movement_type TEXT NOT NULL CHECK (movement_type IN (
    'STOCK_IN',
    'INVOICE_DEDUCTION',
    'INVOICE_CANCEL_RESTORE',
    'GOODS_RETURN_RESTORE',
    'ADJUSTMENT_IN',
    'ADJUSTMENT_OUT'
  )),
  quantity_delta NUMERIC(16, 3) NOT NULL CHECK (quantity_delta <> 0),
  previous_balance NUMERIC(16, 3) NOT NULL,
  new_balance NUMERIC(16, 3) NOT NULL,
  unit TEXT NOT NULL CHECK (unit = 'KGS'),
  actor TEXT NOT NULL CHECK (length(trim(actor)) > 0),
  reason TEXT NOT NULL DEFAULT '',
  idempotency_key TEXT NOT NULL UNIQUE CHECK (length(trim(idempotency_key)) BETWEEN 8 AND 160),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),

  -- Exact signed balance arithmetic
  CONSTRAINT chk_stock_balance_math CHECK (previous_balance + quantity_delta = new_balance),

  -- Strict movement sign direction
  CONSTRAINT chk_stock_direction CHECK (
    (movement_type IN ('STOCK_IN', 'INVOICE_CANCEL_RESTORE', 'GOODS_RETURN_RESTORE', 'ADJUSTMENT_IN') AND quantity_delta > 0)
    OR
    (movement_type IN ('INVOICE_DEDUCTION', 'ADJUSTMENT_OUT') AND quantity_delta < 0)
  ),

  -- Mandatory invoice reference rules
  CONSTRAINT chk_stock_invoice_ref CHECK (
    (movement_type IN ('INVOICE_DEDUCTION', 'INVOICE_CANCEL_RESTORE', 'GOODS_RETURN_RESTORE') AND invoice_id IS NOT NULL)
    OR
    (movement_type IN ('STOCK_IN', 'ADJUSTMENT_IN', 'ADJUSTMENT_OUT') AND invoice_id IS NULL)
  ),

  -- Mandatory reason for adjustments, cancellations, and goods returns
  CONSTRAINT chk_stock_reason_required CHECK (
    movement_type NOT IN ('ADJUSTMENT_IN', 'ADJUSTMENT_OUT', 'INVOICE_CANCEL_RESTORE', 'GOODS_RETURN_RESTORE')
    OR length(trim(reason)) > 0
  ),

  -- Return operation ID required for restoration entries
  CONSTRAINT chk_stock_return_op CHECK (
    movement_type NOT IN ('INVOICE_CANCEL_RESTORE', 'GOODS_RETURN_RESTORE')
    OR return_operation_id IS NOT NULL
  )
);

-- Database-level uniqueness preventing duplicate deduction per (invoice, product)
CREATE UNIQUE INDEX IF NOT EXISTS uq_stock_movements_invoice_deduction
  ON stock_movements (invoice_id, product_id)
  WHERE movement_type = 'INVOICE_DEDUCTION';

CREATE INDEX IF NOT EXISTS idx_stock_movements_product_created
  ON stock_movements (product_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_stock_movements_invoice_product
  ON stock_movements (invoice_id, product_id, movement_type)
  WHERE invoice_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_stock_movements_return_op
  ON stock_movements (return_operation_id)
  WHERE return_operation_id IS NOT NULL;

-- 4. Immutable idempotency registry (prevents replay & key-reuse payload mismatch)
CREATE TABLE IF NOT EXISTS stock_idempotency (
  idempotency_key TEXT PRIMARY KEY CHECK (length(trim(idempotency_key)) BETWEEN 8 AND 160),
  operation_type TEXT NOT NULL CHECK (operation_type IN (
    'STOCK_IN',
    'ADJUSTMENT_IN',
    'ADJUSTMENT_OUT',
    'INVOICE_FINALIZE',
    'INVOICE_CANCEL_RESTORE',
    'GOODS_RETURN_RESTORE'
  )),
  request_hash TEXT NOT NULL CHECK (length(request_hash) = 64),
  result_summary JSONB NOT NULL,
  actor TEXT NOT NULL CHECK (length(trim(actor)) > 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

COMMIT;
