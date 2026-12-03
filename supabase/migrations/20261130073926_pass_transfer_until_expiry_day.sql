-- Allow pass-funded booking transfers through the final valid calendar day.
-- Preserve the existing 30-day restriction for cash-funded transfers.
-- No table, column, or constraint changes.

BEGIN;

DO $migration$
DECLARE
  v_auto_signature regprocedure :=
    'public.prepare_customer_booking_transfer_auto(uuid,uuid,uuid,timestamp with time zone,text)'::regprocedure;
  v_pass_signature regprocedure :=
    'public.prepare_customer_booking_transfer_pass(uuid,uuid,uuid,timestamp with time zone,text)'::regprocedure;
  v_auto text;
  v_pass text;
  v_auto_old text :=
    '     OR p_target_start_at > v_purchase_at + interval ''30 days''
     OR p_target_start_at < v_now';
  v_auto_new text :=
    '     OR (
       v_booking.funding_method IS DISTINCT FROM ''pass''
       AND p_target_start_at > v_purchase_at + interval ''30 days''
     )
     OR p_target_start_at < v_now';
  v_pass_decl text := '  v_transfer_deadline timestamptz;';
  v_pass_block text :=
    '  v_transfer_deadline := (v_pass.purchase_local_date + 30)::timestamp without time zone
    AT TIME ZONE v_pass.timezone_snapshot;

  IF p_target_start_at >= v_transfer_deadline THEN
    RAISE EXCEPTION ''Pass transfer deadline has passed'';
  END IF;

';
  v_auto_patched text;
  v_pass_patched text;
BEGIN
  v_auto := pg_catalog.pg_get_functiondef(v_auto_signature);
  v_pass := pg_catalog.pg_get_functiondef(v_pass_signature);

  IF (pg_catalog.length(v_auto) - pg_catalog.length(pg_catalog.replace(v_auto, v_auto_old, '')))
       / pg_catalog.length(v_auto_old) <> 1 THEN
    RAISE EXCEPTION 'Expected exactly one cash 30-day guard in auto-transfer function';
  END IF;

  IF (pg_catalog.length(v_pass) - pg_catalog.length(pg_catalog.replace(v_pass, v_pass_decl, '')))
       / pg_catalog.length(v_pass_decl) <> 1
     OR
     (pg_catalog.length(v_pass) - pg_catalog.length(pg_catalog.replace(v_pass, v_pass_block, '')))
       / pg_catalog.length(v_pass_block) <> 1 THEN
    RAISE EXCEPTION 'Expected exactly one pass transfer deadline declaration and block';
  END IF;

  v_auto_patched := pg_catalog.replace(v_auto, v_auto_old, v_auto_new);
  v_pass_patched := pg_catalog.replace(
    pg_catalog.replace(v_pass, v_pass_decl, ''),
    v_pass_block,
    ''
  );

  EXECUTE v_auto_patched;
  EXECUTE v_pass_patched;

  IF pg_catalog.strpos(pg_catalog.pg_get_functiondef(v_auto_signature),
       'v_booking.funding_method IS DISTINCT FROM ''pass''') = 0 THEN
    RAISE EXCEPTION 'Auto-transfer condition verification failed';
  END IF;

  IF pg_catalog.strpos(pg_catalog.pg_get_functiondef(v_pass_signature),
       'Pass transfer deadline has passed') > 0
     OR pg_catalog.strpos(pg_catalog.pg_get_functiondef(v_pass_signature),
       'v_transfer_deadline') > 0 THEN
    RAISE EXCEPTION 'Old pass transfer deadline remains in function';
  END IF;
END;
$migration$;

COMMIT;
