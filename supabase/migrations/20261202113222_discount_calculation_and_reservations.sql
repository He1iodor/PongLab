
BEGIN;

CREATE OR REPLACE FUNCTION public.discount_campaign_eligible_total(
  p_campaign_id uuid,
  p_items jsonb
)
RETURNS bigint
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
  SELECT COALESCE(sum(i.gross_amount_rub::bigint), 0)
  FROM pg_catalog.jsonb_to_recordset(p_items) AS i(
    item_type text,
    item_id uuid,
    city_id uuid,
    studio_id uuid,
    studio_service_id uuid,
    service_key text,
    pass_plan_id uuid,
    user_pass_id uuid,
    item_name text,
    gross_amount_rub integer
  )
  WHERE EXISTS (
    SELECT 1
    FROM public.discount_campaign_scopes s
    WHERE s.campaign_id = p_campaign_id
      AND s.item_type = i.item_type
      AND (s.city_id IS NULL OR s.city_id = i.city_id)
      AND (s.studio_id IS NULL OR s.studio_id = i.studio_id)
      AND (s.studio_service_id IS NULL OR s.studio_service_id = i.studio_service_id)
      AND (s.service_key IS NULL OR s.service_key = i.service_key)
      AND (s.pass_plan_id IS NULL OR s.pass_plan_id = i.pass_plan_id)
  );
$function$;

CREATE OR REPLACE FUNCTION public.calculate_discount_allocations(
  p_campaign_id uuid,
  p_items jsonb,
  p_discount_total_rub integer
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_eligible_total bigint;
  v_result jsonb;
BEGIN
  IF p_campaign_id IS NULL
     OR p_items IS NULL
     OR pg_catalog.jsonb_typeof(p_items) <> 'array'
     OR p_discount_total_rub IS NULL
     OR p_discount_total_rub < 1 THEN
    RAISE EXCEPTION 'Invalid discount allocation parameters';
  END IF;

  v_eligible_total := public.discount_campaign_eligible_total(p_campaign_id, p_items);

  IF v_eligible_total < p_discount_total_rub THEN
    RAISE EXCEPTION 'Discount exceeds eligible order amount';
  END IF;

  WITH item_rows AS (
    SELECT *
    FROM pg_catalog.jsonb_to_recordset(p_items) AS i(
      item_type text,
      item_id uuid,
      city_id uuid,
      studio_id uuid,
      studio_service_id uuid,
      service_key text,
      pass_plan_id uuid,
      user_pass_id uuid,
      item_name text,
      gross_amount_rub integer
    )
  ),
  matched AS (
    SELECT
      i.*,
      EXISTS (
        SELECT 1
        FROM public.discount_campaign_scopes s
        WHERE s.campaign_id = p_campaign_id
          AND s.item_type = i.item_type
          AND (s.city_id IS NULL OR s.city_id = i.city_id)
          AND (s.studio_id IS NULL OR s.studio_id = i.studio_id)
          AND (s.studio_service_id IS NULL OR s.studio_service_id = i.studio_service_id)
          AND (s.service_key IS NULL OR s.service_key = i.service_key)
          AND (s.pass_plan_id IS NULL OR s.pass_plan_id = i.pass_plan_id)
      ) AS eligible
    FROM item_rows i
  ),
  eligible_base AS (
    SELECT
      m.item_type,
      m.item_id,
      (p_discount_total_rub::bigint * m.gross_amount_rub::bigint / v_eligible_total)::integer
        AS base_discount,
      pg_catalog.mod(
        p_discount_total_rub::bigint * m.gross_amount_rub::bigint,
        v_eligible_total
      ) AS remainder
    FROM matched m
    WHERE m.eligible
  ),
  ranked AS (
    SELECT
      e.*,
      pg_catalog.row_number() OVER (
        ORDER BY e.remainder DESC, e.item_type, e.item_id
      ) AS remainder_rank,
      p_discount_total_rub::bigint - pg_catalog.sum(e.base_discount) OVER () AS remaining_rub
    FROM eligible_base e
  ),
  final_items AS (
    SELECT
      m.*,
      CASE
        WHEN r.item_id IS NULL THEN 0
        ELSE r.base_discount
          + CASE WHEN r.remainder_rank <= r.remaining_rub THEN 1 ELSE 0 END
      END::integer AS item_discount
    FROM matched m
    LEFT JOIN ranked r
      ON r.item_type = m.item_type
     AND r.item_id = m.item_id
  )
  SELECT pg_catalog.jsonb_agg(
    pg_catalog.jsonb_build_object(
      'item_type', f.item_type,
      'item_id', f.item_id,
      'city_id', f.city_id,
      'studio_id', f.studio_id,
      'studio_service_id', f.studio_service_id,
      'service_key', f.service_key,
      'pass_plan_id', f.pass_plan_id,
      'user_pass_id', f.user_pass_id,
      'item_name', f.item_name,
      'gross_amount_rub', f.gross_amount_rub,
      'discount_amount_rub', f.item_discount
    )
    ORDER BY f.item_type, f.item_id
  )
  INTO v_result
  FROM final_items f;

  RETURN COALESCE(v_result, '[]'::jsonb);
END;
$function$;

CREATE OR REPLACE FUNCTION public.reserve_discount_for_order(
  p_user_id uuid,
  p_order_type text,
  p_request_key text,
  p_payment_group_id uuid,
  p_reserved_until timestamptz,
  p_promo_code text,
  p_items jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_normalized_code text;
  v_code_id uuid;
  v_promo_campaign_id uuid;
  v_code public.discount_codes%ROWTYPE;
  v_promo_campaign public.discount_campaigns%ROWTYPE;
  v_campaign public.discount_campaigns%ROWTYPE;
  v_selected_campaign public.discount_campaigns%ROWTYPE;
  v_existing public.discount_redemptions%ROWTYPE;
  v_item_count integer;
  v_valid_item_count integer;
  v_gross_total bigint;
  v_eligible_total bigint;
  v_campaign_usage integer;
  v_user_usage integer;
  v_code_usage integer;
  v_candidate_discount integer;
  v_best_auto_discount integer := 0;
  v_best_auto_campaign_id uuid;
  v_promo_discount integer := 0;
  v_discount_total integer := 0;
  v_net_total integer;
  v_redemption_id uuid;
  v_allocations jsonb;
  v_applied_code_id uuid;
  v_applied_code text;
  v_status text;
  v_item record;
  v_updated integer;
BEGIN
  IF p_user_id IS NULL
     OR p_order_type NOT IN ('booking_services', 'pass_purchase')
     OR p_request_key IS NULL
     OR pg_catalog.length(pg_catalog.btrim(p_request_key)) NOT BETWEEN 1 AND 200
     OR p_items IS NULL
     OR pg_catalog.jsonb_typeof(p_items) <> 'array'
     OR pg_catalog.jsonb_array_length(p_items) < 1
     OR pg_catalog.jsonb_array_length(p_items) > 100 THEN
    RAISE EXCEPTION 'Invalid discount order parameters';
  END IF;

  v_normalized_code := NULLIF(pg_catalog.upper(pg_catalog.btrim(COALESCE(p_promo_code, ''))), '');

  SELECT
    count(*)::integer,
    count(*) FILTER (
      WHERE i.item_type IN ('booking', 'service', 'pass_purchase')
        AND i.item_id IS NOT NULL
        AND i.gross_amount_rub > 0
        AND (
          (i.item_type IN ('booking', 'service')
            AND i.pass_plan_id IS NULL AND i.user_pass_id IS NULL)
          OR
          (i.item_type = 'pass_purchase'
            AND i.pass_plan_id IS NOT NULL
            AND i.user_pass_id IS NOT NULL
            AND i.item_id = i.user_pass_id)
        )
    )::integer,
    COALESCE(sum(i.gross_amount_rub::bigint), 0)
  INTO v_item_count, v_valid_item_count, v_gross_total
  FROM pg_catalog.jsonb_to_recordset(p_items) AS i(
    item_type text,
    item_id uuid,
    city_id uuid,
    studio_id uuid,
    studio_service_id uuid,
    service_key text,
    pass_plan_id uuid,
    user_pass_id uuid,
    item_name text,
    gross_amount_rub integer
  );

  IF v_item_count <> v_valid_item_count
     OR v_gross_total < 1
     OR v_gross_total > 2147483647
     OR EXISTS (
       SELECT 1
       FROM pg_catalog.jsonb_to_recordset(p_items) AS i(
         item_type text,
         item_id uuid,
         city_id uuid,
         studio_id uuid,
         studio_service_id uuid,
         service_key text,
         pass_plan_id uuid,
         user_pass_id uuid,
         item_name text,
         gross_amount_rub integer
       )
       GROUP BY i.item_type, i.item_id
       HAVING count(*) > 1
     ) THEN
    RAISE EXCEPTION 'Discount order items are invalid';
  END IF;

  IF p_order_type = 'pass_purchase' AND (
       v_item_count <> 1
       OR NOT EXISTS (
         SELECT 1 FROM pg_catalog.jsonb_to_recordset(p_items) AS i(
           item_type text, item_id uuid, city_id uuid, studio_id uuid,
           studio_service_id uuid, service_key text, pass_plan_id uuid,
           user_pass_id uuid, item_name text, gross_amount_rub integer
         )
         WHERE i.item_type = 'pass_purchase'
       )
     ) THEN
    RAISE EXCEPTION 'Pass purchase discount order must contain exactly one pass';
  END IF;

  IF p_order_type = 'booking_services' AND EXISTS (
    SELECT 1
    FROM pg_catalog.jsonb_to_recordset(p_items) AS i(
      item_type text, item_id uuid, city_id uuid, studio_id uuid,
      studio_service_id uuid, service_key text, pass_plan_id uuid,
      user_pass_id uuid, item_name text, gross_amount_rub integer
    )
    WHERE i.item_type = 'pass_purchase'
  ) THEN
    RAISE EXCEPTION 'Booking order cannot contain a pass purchase item';
  END IF;

  IF p_payment_group_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.payment_groups pg
    WHERE pg.id = p_payment_group_id
      AND pg.user_id = p_user_id
      AND pg.status = 'pending'
  ) THEN
    RAISE EXCEPTION 'Discount payment group is not a pending group for this user';
  END IF;

  SELECT * INTO v_existing
  FROM public.discount_redemptions dr
  WHERE dr.user_id = p_user_id
    AND dr.request_key = p_request_key
  FOR UPDATE;

  IF FOUND THEN
    IF v_existing.requested_promo_code_snapshot IS DISTINCT FROM v_normalized_code THEN
      RAISE EXCEPTION 'DISCOUNT_REQUEST_KEY_REUSED';
    END IF;

    RETURN pg_catalog.jsonb_build_object(
      'state', 'existing',
      'redemption_id', v_existing.id,
      'gross_total_rub', v_existing.gross_total_rub,
      'discount_amount_rub', v_existing.discount_total_rub,
      'net_total_rub', v_existing.net_total_rub,
      'campaign_name', v_existing.campaign_name_snapshot,
      'applied_promo_code', v_existing.applied_promo_code_snapshot,
      'requested_promo_code', v_existing.requested_promo_code_snapshot,
      'status', v_existing.status
    );
  END IF;

  IF v_normalized_code IS NOT NULL THEN
    IF pg_catalog.length(v_normalized_code) < 3 OR pg_catalog.length(v_normalized_code) > 64 THEN
      RAISE EXCEPTION 'PROMO_CODE_INVALID';
    END IF;

    SELECT dc.id, dc.campaign_id
    INTO v_code_id, v_promo_campaign_id
    FROM public.discount_codes dc
    WHERE dc.normalized_code = v_normalized_code;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'PROMO_CODE_INVALID';
    END IF;
  END IF;

  PERFORM c.id
  FROM public.discount_campaigns c
  WHERE (c.campaign_type = 'automatic' AND c.is_active = true)
     OR (v_promo_campaign_id IS NOT NULL AND c.id = v_promo_campaign_id)
  ORDER BY c.id
  FOR UPDATE;

  IF v_code_id IS NOT NULL THEN
    SELECT * INTO v_code
    FROM public.discount_codes dc
    WHERE dc.id = v_code_id
    FOR UPDATE;

    IF NOT FOUND
       OR NOT v_code.is_active
       OR v_code.normalized_code IS DISTINCT FROM v_normalized_code
       OR (v_code.assigned_user_id IS NOT NULL AND v_code.assigned_user_id <> p_user_id) THEN
      RAISE EXCEPTION 'PROMO_CODE_INVALID';
    END IF;

    SELECT * INTO v_promo_campaign
    FROM public.discount_campaigns c
    WHERE c.id = v_promo_campaign_id;

    IF NOT FOUND
       OR v_promo_campaign.campaign_type <> 'promo'
       OR NOT v_promo_campaign.is_active
       OR (v_promo_campaign.active_from IS NOT NULL AND v_now < v_promo_campaign.active_from)
       OR (v_promo_campaign.active_until IS NOT NULL AND v_now >= v_promo_campaign.active_until) THEN
      RAISE EXCEPTION 'PROMO_CODE_INVALID';
    END IF;

    v_eligible_total := public.discount_campaign_eligible_total(v_promo_campaign.id, p_items);

    IF v_eligible_total < 1 OR v_eligible_total < v_promo_campaign.min_order_rub THEN
      RAISE EXCEPTION 'PROMO_CODE_NOT_APPLICABLE';
    END IF;

    SELECT count(*)::integer INTO v_campaign_usage
    FROM public.discount_redemptions dr
    WHERE dr.campaign_id = v_promo_campaign.id
      AND dr.status IN ('reserved', 'used', 'review_pending');

    SELECT count(*)::integer INTO v_user_usage
    FROM public.discount_redemptions dr
    WHERE dr.campaign_id = v_promo_campaign.id
      AND dr.user_id = p_user_id
      AND dr.status IN ('reserved', 'used', 'review_pending');

    SELECT count(*)::integer INTO v_code_usage
    FROM public.discount_redemptions dr
    WHERE dr.code_id = v_code.id
      AND dr.status IN ('reserved', 'used', 'review_pending');

    IF v_promo_campaign.global_usage_limit IS NOT NULL
       AND v_campaign_usage >= v_promo_campaign.global_usage_limit THEN
      RAISE EXCEPTION 'PROMO_CODE_LIMIT_REACHED';
    END IF;

    IF v_promo_campaign.per_user_usage_limit IS NOT NULL
       AND v_user_usage >= v_promo_campaign.per_user_usage_limit THEN
      RAISE EXCEPTION 'PROMO_CODE_USER_LIMIT_REACHED';
    END IF;

    IF v_code.usage_limit IS NOT NULL AND v_code_usage >= v_code.usage_limit THEN
      RAISE EXCEPTION 'PROMO_CODE_LIMIT_REACHED';
    END IF;

    IF v_promo_campaign.discount_type = 'percent' THEN
      v_promo_discount := (v_eligible_total * v_promo_campaign.discount_value / 100)::integer;
    ELSE
      v_promo_discount := LEAST(v_promo_campaign.discount_value::bigint, v_eligible_total)::integer;
    END IF;

    IF v_promo_campaign.max_discount_rub IS NOT NULL THEN
      v_promo_discount := LEAST(v_promo_discount, v_promo_campaign.max_discount_rub);
    END IF;

    IF v_promo_discount < 1 THEN
      RAISE EXCEPTION 'PROMO_CODE_NOT_APPLICABLE';
    END IF;
  END IF;

  FOR v_campaign IN
    SELECT c.*
    FROM public.discount_campaigns c
    WHERE c.campaign_type = 'automatic'
      AND c.is_active = true
      AND (c.active_from IS NULL OR v_now >= c.active_from)
      AND (c.active_until IS NULL OR v_now < c.active_until)
    ORDER BY c.id
  LOOP
    v_eligible_total := public.discount_campaign_eligible_total(v_campaign.id, p_items);

    IF v_eligible_total < 1 OR v_eligible_total < v_campaign.min_order_rub THEN
      CONTINUE;
    END IF;

    SELECT count(*)::integer INTO v_campaign_usage
    FROM public.discount_redemptions dr
    WHERE dr.campaign_id = v_campaign.id
      AND dr.status IN ('reserved', 'used', 'review_pending');

    SELECT count(*)::integer INTO v_user_usage
    FROM public.discount_redemptions dr
    WHERE dr.campaign_id = v_campaign.id
      AND dr.user_id = p_user_id
      AND dr.status IN ('reserved', 'used', 'review_pending');

    IF (v_campaign.global_usage_limit IS NOT NULL
        AND v_campaign_usage >= v_campaign.global_usage_limit)
       OR (v_campaign.per_user_usage_limit IS NOT NULL
        AND v_user_usage >= v_campaign.per_user_usage_limit) THEN
      CONTINUE;
    END IF;

    IF v_campaign.discount_type = 'percent' THEN
      v_candidate_discount := (v_eligible_total * v_campaign.discount_value / 100)::integer;
    ELSE
      v_candidate_discount := LEAST(v_campaign.discount_value::bigint, v_eligible_total)::integer;
    END IF;

    IF v_campaign.max_discount_rub IS NOT NULL THEN
      v_candidate_discount := LEAST(v_candidate_discount, v_campaign.max_discount_rub);
    END IF;

    IF v_candidate_discount > v_best_auto_discount THEN
      v_best_auto_discount := v_candidate_discount;
      v_best_auto_campaign_id := v_campaign.id;
    END IF;
  END LOOP;

  IF v_promo_discount > 0 AND v_promo_discount >= v_best_auto_discount THEN
    v_selected_campaign := v_promo_campaign;
    v_discount_total := v_promo_discount;
    v_applied_code_id := v_code.id;
    v_applied_code := v_code.normalized_code;
  ELSIF v_best_auto_discount > 0 THEN
    SELECT * INTO v_selected_campaign
    FROM public.discount_campaigns c
    WHERE c.id = v_best_auto_campaign_id;
    v_discount_total := v_best_auto_discount;
    v_applied_code_id := NULL;
    v_applied_code := NULL;
  ELSE
    RETURN pg_catalog.jsonb_build_object(
      'state', 'no_discount',
      'redemption_id', NULL,
      'gross_total_rub', v_gross_total,
      'discount_amount_rub', 0,
      'net_total_rub', v_gross_total,
      'campaign_name', NULL,
      'applied_promo_code', NULL,
      'requested_promo_code', v_normalized_code
    );
  END IF;

  v_net_total := v_gross_total::integer - v_discount_total;

  IF v_net_total > 0 AND p_payment_group_id IS NULL THEN
    RAISE EXCEPTION 'Discounted paid order requires a payment group';
  END IF;

  v_status := CASE WHEN v_net_total = 0 THEN 'used' ELSE 'reserved' END;

  INSERT INTO public.discount_redemptions (
    campaign_id,
    code_id,
    user_id,
    payment_group_id,
    order_type,
    request_key,
    status,
    campaign_name_snapshot,
    discount_type_snapshot,
    discount_value_snapshot,
    requested_promo_code_snapshot,
    applied_promo_code_snapshot,
    gross_total_rub,
    discount_total_rub,
    reserved_until
  )
  VALUES (
    v_selected_campaign.id,
    v_applied_code_id,
    p_user_id,
    CASE WHEN v_net_total = 0 THEN NULL ELSE p_payment_group_id END,
    p_order_type,
    p_request_key,
    v_status,
    v_selected_campaign.name,
    v_selected_campaign.discount_type,
    v_selected_campaign.discount_value,
    v_normalized_code,
    v_applied_code,
    v_gross_total::integer,
    v_discount_total,
    CASE WHEN v_net_total = 0 THEN NULL ELSE p_reserved_until END
  )
  RETURNING id INTO v_redemption_id;

  v_allocations := public.calculate_discount_allocations(
    v_selected_campaign.id,
    p_items,
    v_discount_total
  );

  INSERT INTO public.discount_redemption_items (
    redemption_id,
    item_type,
    booking_id,
    booking_service_id,
    pass_plan_id,
    user_pass_id,
    item_name_snapshot,
    gross_amount_rub,
    discount_amount_rub
  )
  SELECT
    v_redemption_id,
    x.item_type,
    CASE WHEN x.item_type = 'booking' THEN x.item_id ELSE NULL END,
    CASE WHEN x.item_type = 'service' THEN x.item_id ELSE NULL END,
    CASE WHEN x.item_type = 'pass_purchase' THEN x.pass_plan_id ELSE NULL END,
    CASE WHEN x.item_type = 'pass_purchase' THEN x.user_pass_id ELSE NULL END,
    x.item_name,
    x.gross_amount_rub,
    x.discount_amount_rub
  FROM pg_catalog.jsonb_to_recordset(v_allocations) AS x(
    item_type text,
    item_id uuid,
    city_id uuid,
    studio_id uuid,
    studio_service_id uuid,
    service_key text,
    pass_plan_id uuid,
    user_pass_id uuid,
    item_name text,
    gross_amount_rub integer,
    discount_amount_rub integer
  );

  FOR v_item IN
    SELECT *
    FROM pg_catalog.jsonb_to_recordset(v_allocations) AS x(
      item_type text,
      item_id uuid,
      city_id uuid,
      studio_id uuid,
      studio_service_id uuid,
      service_key text,
      pass_plan_id uuid,
      user_pass_id uuid,
      item_name text,
      gross_amount_rub integer,
      discount_amount_rub integer
    )
  LOOP
    IF v_item.discount_amount_rub < 1 THEN
      CONTINUE;
    END IF;

    IF v_item.item_type = 'booking' THEN
      UPDATE public.bookings b
      SET discount_amount_rub = v_item.discount_amount_rub
      WHERE b.id = v_item.item_id
        AND b.status = 'pending_payment'
        AND b.discount_amount_rub = 0;
      GET DIAGNOSTICS v_updated = ROW_COUNT;
      IF v_updated <> 1 THEN
        RAISE EXCEPTION 'Discount booking snapshot could not be applied';
      END IF;

    ELSIF v_item.item_type = 'service' THEN
      UPDATE public.booking_services bs
      SET discount_amount_rub = v_item.discount_amount_rub
      WHERE bs.id = v_item.item_id
        AND bs.status = 'pending_payment'
        AND bs.discount_amount_rub = 0;
      GET DIAGNOSTICS v_updated = ROW_COUNT;
      IF v_updated <> 1 THEN
        RAISE EXCEPTION 'Discount service snapshot could not be applied';
      END IF;

    ELSIF v_item.item_type = 'pass_purchase' THEN
      UPDATE public.user_passes up
      SET discount_amount_rub = v_item.discount_amount_rub
      WHERE up.id = v_item.user_pass_id
        AND up.status = 'pending_payment'
        AND up.discount_amount_rub = 0;
      GET DIAGNOSTICS v_updated = ROW_COUNT;
      IF v_updated <> 1 THEN
        RAISE EXCEPTION 'Discount pass snapshot could not be applied';
      END IF;
    END IF;
  END LOOP;

  UPDATE public.booking_service_groups g
  SET discount_amount_rub = x.discount_total
  FROM (
    SELECT bs.service_group_id, sum(bs.discount_amount_rub)::integer AS discount_total
    FROM public.booking_services bs
    JOIN pg_catalog.jsonb_to_recordset(v_allocations) AS x(
      item_type text,
      item_id uuid,
      city_id uuid,
      studio_id uuid,
      studio_service_id uuid,
      service_key text,
      pass_plan_id uuid,
      user_pass_id uuid,
      item_name text,
      gross_amount_rub integer,
      discount_amount_rub integer
    ) ON x.item_type = 'service' AND x.item_id = bs.id
    GROUP BY bs.service_group_id
  ) x
  WHERE g.id = x.service_group_id
    AND x.discount_total > 0
    AND g.status = 'pending_payment'
    AND g.discount_amount_rub = 0;

  RETURN pg_catalog.jsonb_build_object(
    'state', CASE WHEN v_net_total = 0 THEN 'free' ELSE 'reserved' END,
    'redemption_id', v_redemption_id,
    'gross_total_rub', v_gross_total,
    'discount_amount_rub', v_discount_total,
    'net_total_rub', v_net_total,
    'campaign_id', v_selected_campaign.id,
    'campaign_name', v_selected_campaign.name,
    'discount_type', v_selected_campaign.discount_type,
    'discount_value', v_selected_campaign.discount_value,
    'applied_promo_code', v_applied_code,
    'requested_promo_code', v_normalized_code,
    'status', v_status
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.discount_campaign_eligible_total(uuid, jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.calculate_discount_allocations(uuid, jsonb, integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.reserve_discount_for_order(uuid, text, text, uuid, timestamptz, text, jsonb) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.discount_campaign_eligible_total(uuid, jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.calculate_discount_allocations(uuid, jsonb, integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.reserve_discount_for_order(uuid, text, text, uuid, timestamptz, text, jsonb) TO service_role;

NOTIFY pgrst, 'reload schema';
COMMIT;
