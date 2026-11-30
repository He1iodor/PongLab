
-- Owner-only manual table change.
-- Preserves booking time and price. Uses existing booking operation audit.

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
                'owner_table_change'
            ]::text[]
        )
    );

CREATE OR REPLACE FUNCTION public.owner_change_booking_table(
    p_booking_id uuid,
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

    v_initial_table_id uuid;
    v_studio_id uuid;
    v_target_studio_id uuid;

    v_source_table_name text;
    v_target_table_name text;
    v_studio_name text;

    v_target_table_active boolean;
    v_now timestamptz := pg_catalog.clock_timestamp();
BEGIN
    IF p_booking_id IS NULL
       OR p_target_table_id IS NULL
       OR p_owner_user_id IS NULL
       OR p_idempotency_key IS NULL
       OR pg_catalog.length(pg_catalog.btrim(p_idempotency_key)) < 1
       OR pg_catalog.length(p_idempotency_key) > 200
    THEN
        RAISE EXCEPTION 'Invalid owner table change parameters';
    END IF;

    -- Defense in depth: the caller must be an actual owner.
    IF NOT EXISTS (
        SELECT 1
        FROM public.users u
        WHERE u.id = p_owner_user_id
          AND u.role = 'owner'
    ) THEN
        RAISE EXCEPTION 'Owner access required';
    END IF;

    -- Idempotent retry.
    SELECT *
    INTO v_existing_operation
    FROM public.booking_operations
    WHERE idempotency_key = p_idempotency_key
    FOR UPDATE;

    IF FOUND THEN
        IF v_existing_operation.operation_type
               IS DISTINCT FROM 'owner_table_change'
           OR v_existing_operation.booking_id
               IS DISTINCT FROM p_booking_id
           OR v_existing_operation.actor_user_id
               IS DISTINCT FROM p_owner_user_id
           OR v_existing_operation.target_table_id
               IS DISTINCT FROM p_target_table_id
        THEN
            RAISE EXCEPTION 'Idempotency key was used for another operation';
        END IF;

        RETURN pg_catalog.jsonb_build_object(
            'state', v_existing_operation.status,
            'operation_id', v_existing_operation.id,
            'booking_id', v_existing_operation.booking_id,
            'target_table_id', v_existing_operation.target_table_id
        );
    END IF;

    -- Read the source studio before locking, then recheck the booking
    -- after acquiring the shared studio lock.
    SELECT b.table_id, st.studio_id, st.name, s.name
    INTO v_initial_table_id, v_studio_id,
         v_source_table_name, v_studio_name
    FROM public.bookings b
    JOIN public.studio_tables st ON st.id = b.table_id
    JOIN public.studios s ON s.id = st.studio_id
    WHERE b.id = p_booking_id;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Booking or source studio was not found';
    END IF;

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

    IF v_booking.status NOT IN ('pending_payment', 'confirmed') THEN
        RAISE EXCEPTION 'Only active bookings can change tables';
    END IF;

    IF v_booking.status = 'pending_payment'
       AND v_booking.payment_status <> 'pending'
    THEN
        RAISE EXCEPTION 'Unpaid booking has an inconsistent payment status';
    END IF;

    IF v_booking.status = 'pending_payment'
       AND v_booking.hold_expires_at IS NOT NULL
       AND v_booking.hold_expires_at <= v_now
       AND v_booking.payment_id IS NULL
       AND v_booking.payment_init_started_at IS NULL
    THEN
        RAISE EXCEPTION 'Unpaid booking hold has expired';
    END IF;

    IF v_booking.table_id = p_target_table_id THEN
        RAISE EXCEPTION 'The selected table is already assigned to this booking';
    END IF;

    -- Do not interfere with another active or unresolved financial operation.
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

    -- Target table must belong to the same studio and be active.
    SELECT
        st.studio_id,
        st.name,
        st.is_active,
        s.name
    INTO
        v_target_studio_id,
        v_target_table_name,
        v_target_table_active,
        v_studio_name
    FROM public.studio_tables st
    JOIN public.studios s ON s.id = st.studio_id
    WHERE st.id = p_target_table_id
    FOR UPDATE OF st;

    IF NOT FOUND
       OR v_target_studio_id IS DISTINCT FROM v_studio_id
       OR v_target_table_active IS NOT TRUE
    THEN
        RAISE EXCEPTION 'Target table must be active and belong to the same studio';
    END IF;

    -- Check availability. The bookings_no_overlap exclusion constraint
    -- remains the final protection against concurrent overlapping bookings.
    IF EXISTS (
        SELECT 1
        FROM public.bookings b
        WHERE b.table_id = p_target_table_id
          AND b.id <> p_booking_id
          AND b.status IN ('pending_payment', 'confirmed')
          AND tstzrange(b.start_at, b.end_at, '[)')
              && tstzrange(v_booking.start_at, v_booking.end_at, '[)')
    ) THEN
        RAISE EXCEPTION 'Target table is occupied for this time';
    END IF;

    -- Record the operation. Existing audit trigger creates an event.
    INSERT INTO public.booking_operations (
        idempotency_key,
        booking_id,
        user_id,
        operation_type,
        status,
        actor_type,
        actor_user_id,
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
        'owner_table_change',
        'completed',
        'admin',
        p_owner_user_id,
        v_booking.start_at,
        v_booking.end_at,
        p_target_table_id,
        v_booking.start_at,
        v_booking.end_at,
        v_booking.price_rub,
        v_booking.price_rub,
        0,
        'Owner changed the assigned table without changing time or price',
        v_now,
        pg_catalog.jsonb_build_object(
            'source_table_id', v_booking.table_id,
            'target_table_id', p_target_table_id,
            'studio_id', v_studio_id,
            'start_at', v_booking.start_at,
            'end_at', v_booking.end_at,
            'price_rub', v_booking.price_rub
        )
    )
    RETURNING * INTO v_operation;

    -- Only the table changes. Time, duration, price, payment data,
    -- funding method and booking status remain untouched.
    UPDATE public.bookings
    SET table_id = p_target_table_id,
        updated_at = v_now
    WHERE id = p_booking_id;

    -- Always create an in-app notification.
    -- Existing delivery triggers apply the customer's Telegram/MAX settings.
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
        'owner-table-change:' || v_operation.id::text,
        'schedule',
        'Изменился стол бронирования',
        pg_catalog.left(
            pg_catalog.concat(
                'Для вашего бронирования назначен другой стол: ',
                v_target_table_name,
                '. Дата, время и стоимость не изменились.'
            ),
            500
        ),
        p_booking_id,
        v_booking.payment_group_id
    )
    ON CONFLICT (user_id, event_key) DO NOTHING;

    RETURN pg_catalog.jsonb_build_object(
        'state', 'completed',
        'operation_id', v_operation.id,
        'booking_id', p_booking_id,
        'source_table_id', v_booking.table_id,
        'target_table_id', p_target_table_id,
        'start_at', v_booking.start_at,
        'end_at', v_booking.end_at,
        'price_rub', v_booking.price_rub
    );
END;
$function$;

REVOKE ALL ON FUNCTION public.owner_change_booking_table(uuid, uuid, uuid, text)
    FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.owner_change_booking_table(uuid, uuid, uuid, text)
    TO service_role;
