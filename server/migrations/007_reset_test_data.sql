-- ============================================================================
-- Migration 007: Safe Reset Test Data (Phase 12)
--
-- Scope:
--   1. Extend public.deleted_stock_movements to support invoice-linked test
--      movements (INVOICE_DEDUCTION, INVOICE_CANCEL_RESTORE,
--      GOODS_RETURN_RESTORE) and preserve complete original metadata:
--      invoice_id, invoice_number, return_operation_id, reset_operation_id,
--      original_actor, original_reason.
--   2. Extend public.stock_idempotency.operation_type CHECK with
--      'STOCK_TEST_RESET'.
--   3. Create narrowly scoped SECURITY DEFINER function:
--      public.reset_eligible_test_stock_movements(...)
--      - Fixed search_path = pg_catalog, pg_temp
--      - 100% schema-qualified references, zero dynamic SQL
--      - Enforces group eligibility, deleted invoice identity + complete
--        invoice chain, suffix-only per-product ordering, reversal
--        dependencies, canonical previewHash verification, exact decimal
--        stock correction, immutable tombstone archival, reconciliation
--        verification, audit log, and idempotency replay inside one tx.
--
-- Explicit role grants (run per environment in the same transaction):
--   Ordinary runtime role (sr_bio_app / sr_bio_app_test):
--     REVOKE ALL ON FUNCTION public.reset_eligible_test_stock_movements(UUID[], TEXT, TEXT, TEXT, TEXT, BOOLEAN, BOOLEAN) FROM PUBLIC;
--     REVOKE ALL ON FUNCTION public.reset_eligible_test_stock_movements(UUID[], TEXT, TEXT, TEXT, TEXT, BOOLEAN, BOOLEAN) FROM sr_bio_app;
--
--   Dedicated reset executor role (sr_bio_reset_executor / sr_bio_reset_executor_test):
--     REVOKE ALL ON SCHEMA public FROM sr_bio_reset_executor;
--     GRANT USAGE ON SCHEMA public TO sr_bio_reset_executor;
--     REVOKE ALL ON ALL TABLES IN SCHEMA public FROM sr_bio_reset_executor;
--     REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM sr_bio_reset_executor;
--     REVOKE ALL ON ALL FUNCTIONS IN SCHEMA public FROM sr_bio_reset_executor;
--     GRANT EXECUTE ON FUNCTION public.reset_eligible_test_stock_movements(UUID[], TEXT, TEXT, TEXT, TEXT, BOOLEAN, BOOLEAN) TO sr_bio_reset_executor;
--
-- Transactional, idempotent, preserves all existing Phase 9/10/11 protections
-- and all existing tombstones.
-- ============================================================================

BEGIN;

-- ----------------------------------------------------------------------------
-- 1. Extend deleted_stock_movements for invoice-linked & group-reset metadata
-- ----------------------------------------------------------------------------
ALTER TABLE public.deleted_stock_movements
  DROP CONSTRAINT IF EXISTS deleted_stock_movements_movement_type_check,
  ADD CONSTRAINT deleted_stock_movements_movement_type_check CHECK (movement_type IN (
    'STOCK_IN',
    'ADJUSTMENT_IN',
    'ADJUSTMENT_OUT',
    'STOCK_ADD_REVERSAL',
    'INVOICE_DEDUCTION',
    'INVOICE_CANCEL_RESTORE',
    'GOODS_RETURN_RESTORE'
  ));

ALTER TABLE public.deleted_stock_movements
  ADD COLUMN IF NOT EXISTS invoice_id UUID REFERENCES public.invoice_identities(invoice_id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS invoice_number TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS return_operation_id UUID,
  ADD COLUMN IF NOT EXISTS reset_operation_id UUID,
  ADD COLUMN IF NOT EXISTS original_unit TEXT NOT NULL DEFAULT 'KGS',
  ADD COLUMN IF NOT EXISTS original_actor TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS original_reason TEXT NOT NULL DEFAULT '';

CREATE INDEX IF NOT EXISTS idx_deleted_stock_movements_reset_op
  ON public.deleted_stock_movements (reset_operation_id)
  WHERE reset_operation_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_deleted_stock_movements_invoice
  ON public.deleted_stock_movements (invoice_id)
  WHERE invoice_id IS NOT NULL;

-- ----------------------------------------------------------------------------
-- 2. Extend stock_idempotency.operation_type CHECK with STOCK_TEST_RESET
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
    'STOCK_MOVEMENT_DELETE',
    'STOCK_TEST_RESET'
  ));

-- ----------------------------------------------------------------------------
-- 3. Narrowly scoped SECURITY DEFINER group reset function
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.reset_eligible_test_stock_movements(
  p_movement_ids UUID[],
  p_reason TEXT,
  p_actor TEXT,
  p_idempotency_key TEXT,
  p_preview_hash TEXT,
  p_confirm_eligible BOOLEAN,
  p_confirm_reset BOOLEAN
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
  v_preview_hash TEXT := pg_catalog.lower(pg_catalog.btrim(COALESCE(p_preview_hash, '')));
  v_total_req INT;
  v_distinct_req INT;
  v_sorted_ids UUID[];
  v_req_hash TEXT;
  v_idem RECORD;
  v_prod_ids UUID[];
  v_inv_ids UUID[];
  v_live_count INT;
  v_deleted_hit INT;
  v_actual_items TEXT;
  v_actual_prods TEXT;
  v_actual_invs TEXT;
  v_actual_preview_hash TEXT;
  v_reset_op_id UUID;
  v_del_count INT;
  v_bad_recon INT;
  v_prod RECORD;
  v_before_after JSONB := '[]'::jsonb;
  v_seq_last BIGINT;
  v_summary JSONB;
BEGIN
  -- 1. Strict input validation
  IF p_movement_ids IS NULL THEN
    RAISE EXCEPTION 'ERR_400: At least one movement ID is required.';
  END IF;
  v_total_req := pg_catalog.array_length(p_movement_ids, 1);
  IF v_total_req IS NULL OR v_total_req < 1 THEN
    RAISE EXCEPTION 'ERR_400: At least one movement ID is required.';
  END IF;
  IF v_total_req > 200 THEN
    RAISE EXCEPTION 'ERR_400: Selection exceeds maximum batch limit of 200 movements.';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_catalog.unnest(p_movement_ids) AS u(id) WHERE u.id IS NULL) THEN
    RAISE EXCEPTION 'ERR_400: Movement IDs cannot contain null values.';
  END IF;
  SELECT COUNT(DISTINCT u.id)::int INTO v_distinct_req
    FROM pg_catalog.unnest(p_movement_ids) AS u(id);
  IF v_distinct_req <> v_total_req THEN
    RAISE EXCEPTION 'ERR_400: Duplicate movement IDs are not allowed.';
  END IF;
  IF pg_catalog.length(v_reason) = 0 OR pg_catalog.length(v_reason) > 500 THEN
    RAISE EXCEPTION 'ERR_400: A reset reason is mandatory (max 500 characters).';
  END IF;
  IF pg_catalog.length(v_actor) = 0 THEN
    RAISE EXCEPTION 'ERR_400: Valid actor identity is required.';
  END IF;
  IF pg_catalog.length(v_key) < 8 OR pg_catalog.length(v_key) > 160 OR v_key !~ '^[A-Za-z0-9:._-]{8,160}$' THEN
    RAISE EXCEPTION 'ERR_400: A valid idempotencyKey (8-160 safe chars) is required.';
  END IF;
  IF v_preview_hash !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'ERR_400: A valid 64-character previewHash is required.';
  END IF;
  IF p_confirm_eligible IS DISTINCT FROM true OR p_confirm_reset IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'ERR_400: Explicit test-record eligibility and permanent reset confirmations are required.';
  END IF;

  SELECT pg_catalog.array_agg(u.id ORDER BY u.id::text ASC)
    INTO v_sorted_ids
    FROM pg_catalog.unnest(p_movement_ids) AS u(id);

  -- Canonical request hash (excludes credentials)
  v_req_hash := pg_catalog.encode(
    public.digest(
      pg_catalog.jsonb_build_object(
        'operationType', 'STOCK_TEST_RESET',
        'movementIds', (SELECT pg_catalog.jsonb_agg(x::text ORDER BY x::text ASC) FROM pg_catalog.unnest(v_sorted_ids) AS x),
        'reason', v_reason,
        'previewHash', v_preview_hash,
        'confirmEligible', true,
        'confirmReset', true
      )::text,
      'sha256'
    ),
    'hex'
  );

  -- 2. Lock affected product rows in sorted UUID ASC order FIRST (consistent with all stock ops)
  SELECT pg_catalog.array_agg(DISTINCT pid ORDER BY pid ASC)
    INTO v_prod_ids
    FROM (
      SELECT m.product_id AS pid FROM public.stock_movements m WHERE m.id = ANY(v_sorted_ids)
      UNION
      SELECT d.product_id AS pid FROM public.deleted_stock_movements d WHERE d.movement_id = ANY(v_sorted_ids)
    ) s;

  IF v_prod_ids IS NOT NULL AND pg_catalog.array_length(v_prod_ids, 1) > 0 THEN
    PERFORM 1
      FROM public.products p
     WHERE p.id = ANY(v_prod_ids)
     ORDER BY p.id ASC
     FOR UPDATE;
  END IF;

  -- 3. Check idempotency BEFORE requiring live rows (supports safe lost-response replay)
  SELECT i.operation_type, i.request_hash, i.result_summary
    INTO v_idem
    FROM public.stock_idempotency i
   WHERE i.idempotency_key = v_key;

  IF FOUND THEN
    IF v_idem.operation_type <> 'STOCK_TEST_RESET' OR v_idem.request_hash <> v_req_hash THEN
      RAISE EXCEPTION 'ERR_409: Idempotency key was already used with a different request payload or operation.';
    END IF;
    RETURN v_idem.result_summary || pg_catalog.jsonb_build_object('replayed', true);
  END IF;

  -- 4. Lock & verify all selected movements exist in live ledger
  SELECT COUNT(*)::int INTO v_live_count
    FROM public.stock_movements m
   WHERE m.id = ANY(v_sorted_ids);

  IF v_live_count <> v_total_req THEN
    SELECT COUNT(*)::int INTO v_deleted_hit
      FROM public.deleted_stock_movements d
     WHERE d.movement_id = ANY(v_sorted_ids);
    IF v_deleted_hit > 0 THEN
      RAISE EXCEPTION 'ERR_409: One or more selected movements have already been permanently deleted.';
    END IF;
    RAISE EXCEPTION 'ERR_404: One or more selected stock movements were not found.';
  END IF;

  PERFORM 1
    FROM public.stock_movements m
   WHERE m.id = ANY(v_sorted_ids)
   ORDER BY m.product_id ASC, m.ledger_seq ASC
   FOR UPDATE;

  -- 5. Enforce invoice-linked & dependency rules
  SELECT pg_catalog.array_agg(DISTINCT m.invoice_id ORDER BY m.invoice_id ASC)
    INTO v_inv_ids
    FROM public.stock_movements m
   WHERE m.id = ANY(v_sorted_ids)
     AND m.invoice_id IS NOT NULL;

  IF v_inv_ids IS NOT NULL AND pg_catalog.array_length(v_inv_ids, 1) > 0 THEN
    -- Lock referenced invoice identities
    PERFORM 1
      FROM public.invoice_identities ii
     WHERE ii.invoice_id = ANY(v_inv_ids)
     ORDER BY ii.invoice_id ASC
     FOR SHARE;

    IF EXISTS (
      SELECT 1 FROM public.invoices i WHERE i.id = ANY(v_inv_ids)
    ) THEN
      RAISE EXCEPTION 'ERR_409: Movements linked to a live invoice cannot be reset.';
    END IF;

    IF EXISTS (
      SELECT 1
        FROM pg_catalog.unnest(v_inv_ids) AS req(inv_id)
        LEFT JOIN public.invoice_identities ii ON ii.invoice_id = req.inv_id
       WHERE ii.invoice_id IS NULL
          OR ii.state IS DISTINCT FROM 'deleted'
          OR ii.deleted_at IS NULL
          OR pg_catalog.length(pg_catalog.btrim(COALESCE(ii.deleted_reason, ''))) = 0
          OR pg_catalog.length(pg_catalog.btrim(COALESCE(ii.deleted_by, ''))) = 0
    ) THEN
      RAISE EXCEPTION 'ERR_409: Invoice-linked movements require a verified permanently deleted invoice identity.';
    END IF;

    IF EXISTS (
      SELECT 1
        FROM public.stock_movements m
       WHERE m.invoice_id = ANY(v_inv_ids)
         AND NOT (m.id = ANY(v_sorted_ids))
    ) THEN
      RAISE EXCEPTION 'ERR_409: Partial invoice movement chain rejected. All movements for the deleted invoice must be selected together.';
    END IF;
  END IF;

  -- Reversal dependency: any STOCK_IN with a live STOCK_ADD_REVERSAL must include that reversal
  IF EXISTS (
    SELECT 1
      FROM public.stock_movements orig
      JOIN public.stock_movements rev
        ON rev.reversed_movement_id = orig.id
       AND rev.movement_type = 'STOCK_ADD_REVERSAL'
     WHERE orig.id = ANY(v_sorted_ids)
       AND NOT (rev.id = ANY(v_sorted_ids))
  ) THEN
    RAISE EXCEPTION 'ERR_409: Selected STOCK_IN has a live reversal movement that must also be selected.';
  END IF;

  -- Latest-suffix-only check per affected product (no unselected later movement above any selected row)
  IF EXISTS (
    SELECT 1
      FROM (
        SELECT
          m.product_id,
          MIN(m.ledger_seq) AS min_sel_seq,
          COUNT(*)::bigint AS sel_cnt
        FROM public.stock_movements m
        WHERE m.id = ANY(v_sorted_ids)
        GROUP BY m.product_id
      ) grp
     WHERE (
       SELECT COUNT(*)::bigint
         FROM public.stock_movements allm
        WHERE allm.product_id = grp.product_id
          AND allm.ledger_seq >= grp.min_sel_seq
     ) <> grp.sel_cnt
  ) THEN
    RAISE EXCEPTION 'ERR_409: Selected movements must form a complete latest suffix for every affected product (unselected later movements exist).';
  END IF;

  -- 6. Verify canonical previewHash against live locked state
  SELECT COALESCE(
    pg_catalog.string_agg(
      m.id::text || ':' || m.ledger_seq::text || ':' || m.product_id::text || ':' ||
      pg_catalog.to_char(m.quantity_delta, 'FM9999999999990.000'),
      ',' ORDER BY m.id::text ASC
    ),
    ''
  ) INTO v_actual_items
  FROM public.stock_movements m
  WHERE m.id = ANY(v_sorted_ids);

  SELECT COALESCE(
    pg_catalog.string_agg(
      p.id::text || ':' || pg_catalog.to_char(p.stock_qty, 'FM9999999999990.000'),
      ',' ORDER BY p.id::text ASC
    ),
    ''
  ) INTO v_actual_prods
  FROM public.products p
  WHERE p.id = ANY(v_prod_ids);

  IF v_inv_ids IS NOT NULL AND pg_catalog.array_length(v_inv_ids, 1) > 0 THEN
    SELECT COALESCE(
      pg_catalog.string_agg(
        ii.invoice_id::text || ':' || ii.state,
        ',' ORDER BY ii.invoice_id::text ASC
      ),
      ''
    ) INTO v_actual_invs
    FROM public.invoice_identities ii
    WHERE ii.invoice_id = ANY(v_inv_ids);
  ELSE
    v_actual_invs := '';
  END IF;

  v_actual_preview_hash := pg_catalog.encode(
    public.digest(v_actual_items || '|' || v_actual_prods || '|' || v_actual_invs, 'sha256'),
    'hex'
  );

  IF v_actual_preview_hash <> v_preview_hash THEN
    RAISE EXCEPTION 'ERR_409: Preview is stale because stock balances, movements, or invoice state changed. Please refresh preview and try again.';
  END IF;

  -- 7. Capture before/after per product & apply atomic tombstones + stock correction
  v_reset_op_id := public.gen_random_uuid();

  FOR v_prod IN
    SELECT
      p.id AS product_id,
      p.name AS product_name,
      p.stock_qty AS before_stock,
      (p.stock_qty - COALESCE(SUM(m.quantity_delta), 0))::numeric(16,3) AS after_stock,
      COALESCE(SUM(m.quantity_delta), 0)::numeric(16,3) AS removed_delta
    FROM public.products p
    JOIN public.stock_movements m ON m.product_id = p.id
    WHERE m.id = ANY(v_sorted_ids)
    GROUP BY p.id, p.name, p.stock_qty
    ORDER BY p.name ASC
  LOOP
    v_before_after := v_before_after || pg_catalog.jsonb_build_array(
      pg_catalog.jsonb_build_object(
        'productId', v_prod.product_id,
        'productName', v_prod.product_name,
        'beforeStockDisplay', pg_catalog.to_char(v_prod.before_stock, 'FM9999999999990.000'),
        'afterStockDisplay', pg_catalog.to_char(v_prod.after_stock, 'FM9999999999990.000'),
        'removedDeltaDisplay', pg_catalog.to_char(v_prod.removed_delta, 'FM9999999999990.000')
      )
    );
  END LOOP;

  INSERT INTO public.deleted_stock_movements (
    movement_id, product_id, movement_type, quantity_delta,
    previous_balance, new_balance, original_ledger_seq, original_created_at,
    original_idempotency_key, reversed_movement_id,
    invoice_id, invoice_number, return_operation_id, reset_operation_id,
    original_unit, original_actor, original_reason,
    deleted_reason, deleted_by, deletion_idempotency_key
  )
  SELECT
    m.id, m.product_id, m.movement_type, m.quantity_delta,
    m.previous_balance, m.new_balance, m.ledger_seq, m.created_at,
    m.idempotency_key, m.reversed_movement_id,
    m.invoice_id, m.invoice_number, m.return_operation_id, v_reset_op_id,
    m.unit, m.actor, m.reason,
    v_reason, v_actor, v_key || ':' || m.id::text
  FROM public.stock_movements m
  WHERE m.id = ANY(v_sorted_ids)
  ORDER BY m.ledger_seq ASC;

  UPDATE public.products p
     SET stock_qty = p.stock_qty - sub.sum_delta
    FROM (
      SELECT m.product_id, COALESCE(SUM(m.quantity_delta), 0)::numeric(16,3) AS sum_delta
        FROM public.stock_movements m
       WHERE m.id = ANY(v_sorted_ids)
       GROUP BY m.product_id
    ) sub
   WHERE p.id = sub.product_id;

  DELETE FROM public.stock_movements m
   WHERE m.id = ANY(v_sorted_ids);
  GET DIAGNOSTICS v_del_count = ROW_COUNT;

  IF v_del_count <> v_total_req THEN
    RAISE EXCEPTION 'ERR_409: Deleted row count (%) did not match selected count (%). Transaction rolled back.', v_del_count, v_total_req;
  END IF;

  -- 8. Verify complete inventory reconciliation across affected products
  IF EXISTS (
    SELECT 1
      FROM public.products p
      LEFT JOIN public.stock_movements m ON m.product_id = p.id
     WHERE p.id = ANY(v_prod_ids)
     GROUP BY p.id, p.stock_qty
    HAVING p.stock_qty <> COALESCE(SUM(m.quantity_delta), 0)
  ) THEN
    RAISE EXCEPTION 'ERR_409: Post-reset inventory reconciliation failed. Transaction rolled back.';
  END IF;

  SELECT last_value INTO v_seq_last FROM public.stock_movements_ledger_seq_seq;

  -- 9. Audit log entry (no credentials)
  INSERT INTO public.audit_log (actor, action, entity_type, entity_id, details)
  VALUES (
    v_actor,
    'STOCK_TEST_DATA_RESET',
    'stock',
    v_reset_op_id::text,
    'Reset ' || v_del_count::text || ' eligible test stock movement(s). Reason: ' || v_reason
  );

  -- 10. Persist idempotency summary
  v_summary := pg_catalog.jsonb_build_object(
    'reset', true,
    'resetOperationId', v_reset_op_id,
    'deletedCount', v_del_count,
    'deletedMovementIds', (SELECT pg_catalog.jsonb_agg(x::text ORDER BY x::text ASC) FROM pg_catalog.unnest(v_sorted_ids) AS x),
    'perProductBeforeAfter', v_before_after,
    'seqHighWaterMark', v_seq_last
  );

  INSERT INTO public.stock_idempotency (
    idempotency_key, operation_type, request_hash, result_summary, actor
  ) VALUES (
    v_key, 'STOCK_TEST_RESET', v_req_hash, v_summary, v_actor
  );

  RETURN v_summary || pg_catalog.jsonb_build_object('replayed', false);
END;
$$;

REVOKE ALL ON FUNCTION public.reset_eligible_test_stock_movements(UUID[], TEXT, TEXT, TEXT, TEXT, BOOLEAN, BOOLEAN) FROM PUBLIC;

COMMIT;
