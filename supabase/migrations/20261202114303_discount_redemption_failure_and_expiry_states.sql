
BEGIN;

CREATE OR REPLACE FUNCTION public.apply_payment_group_failure(
  p_payment_group_id uuid,
  p_final_status text,
  p_provider_payment_id text DEFAULT NULL,
  p_failure_reason text DEFAULT NULL
)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_group public.payment_groups%ROWTYPE;
  v_result text;
BEGIN
  IF p_payment_group_id IS NULL OR p_final_status IS NULL
     OR p_final_status NOT IN ('cancelled', 'failed') THEN
    RAISE EXCEPTION 'Invalid payment failure parameters';
  END IF;

  SELECT * INTO v_group
  FROM public.payment_groups
  WHERE id = p_payment_group_id
  FOR UPDATE;

  IF NOT FOUND THEN RAISE EXCEPTION 'Payment group not found'; END IF;

  IF p_provider_payment_id IS NOT NULL
     AND v_group.provider_payment_id IS NOT NULL
     AND v_group.provider_payment_id <> p_provider_payment_id THEN
    RAISE EXCEPTION 'Provider payment ID mismatch';
  END IF;

  IF v_group.failure_reason = 'payment_timeout_10m|late_pass_purchase_review_required' THEN
    UPDATE public.discount_redemptions SET status = 'review_pending'
    WHERE payment_group_id = p_payment_group_id AND status = 'reserved';
    RETURN 'late_pass_purchase_review_required';
  END IF;

  IF v_group.failure_reason = 'payment_timeout_10m|late_success_refund_required' THEN
    UPDATE public.discount_redemptions SET status = 'review_pending'
    WHERE payment_group_id = p_payment_group_id AND status = 'reserved';
    RETURN 'late_success_refund_required';
  END IF;

  IF v_group.status = 'succeeded' THEN RETURN 'already_paid'; END IF;
  IF v_group.status = 'refunded' THEN RETURN 'already_refunded'; END IF;

  IF v_group.status IN ('cancelled', 'failed') THEN
    IF v_group.status = 'failed'
       OR v_group.payment_init_started_at IS NULL
       OR p_provider_payment_id IS NOT NULL THEN
      UPDATE public.discount_redemptions SET status = 'released'
      WHERE payment_group_id = p_payment_group_id AND status = 'reserved';
    END IF;
    RETURN 'already_processed';
  END IF;

  IF v_group.status <> 'pending' THEN RETURN 'terminal_state_conflict'; END IF;

  IF v_group.order_type = 'pass_purchase' THEN
    IF v_group.provider <> 'yookassa' THEN
      RAISE EXCEPTION 'Unsupported payment provider';
    END IF;

    UPDATE public.payment_groups
    SET status = p_final_status,
        provider_payment_id = COALESCE(provider_payment_id, p_provider_payment_id),
        failure_reason = p_failure_reason,
        last_checked_at = pg_catalog.clock_timestamp(),
        updated_at = pg_catalog.clock_timestamp()
    WHERE id = p_payment_group_id;

    UPDATE public.user_passes
    SET status = 'cancelled', updated_at = pg_catalog.clock_timestamp()
    WHERE purchase_payment_group_id = p_payment_group_id
      AND status = 'pending_payment';

    UPDATE public.discount_redemptions SET status = 'released'
    WHERE payment_group_id = p_payment_group_id AND status = 'reserved';

    RETURN 'released';
  END IF;

  IF v_group.order_type = 'booking_services' THEN
    v_result := public.apply_payment_group_failure_cash_legacy(
      p_payment_group_id, p_final_status, p_provider_payment_id, p_failure_reason
    );

    IF v_result = 'released' THEN
      UPDATE public.booking_services
      SET status = 'cancelled', updated_at = pg_catalog.clock_timestamp()
      WHERE booking_id IN (
        SELECT id FROM public.bookings WHERE payment_group_id = p_payment_group_id
      ) AND status = 'pending_payment';

      UPDATE public.booking_service_groups
      SET status = 'cancelled', updated_at = pg_catalog.clock_timestamp()
      WHERE id IN (
        SELECT DISTINCT bs.service_group_id
        FROM public.booking_services bs
        JOIN public.bookings b ON b.id = bs.booking_id
        WHERE b.payment_group_id = p_payment_group_id
      ) AND status = 'pending_payment';
    END IF;

    IF v_result IN ('released', 'already_processed') THEN
      IF v_group.status <> 'cancelled'
         OR v_group.payment_init_started_at IS NULL
         OR p_provider_payment_id IS NOT NULL THEN
        UPDATE public.discount_redemptions SET status = 'released'
        WHERE payment_group_id = p_payment_group_id AND status = 'reserved';
      END IF;
    END IF;

    RETURN v_result;
  END IF;

  RETURN public.apply_payment_group_failure_cash_legacy(
    p_payment_group_id, p_final_status, p_provider_payment_id, p_failure_reason
  );
END;
$function$;

DO $$
DECLARE
  v_def text;
BEGIN
  v_def := pg_catalog.pg_get_functiondef(
    'public.cancel_unpaid_booking_hold(uuid,uuid)'::regprocedure
  );

  IF pg_catalog.strpos(v_def, '    IF v_group.status = ''cancelled'' THEN') = 0
     OR pg_catalog.strpos(v_def, 'RETURN pg_catalog.jsonb_build_object(''state'', ''expired'');') = 0
     OR pg_catalog.strpos(v_def, 'RETURN pg_catalog.jsonb_build_object(''state'', ''cancelled'');') = 0 THEN
    RAISE EXCEPTION 'Could not locate unpaid hold release points';
  END IF;

  v_def := pg_catalog.replace(v_def,
    '    IF v_group.status = ''cancelled'' THEN',
    '    IF v_group.status = ''cancelled'' THEN
        IF v_group.payment_init_started_at IS NULL AND v_group.provider_payment_id IS NULL THEN
            UPDATE public.discount_redemptions SET status = ''released''
            WHERE payment_group_id = v_group_id AND status = ''reserved'';
        END IF;');

  v_def := pg_catalog.replace(v_def,
    '        RETURN pg_catalog.jsonb_build_object(''state'', ''expired'');',
    '        UPDATE public.discount_redemptions SET status = ''released''
        WHERE payment_group_id = v_group_id AND status = ''reserved'';
        RETURN pg_catalog.jsonb_build_object(''state'', ''expired'');');

  v_def := pg_catalog.replace(v_def,
    '    RETURN pg_catalog.jsonb_build_object(''state'', ''cancelled'');',
    '    UPDATE public.discount_redemptions SET status = ''released''
    WHERE payment_group_id = v_group_id AND status = ''reserved'';
    RETURN pg_catalog.jsonb_build_object(''state'', ''cancelled'');');

  EXECUTE v_def;
END;
$$;

DO $$
DECLARE
  v_def text;
BEGIN
  v_def := pg_catalog.pg_get_functiondef(
    'public.expire_unpaid_payment_holds()'::regprocedure
  );

  IF pg_catalog.strpos(v_def, '  RETURN v_count;
END;') = 0 THEN
    RAISE EXCEPTION 'Could not locate unpaid hold expiry return';
  END IF;

  v_def := pg_catalog.replace(v_def,
    '  RETURN v_count;
END;',
    '  UPDATE public.discount_redemptions dr
  SET status = ''released''
  FROM public.payment_groups pg
  WHERE pg.id = dr.payment_group_id
    AND dr.status = ''reserved''
    AND pg.status = ''cancelled''
    AND pg.payment_init_started_at IS NULL
    AND pg.provider_payment_id IS NULL;

  RETURN v_count;
END;');

  EXECUTE v_def;
END;
$$;

DO $$
DECLARE
  v_def text;
BEGIN
  v_def := pg_catalog.pg_get_functiondef(
    'public.expire_stale_yookassa_payment_groups()'::regprocedure
  );

  IF pg_catalog.strpos(v_def, '  PERFORM public.expire_unpaid_payment_holds();') = 0 THEN
    RAISE EXCEPTION 'Could not locate stale payment expiry point';
  END IF;

  v_def := pg_catalog.replace(v_def,
    '  PERFORM public.expire_unpaid_payment_holds();',
    '  UPDATE public.discount_redemptions dr
  SET status = ''review_pending''
  FROM public.payment_groups pg
  WHERE pg.id = dr.payment_group_id
    AND dr.status = ''reserved''
    AND pg.status = ''cancelled''
    AND pg.payment_init_started_at IS NOT NULL
    AND pg.failure_reason LIKE ''payment_timeout_10m%'';

  PERFORM public.expire_unpaid_payment_holds();');

  EXECUTE v_def;
END;
$$;

REVOKE ALL ON FUNCTION public.apply_payment_group_failure(uuid,text,text,text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.cancel_unpaid_booking_hold(uuid,uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.expire_unpaid_payment_holds() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.expire_stale_yookassa_payment_groups() FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.apply_payment_group_failure(uuid,text,text,text) TO service_role;
GRANT EXECUTE ON FUNCTION public.cancel_unpaid_booking_hold(uuid,uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.expire_unpaid_payment_holds() TO service_role;
GRANT EXECUTE ON FUNCTION public.expire_stale_yookassa_payment_groups() TO service_role;

NOTIFY pgrst, 'reload schema';
COMMIT;
