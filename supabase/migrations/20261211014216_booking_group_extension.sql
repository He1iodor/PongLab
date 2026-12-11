BEGIN;

DO $patch$
DECLARE
  v_definition text;
  v_new_definition text;
  v_declaration_old text := $declaration_old$
  v_now timestamptz := pg_catalog.clock_timestamp();
$declaration_old$;
  v_declaration_new text := $declaration_new$
  v_group_key text;
  v_group_size integer;
  v_group_start timestamptz;
  v_group_end timestamptz;
  v_now timestamptz := pg_catalog.clock_timestamp();
$declaration_new$;
  v_booking_lookup_old text := $booking_lookup_old$
  SELECT b.*
  INTO v_booking
  FROM public.bookings b
  JOIN public.booking_operations bo ON bo.booking_id = b.id
  WHERE bo.id = p_operation_id
    AND bo.user_id = p_user_id
    AND b.user_id = p_user_id
  FOR UPDATE OF b;
$booking_lookup_old$;
  v_booking_lookup_new text := $booking_lookup_new$
  SELECT b.booking_request_key
  INTO v_group_key
  FROM public.bookings b
  JOIN public.booking_operations bo ON bo.booking_id = b.id
  WHERE bo.id = p_operation_id
    AND bo.user_id = p_user_id
    AND b.user_id = p_user_id;

  IF v_group_key IS NOT NULL THEN
    PERFORM pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended('booking-group:' || v_group_key, 0)
    );
    PERFORM b.id
    FROM public.bookings b
    WHERE b.booking_request_key = v_group_key
      AND b.user_id = p_user_id
    ORDER BY b.id
    FOR UPDATE;
  END IF;

  SELECT b.*
  INTO v_booking
  FROM public.bookings b
  JOIN public.booking_operations bo ON bo.booking_id = b.id
  WHERE bo.id = p_operation_id
    AND bo.user_id = p_user_id
    AND b.user_id = p_user_id
  FOR UPDATE OF b;
$booking_lookup_new$;
  v_booking_validation_old text := $booking_validation_old$
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Source booking not found';
  END IF;
$booking_validation_old$;
  v_booking_validation_new text := $booking_validation_new$
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Source booking not found';
  END IF;

  IF v_booking.booking_request_key IS NOT NULL THEN
    SELECT count(*)::integer, min(b.start_at), max(b.end_at)
    INTO v_group_size, v_group_start, v_group_end
    FROM public.bookings b
    WHERE b.booking_request_key = v_booking.booking_request_key
      AND b.user_id = p_user_id
      AND b.status IN ('pending_payment', 'confirmed');

    IF v_group_size < 1
       OR v_group_size >= 8
       OR v_booking.end_at IS DISTINCT FROM v_group_end
       OR v_group_end - v_group_start <> v_group_size * interval '60 minutes'
       OR EXISTS (
         SELECT 1
         FROM public.bookings b
         WHERE b.booking_request_key = v_booking.booking_request_key
           AND b.user_id = p_user_id
           AND b.status IN ('pending_payment', 'confirmed')
           AND (b.table_id <> v_booking.table_id
             OR b.status <> 'confirmed'
             OR b.payment_status <> 'succeeded'
             OR b.end_at - b.start_at <> interval '60 minutes')
       )
    THEN
      RAISE EXCEPTION 'Booking group cannot be extended';
    END IF;
  END IF;
$booking_validation_new$;
  v_insert_old text := $insert_old$
  INSERT INTO public.bookings (
    user_id,
    table_id,
    start_at,
    end_at,
    status,
    price_rub,
    payment_status,
    payment_provider,
    hold_expires_at,
    payment_group_id,
    booking_operation_id
  )
  VALUES (
    p_user_id,
    v_operation.target_table_id,
    v_operation.target_start_at,
    v_operation.target_end_at,
    'pending_payment',
    v_amount,
    'pending',
    'yookassa',
    v_hold_expires_at,
    v_payment_group_id,
    v_operation.id
  );
$insert_old$;
  v_insert_new text := $insert_new$
  INSERT INTO public.bookings (
    user_id,
    table_id,
    start_at,
    end_at,
    status,
    price_rub,
    payment_status,
    payment_provider,
    hold_expires_at,
    payment_group_id,
    booking_operation_id,
    booking_request_key
  )
  VALUES (
    p_user_id,
    v_operation.target_table_id,
    v_operation.target_start_at,
    v_operation.target_end_at,
    'pending_payment',
    v_amount,
    'pending',
    'yookassa',
    v_hold_expires_at,
    v_payment_group_id,
    v_operation.id,
    v_booking.booking_request_key
  );
$insert_new$;
BEGIN
  SELECT pg_catalog.pg_get_functiondef(
    'public.accept_booking_extension_offer(uuid,uuid)'::regprocedure
  ) INTO v_definition;

  IF v_definition IS NULL THEN
    RAISE EXCEPTION 'accept_booking_extension_offer is missing';
  END IF;

  v_new_definition := pg_catalog.replace(
    v_definition, v_declaration_old, v_declaration_new
  );
  IF v_new_definition = v_definition THEN
    RAISE EXCEPTION 'Could not add booking group validation variables';
  END IF;

  v_definition := v_new_definition;
  v_new_definition := pg_catalog.replace(
    v_definition, v_booking_lookup_old, v_booking_lookup_new
  );
  IF v_new_definition = v_definition THEN
    RAISE EXCEPTION 'Could not add deterministic group locking';
  END IF;

  v_definition := v_new_definition;
  v_new_definition := pg_catalog.replace(
    v_definition, v_booking_validation_old, v_booking_validation_new
  );
  IF v_new_definition = v_definition THEN
    RAISE EXCEPTION 'Could not add extension group limits';
  END IF;

  v_definition := v_new_definition;
  v_new_definition := pg_catalog.replace(v_definition, v_insert_old, v_insert_new);
  IF v_new_definition = v_definition THEN
    RAISE EXCEPTION 'Could not preserve booking group on extension';
  END IF;

  EXECUTE v_new_definition;
END;
$patch$;

COMMIT;
