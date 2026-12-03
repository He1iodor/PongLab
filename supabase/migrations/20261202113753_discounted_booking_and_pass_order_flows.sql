
BEGIN;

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
  v_redemption public.discount_redemptions%ROWTYPE;
  v_gross_total bigint := 0;
  v_rows jsonb;
  v_state text;
  v_studio_id uuid;
  v_studio_count integer;
BEGIN
  IF p_user_id IS NULL OR p_request_key IS NULL
     OR length(btrim(p_request_key)) NOT BETWEEN 1 AND 200 THEN
    RAISE EXCEPTION 'Invalid booking request key';
  END IF;

  SELECT count(*)::integer,
         (array_agg(b.payment_group_id))[1],
         min(b.funding_method),
         count(DISTINCT st.studio_id)::integer,
         (array_agg(DISTINCT st.studio_id ORDER BY st.studio_id))[1]
  INTO v_count, v_group_id, v_funding_method, v_studio_count, v_studio_id
  FROM public.bookings b
  JOIN public.studio_tables st ON st.id = b.table_id
  WHERE b.user_id = p_user_id AND b.booking_request_key = p_request_key;

  IF v_count > 0 AND v_studio_count <> 1 THEN
    RAISE EXCEPTION 'Existing booking request contains more than one studio';
  END IF;

  IF v_count = 0 THEN
    RETURN NULL;
  END IF;

  SELECT pg.* INTO v_group
  FROM public.payment_groups pg
  WHERE pg.id = v_group_id;

  SELECT * INTO v_redemption
  FROM public.discount_redemptions dr
  WHERE dr.user_id = p_user_id AND dr.request_key = p_request_key;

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

  SELECT COALESCE(sum(b.price_rub) FILTER (WHERE b.funding_method = 'cash'), 0)::bigint
  INTO v_gross_total
  FROM public.bookings b
  WHERE b.user_id = p_user_id AND b.booking_request_key = p_request_key;

  v_gross_total := v_gross_total + COALESCE((
    SELECT sum(bsg.total_price_rub)::bigint
    FROM public.booking_service_groups bsg
    WHERE bsg.user_id = p_user_id
      AND bsg.id IN (
        SELECT bs.service_group_id
        FROM public.booking_services bs
        JOIN public.bookings b ON b.id = bs.booking_id
        WHERE b.user_id = p_user_id AND b.booking_request_key = p_request_key
      )
  ), 0);


  SELECT pg_catalog.jsonb_agg(
    pg_catalog.jsonb_build_object(
      'id', b.id, 'start_at', b.start_at, 'end_at', b.end_at,
      'price_rub', b.price_rub,
      'discount_amount_rub', b.discount_amount_rub,
      'net_price_rub', b.net_price_rub,
      'status', b.status, 'hold_expires_at', b.hold_expires_at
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
    'service_ids', to_jsonb(COALESCE(v_service_ids, ARRAY[]::uuid[])),
    'studio_id', v_studio_id,
    'gross_total_rub', COALESCE(v_redemption.gross_total_rub, v_gross_total::integer),
    'discount_amount_rub', COALESCE(v_redemption.discount_total_rub, 0),
    'net_total_rub', COALESCE(v_redemption.net_total_rub,
      CASE WHEN v_group_id IS NULL THEN 0 ELSE v_group.amount_rub END),
    'campaign_name', v_redemption.campaign_name_snapshot,
    'applied_promo_code', v_redemption.applied_promo_code_snapshot,
    'requested_promo_code', v_redemption.requested_promo_code_snapshot,
    'discount_redemption_id', v_redemption.id,
    'discount_status', v_redemption.status
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.create_customer_booking_order(
  p_user_id uuid,
  p_provider text,
  p_hold_expires_at timestamp with time zone,
  p_bookings jsonb,
  p_customer_comment text,
  p_funding_method text,
  p_user_pass_id uuid,
  p_service_ids uuid[],
  p_request_key text,
  p_promo_code text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_created jsonb;
  v_group_id uuid;
  v_studio_id uuid;
  v_city_id uuid;
  v_timezone text;
  v_booking_count integer;
  v_slot_total integer;
  v_cash_total integer;
  v_service_total integer := 0;
  v_service_count integer;
  v_due_total integer;
  v_service public.studio_services%ROWTYPE;
  v_group_service_id uuid;
  v_pass public.user_passes%ROWTYPE;
  v_first_start timestamptz;
  v_last_start timestamptz;
  v_bookings jsonb;
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_existing jsonb;
  v_id_count integer;
  v_existing_starts timestamptz[];
  v_requested_starts timestamptz[];
  v_existing_pass_id uuid;
  v_existing_service_ids uuid[];
  v_requested_service_ids uuid[];
  v_requested_studio_id uuid;
  v_requested_studio_count integer;
  v_discount_items jsonb;
  v_discount_result jsonb;
  v_discount_total integer := 0;
  v_gross_total integer := 0;
  v_net_total integer := 0;
BEGIN
  IF p_user_id IS NULL OR p_provider IS DISTINCT FROM 'yookassa'
     OR p_funding_method IS NULL OR p_funding_method NOT IN ('cash', 'pass')
     OR p_request_key IS NULL
     OR length(btrim(p_request_key)) NOT BETWEEN 1 AND 200
     OR p_bookings IS NULL OR jsonb_typeof(p_bookings) <> 'array'
     OR COALESCE(cardinality(p_service_ids), 0) > 2 THEN
    RAISE EXCEPTION 'Invalid booking order parameters';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(p_user_id::text || ':' || p_request_key, 0)
  );

  SELECT count(DISTINCT st.studio_id)::integer,
         (array_agg(DISTINCT st.studio_id ORDER BY st.studio_id))[1]
  INTO v_requested_studio_count, v_requested_studio_id
  FROM pg_catalog.jsonb_array_elements(p_bookings) item
  JOIN public.studio_tables st ON st.id = (item->>'table_id')::uuid;

  IF v_requested_studio_count <> 1 OR v_requested_studio_id IS NULL THEN
    RAISE EXCEPTION 'All booking slots must belong to one studio';
  END IF;

  v_existing := public.get_customer_booking_order_by_request_key(p_user_id, p_request_key);
  IF v_existing IS NOT NULL THEN
    IF NULLIF(pg_catalog.upper(pg_catalog.btrim(COALESCE(v_existing->>'requested_promo_code', ''))), '')
       IS DISTINCT FROM NULLIF(pg_catalog.upper(pg_catalog.btrim(COALESCE(p_promo_code, ''))), '') THEN
      RAISE EXCEPTION 'DISCOUNT_REQUEST_KEY_REUSED';
    END IF;
    IF NULLIF(v_existing->>'studio_id', '')::uuid IS DISTINCT FROM v_requested_studio_id THEN
      RAISE EXCEPTION 'Booking request key was reused for a different studio';
    END IF;
    IF v_existing->>'state' = 'expired' THEN
      RAISE EXCEPTION 'Previous booking request expired; use a new request key';
    END IF;

    IF v_existing->>'funding_method' IS DISTINCT FROM p_funding_method THEN
      RAISE EXCEPTION 'Booking request key was reused with a different funding method';
    END IF;

    v_existing_pass_id := NULLIF(v_existing->>'user_pass_id', '')::uuid;

    SELECT COALESCE(
      pg_catalog.array_agg(value::uuid ORDER BY value::uuid),
      ARRAY[]::uuid[]
    )
    INTO v_existing_service_ids
    FROM pg_catalog.jsonb_array_elements_text(
      COALESCE(v_existing->'service_ids', '[]'::jsonb)
    ) AS service(value);

    SELECT COALESCE(
      pg_catalog.array_agg(service_id ORDER BY service_id),
      ARRAY[]::uuid[]
    )
    INTO v_requested_service_ids
    FROM unnest(COALESCE(p_service_ids, ARRAY[]::uuid[])) AS requested(service_id);

    IF v_existing_pass_id IS DISTINCT FROM p_user_pass_id THEN
      RAISE EXCEPTION 'Booking request key was reused with a different pass selection';
    END IF;

    IF v_existing_service_ids IS DISTINCT FROM v_requested_service_ids THEN
      RAISE EXCEPTION 'Booking request key was reused with a different service selection';
    END IF;

    SELECT pg_catalog.array_agg((item->>'start_at')::timestamptz ORDER BY (item->>'start_at')::timestamptz)
    INTO v_existing_starts
    FROM pg_catalog.jsonb_array_elements(v_existing->'bookings') item;

    SELECT pg_catalog.array_agg((item->>'start_at')::timestamptz ORDER BY (item->>'start_at')::timestamptz)
    INTO v_requested_starts
    FROM pg_catalog.jsonb_array_elements(p_bookings) item;

    IF v_existing_starts IS DISTINCT FROM v_requested_starts THEN
      RAISE EXCEPTION 'Booking request key was reused for a different slot selection';
    END IF;

    RETURN v_existing;
  END IF;

  IF p_funding_method = 'pass' AND p_user_pass_id IS NULL THEN
    RAISE EXCEPTION 'Select an active pass';
  END IF;
  IF p_funding_method = 'cash' AND p_user_pass_id IS NOT NULL THEN
    RAISE EXCEPTION 'Cash booking cannot include a pass';
  END IF;

  v_id_count := COALESCE(cardinality(p_service_ids), 0);
  IF v_id_count > 0 AND (
    SELECT count(DISTINCT u.service_id) FROM unnest(p_service_ids) AS u(service_id)
  ) <> v_id_count THEN
    RAISE EXCEPTION 'Duplicate service selection';
  END IF;

  v_created := public.create_payment_group_with_bookings(
    p_user_id, p_provider, p_hold_expires_at, p_bookings, p_customer_comment
  );
  v_group_id := NULLIF(v_created->>'payment_group_id', '')::uuid;
  IF v_group_id IS NULL THEN RAISE EXCEPTION 'Booking payment group was not created'; END IF;

  SELECT count(*)::integer, sum(b.price_rub)::integer,
         min(b.start_at), max(b.start_at), (array_agg(st.studio_id))[1]
  INTO v_booking_count, v_slot_total, v_first_start, v_last_start, v_studio_id
  FROM public.bookings b
  JOIN public.studio_tables st ON st.id = b.table_id
  WHERE b.payment_group_id = v_group_id;

  IF v_booking_count < 1 OR v_booking_count > 10 THEN
    RAISE EXCEPTION 'Invalid created booking count';
  END IF;

  SELECT s.city_id, s.timezone INTO v_city_id, v_timezone
  FROM public.studios s WHERE s.id = v_studio_id AND s.is_active;
  IF NOT FOUND OR v_city_id IS NULL OR v_timezone IS NULL THEN
    RAISE EXCEPTION 'Booking studio or city is unavailable';
  END IF;

  UPDATE public.bookings
  SET funding_method = p_funding_method,
      booking_request_key = p_request_key
  WHERE payment_group_id = v_group_id;

  v_cash_total := CASE WHEN p_funding_method = 'cash' THEN v_slot_total ELSE 0 END;

  IF p_funding_method = 'pass' THEN
    SELECT * INTO v_pass
    FROM public.user_passes
    WHERE id = p_user_pass_id AND user_id = p_user_id
    FOR UPDATE;

    IF NOT FOUND OR v_pass.status <> 'active'
       OR v_pass.city_id <> v_city_id
       OR v_pass.starts_at IS NULL OR v_pass.expires_at IS NULL
       OR v_pass.starts_at > v_first_start
       OR v_last_start >= v_pass.expires_at
       OR v_pass.expires_at <= v_now
       OR v_pass.remaining_hours < v_booking_count THEN
      RAISE EXCEPTION 'Selected pass is not valid for all requested slots or has insufficient hours';
    END IF;
  END IF;

  IF v_id_count > 0 THEN
    SELECT count(*)::integer INTO v_service_count
    FROM public.studio_services ss
    WHERE ss.id = ANY(p_service_ids)
      AND ss.studio_id = v_studio_id
      AND ss.is_enabled
      AND ss.price_rub > 0;

    IF v_service_count <> v_id_count THEN
      RAISE EXCEPTION 'One or more selected services are disabled or unavailable in this club';
    END IF;

    v_service_total := 0;

    FOR v_service IN
      SELECT * FROM public.studio_services ss
      WHERE ss.id = ANY(p_service_ids)
        AND ss.studio_id = v_studio_id
        AND ss.is_enabled
      ORDER BY ss.service_key
      FOR SHARE
    LOOP
      IF EXISTS (
        SELECT 1 FROM public.bookings b
        WHERE b.payment_group_id = v_group_id
          AND NOT public.is_service_available_for_slot(
            v_service.availability_rules, v_timezone, b.start_at
          )
      ) THEN
        RAISE EXCEPTION 'Selected service is unavailable for one or more selected slots';
      END IF;

      INSERT INTO public.booking_service_groups(
        user_id, studio_service_id, service_key, title_snapshot,
        description_snapshot, charge_mode_snapshot, unit_price_rub_snapshot,
        slot_count, total_price_rub, status, service_snapshot
      ) VALUES (
        p_user_id, v_service.id, v_service.service_key, v_service.title,
        v_service.description, v_service.charge_mode, v_service.price_rub,
        v_booking_count,
        CASE WHEN v_service.charge_mode = 'per_slot'
             THEN v_service.price_rub * v_booking_count
             ELSE v_service.price_rub END,
        'pending_payment',
        pg_catalog.jsonb_build_object(
          'service_key', v_service.service_key,
          'title', v_service.title,
          'description', v_service.description,
          'charge_mode', v_service.charge_mode,
          'unit_price_rub', v_service.price_rub,
          'availability_rules', v_service.availability_rules
        )
      ) RETURNING id INTO v_group_service_id;

      INSERT INTO public.booking_services(
        service_group_id, booking_id, slot_ordinal, allocated_amount_rub
      )
      SELECT
        v_group_service_id,
        ordered.id,
        ordered.slot_ordinal,
        CASE WHEN v_service.charge_mode = 'per_slot'
          THEN v_service.price_rub
          ELSE (v_service.price_rub / v_booking_count)
            + CASE WHEN ordered.slot_ordinal <= mod(v_service.price_rub, v_booking_count)
                   THEN 1 ELSE 0 END
        END
      FROM (
        SELECT b.id,
               row_number() OVER (ORDER BY b.start_at, b.id)::integer AS slot_ordinal
        FROM public.bookings b WHERE b.payment_group_id = v_group_id
      ) ordered;

      v_service_total := v_service_total +
        CASE WHEN v_service.charge_mode = 'per_slot'
             THEN v_service.price_rub * v_booking_count
             ELSE v_service.price_rub END;
    END LOOP;
  ELSE
    v_service_total := 0;
  END IF;

  IF p_funding_method = 'pass' THEN
    INSERT INTO public.booking_pass_allocations(
      booking_id, user_pass_id, slot_price_snapshot_rub
    )
    SELECT b.id, v_pass.id, b.price_rub
    FROM public.bookings b
    WHERE b.payment_group_id = v_group_id
    ORDER BY b.start_at, b.id;
  END IF;


  IF v_id_count > 0 OR p_funding_method = 'cash' THEN
    v_gross_total := v_cash_total + v_service_total;
    IF v_gross_total <= 0 THEN
      RAISE EXCEPTION 'Booking order amount must be positive before discounts';
    END IF;

    UPDATE public.payment_groups
    SET order_type = 'booking_services',
        amount_rub = v_gross_total,
        hold_expires_at = p_hold_expires_at,
        updated_at = v_now
    WHERE id = v_group_id;

    SELECT COALESCE(pg_catalog.jsonb_agg(q.item ORDER BY q.item_type, q.item_id), '[]'::jsonb)
    INTO v_discount_items
    FROM (
      SELECT 'booking'::text AS item_type, b.id AS item_id,
        pg_catalog.jsonb_build_object(
          'item_type', 'booking', 'item_id', b.id,
          'city_id', s.city_id, 'studio_id', st.studio_id,
          'gross_amount_rub', b.price_rub, 'item_name', 'Бронирование'
        ) AS item
      FROM public.bookings b
      JOIN public.studio_tables st ON st.id = b.table_id
      JOIN public.studios s ON s.id = st.studio_id
      WHERE b.payment_group_id = v_group_id AND b.funding_method = 'cash'

      UNION ALL

      SELECT 'service'::text AS item_type, bs.id AS item_id,
        pg_catalog.jsonb_build_object(
          'item_type', 'service', 'item_id', bs.id,
          'city_id', s.city_id, 'studio_id', ss.studio_id,
          'studio_service_id', bsg.studio_service_id,
          'service_key', bsg.service_key,
          'gross_amount_rub', bs.allocated_amount_rub,
          'item_name', bsg.title_snapshot
        ) AS item
      FROM public.booking_services bs
      JOIN public.bookings b ON b.id = bs.booking_id
      JOIN public.booking_service_groups bsg ON bsg.id = bs.service_group_id
      JOIN public.studio_services ss ON ss.id = bsg.studio_service_id
      JOIN public.studios s ON s.id = ss.studio_id
      WHERE b.payment_group_id = v_group_id
    ) q;

    v_discount_result := public.reserve_discount_for_order(
      p_user_id, 'booking_services', p_request_key, v_group_id,
      p_hold_expires_at, p_promo_code, v_discount_items
    );

    v_gross_total := COALESCE((v_discount_result->>'gross_total_rub')::integer, v_gross_total);
    v_discount_total := COALESCE((v_discount_result->>'discount_amount_rub')::integer, 0);
    v_net_total := COALESCE((v_discount_result->>'net_total_rub')::integer, v_gross_total);

    IF v_net_total < 0 OR v_net_total > v_gross_total
       OR v_gross_total <> v_cash_total + v_service_total THEN
      RAISE EXCEPTION 'Discounted booking order totals are inconsistent';
    END IF;

    IF v_net_total > 0 THEN
      UPDATE public.payment_groups
      SET amount_rub = v_net_total, updated_at = v_now
      WHERE id = v_group_id;

      SELECT pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'id', b.id, 'start_at', b.start_at, 'end_at', b.end_at,
          'price_rub', b.price_rub, 'discount_amount_rub', b.discount_amount_rub,
          'net_price_rub', b.net_price_rub, 'status', b.status,
          'hold_expires_at', b.hold_expires_at
        ) ORDER BY b.start_at
      ) INTO v_bookings
      FROM public.bookings b WHERE b.payment_group_id = v_group_id;

      RETURN pg_catalog.jsonb_build_object(
        'state', 'payment', 'next_step', 'payment',
        'payment_group_id', v_group_id,
        'bookings', COALESCE(v_bookings, '[]'::jsonb),
        'total_price_rub', v_net_total,
        'gross_total_rub', v_gross_total,
        'discount_amount_rub', v_discount_total,
        'net_total_rub', v_net_total,
        'campaign_name', v_discount_result->>'campaign_name',
        'applied_promo_code', v_discount_result->>'applied_promo_code',
        'requested_promo_code', v_discount_result->>'requested_promo_code',
        'discount_redemption_id', v_discount_result->>'redemption_id',
        'hold_expires_at', p_hold_expires_at,
        'funding_method', p_funding_method,
        'pass_hours_reserved', CASE WHEN p_funding_method = 'pass' THEN v_booking_count ELSE 0 END
      );
    END IF;

    UPDATE public.bookings
    SET payment_group_id = NULL, hold_expires_at = NULL,
        status = 'confirmed', payment_status = 'succeeded', updated_at = v_now
    WHERE payment_group_id = v_group_id;

    UPDATE public.booking_services
    SET status = 'active', updated_at = v_now
    WHERE booking_id IN (
      SELECT b.id FROM public.bookings b
      WHERE b.user_id = p_user_id AND b.booking_request_key = p_request_key
    ) AND status = 'pending_payment';

    UPDATE public.booking_service_groups
    SET status = 'active', updated_at = v_now
    WHERE id IN (
      SELECT DISTINCT bs.service_group_id
      FROM public.booking_services bs
      JOIN public.bookings b ON b.id = bs.booking_id
      WHERE b.user_id = p_user_id AND b.booking_request_key = p_request_key
    ) AND status = 'pending_payment';

    DELETE FROM public.payment_groups WHERE id = v_group_id;

    SELECT pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'id', b.id, 'start_at', b.start_at, 'end_at', b.end_at,
        'price_rub', b.price_rub, 'discount_amount_rub', b.discount_amount_rub,
        'net_price_rub', b.net_price_rub, 'status', b.status,
        'hold_expires_at', NULL
      ) ORDER BY b.start_at
    ) INTO v_bookings
    FROM public.bookings b
    WHERE b.user_id = p_user_id AND b.booking_request_key = p_request_key;

    RETURN pg_catalog.jsonb_build_object(
      'state', 'confirmed', 'next_step', 'confirmed',
      'payment_group_id', NULL,
      'bookings', COALESCE(v_bookings, '[]'::jsonb),
      'total_price_rub', 0,
      'gross_total_rub', v_gross_total,
      'discount_amount_rub', v_discount_total,
      'net_total_rub', 0,
      'campaign_name', v_discount_result->>'campaign_name',
      'applied_promo_code', v_discount_result->>'applied_promo_code',
      'requested_promo_code', v_discount_result->>'requested_promo_code',
      'discount_redemption_id', v_discount_result->>'redemption_id',
      'hold_expires_at', NULL,
      'funding_method', p_funding_method,
      'pass_hours_consumed', CASE WHEN p_funding_method = 'pass' THEN v_booking_count ELSE 0 END
    );
  END IF;

  IF p_funding_method <> 'pass' THEN
    RAISE EXCEPTION 'This RPC is only for pass bookings or orders with services';
  END IF;

  -- Pass-only booking: the temporary legacy payment group is removed inside
  -- this transaction; the pass ledger reserves and immediately consumes hours.
  UPDATE public.bookings
  SET payment_group_id = NULL,
      hold_expires_at = NULL,
      status = 'confirmed',
      payment_status = 'succeeded',
      updated_at = v_now
  WHERE payment_group_id = v_group_id;

  DELETE FROM public.payment_groups WHERE id = v_group_id;

  SELECT pg_catalog.jsonb_agg(
    pg_catalog.jsonb_build_object(
      'id', b.id, 'start_at', b.start_at, 'end_at', b.end_at,
      'price_rub', b.price_rub, 'status', b.status,
      'hold_expires_at', NULL
    ) ORDER BY b.start_at
  ) INTO v_bookings
  FROM public.bookings b
  WHERE b.user_id = p_user_id AND b.booking_request_key = p_request_key;

  RETURN pg_catalog.jsonb_build_object(
    'state', 'confirmed', 'next_step', 'confirmed',
    'payment_group_id', NULL,
    'bookings', COALESCE(v_bookings, '[]'::jsonb),
    'total_price_rub', 0,
    'hold_expires_at', NULL,
    'funding_method', 'pass',
    'pass_hours_consumed', v_booking_count
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.create_customer_booking_order(
  p_user_id uuid,
  p_provider text,
  p_hold_expires_at timestamptz,
  p_bookings jsonb,
  p_customer_comment text,
  p_funding_method text,
  p_user_pass_id uuid,
  p_service_ids uuid[],
  p_request_key text
)
RETURNS jsonb
LANGUAGE sql
SECURITY DEFINER
SET search_path TO ''
AS $function$
  SELECT public.create_customer_booking_order(
    p_user_id, p_provider, p_hold_expires_at, p_bookings,
    p_customer_comment, p_funding_method, p_user_pass_id,
    p_service_ids, p_request_key, NULL::text
  );
$function$;

CREATE OR REPLACE FUNCTION public.create_customer_pass_purchase_order(
  p_user_id uuid,
  p_plan_id uuid,
  p_request_key text,
  p_promo_code text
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
  v_redemption public.discount_redemptions%ROWTYPE;
  v_items jsonb;
  v_discount_result jsonb;
  v_discount_total integer := 0;
  v_net_total integer := 0;
  v_local_date date;
  v_expires_at timestamptz;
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
    SELECT * INTO v_redemption
    FROM public.discount_redemptions dr
    WHERE dr.user_id = p_user_id AND dr.request_key = p_request_key;

    IF COALESCE(v_redemption.requested_promo_code_snapshot, '')
       IS DISTINCT FROM COALESCE(NULLIF(pg_catalog.upper(pg_catalog.btrim(COALESCE(p_promo_code, ''))), ''), '') THEN
      RAISE EXCEPTION 'DISCOUNT_REQUEST_KEY_REUSED';
    END IF;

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
      'amount_rub', v_pass.net_purchase_price_rub,
      'gross_amount_rub', v_pass.plan_price_rub_snapshot,
      'discount_amount_rub', v_pass.discount_amount_rub,
      'net_amount_rub', v_pass.net_purchase_price_rub,
      'campaign_name', v_redemption.campaign_name_snapshot,
      'applied_promo_code', v_redemption.applied_promo_code_snapshot,
      'requested_promo_code', v_redemption.requested_promo_code_snapshot,
      'discount_redemption_id', v_redemption.id,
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


  v_items := pg_catalog.jsonb_build_array(
    pg_catalog.jsonb_build_object(
      'item_type', 'pass_purchase', 'item_id', v_pass.id,
      'city_id', v_plan.city_id, 'pass_plan_id', v_plan.id,
      'user_pass_id', v_pass.id, 'gross_amount_rub', v_plan.price_rub,
      'item_name', v_plan.name
    )
  );

  v_discount_result := public.reserve_discount_for_order(
    p_user_id, 'pass_purchase', p_request_key, v_group.id,
    v_group.hold_expires_at, p_promo_code, v_items
  );

  v_discount_total := COALESCE((v_discount_result->>'discount_amount_rub')::integer, 0);
  v_net_total := COALESCE((v_discount_result->>'net_total_rub')::integer, v_plan.price_rub);

  IF v_net_total > 0 THEN
    UPDATE public.payment_groups
    SET amount_rub = v_net_total, updated_at = v_now
    WHERE id = v_group.id;

    RETURN pg_catalog.jsonb_build_object(
      'state', 'pending', 'pass_id', v_pass.id,
      'payment_group_id', v_group.id, 'amount_rub', v_net_total,
      'gross_amount_rub', v_plan.price_rub,
      'discount_amount_rub', v_discount_total, 'net_amount_rub', v_net_total,
      'campaign_name', v_discount_result->>'campaign_name',
      'applied_promo_code', v_discount_result->>'applied_promo_code',
      'requested_promo_code', v_discount_result->>'requested_promo_code',
      'discount_redemption_id', v_discount_result->>'redemption_id',
      'status', v_pass.status, 'hold_expires_at', v_group.hold_expires_at
    );
  END IF;

  v_local_date := (v_now AT TIME ZONE v_pass.timezone_snapshot)::date;
  v_expires_at := ((v_local_date + interval '1 month')::date + 1)::timestamp
                  AT TIME ZONE v_pass.timezone_snapshot;

  UPDATE public.user_passes
  SET purchase_payment_group_id = NULL,
      status = 'active', remaining_hours = total_hours, reserved_hours = 0,
      purchased_at = v_now, starts_at = v_now,
      purchase_local_date = v_local_date, expires_at = v_expires_at,
      updated_at = v_now
  WHERE id = v_pass.id AND status = 'pending_payment';

  IF NOT FOUND THEN RAISE EXCEPTION 'Free pass could not be activated'; END IF;

  INSERT INTO public.pass_transactions(
    user_pass_id, transaction_type, remaining_delta, reserved_delta,
    idempotency_key, description
  ) VALUES (
    v_pass.id, 'purchase_credit', v_pass.total_hours, 0,
    'pass-purchase:' || v_pass.id::text || ':credit', 'Credit purchased pass hours'
  );

  DELETE FROM public.payment_groups WHERE id = v_group.id;

  RETURN pg_catalog.jsonb_build_object(
    'state', 'succeeded', 'pass_id', v_pass.id,
    'payment_group_id', NULL, 'amount_rub', 0,
    'gross_amount_rub', v_plan.price_rub,
    'discount_amount_rub', v_discount_total, 'net_amount_rub', 0,
    'campaign_name', v_discount_result->>'campaign_name',
    'applied_promo_code', v_discount_result->>'applied_promo_code',
    'requested_promo_code', v_discount_result->>'requested_promo_code',
    'discount_redemption_id', v_discount_result->>'redemption_id',
    'status', 'active', 'hold_expires_at', NULL
  );

END;
$function$;

CREATE OR REPLACE FUNCTION public.create_customer_pass_purchase_order(
  p_user_id uuid,
  p_plan_id uuid,
  p_request_key text
)
RETURNS jsonb
LANGUAGE sql
SECURITY DEFINER
SET search_path TO ''
AS $function$
  SELECT public.create_customer_pass_purchase_order(
    p_user_id, p_plan_id, p_request_key, NULL::text
  );
$function$;

REVOKE ALL ON FUNCTION public.create_customer_booking_order(uuid, text, timestamp with time zone, jsonb, text, text, uuid, uuid[], text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.create_customer_booking_order(uuid, text, timestamp with time zone, jsonb, text, text, uuid, uuid[], text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.create_customer_pass_purchase_order(uuid, uuid, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.create_customer_pass_purchase_order(uuid, uuid, text) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.create_customer_booking_order(uuid, text, timestamp with time zone, jsonb, text, text, uuid, uuid[], text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.create_customer_booking_order(uuid, text, timestamp with time zone, jsonb, text, text, uuid, uuid[], text) TO service_role;
GRANT EXECUTE ON FUNCTION public.create_customer_pass_purchase_order(uuid, uuid, text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.create_customer_pass_purchase_order(uuid, uuid, text) TO service_role;

NOTIFY pgrst, 'reload schema';
COMMIT;
