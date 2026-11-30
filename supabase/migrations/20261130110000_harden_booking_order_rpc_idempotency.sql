
-- Add defense-in-depth idempotency checks inside the booking-order RPC.
-- The existing function body is retrieved from PostgreSQL and patched at two
-- stable anchors, preserving all booking/payment/service business logic.

BEGIN;

DO $migration$
DECLARE
  v_signature regprocedure :=
    'public.create_customer_booking_order(uuid,text,timestamp with time zone,jsonb,text,text,uuid,uuid[],text)'::regprocedure;
  v_definition text;
  v_patched text;
  v_declaration_anchor text :=
    '  v_requested_starts timestamptz[];';
  v_check_anchor text :=
    '    SELECT pg_catalog.array_agg((item->>''start_at'')::timestamptz ORDER BY (item->>''start_at'')::timestamptz)
    INTO v_existing_starts
    FROM pg_catalog.jsonb_array_elements(v_existing->''bookings'') item;';
  v_new_declarations text :=
    '  v_requested_starts timestamptz[];
  v_existing_pass_id uuid;
  v_existing_service_ids uuid[];
  v_requested_service_ids uuid[];';
  v_new_check text :=
    '    IF v_existing->>''funding_method'' IS DISTINCT FROM p_funding_method THEN
      RAISE EXCEPTION ''Booking request key was reused with a different funding method'';
    END IF;

    v_existing_pass_id := NULLIF(v_existing->>''user_pass_id'', '''')::uuid;

    SELECT COALESCE(
      pg_catalog.array_agg(value::uuid ORDER BY value::uuid),
      ARRAY[]::uuid[]
    )
    INTO v_existing_service_ids
    FROM pg_catalog.jsonb_array_elements_text(
      COALESCE(v_existing->''service_ids'', ''[]''::jsonb)
    ) AS service(value);

    SELECT COALESCE(
      pg_catalog.array_agg(service_id ORDER BY service_id),
      ARRAY[]::uuid[]
    )
    INTO v_requested_service_ids
    FROM unnest(COALESCE(p_service_ids, ARRAY[]::uuid[])) AS requested(service_id);

    IF v_existing_pass_id IS DISTINCT FROM p_user_pass_id THEN
      RAISE EXCEPTION ''Booking request key was reused with a different pass selection'';
    END IF;

    IF v_existing_service_ids IS DISTINCT FROM v_requested_service_ids THEN
      RAISE EXCEPTION ''Booking request key was reused with a different service selection'';
    END IF;

' || v_check_anchor;
BEGIN
  v_definition := pg_catalog.pg_get_functiondef(v_signature);

  IF pg_catalog.strpos(v_definition, v_declaration_anchor) = 0 THEN
    RAISE EXCEPTION 'Could not locate declaration anchor in create_customer_booking_order';
  END IF;

  IF pg_catalog.strpos(v_definition, v_check_anchor) = 0 THEN
    RAISE EXCEPTION 'Could not locate existing-order check anchor in create_customer_booking_order';
  END IF;

  v_patched := pg_catalog.replace(
    v_definition,
    v_declaration_anchor,
    v_new_declarations
  );

  v_patched := pg_catalog.replace(
    v_patched,
    v_check_anchor,
    v_new_check
  );

  IF v_patched = v_definition THEN
    RAISE EXCEPTION 'Booking-order idempotency patch made no changes';
  END IF;

  EXECUTE v_patched;
END;
$migration$;

COMMIT;
