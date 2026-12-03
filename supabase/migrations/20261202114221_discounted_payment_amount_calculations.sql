
BEGIN;

DO $$
DECLARE
  v_def text;
  v_old text;
BEGIN
  v_def := pg_catalog.pg_get_functiondef(
    'public.create_customer_booking_order(uuid,text,timestamptz,jsonb,text,text,uuid,uuid[],text,text)'::regprocedure
  );
  v_old := '      WHERE b.payment_group_id = v_group_id
    ) q;';
  IF pg_catalog.strpos(v_def, v_old) = 0 THEN
    RAISE EXCEPTION 'Could not locate zero-value service item filter in booking order';
  END IF;
  v_def := pg_catalog.replace(
    v_def, v_old,
    '      WHERE b.payment_group_id = v_group_id AND bs.allocated_amount_rub > 0
    ) q;'
  );
  EXECUTE v_def;
END;
$$;

DO $$
DECLARE
  v_def text;
BEGIN
  v_def := pg_catalog.pg_get_functiondef(
    'public.begin_payment_initialization(uuid,uuid)'::regprocedure
  );

  IF pg_catalog.strpos(v_def, 'v_pass.plan_price_rub_snapshot <> v_group.amount_rub') = 0
     OR pg_catalog.strpos(v_def, 'coalesce(sum(b.price_rub) FILTER (WHERE b.funding_method = ''cash''), 0)::integer') = 0
     OR pg_catalog.strpos(v_def, 'coalesce(sum(g.total_price_rub), 0)::integer') = 0
     OR pg_catalog.strpos(v_def, 'IF v_service_count < 1 OR v_service_total < 1 THEN') = 0 THEN
    RAISE EXCEPTION 'Could not locate payment initialization discount checks';
  END IF;

  v_def := pg_catalog.replace(v_def,
    'v_pass.plan_price_rub_snapshot <> v_group.amount_rub',
    'v_pass.net_purchase_price_rub <> v_group.amount_rub');
  v_def := pg_catalog.replace(v_def,
    'coalesce(sum(b.price_rub) FILTER (WHERE b.funding_method = ''cash''), 0)::integer',
    'coalesce(sum(b.net_price_rub) FILTER (WHERE b.funding_method = ''cash''), 0)::integer');
  v_def := pg_catalog.replace(v_def,
    'coalesce(sum(g.total_price_rub), 0)::integer',
    'coalesce(sum(g.net_total_rub), 0)::integer');
  v_def := pg_catalog.replace(v_def,
    'IF v_service_count < 1 OR v_service_total < 1 THEN',
    'IF (v_service_count < 1 AND v_cash_total < 1) OR v_service_total < 0 THEN');

  EXECUTE v_def;
END;
$$;

DO $$
DECLARE
  v_def text;
BEGIN
  v_def := pg_catalog.pg_get_functiondef(
    'public.apply_payment_group_success(uuid,text,integer)'::regprocedure
  );

  IF pg_catalog.strpos(v_def, 'v_pass.plan_price_rub_snapshot <> v_group.amount_rub') = 0
     OR pg_catalog.strpos(v_def, 'coalesce(sum(b.price_rub) FILTER (WHERE b.funding_method = ''cash''), 0)::integer') = 0
     OR pg_catalog.strpos(v_def, 'coalesce(sum(g.total_price_rub), 0)::integer INTO v_service_total') = 0
     OR pg_catalog.strpos(v_def, 'IF v_service_total < 1 OR v_cash_total + v_service_total <> v_group.amount_rub THEN') = 0
     OR pg_catalog.strpos(v_def, 'a.amount_rub <> bs.allocated_amount_rub') = 0
     OR pg_catalog.strpos(v_def, 'SELECT bs.id, p_payment_group_id, bs.allocated_amount_rub') = 0
     OR pg_catalog.strpos(v_def, 'SELECT b.id, p_payment_group_id, b.price_rub, v_group.currency') = 0 THEN
    RAISE EXCEPTION 'Could not locate payment success discount checks';
  END IF;

  v_def := pg_catalog.replace(v_def,
    'v_pass.plan_price_rub_snapshot <> v_group.amount_rub',
    'v_pass.net_purchase_price_rub <> v_group.amount_rub');
  v_def := pg_catalog.replace(v_def,
    'coalesce(sum(b.price_rub) FILTER (WHERE b.funding_method = ''cash''), 0)::integer',
    'coalesce(sum(b.net_price_rub) FILTER (WHERE b.funding_method = ''cash''), 0)::integer');
  v_def := pg_catalog.replace(v_def,
    'coalesce(sum(g.total_price_rub), 0)::integer INTO v_service_total',
    'coalesce(sum(g.net_total_rub), 0)::integer INTO v_service_total');
  v_def := pg_catalog.replace(v_def,
    'IF v_service_total < 1 OR v_cash_total + v_service_total <> v_group.amount_rub THEN',
    'IF v_cash_total + v_service_total < 1 OR v_cash_total + v_service_total <> v_group.amount_rub THEN');
  v_def := pg_catalog.replace(v_def,
    'a.amount_rub <> bs.allocated_amount_rub',
    'a.amount_rub <> bs.net_allocated_amount_rub');
  v_def := pg_catalog.replace(v_def,
    'SELECT bs.id, p_payment_group_id, bs.allocated_amount_rub',
    'SELECT bs.id, p_payment_group_id, bs.net_allocated_amount_rub');
  v_def := pg_catalog.replace(v_def,
    'AND bs.allocated_amount_rub > 0',
    'AND bs.net_allocated_amount_rub > 0');
  v_def := pg_catalog.replace(v_def,
    'SELECT b.id, p_payment_group_id, b.price_rub, v_group.currency',
    'SELECT b.id, p_payment_group_id, b.net_price_rub, v_group.currency');
  v_def := pg_catalog.replace(v_def,
    'AND b.status = ''confirmed'' AND b.payment_status = ''succeeded''
  ON CONFLICT',
    'AND b.status = ''confirmed'' AND b.payment_status = ''succeeded''
    AND b.net_price_rub > 0
  ON CONFLICT');

  v_def := pg_catalog.replace(v_def,
    'IF v_group.status = ''cancelled'' AND v_group.failure_reason = ''payment_timeout_10m|late_pass_purchase_review_required'' THEN RETURN ''late_pass_purchase_review_required''; END IF;',
    'IF v_group.status = ''cancelled'' AND v_group.failure_reason = ''payment_timeout_10m|late_pass_purchase_review_required'' THEN
    UPDATE public.discount_redemptions SET status = ''review_pending''
    WHERE payment_group_id = p_payment_group_id AND status = ''reserved'';
    RETURN ''late_pass_purchase_review_required'';
  END IF;');
  v_def := pg_catalog.replace(v_def,
    'IF v_group.status = ''cancelled'' AND v_group.failure_reason = ''payment_timeout_10m|late_success_refund_required'' THEN RETURN ''late_success_refund_required''; END IF;',
    'IF v_group.status = ''cancelled'' AND v_group.failure_reason = ''payment_timeout_10m|late_success_refund_required'' THEN
  UPDATE public.discount_redemptions SET status = ''review_pending''
  WHERE payment_group_id = p_payment_group_id AND status = ''reserved'';
  RETURN ''late_success_refund_required'';
END IF;');

  v_def := pg_catalog.replace(v_def,
    'WHERE id = p_payment_group_id;
      RETURN ''late_pass_purchase_review_required'';',
    'WHERE id = p_payment_group_id;
      UPDATE public.discount_redemptions SET status = ''review_pending''
      WHERE payment_group_id = p_payment_group_id AND status = ''reserved'';
      RETURN ''late_pass_purchase_review_required'';');
  v_def := pg_catalog.replace(v_def,
    'WHERE id = p_payment_group_id;
      RETURN ''late_success_refund_required'';',
    'WHERE id = p_payment_group_id;
      UPDATE public.discount_redemptions SET status = ''review_pending''
      WHERE payment_group_id = p_payment_group_id AND status = ''reserved'';
      RETURN ''late_success_refund_required'';');
  v_def := pg_catalog.replace(v_def,
    'WHERE purchase_payment_group_id = p_payment_group_id AND status = ''pending_payment'';
      RETURN ''late_pass_purchase_review_required'';',
    'WHERE purchase_payment_group_id = p_payment_group_id AND status = ''pending_payment'';
      UPDATE public.discount_redemptions SET status = ''review_pending''
      WHERE payment_group_id = p_payment_group_id AND status = ''reserved'';
      RETURN ''late_pass_purchase_review_required'';');
  v_def := pg_catalog.replace(v_def,
    'AND status = ''pending_payment'';
    RETURN ''late_success_refund_required'';',
    'AND status = ''pending_payment'';
    UPDATE public.discount_redemptions SET status = ''review_pending''
    WHERE payment_group_id = p_payment_group_id AND status = ''reserved'';
    RETURN ''late_success_refund_required'';');

  v_def := pg_catalog.replace(v_def,
    '    );
    RETURN ''pass_activated'';',
    '    );
    UPDATE public.discount_redemptions SET status = ''used''
    WHERE payment_group_id = p_payment_group_id AND status = ''reserved'';
    RETURN ''pass_activated'';');
  v_def := pg_catalog.replace(v_def,
    '    AND status = ''pending_payment'';

  RETURN ''confirmed_with_services'';',
    '    AND status = ''pending_payment'';

  UPDATE public.discount_redemptions SET status = ''used''
  WHERE payment_group_id = p_payment_group_id AND status = ''reserved'';

  RETURN ''confirmed_with_services'';');

  EXECUTE v_def;
END;
$$;

REVOKE ALL ON FUNCTION public.begin_payment_initialization(uuid,uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.apply_payment_group_success(uuid,text,integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.begin_payment_initialization(uuid,uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.apply_payment_group_success(uuid,text,integer) TO service_role;

NOTIFY pgrst, 'reload schema';
COMMIT;
