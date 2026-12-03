BEGIN;

ALTER TABLE public.bookings
  ADD COLUMN discount_amount_rub integer NOT NULL DEFAULT 0,
  ADD COLUMN net_price_rub integer GENERATED ALWAYS AS (price_rub - discount_amount_rub) STORED;
ALTER TABLE public.booking_service_groups
  ADD COLUMN discount_amount_rub integer NOT NULL DEFAULT 0,
  ADD COLUMN net_total_rub integer GENERATED ALWAYS AS (total_price_rub - discount_amount_rub) STORED;
ALTER TABLE public.booking_services
  ADD COLUMN discount_amount_rub integer NOT NULL DEFAULT 0,
  ADD COLUMN net_allocated_amount_rub integer GENERATED ALWAYS AS (allocated_amount_rub - discount_amount_rub) STORED;
ALTER TABLE public.user_passes
  ADD COLUMN discount_amount_rub integer NOT NULL DEFAULT 0,
  ADD COLUMN net_purchase_price_rub integer GENERATED ALWAYS AS (plan_price_rub_snapshot - discount_amount_rub) STORED;
ALTER TABLE public.booking_operations
  ADD COLUMN source_discount_amount_rub integer NOT NULL DEFAULT 0,
  ADD COLUMN target_discount_amount_rub integer NOT NULL DEFAULT 0,
  ADD COLUMN source_net_price_rub integer GENERATED ALWAYS AS (source_price_rub - source_discount_amount_rub) STORED,
  ADD COLUMN target_net_price_rub integer GENERATED ALWAYS AS (target_price_rub - target_discount_amount_rub) STORED;

ALTER TABLE public.bookings
  ADD CONSTRAINT bookings_discount_amount_rub_check
  CHECK (discount_amount_rub >= 0 AND discount_amount_rub <= price_rub);
ALTER TABLE public.booking_service_groups
  ADD CONSTRAINT booking_service_groups_discount_amount_rub_check
  CHECK (discount_amount_rub >= 0 AND discount_amount_rub <= total_price_rub);
ALTER TABLE public.booking_services
  ADD CONSTRAINT booking_services_discount_amount_rub_check
  CHECK (discount_amount_rub >= 0 AND discount_amount_rub <= allocated_amount_rub);
ALTER TABLE public.booking_services DROP CONSTRAINT booking_services_check;
ALTER TABLE public.booking_services
  ADD CONSTRAINT booking_services_check
  CHECK (refunded_amount_rub >= 0 AND refunded_amount_rub <= net_allocated_amount_rub);
ALTER TABLE public.user_passes
  ADD CONSTRAINT user_passes_discount_amount_rub_check
  CHECK (discount_amount_rub >= 0 AND discount_amount_rub <= plan_price_rub_snapshot);
ALTER TABLE public.booking_operations
  ADD CONSTRAINT booking_operations_source_discount_check
  CHECK (source_discount_amount_rub >= 0 AND
    (source_price_rub IS NULL OR source_discount_amount_rub <= source_price_rub)),
  ADD CONSTRAINT booking_operations_target_discount_check
  CHECK (target_discount_amount_rub >= 0 AND
    (target_price_rub IS NULL OR target_discount_amount_rub <= target_price_rub));

CREATE TABLE public.discount_campaigns (
  id uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  name text NOT NULL CHECK (pg_catalog.length(pg_catalog.btrim(name)) BETWEEN 1 AND 120),
  campaign_type text NOT NULL CHECK (campaign_type IN ('automatic', 'promo')),
  discount_type text NOT NULL CHECK (discount_type IN ('percent', 'fixed')),
  discount_value integer NOT NULL CHECK (
    (discount_type = 'percent' AND discount_value BETWEEN 1 AND 100)
    OR (discount_type = 'fixed' AND discount_value > 0)
  ),
  max_discount_rub integer NULL CHECK (max_discount_rub IS NULL OR max_discount_rub > 0),
  min_order_rub integer NOT NULL DEFAULT 0 CHECK (min_order_rub >= 0),
  global_usage_limit integer NULL CHECK (global_usage_limit IS NULL OR global_usage_limit > 0),
  per_user_usage_limit integer NULL CHECK (per_user_usage_limit IS NULL OR per_user_usage_limit > 0),
  active_from timestamptz NULL,
  active_until timestamptz NULL,
  display_timezone text NULL CHECK (
    display_timezone IS NULL OR pg_catalog.length(pg_catalog.btrim(display_timezone)) BETWEEN 1 AND 64
  ),
  is_active boolean NOT NULL DEFAULT true,
  created_by uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  CHECK (active_from IS NULL OR active_until IS NULL OR active_until > active_from)
);
CREATE INDEX discount_campaigns_active_window_idx
  ON public.discount_campaigns (campaign_type, is_active, active_from, active_until);

CREATE TABLE public.discount_campaign_scopes (
  id uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  campaign_id uuid NOT NULL REFERENCES public.discount_campaigns(id) ON DELETE CASCADE,
  item_type text NOT NULL CHECK (item_type IN ('booking', 'service', 'pass_purchase')),
  city_id uuid NULL REFERENCES public.cities(id) ON DELETE RESTRICT,
  studio_id uuid NULL REFERENCES public.studios(id) ON DELETE RESTRICT,
  studio_service_id uuid NULL REFERENCES public.studio_services(id) ON DELETE RESTRICT,
  service_key text NULL,
  pass_plan_id uuid NULL REFERENCES public.pass_plans(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  CHECK (
    (item_type = 'booking' AND studio_service_id IS NULL AND service_key IS NULL AND pass_plan_id IS NULL)
    OR (item_type = 'service' AND pass_plan_id IS NULL)
    OR (item_type = 'pass_purchase' AND studio_id IS NULL
        AND studio_service_id IS NULL AND service_key IS NULL)
  )
);
CREATE INDEX discount_campaign_scopes_campaign_item_idx
  ON public.discount_campaign_scopes (campaign_id, item_type);
CREATE INDEX discount_campaign_scopes_location_idx
  ON public.discount_campaign_scopes (city_id, studio_id, item_type);

CREATE TABLE public.discount_codes (
  id uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  campaign_id uuid NOT NULL REFERENCES public.discount_campaigns(id) ON DELETE RESTRICT,
  display_code text NOT NULL CHECK (pg_catalog.length(pg_catalog.btrim(display_code)) BETWEEN 3 AND 64),
  normalized_code text GENERATED ALWAYS AS (pg_catalog.upper(pg_catalog.btrim(display_code))) STORED,
  assigned_user_id uuid NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  usage_limit integer NULL CHECK (usage_limit IS NULL OR usage_limit > 0),
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  UNIQUE (normalized_code)
);
CREATE INDEX discount_codes_campaign_idx ON public.discount_codes (campaign_id, is_active);
CREATE INDEX discount_codes_assigned_user_idx ON public.discount_codes (assigned_user_id)
  WHERE assigned_user_id IS NOT NULL;

CREATE TABLE public.discount_redemptions (
  id uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  campaign_id uuid NOT NULL REFERENCES public.discount_campaigns(id) ON DELETE RESTRICT,
  code_id uuid NULL REFERENCES public.discount_codes(id) ON DELETE RESTRICT,
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  payment_group_id uuid NULL REFERENCES public.payment_groups(id) ON DELETE SET NULL,
  order_type text NOT NULL CHECK (order_type IN ('booking_services', 'pass_purchase')),
  request_key text NOT NULL CHECK (pg_catalog.length(pg_catalog.btrim(request_key)) BETWEEN 1 AND 200),
  status text NOT NULL DEFAULT 'reserved'
    CHECK (status IN ('reserved', 'used', 'released', 'restored', 'review_pending')),
  campaign_name_snapshot text NOT NULL,
  discount_type_snapshot text NOT NULL CHECK (discount_type_snapshot IN ('percent', 'fixed')),
  discount_value_snapshot integer NOT NULL CHECK (discount_value_snapshot > 0),
  requested_promo_code_snapshot text NULL,
  applied_promo_code_snapshot text NULL,
  gross_total_rub integer NOT NULL CHECK (gross_total_rub > 0),
  discount_total_rub integer NOT NULL CHECK (discount_total_rub > 0 AND discount_total_rub <= gross_total_rub),
  net_total_rub integer GENERATED ALWAYS AS (gross_total_rub - discount_total_rub) STORED,
  reserved_until timestamptz NULL,
  reserved_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  used_at timestamptz NULL,
  released_at timestamptz NULL,
  review_pending_at timestamptz NULL,
  restored_at timestamptz NULL,
  reviewed_by uuid NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  reviewed_at timestamptz NULL,
  review_resolution text NULL CHECK (
    review_resolution IS NULL OR review_resolution IN ('full_refund_confirmed', 'kept_used')
  ),
  review_provider_refund_id text NULL,
  review_provider_refund_amount_rub integer NULL
    CHECK (review_provider_refund_amount_rub IS NULL OR review_provider_refund_amount_rub > 0),
  review_note text NULL CHECK (review_note IS NULL OR pg_catalog.length(review_note) <= 2000),
  created_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  UNIQUE (user_id, request_key)
);
CREATE UNIQUE INDEX discount_redemptions_payment_group_uidx
  ON public.discount_redemptions (payment_group_id) WHERE payment_group_id IS NOT NULL;
CREATE INDEX discount_redemptions_campaign_status_idx
  ON public.discount_redemptions (campaign_id, status);
CREATE INDEX discount_redemptions_user_campaign_status_idx
  ON public.discount_redemptions (user_id, campaign_id, status);
CREATE INDEX discount_redemptions_code_status_idx
  ON public.discount_redemptions (code_id, status) WHERE code_id IS NOT NULL;

CREATE TABLE public.discount_redemption_items (
  id uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  redemption_id uuid NOT NULL REFERENCES public.discount_redemptions(id) ON DELETE CASCADE,
  item_type text NOT NULL CHECK (item_type IN ('booking', 'service', 'pass_purchase')),
  booking_id uuid NULL REFERENCES public.bookings(id) ON DELETE RESTRICT,
  booking_service_id uuid NULL REFERENCES public.booking_services(id) ON DELETE RESTRICT,
  pass_plan_id uuid NULL REFERENCES public.pass_plans(id) ON DELETE RESTRICT,
  user_pass_id uuid NULL REFERENCES public.user_passes(id) ON DELETE RESTRICT,
  item_name_snapshot text NULL CHECK (item_name_snapshot IS NULL OR pg_catalog.length(item_name_snapshot) <= 200),
  gross_amount_rub integer NOT NULL CHECK (gross_amount_rub > 0),
  discount_amount_rub integer NOT NULL CHECK (discount_amount_rub >= 0 AND discount_amount_rub <= gross_amount_rub),
  net_amount_rub integer GENERATED ALWAYS AS (gross_amount_rub - discount_amount_rub) STORED,
  created_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  CHECK (
    (item_type = 'booking' AND booking_id IS NOT NULL AND booking_service_id IS NULL
      AND pass_plan_id IS NULL AND user_pass_id IS NULL)
    OR (item_type = 'service' AND booking_id IS NULL AND booking_service_id IS NOT NULL
      AND pass_plan_id IS NULL AND user_pass_id IS NULL)
    OR (item_type = 'pass_purchase' AND booking_id IS NULL AND booking_service_id IS NULL
      AND pass_plan_id IS NOT NULL AND user_pass_id IS NOT NULL)
  )
);
CREATE INDEX discount_redemption_items_redemption_idx ON public.discount_redemption_items (redemption_id);
CREATE INDEX discount_redemption_items_booking_idx ON public.discount_redemption_items (booking_id)
  WHERE booking_id IS NOT NULL;
CREATE INDEX discount_redemption_items_service_idx ON public.discount_redemption_items (booking_service_id)
  WHERE booking_service_id IS NOT NULL;
CREATE INDEX discount_redemption_items_pass_idx ON public.discount_redemption_items (user_pass_id)
  WHERE user_pass_id IS NOT NULL;

ALTER TABLE public.discount_campaigns ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.discount_campaign_scopes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.discount_codes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.discount_redemptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.discount_redemption_items ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.discount_campaigns, public.discount_campaign_scopes,
  public.discount_codes, public.discount_redemptions, public.discount_redemption_items
FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.discount_campaigns,
  public.discount_campaign_scopes, public.discount_codes,
  public.discount_redemptions, public.discount_redemption_items TO service_role;

NOTIFY pgrst, 'reload schema';
COMMIT;
