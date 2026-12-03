
-- PongLab: owner-forced booking transfer.
-- Keeps original booking price, payment data and pass allocation unchanged.
-- Uses existing booking_operations and account_notifications tables.

BEGIN;

ALTER TABLE public.booking_operations
    DROP CONSTRAINT IF EXISTS booking_operations_operation_type_check;

ALTER TABLE public.booking_operations
    ADD CONSTRAINT booking_operations_operation_type_check
    CHECK (
        operation_type = ANY (
            ARRAY[
                'cancellation',
                'transfer',
                'transfer_request',
                'extension',
                'extension_offer',
                'force_majeure',
                'late_payment_refund',
                'service_refund',
                'owner_table_change',
                'owner_transfer'
            ]::text[]
        )
    );

CREATE OR REPLACE FUNCTION public.owner_transfer_booking(
    p_booking_id uuid,
    p_target_start_local timestamp without time zone,
    p_target_table_id uuid,
    p_owner_user_id uuid,
    p_idempotency_key text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
    v_booking public.bookings%ROWTYPE;
    v_existing_operation public.booking_operations%ROWTYPE;
    v_operation public.booking_operations%ROWTYPE;
    v_existing_target_table_name text;

    v_source_studio_id uuid;
    v_source_table_id uuid;
    v_studio_name text;
    v_timezone text;

    v_target_start_at timestamptz;
    v_target_end_at timestamptz;
    v_local_end timestamp without time zone;
    v_local_date date;
    v_weekday integer;
    v_ambiguous_count integer := 0;

    v_target_table_id uuid;
    v_target_table_name text;
    v_target_table_studio_id uuid;

    v_working_interval_count integer := 0;
    v_matching_rule_count integer := 0;
    v_target_price integer;

    v_now timestamptz := pg_catalog.clock_timestamp();
    v_payment_group_started_at timestamptz;
    v_payment_group_provider_id text;
    v_payment_group_status text;

    v_notification_message text;
BEGIN
    --------------------------------------------------------------------
    -- 1. Validate request and owner privileges.
    --------------------------------------------------------------------

    IF p_booking_id IS NULL
       OR p_target_start_local IS NULL
       OR p_owner_user_id IS NULL
       OR p_idempotency_key IS NULL
       OR pg_catalog.length(pg_catalog.btrim(p_idempotency_key)) < 1
       OR pg_catalog.length(p_idempotency_key) > 200
    THEN
        RAISE EXCEPTION 'Invalid owner transfer parameters';
    END IF;

    IF pg_catalog.date_trunc('minute', p_target_start_local)
       <> p_target_start_local
    THEN
        RAISE EXCEPTION 'Target start must be aligned to a whole minute';
    END IF;

    IF NOT EXISTS (
        SELECT 1
        FROM public.users u
        WHERE u.id = p_owner_user_id
          AND u.role = 'owner'
    ) THEN
        RAISE EXCEPTION 'Owner access required';
    END IF;

    --------------------------------------------------------------------
    -- 2. Serialize requests using the same idempotency key.
    --------------------------------------------------------------------

    PERFORM pg_catalog.pg_advisory_xact_lock(
        pg_catalog.hashtextextended('owner-transfer:' || p_idempotency_key, 0)
    );

    --------------------------------------------------------------------
    -- 3. Idempotent retry.
    --------------------------------------------------------------------

    SELECT *
    INTO v_existing_operation
    FROM public.booking_operations bo
    WHERE bo.idempotency_key = p_idempotency_key
    FOR UPDATE;

    IF FOUND THEN
        IF v_existing_operation.operation_type
               IS DISTINCT FROM 'owner_transfer'
           OR v_existing_operation.booking_id
               IS DISTINCT FROM p_booking_id
           OR v_existing_operation.actor_user_id
               IS DISTINCT FROM p_owner_user_id
           OR v_existing_operation.target_start_at
               IS DISTINCT FROM (
                   p_target_start_local AT TIME ZONE (
                       SELECT s.timezone
                       FROM public.bookings b
                       JOIN public.studio_tables st ON st.id = b.table_id
                       JOIN public.studios s ON s.id = st.studio_id
                       WHERE b.id = p_booking_id
                   )
               )
           OR v_existing_operation.metadata -> 'requested_target_table_id'
               IS DISTINCT FROM pg_catalog.to_jsonb(p_target_table_id)
        THEN
            RAISE EXCEPTION 'Idempotency key was used for another operation';
        END IF;

        SELECT st.name
        INTO v_existing_target_table_name
        FROM public.studio_tables st
        WHERE st.id = v_existing_operation.target_table_id;

        RETURN pg_catalog.jsonb_build_object(
            'state', v_existing_operation.status,
            'operation_id', v_existing_operation.id,
            'booking_id', v_existing_operation.booking_id,
            'source_table_id', v_existing_operation.metadata ->> 'source_table_id',
            'target_table_id', v_existing_operation.target_table_id,
            'target_table_name', v_existing_target_table_name,
            'source_start_at', v_existing_operation.source_start_at,
            'source_end_at', v_existing_operation.source_end_at,
            'target_start_at', v_existing_operation.target_start_at,
            'target_end_at', v_existing_operation.target_end_at,
            'price_rub', v_existing_operation.source_price_rub,
            'target_tariff_rub', (v_existing_operation.metadata ->> 'target_tariff_rub')::integer,
            'price_preserved', true
        );
    END IF;

    --------------------------------------------------------------------
    -- 4. Read source booking and studio.
    --------------------------------------------------------------------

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
    FROM public.bookings b
    JOIN public.studio_tables st ON st.id = b.table_id
    JOIN public.studios s ON s.id = st.studio_id
    WHERE b.id = p_booking_id;

    IF NOT FOUND OR v_timezone IS NULL THEN
        RAISE EXCEPTION 'Source booking, studio or timezone was not found';
    END IF;

    IF NOT EXISTS (
        SELECT 1
        FROM pg_catalog.pg_timezone_names tz
        WHERE tz.name = v_timezone
    ) THEN
        RAISE EXCEPTION 'Source studio timezone is invalid';
    END IF;

    --------------------------------------------------------------------
    -- 5. Serialize booking operations in this studio.
    --------------------------------------------------------------------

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

    IF v_booking.status NOT IN ('confirmed', 'pending_payment') THEN
        RAISE EXCEPTION 'Only active bookings can be transferred';
    END IF;

    --------------------------------------------------------------------
    -- 6. Validate booking payment state.
    --------------------------------------------------------------------

    IF v_booking.status = 'confirmed'
       AND v_booking.payment_status <> 'succeeded'
    THEN
        RAISE EXCEPTION 'Confirmed booking has an inconsistent payment status';
    END IF;

    IF v_booking.status = 'pending_payment' THEN
        IF v_booking.payment_status <> 'pending' THEN
            RAISE EXCEPTION 'Unpaid booking has an inconsistent payment status';
        END IF;

        IF v_booking.hold_expires_at IS NULL
           OR v_booking.hold_expires_at <= v_now
        THEN
            RAISE EXCEPTION 'Unpaid booking hold has expired';
        END IF;

        IF v_booking.payment_id IS NOT NULL
           OR v_booking.payment_init_started_at IS NOT NULL
        THEN
            RAISE EXCEPTION 'Payment has already been started for this booking';
        END IF;

        IF v_booking.payment_group_id IS NOT NULL THEN
            SELECT
                pg.payment_init_started_at,
                pg.provider_payment_id,
                pg.status
            INTO
                v_payment_group_started_at,
                v_payment_group_provider_id,
                v_payment_group_status
            FROM public.payment_groups pg
            WHERE pg.id = v_booking.payment_group_id
            FOR UPDATE;

            IF NOT FOUND
               OR v_payment_group_started_at IS NOT NULL
               OR v_payment_group_provider_id IS NOT NULL
               OR v_payment_group_status IS DISTINCT FROM 'pending'
            THEN
                RAISE EXCEPTION 'Payment has already been started or is no longer pending';
            END IF;
        END IF;
    END IF;

    --------------------------------------------------------------------
    -- 7. Prevent conflicts with unresolved operations.
    --------------------------------------------------------------------

    IF EXISTS (
        SELECT 1
        FROM public.booking_operations bo
        WHERE bo.booking_id = p_booking_id
          AND (
              bo.status IN (
                  'requested',
                  'offered',
                  'awaiting_payment',
                  'processing'
              )
              OR (
                  bo.status = 'failed'
                  AND (
                      bo.metadata ->> 'manual_resolution_required' = 'true'
                      OR EXISTS (
                          SELECT 1
                          FROM public.payment_refunds pr
                          WHERE pr.booking_operation_id = bo.id
                            AND pr.status IN ('pending', 'succeeded')
                      )
                  )
              )
          )
    ) THEN
        RAISE EXCEPTION 'Another booking operation is active or unresolved';
    END IF;

    --------------------------------------------------------------------
    -- 8. Convert club-local time to an absolute timestamp.
    --------------------------------------------------------------------

    v_target_start_at := p_target_start_local AT TIME ZONE v_timezone;
    v_target_end_at := v_target_start_at + interval '60 minutes';

    v_local_end := p_target_start_local + interval '60 minutes';
    v_local_date := p_target_start_local::date;
    v_weekday := extract(isodow FROM p_target_start_local)::integer;

    IF (v_target_start_at AT TIME ZONE v_timezone)
       IS DISTINCT FROM p_target_start_local
    THEN
        RAISE EXCEPTION 'Target local time does not exist in the studio timezone';
    END IF;

    -- Reject ambiguous local start times during a backward timezone transition.
    SELECT count(*)::integer
    INTO v_ambiguous_count
    FROM generate_series(
        v_target_start_at - interval '26 hours',
        v_target_start_at + interval '26 hours',
        interval '1 minute'
    ) AS candidates(candidate_at)
    WHERE candidates.candidate_at AT TIME ZONE v_timezone
          = p_target_start_local;

    IF v_ambiguous_count > 1 THEN
        RAISE EXCEPTION 'Target local start time is ambiguous in the studio timezone';
    END IF;

    -- Reject ambiguous local end times as well.
    SELECT count(*)::integer
    INTO v_ambiguous_count
    FROM generate_series(
        v_target_end_at - interval '26 hours',
        v_target_end_at + interval '26 hours',
        interval '1 minute'
    ) AS candidates(candidate_at)
    WHERE candidates.candidate_at AT TIME ZONE v_timezone
          = v_local_end;

    IF v_ambiguous_count > 1 THEN
        RAISE EXCEPTION 'Target local end time is ambiguous in the studio timezone';
    END IF;

    IF v_local_end::date <> v_local_date
       OR (v_target_end_at AT TIME ZONE v_timezone)
          IS DISTINCT FROM v_local_end
    THEN
        RAISE EXCEPTION 'The one-hour slot crosses a local date or daylight-saving boundary';
    END IF;

    IF v_target_start_at <= v_now THEN
        RAISE EXCEPTION 'Target slot must be in the future';
    END IF;

    IF v_booking.table_id = p_target_table_id
       AND v_booking.start_at = v_target_start_at
    THEN
        RAISE EXCEPTION 'Source and target booking are identical';
    END IF;

    --------------------------------------------------------------------
    -- 9. Check the studio opening schedule.
    --------------------------------------------------------------------

    IF EXISTS (
        SELECT 1
        FROM public.studio_date_exceptions de
        WHERE de.studio_id = v_source_studio_id
          AND de.exception_date = v_local_date
    ) THEN
        IF EXISTS (
            SELECT 1
            FROM public.studio_date_exceptions de
            WHERE de.studio_id = v_source_studio_id
              AND de.exception_date = v_local_date
              AND de.is_closed
        ) THEN
            RAISE EXCEPTION 'Target studio is closed on the selected date';
        END IF;

        SELECT count(*)::integer
        INTO v_working_interval_count
        FROM public.studio_date_exceptions de
        JOIN public.studio_date_exception_intervals dei
          ON dei.exception_id = de.id
        WHERE de.studio_id = v_source_studio_id
          AND de.exception_date = v_local_date
          AND NOT de.is_closed
          AND dei.opens_at <= p_target_start_local::time
          AND dei.closes_at >= v_local_end::time;
    ELSE
        SELECT count(*)::integer
        INTO v_working_interval_count
        FROM public.studio_weekly_schedule ws
        JOIN public.studio_weekly_schedule_intervals wsi
          ON wsi.schedule_id = ws.id
        WHERE ws.studio_id = v_source_studio_id
          AND ws.weekday = v_weekday
          AND ws.is_open
          AND wsi.opens_at <= p_target_start_local::time
          AND wsi.closes_at >= v_local_end::time;
    END IF;

    IF v_working_interval_count <> 1 THEN
        RAISE EXCEPTION 'Target slot is outside studio opening hours or schedule is ambiguous';
    END IF;

    -- Slot starts must follow the existing 60-minute grid.
    IF NOT EXISTS (
        SELECT 1
        FROM (
            SELECT wsi.opens_at
            FROM public.studio_weekly_schedule ws
            JOIN public.studio_weekly_schedule_intervals wsi
              ON wsi.schedule_id = ws.id
            WHERE ws.studio_id = v_source_studio_id
              AND ws.weekday = v_weekday
              AND ws.is_open
              AND NOT EXISTS (
                  SELECT 1
                  FROM public.studio_date_exceptions de
                  WHERE de.studio_id = v_source_studio_id
                    AND de.exception_date = v_local_date
              )

            UNION ALL

            SELECT dei.opens_at
            FROM public.studio_date_exceptions de
            JOIN public.studio_date_exception_intervals dei
              ON dei.exception_id = de.id
            WHERE de.studio_id = v_source_studio_id
              AND de.exception_date = v_local_date
              AND NOT de.is_closed
        ) opening
        WHERE p_target_start_local::time >= opening.opens_at
          AND mod(
              extract(
                  epoch FROM (
                      p_target_start_local::time - opening.opens_at
                  )
              )::integer / 60,
              60
          ) = 0
    ) THEN
        RAISE EXCEPTION 'Target start does not match the studio 60-minute slot grid';
    END IF;

    --------------------------------------------------------------------
    -- 10. Require every previously selected service to remain available.
    --------------------------------------------------------------------

    IF EXISTS (
        SELECT 1
        FROM public.booking_services bs
        JOIN public.booking_service_groups bsg
          ON bsg.id = bs.service_group_id
        LEFT JOIN public.studio_services ss
          ON ss.studio_id = v_source_studio_id
         AND ss.service_key = bsg.service_key
         AND ss.is_enabled
        WHERE bs.booking_id = p_booking_id
          AND bs.status <> 'cancelled'
          AND (
              ss.id IS NULL
              OR NOT public.is_service_available_for_slot(
                  ss.availability_rules,
                  v_timezone,
                  v_target_start_at
              )
          )
    ) THEN
        RAISE EXCEPTION 'One or more selected services are unavailable for the target slot';
    END IF;

    --------------------------------------------------------------------
    -- 11. Verify the target slot has exactly one active hourly tariff.
    -- This tariff is for audit only; the original price is preserved.
    --------------------------------------------------------------------

    SELECT
        count(*)::integer,
        min(r.price_rub)::integer
    INTO
        v_matching_rule_count,
        v_target_price
    FROM public.studio_slot_price_rules r
    WHERE r.studio_id = v_source_studio_id
      AND r.weekday = v_weekday
      AND r.duration_minutes = 60
      AND r.is_active
      AND (r.effective_from IS NULL OR r.effective_from <= v_local_date)
      AND (r.effective_to IS NULL OR r.effective_to >= v_local_date)
      AND r.starts_at <= p_target_start_local::time
      AND r.ends_at >= v_local_end::time;

    IF v_matching_rule_count <> 1
       OR v_target_price IS NULL
       OR v_target_price <= 0
    THEN
        RAISE EXCEPTION 'Target slot has no unique active 60-minute tariff';
    END IF;

    --------------------------------------------------------------------
    -- 12. Lock the customer booking stream and prevent user overlap.
    --------------------------------------------------------------------

    PERFORM pg_catalog.pg_advisory_xact_lock(
        pg_catalog.hashtextextended(v_booking.user_id::text, 0)
    );

    IF EXISTS (
        SELECT 1
        FROM public.bookings b
        WHERE b.user_id = v_booking.user_id
          AND b.id <> p_booking_id
          AND b.status IN ('pending_payment', 'confirmed')
          AND tstzrange(b.start_at, b.end_at, '[)')
              && tstzrange(v_target_start_at, v_target_end_at, '[)')
    ) THEN
        RAISE EXCEPTION 'Target slot overlaps another active booking of this customer';
    END IF;

    --------------------------------------------------------------------
    -- 13. Select a table.
    --------------------------------------------------------------------

    IF p_target_table_id IS NOT NULL THEN
        SELECT
            st.id,
            st.name,
            st.studio_id
        INTO
            v_target_table_id,
            v_target_table_name,
            v_target_table_studio_id
        FROM public.studio_tables st
        WHERE st.id = p_target_table_id
          AND st.studio_id = v_source_studio_id
          AND st.is_active
        FOR UPDATE;

        IF NOT FOUND THEN
            RAISE EXCEPTION 'Target table must be active and belong to the same studio';
        END IF;

        IF EXISTS (
            SELECT 1
            FROM public.bookings b
            WHERE b.table_id = v_target_table_id
              AND b.id <> p_booking_id
              AND b.status IN ('pending_payment', 'confirmed')
              AND tstzrange(b.start_at, b.end_at, '[)')
                  && tstzrange(v_target_start_at, v_target_end_at, '[)')
        ) THEN
            RAISE EXCEPTION 'Target table is occupied for this time';
        END IF;
    ELSE
        SELECT
            st.id,
            st.name,
            st.studio_id
        INTO
            v_target_table_id,
            v_target_table_name,
            v_target_table_studio_id
        FROM public.studio_tables st
        WHERE st.studio_id = v_source_studio_id
          AND st.is_active
          AND NOT EXISTS (
              SELECT 1
              FROM public.bookings b
              WHERE b.table_id = st.id
                AND b.id <> p_booking_id
                AND b.status IN ('pending_payment', 'confirmed')
                AND tstzrange(b.start_at, b.end_at, '[)')
                    && tstzrange(v_target_start_at, v_target_end_at, '[)')
          )
        ORDER BY st.name, st.id
        LIMIT 1
        FOR UPDATE OF st;

        IF NOT FOUND THEN
            RAISE EXCEPTION 'No available table in the studio for this slot';
        END IF;
    END IF;

    --------------------------------------------------------------------
    -- 14. Record owner operation in the existing audit system.
    --------------------------------------------------------------------

    INSERT INTO public.booking_operations (
        idempotency_key,
        booking_id,
        user_id,
        operation_type,
        status,
        actor_type,
        actor_user_id,
        source_payment_group_id,
        source_start_at,
        source_end_at,
        target_table_id,
        target_start_at,
        target_end_at,
        source_price_rub,
        target_price_rub,
        price_difference_rub,
        request_message,
        completed_at,
        metadata
    )
    VALUES (
        p_idempotency_key,
        p_booking_id,
        v_booking.user_id,
        'owner_transfer',
        'completed',
        'admin',
        p_owner_user_id,
        v_booking.payment_group_id,
        v_booking.start_at,
        v_booking.end_at,
        v_target_table_id,
        v_target_start_at,
        v_target_end_at,
        v_booking.price_rub,
        v_booking.price_rub,
        0,
        'Owner transferred booking. Original price and payment data preserved.',
        v_now,
        pg_catalog.jsonb_build_object(
            'source_table_id', v_booking.table_id,
            'target_table_id', v_target_table_id,
            'requested_target_table_id', p_target_table_id,
            'studio_id', v_source_studio_id,
            'timezone', v_timezone,
            'target_tariff_rub', v_target_price,
            'price_preserved', true,
            'funding_method', v_booking.funding_method,
            'payment_group_id', v_booking.payment_group_id,
            'booking_operation_id_preserved', v_booking.booking_operation_id
        )
    )
    RETURNING * INTO v_operation;

    --------------------------------------------------------------------
    -- 15. Update only the booking table and time.
    --------------------------------------------------------------------

    UPDATE public.bookings
    SET table_id = v_target_table_id,
        start_at = v_target_start_at,
        end_at = v_target_end_at,
        updated_at = v_now
    WHERE id = p_booking_id;

    --------------------------------------------------------------------
    -- 16. Always create an in-app notification.
    --------------------------------------------------------------------

    v_notification_message := pg_catalog.left(
        pg_catalog.concat(
            'Ваше бронирование в клубе «',
            v_studio_name,
            '» перенесено владельцем. Новые дата и время: ',
            pg_catalog.to_char(
                p_target_start_local,
                'DD.MM.YYYY HH24:MI'
            ),
            '. Стол: ',
            v_target_table_name,
            '. Стоимость и условия оплаты не изменились.'
        ),
        500
    );

    INSERT INTO public.account_notifications (
        user_id,
        event_key,
        type,
        title,
        message,
        booking_id,
        payment_group_id
    )
    VALUES (
        v_booking.user_id,
        'owner-transfer:' || v_operation.id::text,
        'schedule',
        'Изменилось время бронирования',
        v_notification_message,
        p_booking_id,
        v_booking.payment_group_id
    )
    ON CONFLICT (user_id, event_key) DO NOTHING;

    --------------------------------------------------------------------
    -- 17. Return operation details.
    --------------------------------------------------------------------

    RETURN pg_catalog.jsonb_build_object(
        'state', 'completed',
        'operation_id', v_operation.id,
        'booking_id', p_booking_id,
        'source_table_id', v_booking.table_id,
        'target_table_id', v_target_table_id,
        'target_table_name', v_target_table_name,
        'source_start_at', v_booking.start_at,
        'source_end_at', v_booking.end_at,
        'target_start_at', v_target_start_at,
        'target_end_at', v_target_end_at,
        'price_rub', v_booking.price_rub,
        'target_tariff_rub', v_target_price,
        'price_preserved', true
    );
END;
$function$;

REVOKE ALL ON FUNCTION public.owner_transfer_booking(
    uuid,
    timestamp without time zone,
    uuid,
    uuid,
    text
) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.owner_transfer_booking(
    uuid,
    timestamp without time zone,
    uuid,
    uuid,
    text
) TO service_role;

COMMIT;
