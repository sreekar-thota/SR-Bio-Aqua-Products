-- ============================================================================
-- Migration 005: Permanent Cancelled Invoice Deletion & Stock Addition Reversal
-- (Phase 10 — Step 10.2)
--
-- Scope:
--   1. Permanent invoice_identities registry with real PostgreSQL FK integrity:
--      - Backfills all existing invoices as state='active'.
--      - Repoints stock_movements.invoice_id FK from invoices(id) to
--        invoice_identities(invoice_id) ON DELETE RESTRICT without modifying
--        any existing stock_movements row.
--      - Adds BEFORE INSERT / BEFORE UPDATE triggers on invoices so every
--        invoice atomically registers & reserves its normalized invoice number.
--      - Adds immutability guard trigger on invoice_identities so deleted
--        tombstones can never be edited, reverted, or deleted.
--   2. Stock addition reversal (STOCK_ADD_REVERSAL):
--      - Adds reversed_movement_id UUID FK on stock_movements.
--      - Extends movement_type, direction, invoice_ref, and reason checks.
--      - Adds unique partial index uq_stock_movements_reversed_movement.
--      - Adds BEFORE INSERT trigger verifying target is STOCK_IN, same product,
--        and exact opposite quantity_delta.
--   3. Extends stock_idempotency.operation_type CHECK with INVOICE_DELETE and
--      STOCK_ADD_REVERSAL.
--
-- Explicit role grants (run per environment inside the same transaction):
--   Production role (sr_bio_app):
--     REVOKE ALL ON TABLE public.invoice_identities FROM sr_bio_app;
--     GRANT SELECT, INSERT, UPDATE ON TABLE public.invoice_identities TO sr_bio_app;
--     (Do NOT grant DELETE or TRUNCATE on invoice_identities; do NOT grant
--      UPDATE, DELETE, or TRUNCATE on stock_movements or stock_idempotency.)
--
--   Testing role (sr_bio_app_test):
--     REVOKE ALL ON TABLE public.invoice_identities FROM sr_bio_app_test;
--     GRANT SELECT, INSERT, UPDATE ON TABLE public.invoice_identities TO sr_bio_app_test;
--
-- Transactional, idempotent, preserves all existing business records.
-- ============================================================================

BEGIN;

-- ----------------------------------------------------------------------------
-- 1. Permanent invoice_identities registry & number reservation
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

-- Backfill existing invoices as active identities (safe to re-run)
INSERT INTO invoice_identities (invoice_id, invoice_number, state)
SELECT id, invoice_number, 'active'
FROM invoices
ON CONFLICT (invoice_id) DO NOTHING;

-- Guard triggers:
--   1. New invoice_identities must start in 'active' state (prevents forged tombstones).
--   2. Deleted tombstones are permanently immutable; invoice_id never changes.
--   3. Transition active -> deleted validates live invoice eligibility AND exact
--      tombstone parity right inside PostgreSQL (defense-in-depth alongside API checks).
--   4. Deferred constraint trigger forbids committing state='deleted' while the
--      live invoice row still exists.
--   5. BEFORE DELETE trigger on invoices forbids deleting any invoice unless its
--      identity has already passed transition to state='deleted'.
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

-- Validate every NEW stock movement with a non-null invoice_id references an ACTIVE
-- identity and existing live invoice (uses FOR SHARE to serialize with deletion).
CREATE OR REPLACE FUNCTION validate_stock_movement_active_invoice()
RETURNS TRIGGER AS $$
DECLARE
  live_id UUID;
  id_state TEXT;
BEGIN
  IF NEW.invoice_id IS NOT NULL THEN
    -- Lock order matches application transactions: invoices -> invoice_identities
    SELECT id INTO live_id
      FROM invoices
     WHERE id = NEW.invoice_id
     FOR SHARE;

    IF NOT FOUND THEN
      SELECT state INTO id_state
        FROM invoice_identities
       WHERE invoice_id = NEW.invoice_id;
      IF id_state = 'deleted' THEN
        RAISE EXCEPTION 'Cannot insert stock movement referencing deleted invoice identity %', NEW.invoice_id;
      END IF;
      RAISE EXCEPTION 'Cannot insert stock movement: live invoice % does not exist', NEW.invoice_id;
    END IF;

    SELECT state INTO id_state
      FROM invoice_identities
     WHERE invoice_id = NEW.invoice_id
     FOR SHARE;

    IF NOT FOUND OR id_state <> 'active' THEN
      RAISE EXCEPTION 'Cannot insert stock movement referencing inactive or deleted invoice identity %', NEW.invoice_id;
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_validate_stock_movement_active_invoice ON stock_movements;
CREATE TRIGGER trg_validate_stock_movement_active_invoice
  BEFORE INSERT ON stock_movements
  FOR EACH ROW EXECUTE FUNCTION validate_stock_movement_active_invoice();

-- Sync triggers on invoices so all inserts (including raw SQL) register atomically
-- and draft invoice_number edits stay synchronized (blocking reserved/deleted numbers)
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

-- Real PostgreSQL FK: invoices(id) -> invoice_identities(invoice_id)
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

-- Repoint stock_movements.invoice_id FK from invoices(id) to invoice_identities(invoice_id)
-- Zero stock_movements rows are modified; referential integrity remains DB-enforced forever.
DO $$
DECLARE
  fk_target regclass;
BEGIN
  SELECT confrelid INTO fk_target
  FROM pg_constraint
  WHERE conrelid = 'public.stock_movements'::regclass
    AND conname = 'stock_movements_invoice_id_fkey';

  IF fk_target IS NULL OR fk_target <> 'public.invoice_identities'::regclass THEN
    ALTER TABLE stock_movements
      DROP CONSTRAINT IF EXISTS stock_movements_invoice_id_fkey;
    ALTER TABLE stock_movements
      ADD CONSTRAINT stock_movements_invoice_id_fkey
      FOREIGN KEY (invoice_id) REFERENCES invoice_identities(invoice_id) ON DELETE RESTRICT;
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_invoice_identities_state
  ON invoice_identities (state);

-- ----------------------------------------------------------------------------
-- 2. Stock addition reversal (STOCK_ADD_REVERSAL) on stock_movements
-- ----------------------------------------------------------------------------
ALTER TABLE stock_movements
  ADD COLUMN IF NOT EXISTS reversed_movement_id UUID REFERENCES stock_movements(id) ON DELETE RESTRICT;

ALTER TABLE stock_movements
  DROP CONSTRAINT IF EXISTS stock_movements_movement_type_check,
  ADD CONSTRAINT stock_movements_movement_type_check CHECK (movement_type IN (
    'STOCK_IN',
    'STOCK_ADD_REVERSAL',
    'INVOICE_DEDUCTION',
    'INVOICE_CANCEL_RESTORE',
    'GOODS_RETURN_RESTORE',
    'ADJUSTMENT_IN',
    'ADJUSTMENT_OUT'
  ));

ALTER TABLE stock_movements
  DROP CONSTRAINT IF EXISTS chk_stock_direction,
  ADD CONSTRAINT chk_stock_direction CHECK (
    (movement_type IN ('STOCK_IN', 'INVOICE_CANCEL_RESTORE', 'GOODS_RETURN_RESTORE', 'ADJUSTMENT_IN') AND quantity_delta > 0)
    OR
    (movement_type IN ('STOCK_ADD_REVERSAL', 'INVOICE_DEDUCTION', 'ADJUSTMENT_OUT') AND quantity_delta < 0)
  );

ALTER TABLE stock_movements
  DROP CONSTRAINT IF EXISTS chk_stock_invoice_ref,
  ADD CONSTRAINT chk_stock_invoice_ref CHECK (
    (movement_type IN ('INVOICE_DEDUCTION', 'INVOICE_CANCEL_RESTORE', 'GOODS_RETURN_RESTORE') AND invoice_id IS NOT NULL)
    OR
    (movement_type IN ('STOCK_IN', 'STOCK_ADD_REVERSAL', 'ADJUSTMENT_IN', 'ADJUSTMENT_OUT') AND invoice_id IS NULL)
  );

ALTER TABLE stock_movements
  DROP CONSTRAINT IF EXISTS chk_stock_reason_required,
  ADD CONSTRAINT chk_stock_reason_required CHECK (
    movement_type NOT IN ('STOCK_ADD_REVERSAL', 'ADJUSTMENT_IN', 'ADJUSTMENT_OUT', 'INVOICE_CANCEL_RESTORE', 'GOODS_RETURN_RESTORE')
    OR length(trim(reason)) > 0
  );

ALTER TABLE stock_movements
  DROP CONSTRAINT IF EXISTS chk_stock_reversal_ref,
  ADD CONSTRAINT chk_stock_reversal_ref CHECK (
    (movement_type = 'STOCK_ADD_REVERSAL' AND reversed_movement_id IS NOT NULL)
    OR
    (movement_type <> 'STOCK_ADD_REVERSAL' AND reversed_movement_id IS NULL)
  );

CREATE UNIQUE INDEX IF NOT EXISTS uq_stock_movements_reversed_movement
  ON stock_movements (reversed_movement_id)
  WHERE movement_type = 'STOCK_ADD_REVERSAL';

-- Trigger verifying STOCK_ADD_REVERSAL references a STOCK_IN movement of the
-- same product and reverses its exact opposite quantity_delta.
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

DROP TRIGGER IF EXISTS trg_validate_stock_add_reversal ON stock_movements;
CREATE TRIGGER trg_validate_stock_add_reversal
  BEFORE INSERT ON stock_movements
  FOR EACH ROW EXECUTE FUNCTION validate_stock_add_reversal();

-- ----------------------------------------------------------------------------
-- 3. Extend stock_idempotency operation types
-- ----------------------------------------------------------------------------
ALTER TABLE stock_idempotency
  DROP CONSTRAINT IF EXISTS stock_idempotency_operation_type_check,
  ADD CONSTRAINT stock_idempotency_operation_type_check CHECK (operation_type IN (
    'STOCK_IN',
    'STOCK_ADD_REVERSAL',
    'ADJUSTMENT_IN',
    'ADJUSTMENT_OUT',
    'INVOICE_FINALIZE',
    'INVOICE_CANCEL_RESTORE',
    'GOODS_RETURN_RESTORE',
    'INVOICE_DELETE'
  ));

COMMIT;
