BEGIN;

-- Group operations keep the existing row-level audit, permission gates,
-- availability checks, payment allocations, and notifications. The wrappers
-- make the full multi-hour action one database transaction.

CREATE OR REPLACE FUNCTION public.owner_transfer_booking_group(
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
    v_group_key text;
    v_user_id uuid;
    v_source_table_id uuid;
    v_source_studio_id uuid;
    v_source_timezone text;
    v_source_start timestamptz;
    v_source_start_local timestamp without time zone;
    v_group_start timestamptz;
    v_group_end timestamptz;
    v_group_size integer;
    v_target_table_id uuid;
    v_item record;
    v_result jsonb;
    v_primary_result jsonb;
    v_results jsonb := '[]'::jsonb;
BEGIN
    IF p_booking_id IS NULL
       OR p_target_start_local IS NULL
       OR p_owner_user_id IS NULL
       OR p_idempotency_key IS NULL
       OR pg_catalog.length(pg_catalog.btrim(p_idempotency_key)) < 1
       OR pg_catalog.length(p_idempotency_key) > 200
    THEN
        RAISE EXCEPTION 'Invalid owner group transfer parameters';
    END IF;

    SELECT b.booking_request_key, b.user_id, b.table_id, b.start_at,
           st.studio_id, s.timezone
    INTO v_group_key, v_user_id, v_source_table_id, v_source_start,
         v_source_studio_id, v_source_timezone
    FROM public.bookings b
    JOIN public.studio_tables st ON st.id = b.table_id
    JOIN public.studios s ON s.id = st.studio_id
    WHERE b.id = p_booking_id;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Booking group was not found';
    END IF;

    IF v_group_key IS NULL THEN
        RETURN public.owner_transfer_booking(
            p_booking_id,
            p_target_start_local,
            p_target_table_id,
            p_owner_user_id,
            p_idempotency_key
        );
    END IF;

    PERFORM public.lock_ponglab_studio(v_source_studio_id);

    PERFORM pg_catalog.pg_advisory_xact_lock(
        pg_catalog.hashtextextended('booking-group:' || v_group_key, 0)
    );

    PERFORM b.id
    FROM public.bookings b
    WHERE b.booking_request_key = v_group_key
      AND b.user_id = v_user_id
    ORDER BY b.id
    FOR UPDATE;

    SELECT count(*)::integer, min(b.start_at), max(b.end_at)
    INTO v_group_size, v_group_start, v_group_end
    FROM public.bookings b
    WHERE b.booking_request_key = v_group_key
      AND b.user_id = v_user_id
      AND b.status IN ('pending_payment', 'confirmed');

    IF v_group_size = 1 THEN
        RETURN public.owner_transfer_booking(
            p_booking_id,
            p_target_start_local,
            p_target_table_id,
            p_owner_user_id,
            p_idempotency_key
        );
    END IF;

    IF v_group_size < 2 OR v_group_size > 8
       OR v_group_end - v_group_start <> v_group_size * interval '60 minutes'
       OR EXISTS (
           SELECT 1
           FROM (
               SELECT b.start_at,
                      pg_catalog.row_number() OVER (ORDER BY b.start_at, b.id) AS slot_no
               FROM public.bookings b
               WHERE b.booking_request_key = v_group_key
                 AND b.user_id = v_user_id
                 AND b.status IN ('pending_payment', 'confirmed')
           ) ordered
           WHERE ordered.start_at IS DISTINCT FROM
               v_group_start + (ordered.slot_no - 1) * interval '60 minutes'
       )
       OR EXISTS (
           SELECT 1
           FROM public.bookings b
           JOIN public.studio_tables st ON st.id = b.table_id
           WHERE b.booking_request_key = v_group_key
             AND b.user_id = v_user_id
             AND b.status IN ('pending_payment', 'confirmed')
             AND (b.status <> 'confirmed'
               OR b.payment_status <> 'succeeded'
               OR b.end_at - b.start_at <> interval '60 minutes'
               OR b.table_id IS DISTINCT FROM v_source_table_id
               OR st.studio_id IS DISTINCT FROM v_source_studio_id)
       )
    THEN
        RAISE EXCEPTION 'Only a complete paid hourly booking group can be transferred';
    END IF;

    v_source_start_local := v_group_start AT TIME ZONE v_source_timezone;
    IF p_target_start_local <= pg_catalog.clock_timestamp() AT TIME ZONE v_source_timezone THEN
        RAISE EXCEPTION 'Target slot must be in the future';
    END IF;

    -- If no table was selected, choose one table that is free for the entire
    -- destination interval. Every member is then assigned to that same table.
    v_target_table_id := p_target_table_id;
    IF v_target_table_id IS NULL THEN
        SELECT st.id
        INTO v_target_table_id
        FROM public.studio_tables st
        WHERE st.studio_id = v_source_studio_id
          AND st.is_active
          AND NOT EXISTS (
              SELECT 1
              FROM public.bookings other_booking
              WHERE other_booking.table_id = st.id
                AND (
                    other_booking.booking_request_key IS DISTINCT FROM v_group_key
                    OR other_booking.user_id IS DISTINCT FROM v_user_id
                )
                AND other_booking.status IN ('pending_payment', 'confirmed')
                AND tstzrange(other_booking.start_at, other_booking.end_at, '[)')
                    && tstzrange(
                        p_target_start_local AT TIME ZONE v_source_timezone,
                        (p_target_start_local AT TIME ZONE v_source_timezone)
                            + v_group_size * interval '60 minutes',
                        '[)'
                    )
          )
        ORDER BY st.name, st.id
        LIMIT 1
        FOR UPDATE OF st;

        IF v_target_table_id IS NULL THEN
            RAISE EXCEPTION 'No available table for the entire booking group';
        END IF;
    END IF;

    -- Move backwards for a later target and forwards for an earlier target.
    -- This frees overlapping source slots without exposing an intermediate
    -- state outside this transaction.
    FOR v_item IN
        SELECT b.id, b.start_at
        FROM public.bookings b
        WHERE b.booking_request_key = v_group_key
          AND b.user_id = v_user_id
          AND b.status IN ('pending_payment', 'confirmed')
        ORDER BY
            CASE WHEN p_target_start_local > v_source_start_local
                 THEN b.start_at END DESC,
            CASE WHEN p_target_start_local <= v_source_start_local
                 THEN b.start_at END ASC,
            b.id
    LOOP
        v_result := public.owner_transfer_booking(
            v_item.id,
            p_target_start_local + (v_item.start_at - v_group_start),
            v_target_table_id,
            p_owner_user_id,
            'owner-group-transfer:' || pg_catalog.md5(p_idempotency_key) || ':' || v_item.id::text
        );
        v_results := v_results || pg_catalog.jsonb_build_array(v_result);
        IF v_item.id = p_booking_id THEN
            v_primary_result := v_result;
        END IF;
    END LOOP;

    RETURN COALESCE(v_primary_result, '{}'::jsonb)
        || pg_catalog.jsonb_build_object(
            'state', 'completed',
            'booking_id', p_booking_id,
            'group_size', v_group_size,
            'group_operations', v_results
        );
END;
$function$;

CREATE OR REPLACE FUNCTION public.owner_change_booking_table_group(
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
    v_group_key text;
    v_user_id uuid;
    v_source_table_id uuid;
    v_source_studio_id uuid;
    v_group_size integer;
    v_item record;
    v_result jsonb;
    v_primary_result jsonb;
    v_results jsonb := '[]'::jsonb;
BEGIN
    IF p_booking_id IS NULL
       OR p_target_table_id IS NULL
       OR p_owner_user_id IS NULL
       OR p_idempotency_key IS NULL
       OR pg_catalog.length(pg_catalog.btrim(p_idempotency_key)) < 1
       OR pg_catalog.length(p_idempotency_key) > 200
    THEN
        RAISE EXCEPTION 'Invalid owner group table change parameters';
    END IF;

    SELECT b.booking_request_key, b.user_id, b.table_id, st.studio_id
    INTO v_group_key, v_user_id, v_source_table_id, v_source_studio_id
    FROM public.bookings b
    JOIN public.studio_tables st ON st.id = b.table_id
    WHERE b.id = p_booking_id;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Booking group was not found';
    END IF;

    IF v_group_key IS NULL THEN
        RETURN public.owner_change_booking_table(
            p_booking_id,
            p_target_table_id,
            p_owner_user_id,
            p_idempotency_key
        );
    END IF;

    PERFORM public.lock_ponglab_studio(v_source_studio_id);

    PERFORM pg_catalog.pg_advisory_xact_lock(
        pg_catalog.hashtextextended('booking-group:' || v_group_key, 0)
    );

    PERFORM b.id
    FROM public.bookings b
    WHERE b.booking_request_key = v_group_key
      AND b.user_id = v_user_id
    ORDER BY b.id
    FOR UPDATE;

    SELECT count(*)::integer
    INTO v_group_size
    FROM public.bookings b
    WHERE b.booking_request_key = v_group_key
      AND b.user_id = v_user_id
      AND b.status IN ('pending_payment', 'confirmed');

    IF v_group_size = 1 THEN
        RETURN public.owner_change_booking_table(
            p_booking_id,
            p_target_table_id,
            p_owner_user_id,
            p_idempotency_key
        );
    END IF;

    IF v_group_size < 2 OR v_group_size > 8
       OR EXISTS (
           SELECT 1
           FROM public.bookings b
           JOIN public.studio_tables st ON st.id = b.table_id
           WHERE b.booking_request_key = v_group_key
             AND b.user_id = v_user_id
             AND b.status IN ('pending_payment', 'confirmed')
             AND (b.end_at - b.start_at <> interval '60 minutes'
               OR b.table_id IS DISTINCT FROM v_source_table_id
               OR st.studio_id IS DISTINCT FROM (
                   SELECT source_studio.studio_id
                   FROM public.studio_tables source_studio
                   WHERE source_studio.id = v_source_table_id
               ))
       )
       OR EXISTS (
           SELECT 1
           FROM (
               SELECT b.start_at,
                      pg_catalog.row_number() OVER (ORDER BY b.start_at, b.id) AS slot_no,
                      min(b.start_at) OVER () AS group_start
               FROM public.bookings b
               WHERE b.booking_request_key = v_group_key
                 AND b.user_id = v_user_id
                 AND b.status IN ('pending_payment', 'confirmed')
           ) ordered
           WHERE ordered.start_at IS DISTINCT FROM
               ordered.group_start + (ordered.slot_no - 1) * interval '60 minutes'
       )
    THEN
        RAISE EXCEPTION 'Only a complete active hourly booking group can change tables';
    END IF;

    FOR v_item IN
        SELECT b.id
        FROM public.bookings b
        WHERE b.booking_request_key = v_group_key
          AND b.user_id = v_user_id
          AND b.status IN ('pending_payment', 'confirmed')
        ORDER BY b.start_at, b.id
    LOOP
        v_result := public.owner_change_booking_table(
            v_item.id,
            p_target_table_id,
            p_owner_user_id,
            'owner-group-table:' || pg_catalog.md5(p_idempotency_key) || ':' || v_item.id::text
        );
        v_results := v_results || pg_catalog.jsonb_build_array(v_result);
        IF v_item.id = p_booking_id THEN
            v_primary_result := v_result;
        END IF;
    END LOOP;

    RETURN COALESCE(v_primary_result, '{}'::jsonb)
        || pg_catalog.jsonb_build_object(
            'state', 'completed',
            'booking_id', p_booking_id,
            'group_size', v_group_size,
            'group_operations', v_results
        );
END;
$function$;

-- Prepare all member cancellations before returning any refund ID. The
-- provider may process refunds independently, but database rows are finalized
-- together only after every refund has succeeded.
CREATE OR REPLACE FUNCTION public.prepare_customer_booking_group_cancellation(
    p_booking_id uuid,
    p_user_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
    v_group_key text;
    v_group_size integer;
    v_group_start timestamptz;
    v_group_end timestamptz;
    v_user_id uuid;
    v_funding_method text;
    v_result jsonb;
    v_operation_id uuid;
    v_refund_ids jsonb := '[]'::jsonb;
    v_item record;
    v_state text := 'completed';
BEGIN
    IF p_booking_id IS NULL OR p_user_id IS NULL THEN
        RAISE EXCEPTION 'Invalid booking group cancellation parameters';
    END IF;

    SELECT b.booking_request_key, b.user_id
    INTO v_group_key, v_user_id
    FROM public.bookings b
    WHERE b.id = p_booking_id;

    IF NOT FOUND OR v_user_id IS DISTINCT FROM p_user_id THEN
        RAISE EXCEPTION 'Booking group was not found';
    END IF;

    IF v_group_key IS NULL THEN
        RETURN public.prepare_customer_booking_cancellation_v2(
            p_booking_id,
            p_user_id
        );
    END IF;

    PERFORM pg_catalog.pg_advisory_xact_lock(
        pg_catalog.hashtextextended('booking-group:' || v_group_key, 0)
    );

    PERFORM b.id
    FROM public.bookings b
    WHERE b.booking_request_key = v_group_key
      AND b.user_id = p_user_id
    ORDER BY b.id
    FOR UPDATE;

    SELECT count(*)::integer,
           min(b.funding_method),
           min(b.start_at),
           max(b.end_at)
    INTO v_group_size, v_funding_method, v_group_start, v_group_end
    FROM public.bookings b
    WHERE b.booking_request_key = v_group_key
      AND b.user_id = p_user_id
      AND b.status IN ('pending_payment', 'confirmed');

    IF v_group_size = 0
       AND EXISTS (
           SELECT 1
           FROM public.booking_operations bo
           WHERE bo.user_id = p_user_id
             AND bo.operation_type = 'cancellation'
             AND bo.status = 'completed'
             AND bo.metadata ->> 'group_cancellation_key' = v_group_key
       )
    THEN
        RETURN pg_catalog.jsonb_build_object(
            'state', 'completed',
            'operation_id', (
                SELECT bo.id
                FROM public.booking_operations bo
                WHERE bo.booking_id = p_booking_id
                  AND bo.operation_type = 'cancellation'
                ORDER BY bo.created_at DESC
                LIMIT 1
            ),
            'refund_ids', '[]'::jsonb,
            'funding_method', (
                SELECT min(b.funding_method)
                FROM public.bookings b
                WHERE b.booking_request_key = v_group_key
                  AND b.user_id = p_user_id
            ),
            'group_size', COALESCE((
                SELECT NULLIF(bo.metadata ->> 'group_cancellation_size', '')::integer
                FROM public.booking_operations bo
                WHERE bo.user_id = p_user_id
                  AND bo.operation_type = 'cancellation'
                  AND bo.metadata ->> 'group_cancellation_key' = v_group_key
                ORDER BY bo.created_at DESC
                LIMIT 1
            ), 1)
        );
    END IF;

    IF v_group_size = 1 THEN
        RETURN public.prepare_customer_booking_cancellation_v2(
            p_booking_id,
            p_user_id
        );
    END IF;

    IF v_group_size < 2 OR v_group_size > 8
       OR EXISTS (
           SELECT 1
           FROM public.bookings b
           WHERE b.booking_request_key = v_group_key
             AND b.user_id = p_user_id
             AND b.status IN ('pending_payment', 'confirmed')
             AND (b.funding_method IS DISTINCT FROM v_funding_method
               OR b.status <> 'confirmed'
               OR b.payment_status <> 'succeeded'
               OR b.end_at - b.start_at <> interval '60 minutes'
               OR b.start_at <= pg_catalog.clock_timestamp() + interval '24 hours'
               OR (v_funding_method <> 'pass'
                   AND (b.net_price_rub IS NULL OR b.net_price_rub < 0)))
       )
       OR v_group_end - v_group_start <> v_group_size * interval '60 minutes'
       OR EXISTS (
           SELECT 1
           FROM (
               SELECT b.start_at,
                      pg_catalog.row_number() OVER (ORDER BY b.start_at, b.id) AS slot_no
               FROM public.bookings b
               WHERE b.booking_request_key = v_group_key
                 AND b.user_id = p_user_id
                 AND b.status IN ('pending_payment', 'confirmed')
           ) ordered
           WHERE ordered.start_at IS DISTINCT FROM
               v_group_start + (ordered.slot_no - 1) * interval '60 minutes'
       )
    THEN
        RAISE EXCEPTION 'Booking group is not eligible for complete customer cancellation';
    END IF;

    FOR v_item IN
        SELECT b.id, b.payment_group_id, b.start_at, b.end_at,
               b.price_rub, b.net_price_rub, b.discount_amount_rub
        FROM public.bookings b
        WHERE b.booking_request_key = v_group_key
          AND b.user_id = p_user_id
          AND b.status IN ('pending_payment', 'confirmed')
        ORDER BY b.start_at, b.id
    LOOP
        IF v_funding_method <> 'pass' AND v_item.net_price_rub = 0 THEN
            INSERT INTO public.booking_operations AS existing (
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
                source_price_rub,
                source_net_price_rub,
                source_discount_amount_rub,
                metadata
            )
            VALUES (
                'customer-cancellation:' || v_item.id::text,
                v_item.id,
                p_user_id,
                'cancellation',
                'processing',
                'customer',
                p_user_id,
                v_item.payment_group_id,
                v_item.start_at,
                v_item.end_at,
                v_item.price_rub,
                v_item.net_price_rub,
                v_item.discount_amount_rub,
                pg_catalog.jsonb_build_object('funding_method', 'cash')
            )
            ON CONFLICT (idempotency_key) DO UPDATE
            SET updated_at = pg_catalog.clock_timestamp()
            WHERE existing.status = 'processing'
            RETURNING id INTO v_operation_id;

            IF NOT FOUND THEN
                RAISE EXCEPTION 'A zero-price cancellation is already in an unsupported state';
            END IF;

            v_result := pg_catalog.jsonb_build_object(
                'state', 'processing',
                'operation_id', v_operation_id,
                'refund_ids', '[]'::jsonb
            );
        ELSE
            v_result := public.prepare_customer_booking_cancellation_v2(
                v_item.id,
                p_user_id
            );
            v_operation_id := NULLIF(v_result->>'operation_id', '')::uuid;
        END IF;

        IF v_operation_id IS NULL THEN
            RAISE EXCEPTION 'Could not prepare every booking cancellation';
        END IF;

        UPDATE public.booking_operations bo
        SET metadata = bo.metadata || pg_catalog.jsonb_build_object(
                'group_cancellation_key', v_group_key,
                'group_cancellation_size', v_group_size
            ),
            updated_at = pg_catalog.clock_timestamp()
        WHERE bo.id = v_operation_id
          AND bo.booking_id = v_item.id
          AND bo.operation_type = 'cancellation';

        IF NOT FOUND THEN
            RAISE EXCEPTION 'Cancellation operation does not match the booking group';
        END IF;

        IF v_result->>'state' = 'processing' THEN
            v_state := 'processing';
            v_refund_ids := v_refund_ids
                || COALESCE(v_result->'refund_ids', '[]'::jsonb);
        ELSIF v_result->>'state' <> 'completed' THEN
            RAISE EXCEPTION 'A booking cancellation is in an unsupported state';
        END IF;
    END LOOP;

    IF v_state = 'processing'
       AND NOT EXISTS (
           SELECT 1
           FROM public.bookings b
           WHERE b.booking_request_key = v_group_key
             AND b.user_id = p_user_id
             AND b.status IN ('pending_payment', 'confirmed')
             AND COALESCE(b.net_price_rub, 0) > 0
       )
    THEN
        UPDATE public.bookings b
        SET status = 'cancelled',
            payment_status = 'refunded',
            updated_at = pg_catalog.clock_timestamp()
        WHERE b.booking_request_key = v_group_key
          AND b.user_id = p_user_id
          AND b.status = 'confirmed'
          AND b.payment_status = 'succeeded';

        UPDATE public.booking_operations bo
        SET status = 'completed',
            completed_at = pg_catalog.clock_timestamp(),
            updated_at = pg_catalog.clock_timestamp()
        WHERE bo.operation_type = 'cancellation'
          AND bo.metadata ->> 'group_cancellation_key' = v_group_key
          AND bo.user_id = p_user_id
          AND bo.status = 'processing';

        PERFORM public.maybe_restore_discount_redemption(dr.id)
        FROM public.discount_redemptions dr
        JOIN public.discount_redemption_items dri ON dri.redemption_id = dr.id
        JOIN public.bookings b ON b.id = dri.booking_id
        WHERE dri.item_type = 'booking'
          AND b.booking_request_key = v_group_key
          AND b.user_id = p_user_id;

        v_state := 'completed';
    END IF;

    RETURN pg_catalog.jsonb_build_object(
        'state', v_state,
        'operation_id', (
            SELECT bo.id
            FROM public.booking_operations bo
            WHERE bo.booking_id = p_booking_id
              AND bo.operation_type = 'cancellation'
            ORDER BY bo.created_at DESC
            LIMIT 1
        ),
        'refund_ids', v_refund_ids,
        'funding_method', v_funding_method,
        'group_size', v_group_size
    );
END;
$function$;

-- Serialize finalization before locking individual refund/booking rows. When
-- the final refund arrives, all member rows and operations become terminal in
-- one transaction.
DO $patch$
DECLARE
    v_definition text;
    v_new_definition text;
    v_lock_anchor text := $anchor$
    SELECT *
    INTO v_refund
    FROM public.payment_refunds
    WHERE id = p_refund_id
    FOR UPDATE;
$anchor$;
    v_lock_patch text := $replacement$
    SELECT b.booking_request_key
    INTO v_group_lock_key
    FROM public.payment_refunds r
    JOIN public.booking_operations bo ON bo.id = r.booking_operation_id
    JOIN public.bookings b ON b.id = bo.booking_id
    WHERE r.id = p_refund_id;

    IF v_group_lock_key IS NOT NULL THEN
        PERFORM pg_catalog.pg_advisory_xact_lock(
            pg_catalog.hashtextextended('booking-group:' || v_group_lock_key, 0)
        );
    END IF;

    SELECT *
    INTO v_refund
    FROM public.payment_refunds
    WHERE id = p_refund_id
    FOR UPDATE;
$replacement$;
    v_declaration_anchor text := $anchor$    v_operation_pending integer;$anchor$;
    v_finalize_anchor text := $anchor$
        UPDATE public.bookings
        SET status = 'cancelled',
            payment_status = 'refunded',
            updated_at = pg_catalog.clock_timestamp()
        WHERE id = v_booking.id;

        UPDATE public.booking_operations
        SET status = 'completed',
            completed_at = pg_catalog.clock_timestamp(),
            updated_at = pg_catalog.clock_timestamp()
        WHERE id = v_operation.id;
$anchor$;
    v_finalize_patch text := $replacement$
        IF v_operation.metadata ? 'group_cancellation_key' THEN
            v_group_lock_key := v_operation.metadata ->> 'group_cancellation_key';
            v_expected_group_size := NULLIF(
                v_operation.metadata ->> 'group_cancellation_size', ''
            )::integer;

            SELECT count(*)::integer,
                   count(*) FILTER (
                       WHERE bo.id IS NOT NULL
                         AND b.status = 'confirmed'
                         AND b.payment_status = 'succeeded'
                         AND COALESCE(refunds.refunded_rub, 0) >= bo.source_net_price_rub
                         AND COALESCE(refunds.pending_count, 0) = 0
                   )::integer
            INTO v_group_size, v_group_ready
            FROM public.bookings b
            LEFT JOIN public.booking_operations bo
              ON bo.booking_id = b.id
             AND bo.operation_type = 'cancellation'
             AND bo.metadata ->> 'group_cancellation_key' = v_group_lock_key
            LEFT JOIN LATERAL (
                SELECT COALESCE(sum(r.amount_rub) FILTER (WHERE r.status = 'succeeded'), 0)::integer
                           AS refunded_rub,
                       count(*) FILTER (WHERE r.status = 'pending')::integer AS pending_count
                FROM public.payment_refunds r
                WHERE r.booking_operation_id = bo.id
            ) refunds ON true
            WHERE b.booking_request_key = v_group_lock_key
              AND b.user_id = v_operation.user_id
              AND b.status IN ('pending_payment', 'confirmed');

            IF v_group_size = v_expected_group_size
               AND v_group_ready = v_expected_group_size
            THEN
                UPDATE public.bookings b
                SET status = 'cancelled',
                    payment_status = 'refunded',
                    updated_at = pg_catalog.clock_timestamp()
                WHERE b.booking_request_key = v_group_lock_key
                  AND b.user_id = v_operation.user_id
                  AND b.status = 'confirmed'
                  AND b.payment_status = 'succeeded';

                UPDATE public.booking_operations bo
                SET status = 'completed',
                    completed_at = pg_catalog.clock_timestamp(),
                    updated_at = pg_catalog.clock_timestamp()
                WHERE bo.operation_type = 'cancellation'
                  AND bo.metadata ->> 'group_cancellation_key' = v_group_lock_key
                  AND bo.user_id = v_operation.user_id
                  AND bo.booking_id IN (
                      SELECT b.id
                      FROM public.bookings b
                      WHERE b.booking_request_key = v_group_lock_key
                        AND b.user_id = v_operation.user_id
                  )
                  AND bo.status = 'processing';

                PERFORM public.maybe_restore_discount_redemption(dr.id)
                FROM public.discount_redemptions dr
                JOIN public.discount_redemption_items dri ON dri.redemption_id = dr.id
                JOIN public.bookings b ON b.id = dri.booking_id
                WHERE dri.item_type = 'booking'
                  AND b.booking_request_key = v_group_lock_key
                  AND b.user_id = v_operation.user_id;
            END IF;
        ELSE
            UPDATE public.bookings
            SET status = 'cancelled',
                payment_status = 'refunded',
                updated_at = pg_catalog.clock_timestamp()
            WHERE id = v_booking.id;

            UPDATE public.booking_operations
            SET status = 'completed',
                completed_at = pg_catalog.clock_timestamp(),
                updated_at = pg_catalog.clock_timestamp()
            WHERE id = v_operation.id;
        END IF;
$replacement$;
    v_return_anchor text := $anchor$
    RETURN CASE
        WHEN v_operation_refunded >= v_operation.source_net_price_rub
             AND v_operation_pending = 0
        THEN 'completed'
        ELSE 'refund_recorded'
    END;
$anchor$;
    v_return_patch text := $replacement$
    RETURN CASE
        WHEN v_operation_refunded >= v_operation.source_net_price_rub
             AND v_operation_pending = 0
             AND (
                 NOT (v_operation.metadata ? 'group_cancellation_key')
                 OR NOT EXISTS (
                     SELECT 1 FROM public.bookings b
                     WHERE b.booking_request_key =
                         v_operation.metadata ->> 'group_cancellation_key'
                       AND b.user_id = v_operation.user_id
                       AND b.status IN ('pending_payment', 'confirmed')
                 )
             )
        THEN 'completed'
        ELSE 'refund_recorded'
    END;
$replacement$;
BEGIN
    SELECT pg_catalog.pg_get_functiondef(
        'public.finalize_customer_booking_cancellation(uuid,text,text,jsonb)'::regprocedure
    ) INTO v_definition;

    IF v_definition IS NULL THEN
        RAISE EXCEPTION 'finalize_customer_booking_cancellation is missing';
    END IF;

    v_new_definition := pg_catalog.replace(
        v_definition, v_declaration_anchor,
        v_declaration_anchor || E'\n    v_group_lock_key text;\n    v_group_size integer;\n    v_group_ready integer;\n    v_expected_group_size integer;'
    );
    IF v_new_definition = v_definition THEN
        RAISE EXCEPTION 'Could not add group cancellation finalizer variables';
    END IF;
    v_definition := v_new_definition;

    v_new_definition := pg_catalog.replace(v_definition, v_lock_anchor, v_lock_patch);
    IF v_new_definition = v_definition THEN
        RAISE EXCEPTION 'Could not serialize grouped cancellation finalization';
    END IF;
    v_definition := v_new_definition;

    v_new_definition := pg_catalog.replace(v_definition, v_finalize_anchor, v_finalize_patch);
    IF v_new_definition = v_definition THEN
        RAISE EXCEPTION 'Could not add atomic group cancellation finalization';
    END IF;
    v_definition := v_new_definition;

    v_new_definition := pg_catalog.replace(v_definition, v_return_anchor, v_return_patch);
    IF v_new_definition = v_definition THEN
        RAISE EXCEPTION 'Could not add group cancellation completion state';
    END IF;

    EXECUTE v_new_definition;
END;
$patch$;

REVOKE ALL ON FUNCTION public.owner_transfer_booking_group(uuid, timestamp without time zone, uuid, uuid, text)
    FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.owner_change_booking_table_group(uuid, uuid, uuid, text)
    FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.prepare_customer_booking_group_cancellation(uuid, uuid)
    FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.owner_transfer_booking_group(uuid, timestamp without time zone, uuid, uuid, text)
    TO service_role;
GRANT EXECUTE ON FUNCTION public.owner_change_booking_table_group(uuid, uuid, uuid, text)
    TO service_role;
GRANT EXECUTE ON FUNCTION public.prepare_customer_booking_group_cancellation(uuid, uuid)
    TO service_role;

NOTIFY pgrst, 'reload schema';
COMMIT;
