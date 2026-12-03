
BEGIN;

CREATE OR REPLACE FUNCTION public.validate_discount_campaign_scope()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_studio_city_id uuid;
  v_service_studio_id uuid;
  v_service_key text;
  v_plan_city_id uuid;
BEGIN
  IF NEW.studio_id IS NOT NULL THEN
    SELECT s.city_id INTO v_studio_city_id
    FROM public.studios s
    WHERE s.id = NEW.studio_id;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Discount scope studio does not exist';
    END IF;

    IF NEW.city_id IS NOT NULL
       AND v_studio_city_id IS NOT NULL
       AND NEW.city_id IS DISTINCT FROM v_studio_city_id THEN
      RAISE EXCEPTION 'Discount scope city does not match studio';
    END IF;

    NEW.city_id := COALESCE(NEW.city_id, v_studio_city_id);
  END IF;

  IF NEW.studio_service_id IS NOT NULL THEN
    SELECT ss.studio_id, ss.service_key
    INTO v_service_studio_id, v_service_key
    FROM public.studio_services ss
    WHERE ss.id = NEW.studio_service_id;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Discount scope service does not exist';
    END IF;

    IF NEW.studio_id IS NOT NULL
       AND NEW.studio_id IS DISTINCT FROM v_service_studio_id THEN
      RAISE EXCEPTION 'Discount scope service does not belong to selected studio';
    END IF;

    IF NEW.service_key IS NOT NULL
       AND NEW.service_key IS DISTINCT FROM v_service_key THEN
      RAISE EXCEPTION 'Discount scope service key does not match service';
    END IF;

    NEW.studio_id := COALESCE(NEW.studio_id, v_service_studio_id);

    SELECT s.city_id INTO v_studio_city_id
    FROM public.studios s
    WHERE s.id = v_service_studio_id;

    IF NEW.city_id IS NOT NULL
       AND v_studio_city_id IS NOT NULL
       AND NEW.city_id IS DISTINCT FROM v_studio_city_id THEN
      RAISE EXCEPTION 'Discount scope city does not match service studio';
    END IF;

    NEW.city_id := COALESCE(NEW.city_id, v_studio_city_id);
  END IF;

  IF NEW.pass_plan_id IS NOT NULL THEN
    SELECT pp.city_id INTO v_plan_city_id
    FROM public.pass_plans pp
    WHERE pp.id = NEW.pass_plan_id;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Discount scope pass plan does not exist';
    END IF;

    IF NEW.city_id IS NOT NULL
       AND NEW.city_id IS DISTINCT FROM v_plan_city_id THEN
      RAISE EXCEPTION 'Discount scope city does not match pass plan';
    END IF;

    NEW.city_id := COALESCE(NEW.city_id, v_plan_city_id);
  END IF;

  RETURN NEW;
END;
$function$;

CREATE TRIGGER discount_campaign_scopes_validate
BEFORE INSERT OR UPDATE ON public.discount_campaign_scopes
FOR EACH ROW EXECUTE FUNCTION public.validate_discount_campaign_scope();

CREATE OR REPLACE FUNCTION public.guard_discount_redemption_state()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status NOT IN ('reserved', 'used') THEN
      RAISE EXCEPTION 'Invalid initial discount redemption state';
    END IF;

    IF NEW.status = 'reserved' THEN
      NEW.reserved_at := COALESCE(NEW.reserved_at, pg_catalog.clock_timestamp());
    ELSE
      NEW.used_at := COALESCE(NEW.used_at, pg_catalog.clock_timestamp());
    END IF;

    NEW.updated_at := pg_catalog.clock_timestamp();
    RETURN NEW;
  END IF;

  IF NEW.status IS DISTINCT FROM OLD.status THEN
    IF NOT (
      (OLD.status = 'reserved' AND NEW.status IN ('used', 'released', 'review_pending'))
      OR (OLD.status = 'used' AND NEW.status = 'restored')
      OR (OLD.status = 'review_pending' AND NEW.status IN ('used', 'restored'))
    ) THEN
      RAISE EXCEPTION 'Invalid discount redemption state transition';
    END IF;

    IF NEW.status = 'used' THEN
      NEW.used_at := COALESCE(NEW.used_at, pg_catalog.clock_timestamp());
    ELSIF NEW.status = 'released' THEN
      NEW.released_at := COALESCE(NEW.released_at, pg_catalog.clock_timestamp());
    ELSIF NEW.status = 'review_pending' THEN
      NEW.review_pending_at := COALESCE(NEW.review_pending_at, pg_catalog.clock_timestamp());
    ELSIF NEW.status = 'restored' THEN
      NEW.restored_at := COALESCE(NEW.restored_at, pg_catalog.clock_timestamp());
    END IF;
  END IF;

  NEW.updated_at := pg_catalog.clock_timestamp();
  RETURN NEW;
END;
$function$;

CREATE TRIGGER discount_redemptions_state_guard
BEFORE INSERT OR UPDATE OF status ON public.discount_redemptions
FOR EACH ROW EXECUTE FUNCTION public.guard_discount_redemption_state();

CREATE OR REPLACE FUNCTION public.check_booking_service_group_totals()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
    v_group_id uuid;
    v_expected_count integer;
    v_expected_total integer;
    v_expected_discount integer;
    v_unit_price integer;
    v_charge_mode text;
    v_actual_count bigint;
    v_actual_total bigint;
    v_actual_discount bigint;
    v_invalid_allocation_count bigint;
BEGIN
    IF TG_TABLE_NAME = 'booking_service_groups' THEN
        IF TG_OP = 'DELETE' THEN
            RETURN NULL;
        END IF;
        v_group_id := NEW.id;
    ELSE
        IF TG_OP = 'DELETE' THEN
            v_group_id := OLD.service_group_id;
        ELSE
            v_group_id := NEW.service_group_id;
        END IF;
    END IF;

    SELECT
        slot_count,
        total_price_rub,
        discount_amount_rub,
        unit_price_rub_snapshot,
        charge_mode_snapshot
    INTO
        v_expected_count,
        v_expected_total,
        v_expected_discount,
        v_unit_price,
        v_charge_mode
    FROM public.booking_service_groups
    WHERE id = v_group_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RETURN NULL;
    END IF;

    SELECT
        count(*),
        COALESCE(sum(allocated_amount_rub), 0),
        COALESCE(sum(discount_amount_rub), 0),
        count(*) FILTER (
            WHERE slot_ordinal < 1
               OR slot_ordinal > v_expected_count
               OR allocated_amount_rub <> CASE v_charge_mode
                    WHEN 'per_slot' THEN v_unit_price
                    WHEN 'per_group' THEN
                        (v_expected_total / v_expected_count)
                        + CASE
                            WHEN slot_ordinal <= mod(v_expected_total, v_expected_count)
                            THEN 1 ELSE 0
                          END
                  END
        )
    INTO
        v_actual_count,
        v_actual_total,
        v_actual_discount,
        v_invalid_allocation_count
    FROM public.booking_services
    WHERE service_group_id = v_group_id;

    IF v_actual_count <> v_expected_count THEN
        RAISE EXCEPTION
            'Service group % expects % slots, but has % allocations',
            v_group_id, v_expected_count, v_actual_count
            USING ERRCODE = '23514';
    END IF;

    IF v_actual_total <> v_expected_total THEN
        RAISE EXCEPTION
            'Service group % total is %, but allocated amount is %',
            v_group_id, v_expected_total, v_actual_total
            USING ERRCODE = '23514';
    END IF;

    IF v_actual_discount <> v_expected_discount THEN
        RAISE EXCEPTION
            'Service group % discount is %, but allocated discount is %',
            v_group_id, v_expected_discount, v_actual_discount
            USING ERRCODE = '23514';
    END IF;

    IF v_invalid_allocation_count > 0 THEN
        RAISE EXCEPTION
            'Service group % has invalid slot ordinals or allocated amounts',
            v_group_id
            USING ERRCODE = '23514';
    END IF;

    RETURN NULL;
END;
$function$;

CREATE OR REPLACE FUNCTION public.prevent_service_snapshot_mutation()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_discount_change_allowed boolean := false;
BEGIN
  IF TG_TABLE_NAME = 'booking_service_groups' THEN
    IF ROW(
      OLD.user_id, OLD.studio_service_id, OLD.service_key, OLD.title_snapshot,
      OLD.description_snapshot, OLD.charge_mode_snapshot,
      OLD.unit_price_rub_snapshot, OLD.slot_count, OLD.total_price_rub,
      OLD.service_snapshot
    ) IS DISTINCT FROM ROW(
      NEW.user_id, NEW.studio_service_id, NEW.service_key, NEW.title_snapshot,
      NEW.description_snapshot, NEW.charge_mode_snapshot,
      NEW.unit_price_rub_snapshot, NEW.slot_count, NEW.total_price_rub,
      NEW.service_snapshot
    ) THEN
      RAISE EXCEPTION 'Service group snapshot fields are immutable';
    END IF;

    IF OLD.discount_amount_rub IS DISTINCT FROM NEW.discount_amount_rub THEN
      SELECT
        OLD.discount_amount_rub = 0
        AND OLD.status = 'pending_payment'
        AND NEW.status = 'pending_payment'
        AND NOT EXISTS (
          SELECT 1
          FROM public.booking_services bs
          JOIN public.booking_service_payment_allocations spa
            ON spa.booking_service_id = bs.id
          WHERE bs.service_group_id = OLD.id
        )
      INTO v_discount_change_allowed;

      IF NOT COALESCE(v_discount_change_allowed, false) THEN
        RAISE EXCEPTION 'Service group discount snapshot is immutable';
      END IF;
    END IF;

  ELSIF TG_TABLE_NAME = 'booking_services' THEN
    IF ROW(
      OLD.service_group_id, OLD.booking_id, OLD.slot_ordinal, OLD.allocated_amount_rub
    ) IS DISTINCT FROM ROW(
      NEW.service_group_id, NEW.booking_id, NEW.slot_ordinal, NEW.allocated_amount_rub
    ) THEN
      RAISE EXCEPTION 'Booking service allocation fields are immutable';
    END IF;

    IF OLD.discount_amount_rub IS DISTINCT FROM NEW.discount_amount_rub THEN
      SELECT
        OLD.discount_amount_rub = 0
        AND OLD.status = 'pending_payment'
        AND NEW.status = 'pending_payment'
        AND NOT EXISTS (
          SELECT 1
          FROM public.booking_service_payment_allocations spa
          WHERE spa.booking_service_id = OLD.id
        )
      INTO v_discount_change_allowed;

      IF NOT COALESCE(v_discount_change_allowed, false) THEN
        RAISE EXCEPTION 'Booking service discount snapshot is immutable';
      END IF;
    END IF;
  END IF;

  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION public.sync_booking_service_refund_totals()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
BEGIN
    IF OLD.status = 'succeeded' OR NEW.status = 'succeeded' THEN
        UPDATE public.booking_services bs
        SET
            refunded_amount_rub = totals.refunded_amount,
            status = CASE
                WHEN bs.status = 'cancelled' THEN 'cancelled'
                WHEN totals.refunded_amount >= bs.net_allocated_amount_rub THEN 'refunded'
                WHEN totals.refunded_amount > 0 THEN 'partially_refunded'
                WHEN bs.status IN ('refunded', 'partially_refunded') THEN 'active'
                ELSE bs.status
            END,
            updated_at = pg_catalog.clock_timestamp()
        FROM (
            SELECT
                bspa.booking_service_id,
                COALESCE(
                    sum(pra.amount_rub) FILTER (WHERE pr.status = 'succeeded'),
                    0
                )::integer AS refunded_amount
            FROM public.payment_refund_allocations pra
            JOIN public.booking_service_payment_allocations bspa
              ON bspa.id = pra.booking_service_payment_allocation_id
            JOIN public.payment_refunds pr ON pr.id = pra.payment_refund_id
            WHERE bspa.booking_service_id IN (
                SELECT DISTINCT bspa2.booking_service_id
                FROM public.payment_refund_allocations pra2
                JOIN public.booking_service_payment_allocations bspa2
                  ON bspa2.id = pra2.booking_service_payment_allocation_id
                WHERE pra2.payment_refund_id = NEW.id
            )
            GROUP BY bspa.booking_service_id
        ) totals
        WHERE bs.id = totals.booking_service_id;
    END IF;

    RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION public.validate_payment_refund_allocation()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
    v_refund public.payment_refunds%ROWTYPE;
    v_service_payment public.booking_service_payment_allocations%ROWTYPE;
    v_booking_service public.booking_services%ROWTYPE;
    v_refund_allocated bigint;
    v_service_allocated bigint;
BEGIN
    SELECT * INTO v_refund
    FROM public.payment_refunds
    WHERE id = NEW.payment_refund_id
    FOR UPDATE;

    IF NOT FOUND THEN RAISE EXCEPTION 'Payment refund does not exist'; END IF;
    IF v_refund.status <> 'pending' THEN
      RAISE EXCEPTION 'Service allocations can only be attached to pending refunds';
    END IF;

    SELECT * INTO v_service_payment
    FROM public.booking_service_payment_allocations
    WHERE id = NEW.booking_service_payment_allocation_id;

    IF NOT FOUND THEN RAISE EXCEPTION 'Service payment allocation does not exist'; END IF;

    SELECT * INTO v_booking_service
    FROM public.booking_services
    WHERE id = v_service_payment.booking_service_id
    FOR UPDATE;

    IF NOT FOUND THEN RAISE EXCEPTION 'Booking service allocation does not exist'; END IF;

    IF v_refund.payment_group_id <> v_service_payment.payment_group_id THEN
      RAISE EXCEPTION 'Refund and service payment allocation belong to different payment groups';
    END IF;

    SELECT COALESCE(sum(amount_rub), 0)
    INTO v_refund_allocated
    FROM public.payment_refund_allocations
    WHERE payment_refund_id = NEW.payment_refund_id;

    IF v_refund_allocated + NEW.amount_rub > v_refund.amount_rub THEN
      RAISE EXCEPTION 'Service refund allocations exceed provider refund amount';
    END IF;

    SELECT COALESCE(sum(a.amount_rub), 0)
    INTO v_service_allocated
    FROM public.payment_refund_allocations a
    JOIN public.booking_service_payment_allocations spa
      ON spa.id = a.booking_service_payment_allocation_id
    JOIN public.payment_refunds r ON r.id = a.payment_refund_id
    WHERE spa.booking_service_id = v_booking_service.id
      AND r.status IN ('pending', 'succeeded');

    IF v_service_allocated + NEW.amount_rub > v_booking_service.net_allocated_amount_rub THEN
      RAISE EXCEPTION 'Service refunds exceed the amount allocated to this service slot';
    END IF;

    RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION public.validate_discount_campaign_scope() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.guard_discount_redemption_state() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.check_booking_service_group_totals() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.prevent_service_snapshot_mutation() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.sync_booking_service_refund_totals() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.validate_payment_refund_allocation() FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.validate_discount_campaign_scope() TO service_role;
GRANT EXECUTE ON FUNCTION public.guard_discount_redemption_state() TO service_role;
GRANT EXECUTE ON FUNCTION public.check_booking_service_group_totals() TO service_role;
GRANT EXECUTE ON FUNCTION public.prevent_service_snapshot_mutation() TO service_role;
GRANT EXECUTE ON FUNCTION public.sync_booking_service_refund_totals() TO service_role;
GRANT EXECUTE ON FUNCTION public.validate_payment_refund_allocation() TO service_role;

NOTIFY pgrst, 'reload schema';
COMMIT;
