
BEGIN;

DO $$
DECLARE
  v_def text;
  v_old text;
  v_new text;
BEGIN
  v_def := pg_catalog.pg_get_functiondef(
    'public.validate_discount_campaign_scope()'::regprocedure
  );
  v_old := '  RETURN NEW;
END;';
  v_new := $body$
  IF NEW.item_type = 'service' AND NEW.service_key IS NOT NULL THEN
    IF NOT EXISTS (
      SELECT 1
      FROM public.studio_services ss
      JOIN public.studios s ON s.id = ss.studio_id
      WHERE ss.service_key = NEW.service_key
        AND (NEW.studio_id IS NULL OR ss.studio_id = NEW.studio_id)
        AND (NEW.city_id IS NULL OR s.city_id = NEW.city_id)
    ) THEN
      RAISE EXCEPTION 'Discount scope service key does not exist in selected location';
    END IF;
  END IF;

  RETURN NEW;
END;
$body$;
  IF pg_catalog.strpos(v_def, v_old) = 0 THEN
    RAISE EXCEPTION 'Could not locate discount scope validation return';
  END IF;
  v_def := pg_catalog.replace(v_def, v_old, v_new);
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
  v_def := pg_catalog.replace(v_def,
    '-- Compare gross allocation amounts with the original booking price.
    -- Net balances decrease as each partial provider refund succeeds, while
    -- the source booking deliberately remains unchanged until every refund
    -- belonging to this transfer has succeeded.',
    '-- Payment allocations store the net amounts actually collected.
    -- The source booking remains unchanged until every required refund
    -- belonging to this transfer has succeeded.');
  EXECUTE v_def;
END;
$$;

COMMIT;
