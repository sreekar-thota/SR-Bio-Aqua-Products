-- ============================================================================
-- Migration 006: Permanent Individual Stock Movement Deletion (Phase 11)
--
-- Scope:
--   1. Monotonic ledger_seq BIGINT column + sequence on stock_movements for
--      unambiguous chronological LIFO ordering (even on identical timestamps).
--   2. Append-only public.deleted_stock_movements tombstone table preventing
--      movement UUID & original idempotency_key resurrection.
--   3. BEFORE INSERT trigger blocking reuse of deleted movement IDs or
--      original idempotency keys.
--   4. Narrowly scoped SECURITY DEFINER function:
--      public.delete_eligible_stock_movement(...)
--      - Fixed search_path = pg_catalog, pg_temp
--      - 100% schema-qualified references, zero dynamic SQL
--      - Enforces latest-only (LIFO), allowed types, non-invoice, unreversed,
--        expected balance confirmation, exact decimal balance restoration,
--        tombstone insert, audit log, and idempotency replay inside one tx.
--   5. Extends stock_idempotency.operation_type CHECK with STOCK_MOVEMENT_DELETE.
--
-- Explicit role grants (run per environment in the same transaction):
--   Production role (sr_bio_app):
--     REVOKE ALL ON TABLE public.stock_movements FROM sr_bio_app;
--     GRANT SELECT ON TABLE public.stock_movements TO sr_bio_app;
--     GRANT INSERT (
--       product_id, invoice_id, invoice_number, return_operation_id,
--       reversed_movement_id, movement_type, quantity_delta,
--       previous_balance, new_balance, unit, actor, reason, idempotency_key
--     ) ON TABLE public.stock_movements TO sr_bio_app;
--     REVOKE ALL ON TABLE public.deleted_stock_movements FROM sr_bio_app;
--     GRANT SELECT ON TABLE public.deleted_stock_movements TO sr_bio_app;
--     REVOKE ALL ON SEQUENCE public.stock_movements_ledger_seq_seq FROM sr_bio_app;
--     GRANT USAGE ON SEQUENCE public.stock_movements_ledger_seq_seq TO sr_bio_app;
--     REVOKE ALL ON FUNCTION public.delete_eligible_stock_movement(UUID, TEXT, TEXT, TEXT, BOOLEAN, NUMERIC, NUMERIC) FROM PUBLIC;
--     GRANT EXECUTE ON FUNCTION public.delete_eligible_stock_movement(UUID, TEXT, TEXT, TEXT, BOOLEAN, NUMERIC, NUMERIC) TO sr_bio_app;
--     (Do NOT grant DELETE/UPDATE/TRUNCATE on stock_movements, stock_idempotency,
--      or deleted_stock_movements, and do NOT grant table-level INSERT on
--      stock_movements or UPDATE/SELECT on stock_movements_ledger_seq_seq.)
--
--   Testing role (sr_bio_app_test):
--     Same grants substituting sr_bio_app_test for sr_bio_app.
--
-- Note on SECURITY DEFINER owner:
--   Owned by the executing database owner (neondb_owner) on Neon Serverless
--   PostgreSQL so that the function can DELETE from public.stock_movements and
--   INSERT into public.deleted_stock_movements without granting those
--   privileges directly to the runtime role (sr_bio_app / sr_bio_app_test).
--   Hardened via fixed search_path = pg_catalog, pg_temp, zero dynamic SQL,
--   strict parameter validation, REVOKE ALL FROM PUBLIC, and explicit EXECUTE
--   grant to the runtime role only.
--
-- Transactional, idempotent, preserves all existing business data.
-- ============================================================================

BEGIN;

-- ----------------------------------------------------------------------------
-- 1. Append-only deleted_stock_movements tombstone table & monotonic ledger_seq
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.deleted_stock_movements (
  movement_id UUID PRIMARY KEY,
  product_id UUID NOT NULL REFERENCES public.products(id) ON DELETE RESTRICT,
  movement_type TEXT NOT NULL CHECK (movement_type IN (
    'STOCK_IN',
    'ADJUSTMENT_IN',
    'ADJUSTMENT_OUT',
    'STOCK_ADD_REVERSAL'
  )),
  quantity_delta NUMERIC(16, 3) NOT NULL CHECK (quantity_delta <> 0),
  previous_balance NUMERIC(16, 3) NOT NULL,
  new_balance NUMERIC(16, 3) NOT NULL,
  original_ledger_seq BIGINT NOT NULL,
  original_created_at TIMESTAMPTZ NOT NULL,
  original_idempotency_key TEXT NOT NULL UNIQUE CHECK (pg_catalog.length(pg_catalog.btrim(original_idempotency_key)) BETWEEN 8 AND 160),
  reversed_movement_id UUID,
  deleted_reason TEXT NOT NULL CHECK (pg_catalog.length(pg_catalog.btrim(deleted_reason)) > 0),
  deleted_by TEXT NOT NULL CHECK (pg_catalog.length(pg_catalog.btrim(deleted_by)) > 0),
  deleted_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.now(),
  deletion_idempotency_key TEXT NOT NULL UNIQUE CHECK (pg_catalog.length(pg_catalog.btrim(deletion_idempotency_key)) BETWEEN 8 AND 160)
);

CREATE INDEX IF NOT EXISTS idx_deleted_stock_movements_product
  ON public.deleted_stock_movements (product_id, deleted_at DESC);

CREATE SEQUENCE IF NOT EXISTS public.stock_movements_ledger_seq_seq AS BIGINT START WITH 1 INCREMENT BY 1;

ALTER TABLE public.stock_movements
  ADD COLUMN IF NOT EXISTS ledger_seq BIGINT;

-- Deterministic backfill + monotonic high-water-mark sequence initialization
-- Accounts for: live MAX(ledger_seq), deleted MAX(original_ledger_seq), and
-- existing sequence last_value / is_called (including rolled-back tx allocations).
DO $$
DECLARE
  v_live_max BIGINT := 0;
  v_del_max BIGINT := 0;
  v_seq_last BIGINT := 1;
  v_seq_called BOOLEAN := false;
  v_seq_cur BIGINT := 0;
  v_base BIGINT := 0;
  v_hwm BIGINT := 0;
BEGIN
  LOCK TABLE public.stock_movements IN SHARE ROW EXCLUSIVE MODE;

  SELECT COALESCE(MAX(ledger_seq), 0) INTO v_live_max FROM public.stock_movements;
  SELECT COALESCE(MAX(original_ledger_seq), 0) INTO v_del_max FROM public.deleted_stock_movements;
  SELECT last_value, is_called INTO v_seq_last, v_seq_called FROM public.stock_movements_ledger_seq_seq;
  v_seq_cur := CASE WHEN v_seq_called THEN v_seq_last ELSE 0 END;
  v_base := GREATEST(v_live_max, v_del_max, v_seq_cur);

  IF EXISTS (SELECT 1 FROM public.stock_movements WHERE ledger_seq IS NULL) THEN
    WITH ranked AS (
      SELECT
        id,
        ROW_NUMBER() OVER (ORDER BY created_at ASC, id ASC) + v_base AS seq
      FROM public.stock_movements
      WHERE ledger_seq IS NULL
    )
    UPDATE public.stock_movements m
       SET ledger_seq = r.seq
      FROM ranked r
     WHERE m.id = r.id;

    SELECT COALESCE(MAX(ledger_seq), 0) INTO v_live_max FROM public.stock_movements;
  END IF;

  v_hwm := GREATEST(v_live_max, v_del_max, v_seq_cur);
  IF v_hwm > 0 THEN
    PERFORM pg_catalog.setval('public.stock_movements_ledger_seq_seq', v_hwm, true);
  ELSE
    PERFORM pg_catalog.setval('public.stock_movements_ledger_seq_seq', 1, false);
  END IF;
END;
$$;

ALTER TABLE public.stock_movements
  ALTER COLUMN ledger_seq SET DEFAULT pg_catalog.nextval('public.stock_movements_ledger_seq_seq'),
  ALTER COLUMN ledger_seq SET NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_stock_movements_ledger_seq
  ON public.stock_movements (ledger_seq);

CREATE INDEX IF NOT EXISTS idx_stock_movements_product_seq
  ON public.stock_movements (product_id, ledger_seq DESC);

REVOKE INSERT ON TABLE public.stock_movements FROM PUBLIC;
REVOKE ALL ON TABLE public.deleted_stock_movements FROM PUBLIC;
REVOKE ALL ON SEQUENCE public.stock_movements_ledger_seq_seq FROM PUBLIC;

-- ----------------------------------------------------------------------------
-- 3. Resurrection guard trigger (blocks deleted UUID or original key reuse)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.prevent_deleted_movement_resurrection()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF EXISTS (
    SELECT 1
      FROM public.deleted_stock_movements d
     WHERE d.movement_id = NEW.id
        OR d.original_idempotency_key = NEW.idempotency_key
  ) THEN
    RAISE EXCEPTION 'Cannot insert stock movement: UUID or idempotency_key belongs to a permanently deleted movement';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_prevent_deleted_movement_resurrection ON public.stock_movements;
CREATE TRIGGER trg_prevent_deleted_movement_resurrection
  BEFORE INSERT ON public.stock_movements
  FOR EACH ROW EXECUTE FUNCTION public.prevent_deleted_movement_resurrection();

-- ----------------------------------------------------------------------------
-- 4. Extend stock_idempotency.operation_type CHECK
-- ----------------------------------------------------------------------------
ALTER TABLE public.stock_idempotency
  DROP CONSTRAINT IF EXISTS stock_idempotency_operation_type_check,
  ADD CONSTRAINT stock_idempotency_operation_type_check CHECK (operation_type IN (
    'STOCK_IN',
    'STOCK_ADD_REVERSAL',
    'ADJUSTMENT_IN',
    'ADJUSTMENT_OUT',
    'INVOICE_FINALIZE',
    'INVOICE_CANCEL_RESTORE',
    'GOODS_RETURN_RESTORE',
    'INVOICE_DELETE',
    'STOCK_MOVEMENT_DELETE'
  ));

-- ----------------------------------------------------------------------------
-- 5. Narrowly scoped SECURITY DEFINER deletion function
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.delete_eligible_stock_movement(
  p_movement_id UUID,
  p_reason TEXT,
  p_actor TEXT,
  p_idempotency_key TEXT,
  p_confirm_delete BOOLEAN,
  p_expected_current_stock NUMERIC(16, 3),
  p_expected_projected_stock NUMERIC(16, 3)
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_reason TEXT := pg_catalog.btrim(COALESCE(p_reason, ''));
  v_actor TEXT := pg_catalog.btrim(COALESCE(p_actor, ''));
  v_key TEXT := pg_catalog.btrim(COALESCE(p_idempotency_key, ''));
  v_req_hash TEXT;
  v_idem RECORD;
  v_prod_id UUID;
  v_prod RECORD;
  v_mov RECORD;
  v_latest_id UUID;
  v_new_stock NUMERIC(16, 3);
  v_sum_delta NUMERIC(16, 3);
  v_summary JSONB;
BEGIN
  -- 1. Strict input validation
  IF p_movement_id IS NULL THEN
    RAISE EXCEPTION 'ERR_400: A valid movement ID is required.';
  END IF;
  IF pg_catalog.length(v_reason) = 0 OR pg_catalog.length(v_reason) > 500 THEN
    RAISE EXCEPTION 'ERR_400: Deletion reason is required (max 500 characters).';
  END IF;
  IF pg_catalog.length(v_actor) = 0 THEN
    RAISE EXCEPTION 'ERR_400: Valid actor identity is required.';
  END IF;
  IF pg_catalog.length(v_key) < 8 OR pg_catalog.length(v_key) > 160 OR v_key !~ '^[A-Za-z0-9:._-]{8,160}$' THEN
    RAISE EXCEPTION 'ERR_400: A valid idempotencyKey (8-160 safe chars) is required.';
  END IF;
  IF p_confirm_delete IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'ERR_400: Explicit permanent deletion confirmation is required.';
  END IF;
  IF p_expected_current_stock IS NULL OR p_expected_projected_stock IS NULL THEN
    RAISE EXCEPTION 'ERR_400: Expected current and projected stock balances are required.';
  END IF;

  -- Canonical deterministic SHA-256 request hash (matches server-side checks)
  v_req_hash := pg_catalog.encode(
    public.digest(
      pg_catalog.jsonb_build_object(
        'operationType', 'STOCK_MOVEMENT_DELETE',
        'movementId', pg_catalog.lower(p_movement_id::text),
        'reason', v_reason,
        'confirmPermanentDelete', true,
        'expectedCurrentStock', pg_catalog.to_char(p_expected_current_stock, 'FM9999999999990.000'),
        'expectedProjectedStock', pg_catalog.to_char(p_expected_projected_stock, 'FM9999999999990.000')
      )::text,
      'sha256'
    ),
    'hex'
  );

  -- 2. Locate product_id (from live table OR tombstone) to lock product row cleanly
  SELECT m.product_id INTO v_prod_id
    FROM public.stock_movements m
   WHERE m.id = p_movement_id;

  IF v_prod_id IS NULL THEN
    SELECT d.product_id INTO v_prod_id
      FROM public.deleted_stock_movements d
     WHERE d.movement_id = p_movement_id;
  END IF;

  IF v_prod_id IS NOT NULL THEN
    SELECT * INTO v_prod
      FROM public.products p
     WHERE p.id = v_prod_id
     FOR UPDATE;
  END IF;

  -- 3. Check idempotency BEFORE requiring the live movement row to exist
  SELECT i.operation_type, i.request_hash, i.result_summary
    INTO v_idem
    FROM public.stock_idempotency i
   WHERE i.idempotency_key = v_key;

  IF FOUND THEN
    IF v_idem.operation_type <> 'STOCK_MOVEMENT_DELETE' OR v_idem.request_hash <> v_req_hash THEN
      RAISE EXCEPTION 'ERR_409: Idempotency key was already used with a different request payload or operation.';
    END IF;
    RETURN v_idem.result_summary || pg_catalog.jsonb_build_object('replayed', true);
  END IF;

  -- 4. Lock & inspect target movement
  IF v_prod_id IS NULL THEN
    RAISE EXCEPTION 'ERR_404: Stock movement not found.';
  END IF;

  SELECT * INTO v_mov
    FROM public.stock_movements m
   WHERE m.id = p_movement_id
   FOR UPDATE;

  IF NOT FOUND THEN
    IF EXISTS (SELECT 1 FROM public.deleted_stock_movements d WHERE d.movement_id = p_movement_id) THEN
      RAISE EXCEPTION 'ERR_409: This stock movement has already been permanently deleted.';
    END IF;
    RAISE EXCEPTION 'ERR_404: Stock movement not found.';
  END IF;

  -- 5. Strict deletion eligibility rules
  IF v_mov.movement_type NOT IN ('STOCK_IN', 'ADJUSTMENT_IN', 'ADJUSTMENT_OUT', 'STOCK_ADD_REVERSAL') THEN
    RAISE EXCEPTION 'ERR_409: Invoice-linked movement type (%) cannot be deleted individually.', v_mov.movement_type;
  END IF;
  IF v_mov.invoice_id IS NOT NULL THEN
    RAISE EXCEPTION 'ERR_409: Movements linked to an invoice cannot be deleted individually.';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.stock_movements r
     WHERE r.reversed_movement_id = v_mov.id
       AND r.movement_type = 'STOCK_ADD_REVERSAL'
  ) THEN
    RAISE EXCEPTION 'ERR_409: Cannot delete a STOCK_IN movement referenced by a STOCK_ADD_REVERSAL. Delete the reversal first if eligible.';
  END IF;

  -- 6. Latest-only (LIFO) check across COMPLETE product history using monotonic ledger_seq
  SELECT m.id INTO v_latest_id
    FROM public.stock_movements m
   WHERE m.product_id = v_mov.product_id
   ORDER BY m.ledger_seq DESC
   LIMIT 1;

  IF v_latest_id IS DISTINCT FROM v_mov.id THEN
    RAISE EXCEPTION 'ERR_409: Only the latest movement for this product can be permanently deleted to preserve balance-chain integrity.';
  END IF;

  -- 7. Verify exact balance math & administrator's expected balances
  IF v_prod.stock_qty <> v_mov.new_balance THEN
    RAISE EXCEPTION 'ERR_409: Product stock balance (%) does not match the latest movement new_balance (%).', v_prod.stock_qty, v_mov.new_balance;
  END IF;

  v_new_stock := v_prod.stock_qty - v_mov.quantity_delta;
  IF v_new_stock <> v_mov.previous_balance THEN
    RAISE EXCEPTION 'ERR_409: Calculated stock balance (%) does not match movement previous_balance (%).', v_new_stock, v_mov.previous_balance;
  END IF;

  IF p_expected_current_stock <> v_prod.stock_qty OR p_expected_projected_stock <> v_new_stock THEN
    RAISE EXCEPTION 'ERR_409: Stock balance changed since confirmation modal opened (current=%, projected=%). Please refresh and confirm again.', v_prod.stock_qty, v_new_stock;
  END IF;

  -- 8. Insert permanent deletion tombstone
  INSERT INTO public.deleted_stock_movements (
    movement_id, product_id, movement_type, quantity_delta,
    previous_balance, new_balance, original_ledger_seq, original_created_at,
    original_idempotency_key, reversed_movement_id,
    deleted_reason, deleted_by, deletion_idempotency_key
  ) VALUES (
    v_mov.id, v_mov.product_id, v_mov.movement_type, v_mov.quantity_delta,
    v_mov.previous_balance, v_mov.new_balance, v_mov.ledger_seq, v_mov.created_at,
    v_mov.idempotency_key, v_mov.reversed_movement_id,
    v_reason, v_actor, v_key
  );

  -- 9. Update product stock and delete exactly this one movement row
  UPDATE public.products
     SET stock_qty = v_new_stock
   WHERE id = v_mov.product_id;

  DELETE FROM public.stock_movements
   WHERE id = v_mov.id;

  -- 10. Verify complete inventory reconciliation BEFORE commit
  SELECT COALESCE(SUM(m.quantity_delta), 0)
    INTO v_sum_delta
    FROM public.stock_movements m
   WHERE m.product_id = v_mov.product_id;

  IF v_sum_delta <> v_new_stock THEN
    RAISE EXCEPTION 'ERR_409: Post-deletion reconciliation failed (product=%, ledger_sum=%). Transaction rolled back.', v_new_stock, v_sum_delta;
  END IF;

  -- 11. Minimal audit log entry
  INSERT INTO public.audit_log (actor, action, entity_type, entity_id, details)
  VALUES (
    v_actor,
    'STOCK_MOVEMENT_DELETED',
    'product',
    v_mov.product_id::text,
    'Deleted latest ' || v_mov.movement_type || ' movement (' ||
      pg_catalog.to_char(v_mov.quantity_delta, 'FM9999999999990.000') || ' KGS) on ' || v_prod.name ||
      ' (' || pg_catalog.to_char(v_prod.stock_qty, 'FM9999999999990.000') || ' -> ' ||
      pg_catalog.to_char(v_new_stock, 'FM9999999999990.000') || ' KGS). Reason: ' || v_reason
  );

  -- 12. Persist idempotency record
  v_summary := pg_catalog.jsonb_build_object(
    'deleted', true,
    'movementId', v_mov.id,
    'productId', v_mov.product_id,
    'productName', v_prod.name,
    'movementType', v_mov.movement_type,
    'quantityDeltaDisplay', pg_catalog.to_char(v_mov.quantity_delta, 'FM9999999999990.000'),
    'previousStockDisplay', pg_catalog.to_char(v_prod.stock_qty, 'FM9999999999990.000'),
    'newStockDisplay', pg_catalog.to_char(v_new_stock, 'FM9999999999990.000'),
    'reversedMovementId', v_mov.reversed_movement_id,
    'isShortage', (v_new_stock < 0)
  );

  INSERT INTO public.stock_idempotency (
    idempotency_key, operation_type, request_hash, result_summary, actor
  ) VALUES (
    v_key, 'STOCK_MOVEMENT_DELETE', v_req_hash, v_summary, v_actor
  );

  RETURN v_summary || pg_catalog.jsonb_build_object('replayed', false);
END;
$$;

REVOKE ALL ON FUNCTION public.delete_eligible_stock_movement(UUID, TEXT, TEXT, TEXT, BOOLEAN, NUMERIC, NUMERIC) FROM PUBLIC;

COMMIT;
