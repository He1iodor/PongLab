
BEGIN;

DO $$
DECLARE
  v_def text;
  v_old text;
  v_new text;
BEGIN
  v_def := pg_catalog.pg_get_functiondef(
    'public.apply_payment_group_failure(uuid,text,text,text)'::regprocedure
  );
  v_old := $old$
  IF v_group.failure_reason = 'payment_timeout_10m|late_pass_purchase_review_required' THEN
    UPDATE public.discount_redemptions SET status = 'review_pending'
    WHERE payment_group_id = p_payment_group_id AND status = 'reserved';
    RETURN 'late_pass_purchase_review_required';
  END IF;

  IF v_group.failure_reason = 'payment_timeout_10m|late_success_refund_required' THEN
    UPDATE public.discount_redemptions SET status = 'review_pending'
    WHERE payment_group_id = p_payment_group_id AND status = 'reserved';
    RETURN 'late_success_refund_required';
  END IF;

  IF v_group.status = 'succeeded' THEN RETURN 'already_paid'; END IF;
  IF v_group.status = 'refunded' THEN RETURN 'already_refunded'; END IF;
$old$;
  v_new := $new$
  IF v_group.status = 'succeeded' THEN RETURN 'already_paid'; END IF;
  IF v_group.status = 'refunded' THEN RETURN 'already_refunded'; END IF;

  IF v_group.failure_reason = 'payment_timeout_10m|late_pass_purchase_review_required' THEN
    UPDATE public.discount_redemptions SET status = 'review_pending'
    WHERE payment_group_id = p_payment_group_id AND status = 'reserved';
    RETURN 'late_pass_purchase_review_required';
  END IF;

  IF v_group.failure_reason = 'payment_timeout_10m|late_success_refund_required' THEN
    UPDATE public.discount_redemptions SET status = 'review_pending'
    WHERE payment_group_id = p_payment_group_id AND status = 'reserved';
    RETURN 'late_success_refund_required';
  END IF;
$new$;

  IF pg_catalog.strpos(v_def, v_old) = 0 THEN
    RAISE EXCEPTION 'Could not locate failure state ordering';
  END IF;

  v_def := pg_catalog.replace(v_def, v_old, v_new);
  EXECUTE v_def;
END;
$$;

COMMIT;
