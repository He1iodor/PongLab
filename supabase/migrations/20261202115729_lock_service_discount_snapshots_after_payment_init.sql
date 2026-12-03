
BEGIN;

DO $$
DECLARE
  v_def text;
  v_old text;
  v_new text;
BEGIN
  v_def := pg_catalog.pg_get_functiondef(
    'public.prevent_service_snapshot_mutation()'::regprocedure
  );

  v_old := $old$
        AND NOT EXISTS (
          SELECT 1
          FROM public.booking_services bs
          JOIN public.booking_service_payment_allocations spa
            ON spa.booking_service_id = bs.id
          WHERE bs.service_group_id = OLD.id
        )
$old$;
  v_new := $new$
        AND NOT EXISTS (
          SELECT 1
          FROM public.booking_services bs
          JOIN public.booking_service_payment_allocations spa
            ON spa.booking_service_id = bs.id
          WHERE bs.service_group_id = OLD.id
        )
        AND NOT EXISTS (
          SELECT 1
          FROM public.booking_services bs
          JOIN public.bookings b ON b.id = bs.booking_id
          JOIN public.payment_groups pg ON pg.id = b.payment_group_id
          WHERE bs.service_group_id = OLD.id
            AND pg.payment_init_started_at IS NOT NULL
        )
$new$;

  IF pg_catalog.strpos(v_def, v_old) = 0 THEN
    RAISE EXCEPTION 'Could not locate service group discount mutation guard';
  END IF;
  v_def := pg_catalog.replace(v_def, v_old, v_new);

  v_old := $old$
        AND NOT EXISTS (
          SELECT 1
          FROM public.booking_service_payment_allocations spa
          WHERE spa.booking_service_id = OLD.id
        )
$old$;
  v_new := $new$
        AND NOT EXISTS (
          SELECT 1
          FROM public.booking_service_payment_allocations spa
          WHERE spa.booking_service_id = OLD.id
        )
        AND NOT EXISTS (
          SELECT 1
          FROM public.bookings b
          JOIN public.payment_groups pg ON pg.id = b.payment_group_id
          WHERE b.id = OLD.booking_id
            AND pg.payment_init_started_at IS NOT NULL
        )
$new$;

  IF pg_catalog.strpos(v_def, v_old) = 0 THEN
    RAISE EXCEPTION 'Could not locate booking service discount mutation guard';
  END IF;
  v_def := pg_catalog.replace(v_def, v_old, v_new);

  EXECUTE v_def;
END;
$$;

COMMIT;
