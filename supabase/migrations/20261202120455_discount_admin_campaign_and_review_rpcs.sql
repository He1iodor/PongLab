
BEGIN;

CREATE OR REPLACE FUNCTION public.admin_save_discount_campaign(
  p_actor_id uuid,
  p_campaign_id uuid,
  p_campaign jsonb,
  p_scopes jsonb,
  p_codes jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_actor_role text;
  v_campaign_id uuid;
  v_name text;
  v_campaign_type text;
  v_discount_type text;
  v_discount_value integer;
  v_max_discount integer;
  v_min_order integer;
  v_global_limit integer;
  v_user_limit integer;
  v_active_from timestamptz;
  v_active_until timestamptz;
  v_display_timezone text;
  v_is_active boolean;
  v_scope jsonb;
  v_code jsonb;
  v_code_text text;
  v_assigned_user_id uuid;
  v_usage_limit integer;
  v_rows integer;
BEGIN
  IF p_actor_id IS NULL
     OR p_campaign IS NULL OR pg_catalog.jsonb_typeof(p_campaign) <> 'object'
     OR p_scopes IS NULL OR pg_catalog.jsonb_typeof(p_scopes) <> 'array'
     OR pg_catalog.jsonb_array_length(p_scopes) < 1
     OR p_codes IS NULL OR pg_catalog.jsonb_typeof(p_codes) <> 'array' THEN
    RAISE EXCEPTION 'Invalid discount campaign parameters';
  END IF;

  SELECT u.role INTO v_actor_role
  FROM public.users u
  WHERE u.id = p_actor_id
  FOR SHARE;

  IF v_actor_role IS DISTINCT FROM 'owner' THEN
    RAISE EXCEPTION 'Owner access required';
  END IF;

  v_name := pg_catalog.btrim(COALESCE(p_campaign->>'name', ''));
  v_campaign_type := p_campaign->>'campaign_type';
  v_discount_type := p_campaign->>'discount_type';
  v_discount_value := NULLIF(p_campaign->>'discount_value', '')::integer;
  v_max_discount := NULLIF(p_campaign->>'max_discount_rub', '')::integer;
  v_min_order := COALESCE(NULLIF(p_campaign->>'min_order_rub', '')::integer, 0);
  v_global_limit := NULLIF(p_campaign->>'global_usage_limit', '')::integer;
  v_user_limit := NULLIF(p_campaign->>'per_user_usage_limit', '')::integer;
  v_active_from := NULLIF(p_campaign->>'active_from', '')::timestamptz;
  v_active_until := NULLIF(p_campaign->>'active_until', '')::timestamptz;
  v_display_timezone := NULLIF(pg_catalog.btrim(COALESCE(p_campaign->>'display_timezone', '')), '');
  v_is_active := COALESCE(NULLIF(p_campaign->>'is_active', '')::boolean, true);

  IF pg_catalog.length(v_name) NOT BETWEEN 1 AND 120
     OR v_campaign_type NOT IN ('automatic', 'promo')
     OR v_discount_type NOT IN ('percent', 'fixed')
     OR v_discount_value IS NULL
     OR (v_discount_type = 'percent' AND v_discount_value NOT BETWEEN 1 AND 100)
     OR (v_discount_type = 'fixed' AND v_discount_value < 1)
     OR (v_max_discount IS NOT NULL AND v_max_discount < 1)
     OR v_min_order < 0
     OR (v_global_limit IS NOT NULL AND v_global_limit < 1)
     OR (v_user_limit IS NOT NULL AND v_user_limit < 1)
     OR (v_active_from IS NOT NULL AND v_active_until IS NOT NULL AND v_active_until <= v_active_from)
     OR (v_display_timezone IS NOT NULL AND pg_catalog.length(v_display_timezone) > 64) THEN
    RAISE EXCEPTION 'Invalid discount campaign fields';
  END IF;

  IF v_campaign_type = 'promo' AND pg_catalog.jsonb_array_length(p_codes) < 1 THEN
    RAISE EXCEPTION 'Promo campaign requires at least one code';
  END IF;

  IF v_campaign_type = 'automatic' AND pg_catalog.jsonb_array_length(p_codes) > 0 THEN
    RAISE EXCEPTION 'Automatic campaign cannot contain promo codes';
  END IF;

  IF p_campaign_id IS NULL THEN
    INSERT INTO public.discount_campaigns(
      name,campaign_type,discount_type,discount_value,max_discount_rub,
      min_order_rub,global_usage_limit,per_user_usage_limit,
      active_from,active_until,display_timezone,is_active,created_by
    ) VALUES (
      v_name,v_campaign_type,v_discount_type,v_discount_value,v_max_discount,
      v_min_order,v_global_limit,v_user_limit,
      v_active_from,v_active_until,v_display_timezone,v_is_active,p_actor_id
    ) RETURNING id INTO v_campaign_id;
  ELSE
    UPDATE public.discount_campaigns
    SET name = v_name,
        campaign_type = v_campaign_type,
        discount_type = v_discount_type,
        discount_value = v_discount_value,
        max_discount_rub = v_max_discount,
        min_order_rub = v_min_order,
        global_usage_limit = v_global_limit,
        per_user_usage_limit = v_user_limit,
        active_from = v_active_from,
        active_until = v_active_until,
        display_timezone = v_display_timezone,
        is_active = v_is_active,
        updated_at = pg_catalog.clock_timestamp()
    WHERE id = p_campaign_id
    RETURNING id INTO v_campaign_id;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Discount campaign not found';
    END IF;
  END IF;

  DELETE FROM public.discount_campaign_scopes
  WHERE campaign_id = v_campaign_id;

  FOR v_scope IN SELECT value FROM pg_catalog.jsonb_array_elements(p_scopes)
  LOOP
    IF pg_catalog.jsonb_typeof(v_scope) <> 'object' THEN
      RAISE EXCEPTION 'Invalid discount campaign scope';
    END IF;

    INSERT INTO public.discount_campaign_scopes(
      campaign_id,item_type,city_id,studio_id,
      studio_service_id,service_key,pass_plan_id
    ) VALUES (
      v_campaign_id,
      v_scope->>'item_type',
      NULLIF(v_scope->>'city_id','')::uuid,
      NULLIF(v_scope->>'studio_id','')::uuid,
      NULLIF(v_scope->>'studio_service_id','')::uuid,
      NULLIF(v_scope->>'service_key',''),
      NULLIF(v_scope->>'pass_plan_id','')::uuid
    );
  END LOOP;

  UPDATE public.discount_codes
  SET is_active = false,
      updated_at = pg_catalog.clock_timestamp()
  WHERE campaign_id = v_campaign_id;

  FOR v_code IN SELECT value FROM pg_catalog.jsonb_array_elements(p_codes)
  LOOP
    IF pg_catalog.jsonb_typeof(v_code) <> 'object' THEN
      RAISE EXCEPTION 'Invalid discount code entry';
    END IF;

    v_code_text := pg_catalog.btrim(COALESCE(v_code->>'display_code', ''));
    v_assigned_user_id := NULLIF(v_code->>'assigned_user_id','')::uuid;
    v_usage_limit := NULLIF(v_code->>'usage_limit','')::integer;

    IF pg_catalog.length(v_code_text) NOT BETWEEN 3 AND 64
       OR (v_usage_limit IS NOT NULL AND v_usage_limit < 1) THEN
      RAISE EXCEPTION 'Invalid discount code fields';
    END IF;

    IF v_assigned_user_id IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM public.users u
      WHERE u.id = v_assigned_user_id AND u.role = 'customer'
    ) THEN
      RAISE EXCEPTION 'Discount code recipient must be a customer';
    END IF;

    INSERT INTO public.discount_codes(
      campaign_id,display_code,assigned_user_id,usage_limit,is_active
    ) VALUES (
      v_campaign_id,v_code_text,v_assigned_user_id,v_usage_limit,true
    )
    ON CONFLICT (normalized_code) DO UPDATE
    SET display_code = EXCLUDED.display_code,
        assigned_user_id = EXCLUDED.assigned_user_id,
        usage_limit = EXCLUDED.usage_limit,
        is_active = true,
        updated_at = pg_catalog.clock_timestamp()
    WHERE public.discount_codes.campaign_id = v_campaign_id;

    GET DIAGNOSTICS v_rows = ROW_COUNT;
    IF v_rows <> 1 THEN
      RAISE EXCEPTION 'Discount code already belongs to another campaign';
    END IF;
  END LOOP;

  RETURN pg_catalog.jsonb_build_object(
    'campaign_id',v_campaign_id,
    'campaign',(
      SELECT pg_catalog.to_jsonb(c)
      FROM public.discount_campaigns c WHERE c.id = v_campaign_id
    ),
    'scopes',COALESCE((
      SELECT pg_catalog.jsonb_agg(pg_catalog.to_jsonb(s) ORDER BY s.item_type,s.id)
      FROM public.discount_campaign_scopes s WHERE s.campaign_id = v_campaign_id
    ),'[]'::jsonb),
    'codes',COALESCE((
      SELECT pg_catalog.jsonb_agg(pg_catalog.to_jsonb(dc) ORDER BY dc.display_code)
      FROM public.discount_codes dc WHERE dc.campaign_id = v_campaign_id
    ),'[]'::jsonb)
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.admin_resolve_discount_redemption_review(
  p_actor_id uuid,
  p_redemption_id uuid,
  p_resolution text,
  p_provider_refund_id text DEFAULT NULL,
  p_provider_refund_amount_rub integer DEFAULT NULL,
  p_review_note text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_actor_role text;
  v_redemption public.discount_redemptions%ROWTYPE;
  v_restored boolean;
BEGIN
  IF p_actor_id IS NULL OR p_redemption_id IS NULL
     OR p_resolution NOT IN ('full_refund_confirmed','kept_used')
     OR (p_review_note IS NOT NULL AND pg_catalog.length(p_review_note) > 2000) THEN
    RAISE EXCEPTION 'Invalid discount review parameters';
  END IF;

  SELECT u.role INTO v_actor_role
  FROM public.users u WHERE u.id = p_actor_id FOR SHARE;
  IF v_actor_role IS DISTINCT FROM 'owner' THEN
    RAISE EXCEPTION 'Owner access required';
  END IF;

  SELECT * INTO v_redemption
  FROM public.discount_redemptions
  WHERE id = p_redemption_id
  FOR UPDATE;

  IF NOT FOUND OR v_redemption.status <> 'review_pending'
     OR v_redemption.order_type <> 'pass_purchase' THEN
    RAISE EXCEPTION 'Discount redemption is not awaiting pass purchase review';
  END IF;

  IF p_resolution = 'full_refund_confirmed' THEN
    IF NULLIF(pg_catalog.btrim(COALESCE(p_provider_refund_id,'')), '') IS NULL
       OR pg_catalog.length(p_provider_refund_id) > 200
       OR p_provider_refund_amount_rub IS NULL
       OR p_provider_refund_amount_rub < v_redemption.net_total_rub THEN
      RAISE EXCEPTION 'Confirmed full refund ID and amount are required';
    END IF;

    UPDATE public.discount_redemptions
    SET review_resolution = 'full_refund_confirmed',
        review_provider_refund_id = p_provider_refund_id,
        review_provider_refund_amount_rub = p_provider_refund_amount_rub,
        review_note = p_review_note,
        reviewed_by = p_actor_id,
        reviewed_at = pg_catalog.clock_timestamp()
    WHERE id = p_redemption_id;

    v_restored := public.maybe_restore_discount_redemption(p_redemption_id);
    IF NOT v_restored THEN
      RAISE EXCEPTION 'Discount usage could not be restored';
    END IF;
  ELSE
    UPDATE public.discount_redemptions
    SET status = 'used',
        review_resolution = 'kept_used',
        review_provider_refund_id = NULL,
        review_provider_refund_amount_rub = NULL,
        review_note = p_review_note,
        reviewed_by = p_actor_id,
        reviewed_at = pg_catalog.clock_timestamp()
    WHERE id = p_redemption_id;
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'success',true,
    'redemption_id',p_redemption_id,
    'status',(SELECT dr.status FROM public.discount_redemptions dr WHERE dr.id=p_redemption_id),
    'resolution',p_resolution
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.admin_save_discount_campaign(uuid,uuid,jsonb,jsonb,jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.admin_resolve_discount_redemption_review(uuid,uuid,text,text,integer,text) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.admin_save_discount_campaign(uuid,uuid,jsonb,jsonb,jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.admin_resolve_discount_redemption_review(uuid,uuid,text,text,integer,text) TO service_role;

NOTIFY pgrst, 'reload schema';
COMMIT;
