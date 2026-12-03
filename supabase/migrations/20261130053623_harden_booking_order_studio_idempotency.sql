
-- Harden booking-order idempotency against reuse across different studios.
-- No table or column changes.
-- Preserve the existing booking and payment business logic.

BEGIN;

DO $migration$
DECLARE
  v_lookup_signature regprocedure :=
    'public.get_customer_booking_order_by_request_key(uuid,text)'::regprocedure;
  v_create_signature regprocedure :=
    'public.create_customer_booking_order(uuid,text,timestamp with time zone,jsonb,text,text,uuid,uuid[],text)'::regprocedure;
  v_lookup_definition text;
  v_create_definition text;
  v_patched text;

  v_lookup_decl_anchor text := '  v_state text;';

  v_lookup_select_anchor text :=
    '  SELECT count(*)::integer,
         (array_agg(b.payment_group_id))[1],
         min(b.funding_method)
  INTO v_count, v_group_id, v_funding_method
  FROM public.bookings b
  WHERE b.user_id = p_user_id AND b.booking_request_key = p_request_key;';

  v_lookup_guard_anchor text := '  IF v_count = 0 THEN';

  v_lookup_json_anchor text :=
    '    ''service_ids'', to_jsonb(COALESCE(v_service_ids, ARRAY[]::uuid[]))';

  v_create_decl_anchor text := '  v_requested_service_ids uuid[];';

  v_create_existing_anchor text :=
    '  v_existing := public.get_customer_booking_order_by_request_key(p_user_id, p_request_key);
  IF v_existing IS NOT NULL THEN';

  v_lookup_new_select text :=
    '  SELECT count(*)::integer,
         (array_agg(b.payment_group_id))[1],
         min(b.funding_method),
         count(DISTINCT st.studio_id)::integer,
         (array_agg(DISTINCT st.studio_id ORDER BY st.studio_id))[1]
  INTO v_count, v_group_id, v_funding_method, v_studio_count, v_studio_id
  FROM public.bookings b
  JOIN public.studio_tables st ON st.id = b.table_id
  WHERE b.user_id = p_user_id AND b.booking_request_key = p_request_key;';

  v_create_new_existing text :=
    '  SELECT count(DISTINCT st.studio_id)::integer,
         (array_agg(DISTINCT st.studio_id ORDER BY st.studio_id))[1]
  INTO v_requested_studio_count, v_requested_studio_id
  FROM pg_catalog.jsonb_array_elements(p_bookings) item
  JOIN public.studio_tables st ON st.id = (item->>''table_id'')::uuid;

  IF v_requested_studio_count <> 1 OR v_requested_studio_id IS NULL THEN
    RAISE EXCEPTION ''All booking slots must belong to one studio'';
  END IF;

  v_existing := public.get_customer_booking_order_by_request_key(p_user_id, p_request_key);
  IF v_existing IS NOT NULL THEN
    IF NULLIF(v_existing->>''studio_id'', '''')::uuid IS DISTINCT FROM v_requested_studio_id THEN
      RAISE EXCEPTION ''Booking request key was reused for a different studio'';
    END IF;';

  v_create_new_decls text :=
    '  v_requested_service_ids uuid[];
  v_requested_studio_id uuid;
  v_requested_studio_count integer;';

BEGIN
  -- 1. Extend the lookup RPC with the original studio ID.
  v_lookup_definition := pg_catalog.pg_get_functiondef(v_lookup_signature);

  IF pg_catalog.strpos(v_lookup_definition, v_lookup_decl_anchor) = 0
     OR pg_catalog.strpos(v_lookup_definition, v_lookup_select_anchor) = 0
     OR pg_catalog.strpos(v_lookup_definition, v_lookup_guard_anchor) = 0
     OR pg_catalog.strpos(v_lookup_definition, v_lookup_json_anchor) = 0 THEN
    RAISE EXCEPTION 'Could not locate one or more lookup-function anchors';
  END IF;

  v_patched := pg_catalog.replace(
    v_lookup_definition,
    v_lookup_decl_anchor,
    '  v_state text;
  v_studio_id uuid;
  v_studio_count integer;'
  );

  v_patched := pg_catalog.replace(
    v_patched,
    v_lookup_select_anchor,
    v_lookup_new_select
  );

  v_patched := pg_catalog.replace(
    v_patched,
    v_lookup_guard_anchor,
    '  IF v_count > 0 AND v_studio_count <> 1 THEN
    RAISE EXCEPTION ''Existing booking request contains more than one studio'';
  END IF;

  IF v_count = 0 THEN'
  );

  v_patched := pg_catalog.replace(
    v_patched,
    v_lookup_json_anchor,
    v_lookup_json_anchor || ',
    ''studio_id'', v_studio_id'
  );

  IF v_patched = v_lookup_definition THEN
    RAISE EXCEPTION 'Lookup function patch made no changes';
  END IF;

  EXECUTE v_patched;

  -- 2. Validate the requested studio inside the atomic creation RPC.
  v_create_definition := pg_catalog.pg_get_functiondef(v_create_signature);

  IF pg_catalog.strpos(v_create_definition, v_create_decl_anchor) = 0
     OR pg_catalog.strpos(v_create_definition, v_create_existing_anchor) = 0 THEN
    RAISE EXCEPTION 'Could not locate one or more create-function anchors';
  END IF;

  v_patched := pg_catalog.replace(
    v_create_definition,
    v_create_decl_anchor,
    v_create_new_decls
  );

  v_patched := pg_catalog.replace(
    v_patched,
    v_create_existing_anchor,
    v_create_new_existing
  );

  IF v_patched = v_create_definition THEN
    RAISE EXCEPTION 'Create function patch made no changes';
  END IF;

  EXECUTE v_patched;
END;
$migration$;

COMMIT;
