
-- Harden pass and service idempotency without changing the database schema.
-- 1. Preserve immutable historical pass allocation price during transfers.
-- 2. Reject reuse of a pass purchase request key for a different plan.
-- 3. Return complete booking request identity for API-side idempotency checks.

BEGIN;

-- ---------------------------------------------------------------------------
-- 1. Pass-funded transfer: preserve the original immutable price snapshot.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.prepare_customer_booking_transfer_pass(
  p_booking_id uuid,
  p_user_id uuid,
  p_target_studio_id uuid,
  p_target_start_at timestamp with time zone,
  p_idempotency_key text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_booking public.bookings%ROWTYPE;
  v_allocation public.booking_pass_allocations%ROWTYPE;
  v_pass public.user_passes%ROWTYPE;
  v_target record;
  v_local_start timestamp without time zone;
  v_local_end timestamp without time zone;
  v_target_price integer;
  v_transfer_deadline timestamptz;
  v_rule_count integer;
  v_original_price integer;
  v_original_group_id uuid;
  v_result jsonb;
  v_operation_id uuid;
  v_now timestamptz := pg_catalog.clock_timestamp();
BEGIN
  SELECT * INTO v_booking
  FROM public.bookings
  WHERE id = p_booking_id AND user_id = p_user_id
  FOR UPDATE;

  IF NOT FOUND OR v_booking.funding_method <> 'pass' THEN
    RAISE EXCEPTION 'Pass-funded booking not found';
  END IF;

  -- An idempotent retry must return the already completed transfer unchanged.
  IF EXISTS (
    SELECT 1 FROM public.booking_operations bo
    WHERE bo.idempotency_key = p_idempotency_key
      AND bo.operation_type = 'transfer'
      AND bo.booking_id = p_booking_id
      AND bo.user_id = p_user_id
  ) THEN
    RETURN public.prepare_customer_booking_transfer_auto(
      p_booking_id, p_user_id, p_target_studio_id, p_target_start_at, p_idempotency_key
    );
  END IF;

  SELECT * INTO v_allocation
  FROM public.booking_pass_allocations
  WHERE booking_id = p_booking_id
  FOR UPDATE;

  IF NOT FOUND OR v_allocation.status <> 'consumed' THEN
    RAISE EXCEPTION 'Pass hour is not consumed for this booking';
  END IF;

  SELECT * INTO v_pass
  FROM public.user_passes
  WHERE id = v_allocation.user_pass_id
  FOR UPDATE;

  IF NOT FOUND OR v_pass.status NOT IN ('active', 'exhausted')
     OR v_pass.purchased_at IS NULL OR v_pass.expires_at IS NULL
     OR v_pass.expires_at <= v_now THEN
    RAISE EXCEPTION 'Pass is not valid for transfer';
  END IF;

  SELECT s.id AS studio_id, s.city_id, s.timezone, s.is_active AS studio_is_active
  INTO v_target
  FROM public.studios s
  JOIN public.cities c ON c.id = s.city_id AND c.is_active
  WHERE s.id = p_target_studio_id AND s.is_active;

  IF NOT FOUND OR v_target.city_id IS DISTINCT FROM v_pass.city_id THEN
    RAISE EXCEPTION 'Pass transfer is allowed only to an active club in the same city';
  END IF;

  IF p_target_start_at >= v_pass.expires_at THEN
    RAISE EXCEPTION 'Target slot must start before the pass expires';
  END IF;

  IF v_pass.purchase_local_date IS NULL OR v_pass.timezone_snapshot IS NULL THEN
    RAISE EXCEPTION 'Pass purchase date or timezone snapshot is missing';
  END IF;

  v_transfer_deadline := (v_pass.purchase_local_date + 30)::timestamp without time zone
    AT TIME ZONE v_pass.timezone_snapshot;

  IF p_target_start_at >= v_transfer_deadline THEN
    RAISE EXCEPTION 'Pass transfer deadline has passed';
  END IF;

  v_local_start := p_target_start_at AT TIME ZONE v_target.timezone;
  v_local_end := (p_target_start_at + interval '60 minutes') AT TIME ZONE v_target.timezone;

  IF v_local_start::date <> v_local_end::date THEN
    RAISE EXCEPTION 'Target slot crosses the local date boundary';
  END IF;

  SELECT count(*)::integer, min(r.price_rub)::integer
  INTO v_rule_count, v_target_price
  FROM public.studio_slot_price_rules r
  WHERE r.studio_id = p_target_studio_id
    AND r.weekday = extract(isodow FROM v_local_start)::integer
    AND r.duration_minutes = 60
    AND r.is_active
    AND (r.effective_from IS NULL OR r.effective_from <= v_local_start::date)
    AND (r.effective_to IS NULL OR r.effective_to >= v_local_start::date)
    AND r.starts_at <= v_local_start::time
    AND r.ends_at >= v_local_end::time;

  IF v_rule_count <> 1 OR v_target_price IS NULL OR v_target_price <= 0 THEN
    RAISE EXCEPTION 'Target slot has no unique active hourly tariff';
  END IF;

  v_original_price := v_booking.price_rub;
  v_original_group_id := v_booking.payment_group_id;

  UPDATE public.bookings
  SET payment_group_id = v_pass.purchase_payment_group_id,
      price_rub = v_target_price,
      updated_at = v_now
  WHERE id = p_booking_id;

  v_result := public.prepare_customer_booking_transfer_auto(
    p_booking_id, p_user_id, p_target_studio_id, p_target_start_at, p_idempotency_key
  );

  IF v_result->>'state' <> 'completed' THEN
    RAISE EXCEPTION 'Pass transfer did not complete without payment';
  END IF;

  v_operation_id := NULLIF(v_result->>'operation_id', '')::uuid;

  UPDATE public.bookings
  SET payment_group_id = v_original_group_id,
      updated_at = pg_catalog.clock_timestamp()
  WHERE id = p_booking_id;

  -- Do not update booking_pass_allocations.slot_price_snapshot_rub.
  -- It is an immutable historical snapshot of the original consumed hour.
  -- The target tariff is stored in booking_operations.target_price_rub.

  UPDATE public.booking_operations
  SET source_price_rub = v_original_price,
      target_price_rub = v_target_price,
      price_difference_rub = 0,
      metadata = metadata || pg_catalog.jsonb_build_object(
        'funding_method', 'pass', 'pass_id', v_pass.id
      ),
      updated_at = pg_catalog.clock_timestamp()
  WHERE id = v_operation_id;

  RETURN pg_catalog.jsonb_build_object(
    'state', 'completed', 'operation_id', v_operation_id,
    'price_difference_rub', 0, 'target_price_rub', v_target_price
  );
END;
$function$;


-- ---------------------------------------------------------------------------
-- 2. Pass purchase: reject reuse of a request key for another plan.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.create_customer_pass_purchase_order(
  p_user_id uuid,
  p_plan_id uuid,
  p_request_key text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_plan public.pass_plans%ROWTYPE;
  v_pass public.user_passes%ROWTYPE;
  v_group public.payment_groups%ROWTYPE;
  v_now timestamptz := pg_catalog.clock_timestamp();
BEGIN
  IF p_user_id IS NULL OR p_plan_id IS NULL
     OR p_request_key IS NULL
     OR length(btrim(p_request_key)) NOT BETWEEN 1 AND 200 THEN
    RAISE EXCEPTION 'Invalid pass purchase parameters';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(p_user_id::text || ':' || p_request_key, 0)
  );

  SELECT * INTO v_pass
  FROM public.user_passes
  WHERE user_id = p_user_id AND purchase_request_key = p_request_key
  FOR UPDATE;

  IF FOUND THEN
    IF v_pass.plan_id IS DISTINCT FROM p_plan_id THEN
      RAISE EXCEPTION 'Pass purchase request key was reused for a different plan';
    END IF;

    SELECT * INTO v_group
    FROM public.payment_groups
    WHERE id = v_pass.purchase_payment_group_id;

    RETURN pg_catalog.jsonb_build_object(
      'state', CASE
        WHEN v_pass.status = 'active' THEN 'succeeded'
        WHEN v_pass.status = 'pending_payment' AND v_group.status = 'pending'
             AND ((v_group.payment_init_started_at IS NULL AND v_group.hold_expires_at > v_now)
               OR (v_group.payment_init_started_at IS NOT NULL
                   AND v_group.payment_init_started_at + interval '5 minutes' > v_now)) THEN 'pending'
        ELSE 'expired'
      END,
      'pass_id', v_pass.id,
      'payment_group_id', v_pass.purchase_payment_group_id,
      'amount_rub', v_pass.plan_price_rub_snapshot,
      'status', v_pass.status,
      'hold_expires_at', v_group.hold_expires_at
    );
  END IF;

  SELECT pp.* INTO v_plan
  FROM public.pass_plans pp
  JOIN public.cities c ON c.id = pp.city_id
  WHERE pp.id = p_plan_id
    AND pp.is_active
    AND c.is_active
    AND c.timezone IS NOT NULL
  FOR SHARE OF pp, c;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Pass plan is not available';
  END IF;

  INSERT INTO public.payment_groups(
    user_id, provider, status, amount_rub, currency, hold_expires_at, order_type
  ) VALUES (
    p_user_id, 'yookassa', 'pending', v_plan.price_rub, 'RUB',
    v_now + interval '5 minutes', 'pass_purchase'
  ) RETURNING * INTO v_group;

  INSERT INTO public.user_passes(
    user_id, plan_id, city_id, purchase_payment_group_id,
    plan_name_snapshot, plan_price_rub_snapshot, total_hours,
    remaining_hours, reserved_hours, status, plan_snapshot,
    timezone_snapshot, purchase_request_key
  ) VALUES (
    p_user_id, v_plan.id, v_plan.city_id, v_group.id,
    v_plan.name, v_plan.price_rub, v_plan.hours_count,
    0, 0, 'pending_payment',
    pg_catalog.jsonb_build_object(
      'name', v_plan.name,
      'description', v_plan.description,
      'price_rub', v_plan.price_rub,
      'hours_count', v_plan.hours_count,
      'validity', 'one_calendar_month'
    ),
    (SELECT c.timezone FROM public.cities c WHERE c.id = v_plan.city_id),
    p_request_key
  ) RETURNING * INTO v_pass;

  RETURN pg_catalog.jsonb_build_object(
    'state', 'pending',
    'pass_id', v_pass.id,
    'payment_group_id', v_group.id,
    'amount_rub', v_group.amount_rub,
    'status', v_pass.status,
    'hold_expires_at', v_group.hold_expires_at
  );
END;
$function$;


-- ---------------------------------------------------------------------------
-- 3. Booking request lookup: return all fields defining the original order.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.get_customer_booking_order_by_request_key(
  p_user_id uuid,
  p_request_key text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_count integer;
  v_group_id uuid;
  v_funding_method text;
  v_user_pass_id uuid;
  v_service_ids uuid[];
  v_group public.payment_groups%ROWTYPE;
  v_rows jsonb;
  v_state text;
BEGIN
  IF p_user_id IS NULL OR p_request_key IS NULL
     OR length(btrim(p_request_key)) NOT BETWEEN 1 AND 200 THEN
    RAISE EXCEPTION 'Invalid booking request key';
  END IF;

  SELECT count(*)::integer,
         (array_agg(b.payment_group_id))[1],
         min(b.funding_method)
  INTO v_count, v_group_id, v_funding_method
  FROM public.bookings b
  WHERE b.user_id = p_user_id AND b.booking_request_key = p_request_key;

  IF v_count = 0 THEN
    RETURN NULL;
  END IF;

  SELECT pg.* INTO v_group
  FROM public.payment_groups pg
  WHERE pg.id = v_group_id;

  SELECT (array_agg(DISTINCT bpa.user_pass_id))[1]
  INTO v_user_pass_id
  FROM public.booking_pass_allocations bpa
  JOIN public.bookings b ON b.id = bpa.booking_id
  WHERE b.user_id = p_user_id
    AND b.booking_request_key = p_request_key;

  SELECT COALESCE(
    pg_catalog.array_agg(DISTINCT bsg.studio_service_id ORDER BY bsg.studio_service_id),
    ARRAY[]::uuid[]
  )
  INTO v_service_ids
  FROM public.booking_service_groups bsg
  WHERE bsg.user_id = p_user_id
    AND bsg.id IN (
      SELECT bs.service_group_id
      FROM public.booking_services bs
      JOIN public.bookings b ON b.id = bs.booking_id
      WHERE b.user_id = p_user_id
        AND b.booking_request_key = p_request_key
    );

  SELECT pg_catalog.jsonb_agg(
    pg_catalog.jsonb_build_object(
      'id', b.id, 'start_at', b.start_at, 'end_at', b.end_at,
      'price_rub', b.price_rub, 'status', b.status,
      'hold_expires_at', b.hold_expires_at
    ) ORDER BY b.start_at
  ) INTO v_rows
  FROM public.bookings b
  WHERE b.user_id = p_user_id AND b.booking_request_key = p_request_key;

  IF v_group_id IS NULL THEN
    IF EXISTS (
      SELECT 1 FROM public.bookings b
      WHERE b.user_id = p_user_id AND b.booking_request_key = p_request_key
        AND (b.status <> 'confirmed' OR b.payment_status <> 'succeeded')
    ) THEN
      v_state := 'expired';
    ELSE
      v_state := 'confirmed';
    END IF;
  ELSE
    v_state := CASE
      WHEN v_group.status = 'succeeded' THEN 'confirmed'
      WHEN v_group.status = 'pending' AND (
        (v_group.payment_init_started_at IS NULL AND v_group.hold_expires_at > pg_catalog.clock_timestamp())
        OR (v_group.payment_init_started_at IS NOT NULL
            AND v_group.payment_init_started_at + interval '5 minutes' > pg_catalog.clock_timestamp())
      ) THEN 'payment'
      ELSE 'expired'
    END;
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'state', v_state,
    'next_step', CASE WHEN v_state = 'payment' THEN 'payment' ELSE 'confirmed' END,
    'payment_group_id', v_group_id,
    'bookings', COALESCE(v_rows, '[]'::jsonb),
    'total_price_rub', CASE WHEN v_group_id IS NULL THEN 0 ELSE v_group.amount_rub END,
    'hold_expires_at', CASE WHEN v_group_id IS NULL THEN NULL
      WHEN v_group.payment_init_started_at IS NOT NULL THEN v_group.payment_init_started_at + interval '5 minutes'
      ELSE v_group.hold_expires_at END,
    'funding_method', v_funding_method,
    'user_pass_id', v_user_pass_id,
    'service_ids', to_jsonb(COALESCE(v_service_ids, ARRAY[]::uuid[]))
  );
END;
$function$;

COMMIT;
