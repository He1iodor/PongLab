
BEGIN;

DO $patch$
DECLARE
    v_def text;
    v_new text;
BEGIN
    ------------------------------------------------------------------
    -- 1. Исправляем порядок блокировок owner_transfer_booking.
    --
    -- Неоплаченный резерв: payment_group -> booking -> studio.
    -- Оплаченная бронь: booking -> payment_group -> studio.
    ------------------------------------------------------------------

    SELECT pg_get_functiondef(
        to_regprocedure(
            'public.owner_transfer_booking(uuid,timestamp,uuid,uuid,text)'
        )
    )
    INTO v_def;

    IF v_def IS NULL THEN
        RAISE EXCEPTION
            'owner_transfer_booking is missing. Apply the previous migration first';
    END IF;

    v_new := replace(
        v_def,
        $old$
    v_source_studio_id uuid;
    v_source_table_id uuid;
$old$,
        $new$
    v_source_studio_id uuid;
    v_source_table_id uuid;
    v_initial_status text;
    v_initial_payment_group_id uuid;
$new$
    );

    IF v_new = v_def THEN
        RAISE EXCEPTION 'Cannot add initial booking state variables';
    END IF;
    v_def := v_new;

    v_new := replace(
        v_def,
        $old$
    SELECT
        b.table_id,
        st.studio_id,
        s.name,
        s.timezone
    INTO
        v_source_table_id,
        v_source_studio_id,
        v_studio_name,
        v_timezone
$old$,
        $new$
    SELECT
        b.table_id,
        b.status,
        b.payment_group_id,
        st.studio_id,
        s.name,
        s.timezone
    INTO
        v_source_table_id,
        v_initial_status,
        v_initial_payment_group_id,
        v_source_studio_id,
        v_studio_name,
        v_timezone
$new$
    );

    IF v_new = v_def THEN
        RAISE EXCEPTION 'Cannot patch owner transfer source lookup';
    END IF;
    v_def := v_new;

    v_new := replace(
        v_def,
        $old$
    PERFORM public.lock_ponglab_studio(v_source_studio_id);

    SELECT *
    INTO v_booking
    FROM public.bookings b
    WHERE b.id = p_booking_id
    FOR UPDATE;

    IF NOT FOUND
       OR v_booking.table_id IS DISTINCT FROM v_source_table_id
    THEN
        RAISE EXCEPTION 'Booking changed concurrently. Reload and retry';
    END IF;
$old$,
        $new$
    IF v_initial_status IS NULL
       OR v_initial_status NOT IN ('confirmed', 'pending_payment')
    THEN
        RAISE EXCEPTION 'Only active bookings can be transferred';
    END IF;

    -- Pending payment: match payment initialization and unpaid-hold expiry.
    IF v_initial_status = 'pending_payment'
       AND v_initial_payment_group_id IS NOT NULL
    THEN
        PERFORM 1
        FROM public.payment_groups pg
        WHERE pg.id = v_initial_payment_group_id
        FOR UPDATE;

        IF NOT FOUND THEN
            RAISE EXCEPTION 'Payment group was not found';
        END IF;
    END IF;

    SELECT *
    INTO v_booking
    FROM public.bookings b
    WHERE b.id = p_booking_id
    FOR UPDATE;

    IF NOT FOUND
       OR v_booking.table_id IS DISTINCT FROM v_source_table_id
       OR v_booking.status IS DISTINCT FROM v_initial_status
       OR v_booking.payment_group_id
            IS DISTINCT FROM v_initial_payment_group_id
    THEN
        RAISE EXCEPTION 'Booking changed concurrently. Reload and retry';
    END IF;

    -- Confirmed booking: match refund preparation and finalization.
    IF v_initial_status = 'confirmed'
       AND v_initial_payment_group_id IS NOT NULL
    THEN
        PERFORM 1
        FROM public.payment_groups pg
        WHERE pg.id = v_initial_payment_group_id
        FOR UPDATE;

        IF NOT FOUND THEN
            RAISE EXCEPTION 'Payment group was not found';
        END IF;
    END IF;

    -- The studio is locked only after the booking and relevant payment group.
    PERFORM public.lock_ponglab_studio(v_source_studio_id);
$new$
    );

    IF v_new = v_def THEN
        RAISE EXCEPTION 'Cannot patch owner transfer lock order';
    END IF;
    v_def := v_new;

    ------------------------------------------------------------------
    -- 2. Tariff is informational only.
    -- The owner transfer does not change the original booking price.
    ------------------------------------------------------------------

    v_new := replace(
        v_def,
        $old$
    IF v_matching_rule_count <> 1
       OR v_target_price IS NULL
       OR v_target_price <= 0
    THEN
        RAISE EXCEPTION 'Target slot has no unique active 60-minute tariff';
    END IF;
$old$,
        $new$
    -- The target tariff is recorded for audit when it is unambiguous.
    -- Missing or overlapping tariff rules do not block a transfer because
    -- the original booking price and payment data remain unchanged.
$new$
    );

    IF v_new = v_def THEN
        RAISE EXCEPTION 'Cannot remove mandatory tariff validation';
    END IF;
    v_def := v_new;

    v_new := replace(
        v_def,
        $old$
            'target_tariff_rub', v_target_price,
            'price_preserved', true,
$old$,
        $new$
            'target_tariff_rub',
                CASE
                    WHEN v_matching_rule_count = 1
                     AND v_target_price IS NOT NULL
                     AND v_target_price > 0
                    THEN v_target_price
                    ELSE NULL
                END,
            'target_tariff_match_count', v_matching_rule_count,
            'price_preserved', true,
$new$
    );

    IF v_new = v_def THEN
        RAISE EXCEPTION 'Cannot patch tariff audit metadata';
    END IF;
    v_def := v_new;

    v_new := replace(
        v_def,
        $old$
        'target_tariff_rub', v_target_price,
        'price_preserved', true
$old$,
        $new$
        'target_tariff_rub',
            CASE
                WHEN v_matching_rule_count = 1
                 AND v_target_price IS NOT NULL
                 AND v_target_price > 0
                THEN v_target_price
                ELSE NULL
            END,
        'price_preserved', true
$new$
    );

    IF v_new = v_def THEN
        RAISE EXCEPTION 'Cannot patch owner transfer response tariff';
    END IF;
    v_def := v_new;

    EXECUTE v_def;

    ------------------------------------------------------------------
    -- 3. owner_change_booking_table:
    --    booking -> studio instead of studio -> booking.
    ------------------------------------------------------------------

    SELECT pg_get_functiondef(
        to_regprocedure(
            'public.owner_change_booking_table(uuid,uuid,uuid,text)'
        )
    )
    INTO v_def;

    IF v_def IS NULL THEN
        RAISE EXCEPTION 'owner_change_booking_table is missing';
    END IF;

    v_new := replace(
        v_def,
        $old$
    -- Same studio-row lock used by existing booking workflows.
    PERFORM 1
    FROM public.studios s
    WHERE s.id = v_studio_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Source studio was not found';
    END IF;

    SELECT *
    INTO v_booking
    FROM public.bookings b
    WHERE b.id = p_booking_id
    FOR UPDATE;

    IF NOT FOUND
       OR v_booking.table_id IS DISTINCT FROM v_initial_table_id
    THEN
        RAISE EXCEPTION 'Booking changed concurrently. Reload and retry';
    END IF;
$old$,
        $new$
    SELECT *
    INTO v_booking
    FROM public.bookings b
    WHERE b.id = p_booking_id
    FOR UPDATE;

    IF NOT FOUND
       OR v_booking.table_id IS DISTINCT FROM v_initial_table_id
    THEN
        RAISE EXCEPTION 'Booking changed concurrently. Reload and retry';
    END IF;

    -- Keep the common booking -> studio lock order.
    PERFORM 1
    FROM public.studios s
    WHERE s.id = v_studio_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Source studio was not found';
    END IF;
$new$
    );

    IF v_new = v_def THEN
        RAISE EXCEPTION 'Cannot patch owner table-change lock order';
    END IF;

    EXECUTE v_new;

    ------------------------------------------------------------------
    -- 4. accept_booking_extension_offer:
    --    lock source booking before locking its studio.
    ------------------------------------------------------------------

    SELECT pg_get_functiondef(
        to_regprocedure(
            'public.accept_booking_extension_offer(uuid,uuid)'
        )
    )
    INTO v_def;

    IF v_def IS NULL THEN
        RAISE EXCEPTION 'accept_booking_extension_offer is missing';
    END IF;

    v_new := replace(
        v_def,
        $old$
  PERFORM public.lock_ponglab_studio(v_studio_id);

  SELECT b.*
  INTO v_booking
  FROM public.bookings b
  JOIN public.booking_operations bo ON bo.booking_id = b.id
  WHERE bo.id = p_operation_id
    AND bo.user_id = p_user_id
    AND b.user_id = p_user_id
  FOR UPDATE OF b;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Source booking not found';
  END IF;
$old$,
        $new$
  SELECT b.*
  INTO v_booking
  FROM public.bookings b
  JOIN public.booking_operations bo ON bo.booking_id = b.id
  WHERE bo.id = p_operation_id
    AND bo.user_id = p_user_id
    AND b.user_id = p_user_id
  FOR UPDATE OF b;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Source booking not found';
  END IF;

  PERFORM public.lock_ponglab_studio(v_studio_id);
$new$
    );

    IF v_new = v_def THEN
        RAISE EXCEPTION 'Cannot patch extension acceptance lock order';
    END IF;

    EXECUTE v_new;

    ------------------------------------------------------------------
    -- 5. create_due_booking_extension_offers:
    --    lock the source booking before locking its studio.
    ------------------------------------------------------------------

    SELECT pg_get_functiondef(
        to_regprocedure(
            'public.create_due_booking_extension_offers()'
        )
    )
    INTO v_def;

    IF v_def IS NULL THEN
        RAISE EXCEPTION 'create_due_booking_extension_offers is missing';
    END IF;

    v_new := replace(
        v_def,
        $old$
    v_studio_id := v_candidate.studio_id;

    BEGIN
      PERFORM public.lock_ponglab_studio(v_studio_id);
    EXCEPTION WHEN OTHERS THEN
      CONTINUE;
    END;

    SELECT b.*
    INTO v_booking
    FROM public.bookings b
    JOIN public.studio_tables st ON st.id = b.table_id
    JOIN public.studios s ON s.id = st.studio_id
    JOIN public.studio_booking_settings sbs ON sbs.studio_id = s.id
    WHERE b.id = v_candidate.booking_id
      AND b.status = 'confirmed'
      AND b.payment_status = 'succeeded'
      AND b.end_at > v_now
      AND b.end_at <= v_now + interval '15 minutes'
      AND st.is_active IS TRUE
      AND s.is_active IS TRUE
      AND sbs.extension_offer_enabled IS TRUE
    FOR UPDATE OF b;

    IF NOT FOUND OR v_booking.payment_group_id IS NULL THEN
      CONTINUE;
    END IF;
$old$,
        $new$
    -- Lock the current booking first. Its table and studio are read again
    -- after the lock, so a concurrent table change cannot leave a stale ID.
    SELECT b.*
    INTO v_booking
    FROM public.bookings b
    WHERE b.id = v_candidate.booking_id
      AND b.status = 'confirmed'
      AND b.payment_status = 'succeeded'
      AND b.end_at > v_now
      AND b.end_at <= v_now + interval '15 minutes'
    FOR UPDATE OF b;

    IF NOT FOUND OR v_booking.payment_group_id IS NULL THEN
      CONTINUE;
    END IF;

    SELECT st.studio_id
    INTO v_studio_id
    FROM public.studio_tables st
    WHERE st.id = v_booking.table_id;

    IF NOT FOUND THEN
      CONTINUE;
    END IF;

    BEGIN
      PERFORM public.lock_ponglab_studio(v_studio_id);
    EXCEPTION WHEN OTHERS THEN
      CONTINUE;
    END;
$new$
    );

    IF v_new = v_def THEN
        RAISE EXCEPTION 'Cannot patch automatic extension-offer lock order';
    END IF;

    EXECUTE v_new;

    ------------------------------------------------------------------
    -- 6. Suppress the generic booking notification for owner transfers.
    --    The owner_transfer_booking function inserts the single detailed
    --    notification after updating the booking.
    ------------------------------------------------------------------

    SELECT pg_get_functiondef(
        to_regprocedure(
            'public.create_account_booking_notification()'
        )
    )
    INTO v_def;

    IF v_def IS NULL THEN
        RAISE EXCEPTION 'create_account_booking_notification is missing';
    END IF;

    v_new := replace(
        v_def,
        $old$
  IF NEW.booking_operation_id IS NOT NULL THEN
    RETURN NEW;
  END IF;
$old$,
        $new$
  IF NEW.booking_operation_id IS NOT NULL THEN
    RETURN NEW;
  END IF;

  -- Owner transfers create their own detailed notification.
  -- Suppress this trigger's generic schedule notification for that update.
  IF TG_OP = 'UPDATE' THEN
    IF (
        OLD.start_at IS DISTINCT FROM NEW.start_at
        OR OLD.end_at IS DISTINCT FROM NEW.end_at
        OR OLD.table_id IS DISTINCT FROM NEW.table_id
    )
    AND EXISTS (
        SELECT 1
        FROM public.booking_operations bo
        WHERE bo.booking_id = NEW.id
          AND bo.operation_type = 'owner_transfer'
          AND bo.status = 'completed'
          AND bo.actor_type = 'admin'
          AND bo.completed_at = NEW.updated_at
          AND bo.source_start_at = OLD.start_at
          AND bo.source_end_at = OLD.end_at
          AND bo.target_start_at = NEW.start_at
          AND bo.target_end_at = NEW.end_at
          AND bo.target_table_id = NEW.table_id
          AND bo.metadata ->> 'source_table_id' = OLD.table_id::text
    ) THEN
      RETURN NEW;
    END IF;
  END IF;
$new$
    );

    IF v_new = v_def THEN
        RAISE EXCEPTION 'Cannot patch booking notification trigger';
    END IF;

    EXECUTE v_new;
END;
$patch$;

COMMIT;
