
BEGIN;

DO $patch$
DECLARE
    v_def text;
    v_new text;
BEGIN
    ------------------------------------------------------------------
    -- Prerequisite: platform roles migration must be applied first.
    ------------------------------------------------------------------

    IF to_regprocedure(
        'public.has_studio_permission(uuid,uuid,text)'
    ) IS NULL THEN
        RAISE EXCEPTION
            'has_studio_permission is missing. Apply platform roles migration first';
    END IF;

    ------------------------------------------------------------------
    -- 1. owner_change_booking_table
    --
    -- Resolve the source studio and check the permission before
    -- the idempotent retry branch. Keep the existing function body.
    ------------------------------------------------------------------

    SELECT pg_catalog.pg_get_functiondef(
        to_regprocedure(
            'public.owner_change_booking_table(uuid,uuid,uuid,text)'
        )
    )
    INTO v_def;

    IF v_def IS NULL THEN
        RAISE EXCEPTION
            'owner_change_booking_table is missing';
    END IF;

    v_new := replace(
        v_def,

        $old$
    -- Defense in depth: the caller must be an actual owner.
    IF NOT EXISTS (
        SELECT 1
        FROM public.users u
        WHERE u.id = p_owner_user_id
          AND u.role = 'owner'
    ) THEN
        RAISE EXCEPTION 'Owner access required';
    END IF;
$old$,

        $new$
    -- Resolve the source club before checking permission.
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
$new$
    );

    IF v_new = v_def THEN
        RAISE EXCEPTION
            'Cannot replace owner gate in owner_change_booking_table';
    END IF;

    EXECUTE v_new;

    ------------------------------------------------------------------
    -- 2. owner_transfer_booking
    --
    -- Resolve the source club and check permission before the
    -- idempotent retry branch. Preserve all existing transfer logic.
    ------------------------------------------------------------------

    SELECT pg_catalog.pg_get_functiondef(
        to_regprocedure(
            'public.owner_transfer_booking(uuid,timestamp,uuid,uuid,text)'
        )
    )
    INTO v_def;

    IF v_def IS NULL THEN
        RAISE EXCEPTION
            'owner_transfer_booking is missing';
    END IF;

    v_new := replace(
        v_def,

        $old$
    IF NOT EXISTS (
        SELECT 1
        FROM public.users u
        WHERE u.id = p_owner_user_id
          AND u.role = 'owner'
    ) THEN
        RAISE EXCEPTION 'Owner access required';
    END IF;
$old$,

        $new$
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
$new$
    );

    IF v_new = v_def THEN
        RAISE EXCEPTION
            'Cannot replace owner gate in owner_transfer_booking';
    END IF;

    EXECUTE v_new;
END;
$patch$;

----------------------------------------------------------------------
-- Preserve the existing server-only RPC access policy.
----------------------------------------------------------------------

REVOKE ALL ON FUNCTION public.owner_change_booking_table(
    uuid,
    uuid,
    uuid,
    text
) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.owner_change_booking_table(
    uuid,
    uuid,
    uuid,
    text
) TO service_role;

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
