
BEGIN;

DO $patch$
DECLARE
    v_def text;
    v_new text;
BEGIN
    SELECT pg_get_functiondef(
        to_regprocedure(
            'public.create_account_booking_notification()'
        )
    )
    INTO v_def;

    IF v_def IS NULL THEN
        RAISE EXCEPTION
            'create_account_booking_notification is missing';
    END IF;

    v_new := replace(
        v_def,
        $old$
    IF (
        OLD.start_at IS DISTINCT FROM NEW.start_at
        OR OLD.end_at IS DISTINCT FROM NEW.end_at
    )
    AND EXISTS (
$old$,
        $new$
    IF (
        OLD.start_at IS DISTINCT FROM NEW.start_at
        OR OLD.end_at IS DISTINCT FROM NEW.end_at
        OR OLD.table_id IS DISTINCT FROM NEW.table_id
    )
    AND EXISTS (
$new$
    );

    IF v_new = v_def THEN
        RAISE EXCEPTION
            'Expected notification guard was not found or is already patched';
    END IF;

    EXECUTE v_new;
END;
$patch$;

COMMIT;
