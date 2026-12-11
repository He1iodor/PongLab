
BEGIN;

DO $patch$
DECLARE
    v_definition text;
    v_new_definition text;

    v_transfer_old text := $transfer_old$
    IF NOT EXISTS (
        SELECT 1
        FROM public.users u
        WHERE u.id = p_owner_user_id
          AND u.role = 'owner'
    ) THEN
        RAISE EXCEPTION 'Owner access required';
    END IF;
$transfer_old$;

    v_transfer_new text := $transfer_new$
    -- Resolve the source club before idempotent replay.
    -- Permission is checked on every call, including retries.
    SELECT st.studio_id
    INTO v_source_studio_id
    FROM public.bookings b
    JOIN public.studio_tables st ON st.id = b.table_id
    JOIN public.studios s ON s.id = st.studio_id
    WHERE b.id = p_booking_id;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Source booking, studio or timezone was not found';
    END IF;

    IF NOT public.has_studio_permission(
        p_owner_user_id,
        v_source_studio_id,
        'bookings.transfer'
    ) THEN
        RAISE EXCEPTION 'Owner access required';
    END IF;
$transfer_new$;

    v_transfer_intermediate text := $transfer_intermediate$
    -- Resolve the source club before checking permission.
    SELECT st.studio_id
    INTO v_source_studio_id
    FROM public.bookings b
    JOIN public.studio_tables st ON st.id = b.table_id
    WHERE b.id = p_booking_id;

    IF NOT FOUND THEN
        RAISE EXCEPTION
            'Source booking, studio or timezone was not found';
    END IF;

    IF NOT public.has_studio_permission(
        p_owner_user_id,
        v_source_studio_id,
        'bookings.transfer'
    ) THEN
        RAISE EXCEPTION 'Owner access required';
    END IF;
$transfer_intermediate$;

    v_table_old text := $table_old$
    -- Defense in depth: the caller must be an actual owner.
    IF NOT EXISTS (
        SELECT 1
        FROM public.users u
        WHERE u.id = p_owner_user_id
          AND u.role = 'owner'
    ) THEN
        RAISE EXCEPTION 'Owner access required';
    END IF;
$table_old$;

    v_table_new text := $table_new$
    -- Resolve the source club before idempotent replay.
    -- Permission is checked on every call, including retries.
    SELECT st.studio_id
    INTO v_studio_id
    FROM public.bookings b
    JOIN public.studio_tables st ON st.id = b.table_id
    JOIN public.studios s ON s.id = st.studio_id
    WHERE b.id = p_booking_id;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Booking or source studio was not found';
    END IF;

    IF NOT public.has_studio_permission(
        p_owner_user_id,
        v_studio_id,
        'bookings.change_table'
    ) THEN
        RAISE EXCEPTION 'Owner access required';
    END IF;
$table_new$;

    v_table_intermediate text := $table_intermediate$
    -- Resolve the source studio before checking permission.
    SELECT st.studio_id
    INTO v_studio_id
    FROM public.bookings b
    JOIN public.studio_tables st ON st.id = b.table_id
    WHERE b.id = p_booking_id;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Booking or source studio was not found';
    END IF;

    IF NOT public.has_studio_permission(
        p_owner_user_id,
        v_studio_id,
        'bookings.change_table'
    ) THEN
        RAISE EXCEPTION 'Owner access required';
    END IF;
$table_intermediate$;

BEGIN
    ------------------------------------------------------------------
    -- 1. Preconditions
    ------------------------------------------------------------------

    IF to_regprocedure(
        'public.has_studio_permission(uuid,uuid,text)'
    ) IS NULL THEN
        RAISE EXCEPTION
            'Required function has_studio_permission is missing';
    END IF;

    IF NOT EXISTS (
        SELECT 1
        FROM public.permission_catalog pc
        WHERE pc.permission_key = 'bookings.transfer'
          AND pc.scope_type = 'club'
          AND pc.is_deprecated = false
    ) THEN
        RAISE EXCEPTION
            'Club permission bookings.transfer is missing';
    END IF;

    IF NOT EXISTS (
        SELECT 1
        FROM public.permission_catalog pc
        WHERE pc.permission_key = 'bookings.change_table'
          AND pc.scope_type = 'club'
          AND pc.is_deprecated = false
    ) THEN
        RAISE EXCEPTION
            'Club permission bookings.change_table is missing';
    END IF;

    ------------------------------------------------------------------
    -- 2. owner_transfer_booking
    ------------------------------------------------------------------

    SELECT pg_get_functiondef(
        to_regprocedure(
            'public.owner_transfer_booking(uuid,timestamp,uuid,uuid,text)'
        )
    )
    INTO v_definition;

    IF v_definition IS NULL THEN
        RAISE EXCEPTION
            'owner_transfer_booking is missing';
    END IF;

    v_new_definition := replace(
        v_definition,
        v_transfer_old,
        v_transfer_new
    );

    IF v_new_definition = v_definition THEN
        v_new_definition := replace(
            v_definition,
            v_transfer_intermediate,
            v_transfer_new
        );
    END IF;

    IF v_new_definition = v_definition
       AND (
           position('public.has_studio_permission(' IN v_definition) = 0
           OR position('u.role = ''owner''' IN v_definition) > 0
       )
    THEN
        RAISE EXCEPTION
            'Could not patch owner_transfer_booking: legacy block not found';
    END IF;

    IF position(
        'public.has_studio_permission('
        IN v_new_definition
    ) = 0
    OR position(
        'u.role = ''owner'''
        IN v_new_definition
    ) > 0
    THEN
        RAISE EXCEPTION
            'owner_transfer_booking permission validation failed';
    END IF;

    EXECUTE v_new_definition;

    ------------------------------------------------------------------
    -- 3. owner_change_booking_table
    ------------------------------------------------------------------

    SELECT pg_get_functiondef(
        to_regprocedure(
            'public.owner_change_booking_table(uuid,uuid,uuid,text)'
        )
    )
    INTO v_definition;

    IF v_definition IS NULL THEN
        RAISE EXCEPTION
            'owner_change_booking_table is missing';
    END IF;

    v_new_definition := replace(
        v_definition,
        v_table_old,
        v_table_new
    );

    IF v_new_definition = v_definition THEN
        v_new_definition := replace(
            v_definition,
            v_table_intermediate,
            v_table_new
        );
    END IF;

    IF v_new_definition = v_definition
       AND (
           position('public.has_studio_permission(' IN v_definition) = 0
           OR position('u.role = ''owner''' IN v_definition) > 0
       )
    THEN
        RAISE EXCEPTION
            'Could not patch owner_change_booking_table: legacy block not found';
    END IF;

    IF position(
        'public.has_studio_permission('
        IN v_new_definition
    ) = 0
    OR position(
        'u.role = ''owner'''
        IN v_new_definition
    ) > 0
    THEN
        RAISE EXCEPTION
            'owner_change_booking_table permission validation failed';
    END IF;

    EXECUTE v_new_definition;
END;
$patch$;

----------------------------------------------------------------------
-- 4. Explicitly preserve server-only function execution
----------------------------------------------------------------------

REVOKE ALL ON FUNCTION
    public.owner_transfer_booking(uuid,timestamp,uuid,uuid,text)
    FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION
    public.owner_transfer_booking(uuid,timestamp,uuid,uuid,text)
    TO service_role;

REVOKE ALL ON FUNCTION
    public.owner_change_booking_table(uuid,uuid,uuid,text)
    FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION
    public.owner_change_booking_table(uuid,uuid,uuid,text)
    TO service_role;

----------------------------------------------------------------------
-- 5. Documentation
----------------------------------------------------------------------

COMMENT ON FUNCTION
    public.owner_transfer_booking(uuid,timestamp,uuid,uuid,text)
IS
    'Transfers a booking within its source club. Actor must have bookings.transfer permission in that club. Original price and payment data are preserved.';

COMMENT ON FUNCTION
    public.owner_change_booking_table(uuid,uuid,uuid,text)
IS
    'Changes the assigned table within the source club. Actor must have bookings.change_table permission in that club.';

COMMIT;
