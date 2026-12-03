
BEGIN;

CREATE OR REPLACE FUNCTION public.maybe_restore_discount_redemption(
  p_redemption_id uuid
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_redemption public.discount_redemptions%ROWTYPE;
  v_item record;
  v_booking_net integer;
  v_booking_group_id uuid;
  v_service_net integer;
  v_service_refunded integer;
  v_service_group_id uuid;
  v_allocation_count integer;
  v_remaining bigint;
  v_late_refunded boolean;
  v_item_count integer;
  v_updated integer;
BEGIN
  IF p_redemption_id IS NULL THEN
    RETURN false;
  END IF;

  SELECT * INTO v_redemption
  FROM public.discount_redemptions dr
  WHERE dr.id = p_redemption_id
  FOR UPDATE;

  IF NOT FOUND OR v_redemption.status NOT IN ('used', 'review_pending') THEN
    RETURN false;
  END IF;

  IF v_redemption.order_type = 'pass_purchase' THEN
    IF v_redemption.status = 'review_pending'
       AND v_redemption.review_resolution = 'full_refund_confirmed'
       AND NULLIF(pg_catalog.btrim(COALESCE(v_redemption.review_provider_refund_id, '')), '') IS NOT NULL
       AND v_redemption.review_provider_refund_amount_rub >= v_redemption.net_total_rub THEN
      UPDATE public.discount_redemptions
      SET status = 'restored'
      WHERE id = p_redemption_id
        AND status = 'review_pending';
      GET DIAGNOSTICS v_updated = ROW_COUNT;
      RETURN v_updated = 1;
    END IF;
    RETURN false;
  END IF;

  SELECT count(*)::integer INTO v_item_count
  FROM public.discount_redemption_items dri
  WHERE dri.redemption_id = p_redemption_id;

  IF v_item_count < 1 THEN
    RETURN false;
  END IF;

  FOR v_item IN
    SELECT *
    FROM public.discount_redemption_items dri
    WHERE dri.redemption_id = p_redemption_id
    ORDER BY dri.item_type, dri.id
  LOOP
    IF v_item.item_type = 'booking' THEN
      SELECT b.net_price_rub, b.payment_group_id
      INTO v_booking_net, v_booking_group_id
      FROM public.bookings b
      WHERE b.id = v_item.booking_id;

      IF NOT FOUND THEN
        RETURN false;
      END IF;

      IF v_booking_net > 0 THEN
        SELECT count(*)::integer,
               COALESCE(sum(a.amount_rub - a.refunded_amount_rub), 0)::bigint
        INTO v_allocation_count, v_remaining
        FROM public.booking_payment_allocations a
        WHERE a.booking_id = v_item.booking_id;

        IF v_allocation_count > 0 THEN
          IF v_remaining > 0 THEN
            RETURN false;
          END IF;
        ELSE
          SELECT EXISTS (
            SELECT 1
            FROM public.payment_groups pg
            WHERE pg.id = v_booking_group_id
              AND pg.status = 'refunded'
              AND pg.failure_reason IN (
                'payment_timeout_10m|late_success_refund_required',
                'payment_timeout_10m|late_pass_purchase_review_required'
              )
              AND (
                SELECT COALESCE(sum(pr.amount_rub) FILTER (WHERE pr.status = 'succeeded'), 0)
                FROM public.payment_refunds pr
                WHERE pr.payment_group_id = pg.id
              ) >= pg.amount_rub
          ) INTO v_late_refunded;

          IF NOT v_late_refunded THEN
            RETURN false;
          END IF;
        END IF;
      END IF;

    ELSIF v_item.item_type = 'service' THEN
      SELECT bs.net_allocated_amount_rub, bs.refunded_amount_rub, b.payment_group_id
      INTO v_service_net, v_service_refunded, v_service_group_id
      FROM public.booking_services bs
      JOIN public.bookings b ON b.id = bs.booking_id
      WHERE bs.id = v_item.booking_service_id;

      IF NOT FOUND THEN
        RETURN false;
      END IF;

      IF v_service_net > 0 THEN
        SELECT count(*)::integer
        INTO v_allocation_count
        FROM public.booking_service_payment_allocations spa
        WHERE spa.booking_service_id = v_item.booking_service_id;

        IF v_allocation_count > 0 THEN
          IF v_service_refunded < v_service_net THEN
            RETURN false;
          END IF;
        ELSE
          SELECT EXISTS (
            SELECT 1
            FROM public.payment_groups pg
            WHERE pg.id = v_service_group_id
              AND pg.status = 'refunded'
              AND pg.failure_reason IN (
                'payment_timeout_10m|late_success_refund_required',
                'payment_timeout_10m|late_pass_purchase_review_required'
              )
              AND (
                SELECT COALESCE(sum(pr.amount_rub) FILTER (WHERE pr.status = 'succeeded'), 0)
                FROM public.payment_refunds pr
                WHERE pr.payment_group_id = pg.id
              ) >= pg.amount_rub
          ) INTO v_late_refunded;

          IF NOT v_late_refunded THEN
            RETURN false;
          END IF;
        END IF;
      END IF;
    END IF;
  END LOOP;

  UPDATE public.discount_redemptions
  SET status = 'restored'
  WHERE id = p_redemption_id
    AND status IN ('used', 'review_pending');

  GET DIAGNOSTICS v_updated = ROW_COUNT;
  RETURN v_updated = 1;
END;
$function$;

REVOKE ALL ON FUNCTION public.maybe_restore_discount_redemption(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.maybe_restore_discount_redemption(uuid) TO service_role;

CREATE UNIQUE INDEX discount_redemption_items_booking_uidx
  ON public.discount_redemption_items (redemption_id, booking_id)
  WHERE booking_id IS NOT NULL;
CREATE UNIQUE INDEX discount_redemption_items_service_uidx
  ON public.discount_redemption_items (redemption_id, booking_service_id)
  WHERE booking_service_id IS NOT NULL;
CREATE UNIQUE INDEX discount_redemption_items_pass_uidx
  ON public.discount_redemption_items (redemption_id, user_pass_id)
  WHERE user_pass_id IS NOT NULL;

DO $$
DECLARE
  v_def text;
BEGIN
  v_def := pg_catalog.pg_get_functiondef(
    'public.prepare_customer_booking_cancellation(uuid,uuid)'::regprocedure
  );

  v_def := pg_catalog.replace(v_def,
    '    v_refund_ids jsonb;',
    '    v_refund_ids jsonb;
    v_redemption_id uuid;');

  v_def := pg_catalog.replace(v_def,
    '            source_end_at,
            source_price_rub
        )',
    '            source_end_at,
            source_price_rub,
            source_discount_amount_rub
        )');

  v_def := pg_catalog.replace(v_def,
    '            v_booking.end_at,
            v_booking.price_rub
        )',
    '            v_booking.end_at,
            v_booking.price_rub,
            v_booking.discount_amount_rub
        )');

  v_def := pg_catalog.replace(v_def,
    '    IF FOUND AND v_operation.status = ''completed'' THEN
        RETURN',
    '    IF FOUND AND v_operation.status = ''completed'' THEN
        SELECT dr.id INTO v_redemption_id
        FROM public.discount_redemptions dr
        JOIN public.discount_redemption_items dri ON dri.redemption_id = dr.id
        WHERE dri.item_type = ''booking'' AND dri.booking_id = p_booking_id
        LIMIT 1;
        IF FOUND THEN PERFORM public.maybe_restore_discount_redemption(v_redemption_id); END IF;
        RETURN');

  v_def := pg_catalog.replace(v_def,
    '    SELECT
        COALESCE(sum(a.amount_rub - a.refunded_amount_rub), 0)::integer',
    '    IF v_booking.net_price_rub = 0 THEN
        UPDATE public.bookings
        SET status = ''cancelled'', payment_status = ''refunded'',
            updated_at = pg_catalog.clock_timestamp()
        WHERE id = p_booking_id;

        UPDATE public.booking_operations
        SET status = ''completed'', completed_at = pg_catalog.clock_timestamp(),
            updated_at = pg_catalog.clock_timestamp()
        WHERE id = v_operation.id;

        SELECT dr.id INTO v_redemption_id
        FROM public.discount_redemptions dr
        JOIN public.discount_redemption_items dri ON dri.redemption_id = dr.id
        WHERE dri.item_type = ''booking'' AND dri.booking_id = p_booking_id
        LIMIT 1;
        IF FOUND THEN PERFORM public.maybe_restore_discount_redemption(v_redemption_id); END IF;

        RETURN pg_catalog.jsonb_build_object(
            ''state'', ''completed'',
            ''operation_id'', v_operation.id,
            ''operation_status'', ''completed'',
            ''refund_ids'', ''[]''::jsonb
        );
    END IF;

    SELECT
        COALESCE(sum(a.amount_rub - a.refunded_amount_rub), 0)::integer');

  v_def := pg_catalog.replace(v_def,
    'IF v_available_allocation <> v_booking.price_rub THEN',
    'IF v_available_allocation <> v_booking.net_price_rub THEN');

  v_def := pg_catalog.replace(v_def,
    'v_remaining := v_booking.price_rub
        - v_succeeded_operation',
    'v_remaining := v_booking.net_price_rub
        - v_succeeded_operation');

  EXECUTE v_def;
END;
$$;

DO $$
DECLARE
  v_def text;
BEGIN
  v_def := pg_catalog.pg_get_functiondef(
    'public.finalize_customer_booking_cancellation(uuid,text,text,jsonb)'::regprocedure
  );

  v_def := pg_catalog.replace(v_def,
    '    v_operation_pending integer;',
    '    v_operation_pending integer;
    v_redemption_id uuid;');

  v_def := pg_catalog.replace(v_def,
    'v_operation.source_price_rub',
    'v_operation.source_net_price_rub');

  v_def := pg_catalog.replace(v_def,
    '    RETURN CASE
        WHEN v_operation_refunded >= v_operation.source_net_price_rub',
    '    SELECT dr.id INTO v_redemption_id
    FROM public.discount_redemptions dr
    JOIN public.discount_redemption_items dri ON dri.redemption_id = dr.id
    WHERE dri.item_type = ''booking'' AND dri.booking_id = v_booking.id
    LIMIT 1;
    IF FOUND THEN PERFORM public.maybe_restore_discount_redemption(v_redemption_id); END IF;

    RETURN CASE
        WHEN v_operation_refunded >= v_operation.source_net_price_rub');

  EXECUTE v_def;
END;
$$;

DO $$
DECLARE
  v_def text;
BEGIN
  v_def := pg_catalog.pg_get_functiondef(
    'public.finalize_customer_booking_service_refund(uuid,text,text,jsonb)'::regprocedure
  );

  v_def := pg_catalog.replace(v_def,
    '  v_total_group_refunded integer;',
    '  v_total_group_refunded integer;
  v_redemption_id uuid;');

  v_def := pg_catalog.replace(v_def,
    '  IF v_remaining = 0 AND v_pending = 0 THEN',
    '  SELECT dr.id INTO v_redemption_id
  FROM public.discount_redemptions dr
  JOIN public.discount_redemption_items dri ON dri.redemption_id = dr.id
  JOIN public.booking_services bs ON bs.id = dri.booking_service_id
  WHERE dri.item_type = ''service'' AND bs.booking_id = v_booking_id
  LIMIT 1;
  IF FOUND THEN PERFORM public.maybe_restore_discount_redemption(v_redemption_id); END IF;

  IF v_remaining = 0 AND v_pending = 0 THEN');

  EXECUTE v_def;
END;
$$;

DO $$
DECLARE
  v_def text;
BEGIN
  v_def := pg_catalog.pg_get_functiondef(
    'public.finalize_late_payment_refund(uuid,text,text,jsonb)'::regprocedure
  );

  v_def := pg_catalog.replace(v_def,
    '    v_group public.payment_groups%ROWTYPE;',
    '    v_group public.payment_groups%ROWTYPE;
    v_redemption_id uuid;');

  v_def := pg_catalog.replace(v_def,
    '        RETURN ''refunded'';',
    '        SELECT dr.id INTO v_redemption_id
        FROM public.discount_redemptions dr
        WHERE dr.payment_group_id = v_group.id;
        IF FOUND THEN PERFORM public.maybe_restore_discount_redemption(v_redemption_id); END IF;
        RETURN ''refunded'';');

  EXECUTE v_def;
END;
$$;

REVOKE ALL ON FUNCTION public.prepare_customer_booking_cancellation(uuid,uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.finalize_customer_booking_cancellation(uuid,text,text,jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.finalize_customer_booking_service_refund(uuid,text,text,jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.finalize_late_payment_refund(uuid,text,text,jsonb) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.prepare_customer_booking_cancellation(uuid,uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.finalize_customer_booking_cancellation(uuid,text,text,jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.finalize_customer_booking_service_refund(uuid,text,text,jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.finalize_late_payment_refund(uuid,text,text,jsonb) TO service_role;

NOTIFY pgrst, 'reload schema';
COMMIT;
