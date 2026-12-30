-- ============================================================================
-- SR Bio Aqua Products — Neon PostgreSQL Schema (Step 4)
-- Aligned with existing application structures in src/invoice/defaults.js,
-- src/invoice/calculations.js, server/storage.js, and server/apiHandler.js.
--
-- Rules:
--   - UUID primary keys for all business records.
--   - NUMERIC types for monetary values, quantities, rates, and taxes.
--   - Unique invoice numbers across ALL statuses (draft, final, cancelled);
--     cancelled invoice numbers are preserved and never reused.
--   - Historical snapshots for customer, line item, and company settings data
--     so finalized invoices remain immutable when master records change.
--   - PDF files are NOT stored in PostgreSQL (generated client-side).
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- Shared trigger function to maintain updated_at timestamps automatically
CREATE OR REPLACE FUNCTION set_updated_at()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- ----------------------------------------------------------------------------
-- 1. company_settings (single-row configuration table)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS company_settings (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  singleton_key TEXT NOT NULL UNIQUE DEFAULT 'default' CHECK (singleton_key = 'default'),

  company_name TEXT NOT NULL CHECK (length(trim(company_name)) > 0),
  address_line1 TEXT NOT NULL DEFAULT '',
  address_line2 TEXT NOT NULL DEFAULT '',
  state TEXT NOT NULL DEFAULT 'Andhra Pradesh',
  gstin TEXT NOT NULL DEFAULT '',
  mobile TEXT NOT NULL DEFAULT '',
  email TEXT NOT NULL DEFAULT '',
  website TEXT NOT NULL DEFAULT '',

  bank_account_holder TEXT NOT NULL DEFAULT '',
  bank_ifsc TEXT NOT NULL DEFAULT '',
  bank_account_no TEXT NOT NULL DEFAULT '',
  bank_name TEXT NOT NULL DEFAULT '',

  upi_id TEXT NOT NULL DEFAULT '',
  upi_payee_name TEXT NOT NULL DEFAULT '',
  upi_mobile TEXT NOT NULL DEFAULT '',

  doc_title TEXT NOT NULL DEFAULT 'TAX INVOICE',
  copy_label TEXT NOT NULL DEFAULT 'ORIGINAL FOR RECIPIENT',
  terms_and_conditions TEXT NOT NULL DEFAULT '',
  footer_note TEXT NOT NULL DEFAULT '',
  signatory_line1 TEXT NOT NULL DEFAULT '',
  signatory_line2 TEXT NOT NULL DEFAULT '',

  next_invoice_number INTEGER NOT NULL DEFAULT 1 CHECK (next_invoice_number >= 1),
  invoice_prefix TEXT NOT NULL DEFAULT '',
  default_due_days INTEGER NOT NULL DEFAULT 10 CHECK (default_due_days >= 0),
  default_place_of_supply TEXT NOT NULL DEFAULT 'Andhra Pradesh',

  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

DROP TRIGGER IF EXISTS trg_company_settings_updated_at ON company_settings;
CREATE TRIGGER trg_company_settings_updated_at
  BEFORE UPDATE ON company_settings
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ----------------------------------------------------------------------------
-- 2. customers
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS customers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL CHECK (length(trim(name)) > 0),
  address TEXT NOT NULL DEFAULT '',
  place_of_supply TEXT NOT NULL DEFAULT 'Andhra Pradesh',
  mobile TEXT NOT NULL DEFAULT '',
  gstin TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_customers_name_lower ON customers (lower(trim(name)));
CREATE INDEX IF NOT EXISTS idx_customers_mobile ON customers (mobile);

DROP TRIGGER IF EXISTS trg_customers_updated_at ON customers;
CREATE TRIGGER trg_customers_updated_at
  BEFORE UPDATE ON customers
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ----------------------------------------------------------------------------
-- 3. products (invoice builder product presets; separate from public catalogue)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS products (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  catalog_key TEXT UNIQUE,
  name TEXT NOT NULL CHECK (length(trim(name)) > 0),
  description TEXT NOT NULL DEFAULT '',
  hsn TEXT NOT NULL DEFAULT '',
  unit TEXT NOT NULL DEFAULT 'KGS' CHECK (length(trim(unit)) > 0),
  rate NUMERIC(14, 2) CHECK (rate IS NULL OR rate >= 0),
  tax_rate NUMERIC(5, 2) NOT NULL DEFAULT 0 CHECK (tax_rate >= 0 AND tax_rate <= 100),
  stock_qty NUMERIC(16, 3) NOT NULL DEFAULT 0,
  low_stock_threshold NUMERIC(16, 3) NOT NULL DEFAULT 0 CHECK (low_stock_threshold >= 0),
  active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_products_name_lower ON products (lower(trim(name)));
CREATE INDEX IF NOT EXISTS idx_products_active ON products (active);

DROP TRIGGER IF EXISTS trg_products_updated_at ON products;
CREATE TRIGGER trg_products_updated_at
  BEFORE UPDATE ON products
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ----------------------------------------------------------------------------
-- 4. invoices (with immutable historical party & company settings snapshots)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS invoices (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  invoice_number TEXT NOT NULL CHECK (length(trim(invoice_number)) > 0),
  invoice_number_normalized TEXT GENERATED ALWAYS AS (lower(trim(invoice_number))) STORED,

  -- Unique across draft, final, AND cancelled invoices — cancelled numbers are never reused
  CONSTRAINT uq_invoices_number_normalized UNIQUE (invoice_number_normalized),

  -- Optional reference to live customer record; ON DELETE SET NULL preserves invoice history
  customer_id UUID REFERENCES customers(id) ON DELETE SET NULL,

  invoice_date DATE NOT NULL,
  due_date DATE,
  vehicle_number TEXT NOT NULL DEFAULT '',

  -- Historical Bill To / Ship To snapshots (unaffected by later customer edits)
  bill_to_name TEXT NOT NULL CHECK (length(trim(bill_to_name)) > 0),
  bill_to_address TEXT NOT NULL DEFAULT '',
  bill_to_place_of_supply TEXT NOT NULL DEFAULT 'Andhra Pradesh',
  bill_to_mobile TEXT NOT NULL DEFAULT '',
  bill_to_gstin TEXT NOT NULL DEFAULT '',

  ship_to_same_as_bill BOOLEAN NOT NULL DEFAULT true,
  ship_to_name TEXT NOT NULL DEFAULT '',
  ship_to_address TEXT NOT NULL DEFAULT '',

  -- Exact NUMERIC monetary & quantity totals
  total_quantity NUMERIC(16, 3) NOT NULL DEFAULT 0 CHECK (total_quantity >= 0),
  total_quantity_display TEXT NOT NULL DEFAULT '0',
  total_taxable NUMERIC(16, 2) NOT NULL DEFAULT 0 CHECK (total_taxable >= 0),
  total_tax NUMERIC(16, 2) NOT NULL DEFAULT 0 CHECK (total_tax >= 0),
  grand_total NUMERIC(16, 2) NOT NULL DEFAULT 0 CHECK (grand_total >= 0),
  received_amount NUMERIC(16, 2) NOT NULL DEFAULT 0 CHECK (received_amount >= 0),
  balance_due NUMERIC(16, 2) NOT NULL DEFAULT 0,

  -- Lifecycle & payment validation
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'final', 'cancelled')),
  payment_status TEXT NOT NULL DEFAULT 'Zero' CHECK (payment_status IN ('Zero', 'Unpaid', 'Partial', 'Paid')),
  is_inter_state BOOLEAN NOT NULL DEFAULT false,
  requires_statutory_review BOOLEAN NOT NULL DEFAULT false,

  -- Frozen company/bank/terms snapshot at finalization time (no PDF binary stored)
  settings_snapshot JSONB,

  finalized_at TIMESTAMPTZ,
  stock_deducted_at TIMESTAMPTZ,
  cancelled_at TIMESTAMPTZ,
  cancellation_reason TEXT NOT NULL DEFAULT '',

  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),

  CONSTRAINT chk_invoices_cancelled_meta CHECK (
    status <> 'cancelled' OR (cancelled_at IS NOT NULL AND length(trim(cancellation_reason)) > 0)
  )
);

CREATE INDEX IF NOT EXISTS idx_invoices_invoice_date ON invoices (invoice_date DESC);
CREATE INDEX IF NOT EXISTS idx_invoices_status ON invoices (status);
CREATE INDEX IF NOT EXISTS idx_invoices_payment_status ON invoices (payment_status);
CREATE INDEX IF NOT EXISTS idx_invoices_bill_to_name_lower ON invoices (lower(trim(bill_to_name)));
CREATE INDEX IF NOT EXISTS idx_invoices_customer_id ON invoices (customer_id);

DROP TRIGGER IF EXISTS trg_invoices_updated_at ON invoices;
CREATE TRIGGER trg_invoices_updated_at
  BEFORE UPDATE ON invoices
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ----------------------------------------------------------------------------
-- 5. invoice_items (separate normalized line items preserving row order & snapshots)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS invoice_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  invoice_id UUID NOT NULL REFERENCES invoices(id) ON DELETE RESTRICT,
  product_id UUID REFERENCES products(id) ON DELETE SET NULL,
  sort_order INTEGER NOT NULL CHECK (sort_order >= 0),

  -- Historical line-item snapshot (unaffected by later product edits/price changes)
  name TEXT NOT NULL CHECK (length(trim(name)) > 0),
  description TEXT NOT NULL DEFAULT '',
  hsn TEXT NOT NULL DEFAULT '',
  quantity NUMERIC(16, 3) NOT NULL DEFAULT 0 CHECK (quantity >= 0),
  unit TEXT NOT NULL DEFAULT 'KGS' CHECK (length(trim(unit)) > 0),
  rate NUMERIC(16, 2) NOT NULL DEFAULT 0 CHECK (rate >= 0),
  tax_rate NUMERIC(5, 2) NOT NULL DEFAULT 0 CHECK (tax_rate >= 0 AND tax_rate <= 100),

  taxable_value NUMERIC(16, 2) NOT NULL DEFAULT 0 CHECK (taxable_value >= 0),
  tax_amount NUMERIC(16, 2) NOT NULL DEFAULT 0 CHECK (tax_amount >= 0),
  cgst_rate NUMERIC(5, 2) NOT NULL DEFAULT 0 CHECK (cgst_rate >= 0),
  cgst_amount NUMERIC(16, 2) NOT NULL DEFAULT 0 CHECK (cgst_amount >= 0),
  sgst_rate NUMERIC(5, 2) NOT NULL DEFAULT 0 CHECK (sgst_rate >= 0),
  sgst_amount NUMERIC(16, 2) NOT NULL DEFAULT 0 CHECK (sgst_amount >= 0),
  igst_rate NUMERIC(5, 2) NOT NULL DEFAULT 0 CHECK (igst_rate >= 0),
  igst_amount NUMERIC(16, 2) NOT NULL DEFAULT 0 CHECK (igst_amount >= 0),
  amount NUMERIC(16, 2) NOT NULL DEFAULT 0 CHECK (amount >= 0),

  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),

  CONSTRAINT uq_invoice_items_order UNIQUE (invoice_id, sort_order)
);

CREATE INDEX IF NOT EXISTS idx_invoice_items_invoice_id ON invoice_items (invoice_id, sort_order);
CREATE INDEX IF NOT EXISTS idx_invoice_items_product_id ON invoice_items (product_id);

DROP TRIGGER IF EXISTS trg_invoice_items_updated_at ON invoice_items;
CREATE TRIGGER trg_invoice_items_updated_at
  BEFORE UPDATE ON invoice_items
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ----------------------------------------------------------------------------
-- 6. payments (append-only payment history log matching server/apiHandler.js)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS payments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  invoice_id UUID NOT NULL REFERENCES invoices(id) ON DELETE RESTRICT,
  invoice_number TEXT NOT NULL CHECK (length(trim(invoice_number)) > 0),
  customer_name TEXT NOT NULL CHECK (length(trim(customer_name)) > 0),

  -- amount is the delta change applied to received_amount (matches existing app behavior)
  amount NUMERIC(16, 2) NOT NULL,
  previous_total_received NUMERIC(16, 2) NOT NULL DEFAULT 0 CHECK (previous_total_received >= 0),
  new_total_received NUMERIC(16, 2) NOT NULL DEFAULT 0 CHECK (new_total_received >= 0),

  mode TEXT NOT NULL DEFAULT 'Direct',
  reference TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  recorded_by TEXT NOT NULL DEFAULT 'admin',
  recorded_at TIMESTAMPTZ NOT NULL DEFAULT now(),

  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_payments_invoice_id ON payments (invoice_id);
CREATE INDEX IF NOT EXISTS idx_payments_recorded_at ON payments (recorded_at DESC);

DROP TRIGGER IF EXISTS trg_payments_updated_at ON payments;
CREATE TRIGGER trg_payments_updated_at
  BEFORE UPDATE ON payments
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ----------------------------------------------------------------------------
-- 7. share_tokens (cryptographically random expiring/revocable share links)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS share_tokens (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  token TEXT NOT NULL UNIQUE CHECK (length(token) >= 16),
  invoice_id UUID NOT NULL REFERENCES invoices(id) ON DELETE RESTRICT,
  expires_at TIMESTAMPTZ,
  revoked BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_share_tokens_invoice_id ON share_tokens (invoice_id);
CREATE INDEX IF NOT EXISTS idx_share_tokens_active ON share_tokens (token) WHERE revoked = false;

DROP TRIGGER IF EXISTS trg_share_tokens_updated_at ON share_tokens;
CREATE TRIGGER trg_share_tokens_updated_at
  BEFORE UPDATE ON share_tokens
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ----------------------------------------------------------------------------
-- 8. audit_log (administrative audit trail)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS audit_log (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  at TIMESTAMPTZ NOT NULL DEFAULT now(),
  actor TEXT NOT NULL DEFAULT 'admin',
  action TEXT NOT NULL CHECK (length(trim(action)) > 0),
  entity_type TEXT NOT NULL CHECK (length(trim(entity_type)) > 0),
  entity_id TEXT NOT NULL CHECK (length(trim(entity_id)) > 0),
  details TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_audit_log_at ON audit_log (at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_log_entity ON audit_log (entity_type, entity_id);

DROP TRIGGER IF EXISTS trg_audit_log_updated_at ON audit_log;
CREATE TRIGGER trg_audit_log_updated_at
  BEFORE UPDATE ON audit_log
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ----------------------------------------------------------------------------
-- 9. auth_rate_limits (persistent, cross-instance login rate limiting)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS auth_rate_limits (
  rate_key TEXT PRIMARY KEY CHECK (length(rate_key) = 64),
  attempt_count INTEGER NOT NULL DEFAULT 1 CHECK (attempt_count >= 1),
  window_reset_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_auth_rate_limits_reset_at
  ON auth_rate_limits (window_reset_at);

DROP TRIGGER IF EXISTS trg_auth_rate_limits_updated_at ON auth_rate_limits;
CREATE TRIGGER trg_auth_rate_limits_updated_at
  BEFORE UPDATE ON auth_rate_limits
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ----------------------------------------------------------------------------
-- 10. revoked_sessions (persistent, cross-instance logout / token revocation)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS revoked_sessions (
  jti_hash TEXT PRIMARY KEY CHECK (length(jti_hash) = 64),
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_revoked_sessions_expires_at
  ON revoked_sessions (expires_at);

-- ----------------------------------------------------------------------------
-- 10b. invoice_identities (permanent identity & deleted number reservation)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS invoice_identities (
  invoice_id UUID PRIMARY KEY,
  invoice_number TEXT NOT NULL CHECK (length(trim(invoice_number)) > 0),
  invoice_number_normalized TEXT GENERATED ALWAYS AS (lower(trim(invoice_number))) STORED,
  CONSTRAINT uq_invoice_identities_number_normalized UNIQUE (invoice_number_normalized),
  state TEXT NOT NULL DEFAULT 'active' CHECK (state IN ('active', 'deleted')),
  original_invoice_date DATE,
  original_grand_total NUMERIC(16, 2),
  original_total_tax NUMERIC(16, 2),
  had_stock_movements BOOLEAN NOT NULL DEFAULT false,
  deleted_reason TEXT NOT NULL DEFAULT '',
  deleted_by TEXT NOT NULL DEFAULT '',
  deleted_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chk_invoice_identities_deleted_meta CHECK (
    state <> 'deleted'
    OR (
      deleted_at IS NOT NULL
      AND length(trim(deleted_reason)) > 0
      AND length(trim(deleted_by)) > 0
    )
  )
);

CREATE INDEX IF NOT EXISTS idx_invoice_identities_state
  ON invoice_identities (state);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.invoices'::regclass
      AND conname = 'fk_invoices_identity'
  ) THEN
    ALTER TABLE invoices
      ADD CONSTRAINT fk_invoices_identity
      FOREIGN KEY (id) REFERENCES invoice_identities(invoice_id) ON DELETE RESTRICT;
  END IF;
END $$;

CREATE OR REPLACE FUNCTION guard_invoice_identities_insert()
RETURNS TRIGGER AS $$
BEGIN
  IF NEW.state <> 'active' THEN
    RAISE EXCEPTION 'New invoice identities must start in active state';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_guard_invoice_identities_insert ON invoice_identities;
CREATE TRIGGER trg_guard_invoice_identities_insert
  BEFORE INSERT ON invoice_identities
  FOR EACH ROW EXECUTE FUNCTION guard_invoice_identities_insert();

CREATE OR REPLACE FUNCTION guard_invoice_identities()
RETURNS TRIGGER AS $$
DECLARE
  inv RECORD;
  v_deducted NUMERIC(16, 3);
  v_restored NUMERIC(16, 3);
  v_has_movements BOOLEAN;
BEGIN
  IF NEW.invoice_id <> OLD.invoice_id THEN
    RAISE EXCEPTION 'invoice_identities.invoice_id cannot be changed';
  END IF;
  IF OLD.state = 'deleted' THEN
    RAISE EXCEPTION 'Deleted invoice identity % is permanently immutable', OLD.invoice_id;
  END IF;
  IF OLD.state = 'active' AND NEW.state = 'deleted' THEN
    IF NEW.invoice_number <> OLD.invoice_number THEN
      RAISE EXCEPTION 'Cannot change invoice_number while transitioning identity % to deleted', OLD.invoice_id;
    END IF;
    SELECT id, status, invoice_date, grand_total, total_tax, received_amount
      INTO inv
      FROM invoices
     WHERE id = OLD.invoice_id
     FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Cannot transition identity % to deleted: live invoice does not exist', OLD.invoice_id;
    END IF;
    IF inv.status <> 'cancelled' THEN
      RAISE EXCEPTION 'Cannot delete invoice %: status must be cancelled (got %)', OLD.invoice_id, inv.status;
    END IF;
    IF inv.received_amount <> 0 THEN
      RAISE EXCEPTION 'Cannot delete invoice %: received_amount must be 0', OLD.invoice_id;
    END IF;
    IF inv.total_tax <> 0 THEN
      RAISE EXCEPTION 'Cannot delete tax-bearing invoice %: total_tax must be 0', OLD.invoice_id;
    END IF;
    IF EXISTS (SELECT 1 FROM payments WHERE invoice_id = OLD.invoice_id) THEN
      RAISE EXCEPTION 'Cannot delete invoice %: payment records exist', OLD.invoice_id;
    END IF;
    SELECT
      COALESCE(SUM(CASE WHEN movement_type = 'INVOICE_DEDUCTION' THEN -quantity_delta ELSE 0 END), 0),
      COALESCE(SUM(CASE WHEN movement_type IN ('GOODS_RETURN_RESTORE', 'INVOICE_CANCEL_RESTORE') THEN quantity_delta ELSE 0 END), 0),
      COUNT(*) > 0
      INTO v_deducted, v_restored, v_has_movements
      FROM stock_movements
     WHERE invoice_id = OLD.invoice_id;
    IF v_deducted > v_restored THEN
      RAISE EXCEPTION 'Cannot delete invoice %: unresolved stock restoration remaining (% KGS)',
        OLD.invoice_id, (v_deducted - v_restored);
    END IF;
    IF NEW.original_invoice_date IS DISTINCT FROM inv.invoice_date
       OR NEW.original_grand_total IS DISTINCT FROM inv.grand_total
       OR NEW.original_total_tax IS DISTINCT FROM inv.total_tax
       OR NEW.had_stock_movements IS DISTINCT FROM v_has_movements THEN
      RAISE EXCEPTION 'Tombstone metadata does not match live invoice %', OLD.invoice_id;
    END IF;
    IF NEW.deleted_at IS NULL
       OR length(trim(COALESCE(NEW.deleted_reason, ''))) = 0
       OR length(trim(COALESCE(NEW.deleted_by, ''))) = 0 THEN
      RAISE EXCEPTION 'Valid deletion reason, actor, and timestamp are required for invoice %', OLD.invoice_id;
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_guard_invoice_identities ON invoice_identities;
CREATE TRIGGER trg_guard_invoice_identities
  BEFORE UPDATE ON invoice_identities
  FOR EACH ROW EXECUTE FUNCTION guard_invoice_identities();

CREATE OR REPLACE FUNCTION check_deleted_identity_no_live_invoice()
RETURNS TRIGGER AS $$
BEGIN
  IF NEW.state = 'deleted' AND EXISTS (SELECT 1 FROM invoices WHERE id = NEW.invoice_id) THEN
    RAISE EXCEPTION 'Inconsistent state at commit: identity % is marked deleted while live invoice still exists', NEW.invoice_id;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_check_deleted_identity_no_live_invoice ON invoice_identities;
CREATE CONSTRAINT TRIGGER trg_check_deleted_identity_no_live_invoice
  AFTER UPDATE ON invoice_identities
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION check_deleted_identity_no_live_invoice();

CREATE OR REPLACE FUNCTION guard_invoice_delete()
RETURNS TRIGGER AS $$
DECLARE
  id_state TEXT;
BEGIN
  SELECT state INTO id_state
    FROM invoice_identities
   WHERE invoice_id = OLD.id
   FOR SHARE;
  IF NOT FOUND OR id_state <> 'deleted' THEN
    RAISE EXCEPTION 'Cannot delete invoice % directly: identity must first transition to deleted after passing eligibility checks', OLD.id;
  END IF;
  RETURN OLD;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_guard_invoice_delete ON invoices;
CREATE TRIGGER trg_guard_invoice_delete
  BEFORE DELETE ON invoices
  FOR EACH ROW EXECUTE FUNCTION guard_invoice_delete();

CREATE OR REPLACE FUNCTION sync_invoice_identity_insert()
RETURNS TRIGGER AS $$
BEGIN
  INSERT INTO invoice_identities (invoice_id, invoice_number, state)
  VALUES (NEW.id, NEW.invoice_number, 'active');
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_sync_invoice_identity_insert ON invoices;
CREATE TRIGGER trg_sync_invoice_identity_insert
  BEFORE INSERT ON invoices
  FOR EACH ROW EXECUTE FUNCTION sync_invoice_identity_insert();

CREATE OR REPLACE FUNCTION sync_invoice_identity_update()
RETURNS TRIGGER AS $$
BEGIN
  IF lower(trim(NEW.invoice_number)) <> lower(trim(OLD.invoice_number))
     OR NEW.invoice_number <> OLD.invoice_number THEN
    UPDATE invoice_identities
       SET invoice_number = NEW.invoice_number
     WHERE invoice_id = NEW.id
       AND state = 'active';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_sync_invoice_identity_update ON invoices;
CREATE TRIGGER trg_sync_invoice_identity_update
  BEFORE UPDATE OF invoice_number ON invoices
  FOR EACH ROW EXECUTE FUNCTION sync_invoice_identity_update();

CREATE OR REPLACE FUNCTION validate_stock_movement_active_invoice()
RETURNS TRIGGER AS $$
DECLARE
  live_id UUID;
  id_state TEXT;
BEGIN
  IF NEW.invoice_id IS NOT NULL THEN
    SELECT id INTO live_id FROM invoices WHERE id = NEW.invoice_id FOR SHARE;
    IF NOT FOUND THEN
      SELECT state INTO id_state FROM invoice_identities WHERE invoice_id = NEW.invoice_id;
      IF id_state = 'deleted' THEN
        RAISE EXCEPTION 'Cannot insert stock movement referencing deleted invoice identity %', NEW.invoice_id;
      END IF;
      RAISE EXCEPTION 'Cannot insert stock movement: live invoice % does not exist', NEW.invoice_id;
    END IF;
    SELECT state INTO id_state FROM invoice_identities WHERE invoice_id = NEW.invoice_id FOR SHARE;
    IF NOT FOUND OR id_state <> 'active' THEN
      RAISE EXCEPTION 'Cannot insert stock movement referencing inactive or deleted invoice identity %', NEW.invoice_id;
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION validate_stock_add_reversal()
RETURNS TRIGGER AS $$
DECLARE
  orig RECORD;
BEGIN
  IF NEW.movement_type = 'STOCK_ADD_REVERSAL' THEN
    SELECT id, product_id, movement_type, quantity_delta
      INTO orig
      FROM stock_movements
     WHERE id = NEW.reversed_movement_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Referenced movement % does not exist', NEW.reversed_movement_id;
    END IF;
    IF orig.movement_type <> 'STOCK_IN' THEN
      RAISE EXCEPTION 'Only STOCK_IN movements can be reversed via STOCK_ADD_REVERSAL (got %)', orig.movement_type;
    END IF;
    IF orig.product_id <> NEW.product_id THEN
      RAISE EXCEPTION 'Reversal product_id does not match original STOCK_IN movement product_id';
    END IF;
    IF NEW.quantity_delta <> (-orig.quantity_delta) THEN
      RAISE EXCEPTION 'Reversal quantity_delta (%) must be exact opposite of original STOCK_IN quantity_delta (%)',
        NEW.quantity_delta, orig.quantity_delta;
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- ----------------------------------------------------------------------------
-- 11. stock_movements (immutable append-only stock movement ledger)
-- ----------------------------------------------------------------------------
CREATE SEQUENCE IF NOT EXISTS public.stock_movements_ledger_seq_seq AS BIGINT START WITH 1 INCREMENT BY 1;

CREATE TABLE IF NOT EXISTS stock_movements (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  ledger_seq BIGINT NOT NULL DEFAULT nextval('public.stock_movements_ledger_seq_seq'),
  product_id UUID NOT NULL REFERENCES products(id) ON DELETE RESTRICT,
  invoice_id UUID REFERENCES invoice_identities(invoice_id) ON DELETE RESTRICT,
  invoice_number TEXT NOT NULL DEFAULT '',
  return_operation_id UUID,
  reversed_movement_id UUID REFERENCES stock_movements(id) ON DELETE RESTRICT,
  movement_type TEXT NOT NULL CHECK (movement_type IN (
    'STOCK_IN',
    'STOCK_ADD_REVERSAL',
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

  CONSTRAINT chk_stock_balance_math CHECK (previous_balance + quantity_delta = new_balance),
  CONSTRAINT chk_stock_direction CHECK (
    (movement_type IN ('STOCK_IN', 'INVOICE_CANCEL_RESTORE', 'GOODS_RETURN_RESTORE', 'ADJUSTMENT_IN') AND quantity_delta > 0)
    OR
    (movement_type IN ('STOCK_ADD_REVERSAL', 'INVOICE_DEDUCTION', 'ADJUSTMENT_OUT') AND quantity_delta < 0)
  ),
  CONSTRAINT chk_stock_invoice_ref CHECK (
    (movement_type IN ('INVOICE_DEDUCTION', 'INVOICE_CANCEL_RESTORE', 'GOODS_RETURN_RESTORE') AND invoice_id IS NOT NULL)
    OR
    (movement_type IN ('STOCK_IN', 'STOCK_ADD_REVERSAL', 'ADJUSTMENT_IN', 'ADJUSTMENT_OUT') AND invoice_id IS NULL)
  ),
  CONSTRAINT chk_stock_reason_required CHECK (
    movement_type NOT IN ('STOCK_ADD_REVERSAL', 'ADJUSTMENT_IN', 'ADJUSTMENT_OUT', 'INVOICE_CANCEL_RESTORE', 'GOODS_RETURN_RESTORE')
    OR length(trim(reason)) > 0
  ),
  CONSTRAINT chk_stock_return_op CHECK (
    movement_type NOT IN ('INVOICE_CANCEL_RESTORE', 'GOODS_RETURN_RESTORE')
    OR return_operation_id IS NOT NULL
  ),
  CONSTRAINT chk_stock_reversal_ref CHECK (
    (movement_type = 'STOCK_ADD_REVERSAL' AND reversed_movement_id IS NOT NULL)
    OR
    (movement_type <> 'STOCK_ADD_REVERSAL' AND reversed_movement_id IS NULL)
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_stock_movements_invoice_deduction
  ON stock_movements (invoice_id, product_id)
  WHERE movement_type = 'INVOICE_DEDUCTION';

CREATE UNIQUE INDEX IF NOT EXISTS uq_stock_movements_reversed_movement
  ON stock_movements (reversed_movement_id)
  WHERE movement_type = 'STOCK_ADD_REVERSAL';

CREATE UNIQUE INDEX IF NOT EXISTS uq_stock_movements_ledger_seq
  ON stock_movements (ledger_seq);

CREATE INDEX IF NOT EXISTS idx_stock_movements_product_seq
  ON stock_movements (product_id, ledger_seq DESC);

CREATE INDEX IF NOT EXISTS idx_stock_movements_product_created
  ON stock_movements (product_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_stock_movements_invoice_product
  ON stock_movements (invoice_id, product_id, movement_type)
  WHERE invoice_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_stock_movements_return_op
  ON stock_movements (return_operation_id)
  WHERE return_operation_id IS NOT NULL;

DROP TRIGGER IF EXISTS trg_validate_stock_movement_active_invoice ON stock_movements;
CREATE TRIGGER trg_validate_stock_movement_active_invoice
  BEFORE INSERT ON stock_movements
  FOR EACH ROW EXECUTE FUNCTION validate_stock_movement_active_invoice();

DROP TRIGGER IF EXISTS trg_validate_stock_add_reversal ON stock_movements;
CREATE TRIGGER trg_validate_stock_add_reversal
  BEFORE INSERT ON stock_movements
  FOR EACH ROW EXECUTE FUNCTION validate_stock_add_reversal();

-- ----------------------------------------------------------------------------
-- 12. stock_idempotency (immutable idempotency registry)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS stock_idempotency (
  idempotency_key TEXT PRIMARY KEY CHECK (length(trim(idempotency_key)) BETWEEN 8 AND 160),
  operation_type TEXT NOT NULL CHECK (operation_type IN (
    'STOCK_IN',
    'STOCK_ADD_REVERSAL',
    'ADJUSTMENT_IN',
    'ADJUSTMENT_OUT',
    'INVOICE_FINALIZE',
    'INVOICE_CANCEL_RESTORE',
    'GOODS_RETURN_RESTORE',
    'INVOICE_DELETE',
    'STOCK_MOVEMENT_DELETE',
    'STOCK_TEST_RESET'
  )),
  request_hash TEXT NOT NULL CHECK (length(request_hash) = 64),
  result_summary JSONB NOT NULL,
  actor TEXT NOT NULL CHECK (length(trim(actor)) > 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ----------------------------------------------------------------------------
-- 13. deleted_stock_movements (append-only tombstone table for Phase 11)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.deleted_stock_movements (
  movement_id UUID PRIMARY KEY,
  product_id UUID NOT NULL REFERENCES public.products(id) ON DELETE RESTRICT,
  movement_type TEXT NOT NULL CHECK (movement_type IN (
    'STOCK_IN',
    'ADJUSTMENT_IN',
    'ADJUSTMENT_OUT',
    'STOCK_ADD_REVERSAL',
    'INVOICE_DEDUCTION',
    'INVOICE_CANCEL_RESTORE',
    'GOODS_RETURN_RESTORE'
  )),
  quantity_delta NUMERIC(16, 3) NOT NULL CHECK (quantity_delta <> 0),
  previous_balance NUMERIC(16, 3) NOT NULL,
  new_balance NUMERIC(16, 3) NOT NULL,
  original_ledger_seq BIGINT NOT NULL,
  original_created_at TIMESTAMPTZ NOT NULL,
  original_idempotency_key TEXT NOT NULL UNIQUE CHECK (length(btrim(original_idempotency_key)) BETWEEN 8 AND 160),
  reversed_movement_id UUID,
  invoice_id UUID REFERENCES public.invoice_identities(invoice_id) ON DELETE RESTRICT,
  invoice_number TEXT NOT NULL DEFAULT '',
  return_operation_id UUID,
  reset_operation_id UUID,
  original_unit TEXT NOT NULL DEFAULT 'KGS',
  original_actor TEXT NOT NULL DEFAULT '',
  original_reason TEXT NOT NULL DEFAULT '',
  deleted_reason TEXT NOT NULL CHECK (length(btrim(deleted_reason)) > 0),
  deleted_by TEXT NOT NULL CHECK (length(btrim(deleted_by)) > 0),
  deleted_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  deletion_idempotency_key TEXT NOT NULL UNIQUE CHECK (length(btrim(deletion_idempotency_key)) BETWEEN 8 AND 160)
);

CREATE INDEX IF NOT EXISTS idx_deleted_stock_movements_product
  ON public.deleted_stock_movements (product_id, deleted_at DESC);

CREATE INDEX IF NOT EXISTS idx_deleted_stock_movements_reset_op
  ON public.deleted_stock_movements (reset_operation_id)
  WHERE reset_operation_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_deleted_stock_movements_invoice
  ON public.deleted_stock_movements (invoice_id)
  WHERE invoice_id IS NOT NULL;

-- Least-privilege runtime role grants for stock_movements, deleted_stock_movements,
-- and stock_movements_ledger_seq_seq (column-level INSERT excludes ledger_seq, id, created_at):
--   REVOKE ALL ON TABLE public.stock_movements FROM <runtime_role>;
--   GRANT SELECT ON TABLE public.stock_movements TO <runtime_role>;
--   GRANT INSERT (
--     product_id, invoice_id, invoice_number, return_operation_id,
--     reversed_movement_id, movement_type, quantity_delta,
--     previous_balance, new_balance, unit, actor, reason, idempotency_key
--   ) ON TABLE public.stock_movements TO <runtime_role>;
--   REVOKE ALL ON TABLE public.deleted_stock_movements FROM <runtime_role>;
--   GRANT SELECT ON TABLE public.deleted_stock_movements TO <runtime_role>;
--   REVOKE ALL ON SEQUENCE public.stock_movements_ledger_seq_seq FROM <runtime_role>;
--   GRANT USAGE ON SEQUENCE public.stock_movements_ledger_seq_seq TO <runtime_role>;
