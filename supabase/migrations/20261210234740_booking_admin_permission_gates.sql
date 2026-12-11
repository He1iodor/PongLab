DO $reconcile$
DECLARE
  v_transfer text;
  v_table text;
  v_transfer_oid oid;
  v_table_oid oid;
BEGIN
  SELECT p.oid, pg_get_functiondef(p.oid)
  INTO v_transfer_oid, v_transfer
  FROM pg_proc p
  JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public'
    AND p.proname = 'owner_transfer_booking'
    AND pg_get_function_identity_arguments(p.oid) = 'p_booking_id uuid, p_target_start_local timestamp without time zone, p_target_table_id uuid, p_owner_user_id uuid, p_idempotency_key text';

  SELECT p.oid, pg_get_functiondef(p.oid)
  INTO v_table_oid, v_table
  FROM pg_proc p
  JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public'
    AND p.proname = 'owner_change_booking_table'
    AND pg_get_function_identity_arguments(p.oid) = 'p_booking_id uuid, p_target_table_id uuid, p_owner_user_id uuid, p_idempotency_key text';

  IF v_transfer_oid IS NULL OR v_table_oid IS NULL THEN
    RAISE EXCEPTION 'Booking permission RPCs are missing';
  END IF;

  IF position('public.has_studio_permission(' IN v_transfer) = 0
     OR position('bookings.transfer' IN v_transfer) = 0
     OR position('u.role = ''owner''' IN v_transfer) > 0
     OR position('public.has_studio_permission(' IN v_table) = 0
     OR position('bookings.change_table' IN v_table) = 0
     OR position('u.role = ''owner''' IN v_table) > 0
  THEN
    RAISE EXCEPTION 'Booking permission gates are not installed';
  END IF;

  IF has_function_privilege('anon', v_transfer_oid, 'EXECUTE')
     OR has_function_privilege('authenticated', v_transfer_oid, 'EXECUTE')
     OR NOT has_function_privilege('service_role', v_transfer_oid, 'EXECUTE')
     OR has_function_privilege('anon', v_table_oid, 'EXECUTE')
     OR has_function_privilege('authenticated', v_table_oid, 'EXECUTE')
     OR NOT has_function_privilege('service_role', v_table_oid, 'EXECUTE')
  THEN
    RAISE EXCEPTION 'Booking permission RPC grants are not correct';
  END IF;

  IF obj_description(v_transfer_oid, 'pg_proc') IS DISTINCT FROM
       'Transfers a booking within its source club. Actor must have bookings.transfer permission in that club. Original price and payment data are preserved.'
     OR obj_description(v_table_oid, 'pg_proc') IS DISTINCT FROM
       'Changes the assigned table within the source club. Actor must have bookings.change_table permission in that club.'
  THEN
    RAISE EXCEPTION 'Booking permission RPC documentation is not correct';
  END IF;
END;
$reconcile$;