
BEGIN;

DO $$
DECLARE
  v_def text;
BEGIN
  v_def := pg_catalog.pg_get_functiondef(
    'public.prepare_customer_booking_transfer_auto(uuid,uuid,uuid,timestamptz,text)'::regprocedure
  );

  IF pg_catalog.strpos(v_def, '  v_target_price integer;') = 0
     OR pg_catalog.strpos(v_def, '  v_difference := v_target_price - v_booking.price_rub;') = 0
     OR pg_catalog.strpos(v_def, 'target_end_at, source_price_rub,
    target_price_rub, price_difference_rub') = 0
     OR pg_catalog.strpos(v_def, 'v_booking.price_rub, v_target_price, v_difference') = 0 THEN
    RAISE EXCEPTION 'Could not locate transfer preparation discount points';
  END IF;

  v_def := pg_catalog.replace(v_def,
    '  v_target_price integer;',
    '  v_target_price integer;
  v_target_discount integer;');

  v_def := pg_catalog.replace(v_def,
    '  v_difference := v_target_price - v_booking.price_rub;',
    '  v_target_discount := LEAST(v_booking.discount_amount_rub, v_target_price);
  v_difference := (v_target_price - v_target_discount) - v_booking.net_price_rub;');

  v_def := pg_catalog.replace(v_def,
    'target_end_at, source_price_rub,
    target_price_rub, price_difference_rub',
    'target_end_at, source_price_rub, source_discount_amount_rub,
    target_price_rub, target_discount_amount_rub, price_difference_rub');

  v_def := pg_catalog.replace(v_def,
    'v_booking.price_rub, v_target_price, v_difference',
    'v_booking.price_rub, v_booking.discount_amount_rub,
    v_target_price, v_target_discount, v_difference');

  v_def := pg_catalog.replace(v_def,
    '        price_rub = v_target_price,
        updated_at = v_now',
    '        price_rub = v_target_price,
        discount_amount_rub = v_target_discount,
        updated_at = v_now');

  EXECUTE v_def;
END;
$$;

DO $$
DECLARE
  v_def text;
BEGIN
  v_def := pg_catalog.pg_get_functiondef(
    'public.prepare_customer_booking_transfer_refunds(uuid,uuid)'::regprocedure
  );

  IF pg_catalog.strpos(v_def, 'v_operation.source_price_rub - v_operation.target_price_rub') = 0
     OR pg_catalog.strpos(v_def, 'v_available_allocation <> v_booking.price_rub') = 0
     OR pg_catalog.strpos(v_def, 'v_booking.price_rub <> v_operation.source_price_rub') = 0 THEN
    RAISE EXCEPTION 'Could not locate transfer refund preparation net checks';
  END IF;

  v_def := pg_catalog.replace(v_def,
    'v_operation.source_price_rub - v_operation.target_price_rub',
    'v_operation.source_net_price_rub - v_operation.target_net_price_rub');

  v_def := pg_catalog.replace(v_def,
    'v_available_allocation <> v_booking.price_rub',
    'v_available_allocation <> v_booking.net_price_rub');

  v_def := pg_catalog.replace(v_def,
    'OR v_booking.price_rub <> v_operation.source_price_rub',
    'OR v_booking.price_rub <> v_operation.source_price_rub
       OR v_booking.discount_amount_rub <> v_operation.source_discount_amount_rub');

  EXECUTE v_def;
END;
$$;

DO $$
DECLARE
  v_def text;
BEGIN
  v_def := pg_catalog.pg_get_functiondef(
    'public.finalize_customer_booking_transfer_refund(uuid,text,text,jsonb)'::regprocedure
  );

  IF pg_catalog.strpos(v_def, 'v_operation.source_price_rub - v_operation.target_price_rub') = 0
     OR pg_catalog.strpos(v_def, 'v_booking.price_rub <> v_operation.source_price_rub') = 0
     OR pg_catalog.strpos(v_def, 'price_rub = v_operation.target_price_rub') = 0 THEN
    RAISE EXCEPTION 'Could not locate transfer refund finalization net checks';
  END IF;

  v_def := pg_catalog.replace(v_def,
    'v_operation.source_price_rub - v_operation.target_price_rub',
    'v_operation.source_net_price_rub - v_operation.target_net_price_rub');

  v_def := pg_catalog.replace(v_def,
    'OR v_booking.price_rub <> v_operation.source_price_rub',
    'OR v_booking.price_rub <> v_operation.source_price_rub
       OR v_booking.discount_amount_rub <> v_operation.source_discount_amount_rub');

  v_def := pg_catalog.replace(v_def,
    '        price_rub = v_operation.target_price_rub,
        updated_at = v_now',
    '        price_rub = v_operation.target_price_rub,
        discount_amount_rub = v_operation.target_discount_amount_rub,
        updated_at = v_now');

  EXECUTE v_def;
END;
$$;

DO $$
DECLARE
  v_def text;
  v_split integer;
  v_prefix text;
  v_suffix text;
BEGIN
  v_def := pg_catalog.pg_get_functiondef(
    'public.apply_payment_group_success_cash_legacy(uuid,text,integer)'::regprocedure
  );

  v_split := pg_catalog.strpos(v_def, '-- Existing transfer branch remains unchanged.');
  IF v_split = 0 THEN
    RAISE EXCEPTION 'Could not locate transfer branch in legacy payment success';
  END IF;

  v_prefix := pg_catalog.left(v_def, v_split - 1);
  v_suffix := pg_catalog.substr(v_def, v_split);

  IF pg_catalog.strpos(v_suffix, 'v_transfer.target_price_rub - v_transfer.source_price_rub') = 0
     OR pg_catalog.strpos(v_suffix, 'v_source_booking.price_rub <> v_transfer.source_price_rub') = 0
     OR pg_catalog.strpos(v_suffix, 'price_rub = v_transfer.target_price_rub') = 0 THEN
    RAISE EXCEPTION 'Could not locate transfer payment success net checks';
  END IF;

  v_suffix := pg_catalog.replace(v_suffix,
    'v_transfer.target_price_rub - v_transfer.source_price_rub',
    'v_transfer.target_net_price_rub - v_transfer.source_net_price_rub');

  v_suffix := pg_catalog.replace(v_suffix,
    'OR v_source_booking.price_rub <> v_transfer.source_price_rub',
    'OR v_source_booking.price_rub <> v_transfer.source_price_rub
       OR v_source_booking.discount_amount_rub <> v_transfer.source_discount_amount_rub');

  v_suffix := pg_catalog.replace(v_suffix,
    '        price_rub = v_transfer.target_price_rub,
        updated_at = v_now',
    '        price_rub = v_transfer.target_price_rub,
        discount_amount_rub = v_transfer.target_discount_amount_rub,
        updated_at = v_now');

  EXECUTE v_prefix || v_suffix;
END;
$$;

REVOKE ALL ON FUNCTION public.prepare_customer_booking_transfer_auto(uuid,uuid,uuid,timestamptz,text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.prepare_customer_booking_transfer_refunds(uuid,uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.finalize_customer_booking_transfer_refund(uuid,text,text,jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.apply_payment_group_success_cash_legacy(uuid,text,integer) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.prepare_customer_booking_transfer_auto(uuid,uuid,uuid,timestamptz,text) TO service_role;
GRANT EXECUTE ON FUNCTION public.prepare_customer_booking_transfer_refunds(uuid,uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.finalize_customer_booking_transfer_refund(uuid,text,text,jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.apply_payment_group_success_cash_legacy(uuid,text,integer) TO service_role;

NOTIFY pgrst, 'reload schema';
COMMIT;
