import { NextRequest, NextResponse } from "next/server";
import { requirePlatformPermission } from "@/app/lib/admin-auth";
import { isTrustedOrigin } from "@/lib/security/origin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function response(body: unknown, status = 200) {
  return NextResponse.json(body, {
    status,
    headers: { "Cache-Control": "no-store" },
  });
}

function getConfig() {
  const url = process.env.SUPABASE_URL?.replace(/\/+$/, "");
  const key = process.env.SUPABASE_SECRET_KEY;
  return url && key ? { url, key } : null;
}

function isUuid(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
      value,
    )
  );
}

async function selectRows<T>(
  table: string,
  params: Record<string, string>,
): Promise<T[]> {
  const config = getConfig();
  if (!config) throw new Error("Supabase configuration is unavailable.");

  const target = new URL(`${config.url}/rest/v1/${table}`);
  for (const [key, value] of Object.entries(params)) {
    target.searchParams.set(key, value);
  }

  const result = await fetch(target, {
    headers: {
      apikey: config.key,
      Authorization: `Bearer ${config.key}`,
    },
    cache: "no-store",
    signal: AbortSignal.timeout(15000),
  });

  if (!result.ok) {
    throw new Error(`Supabase ${table} lookup failed (${result.status}).`);
  }

  const data: unknown = await result.json();
  if (!Array.isArray(data)) {
    throw new Error(`Supabase ${table} returned an invalid result.`);
  }

  return data as T[];
}

async function callRpc<T>(
  name: string,
  args: Record<string, unknown>,
): Promise<T> {
  const config = getConfig();
  if (!config) throw new Error("Supabase configuration is unavailable.");

  const result = await fetch(`${config.url}/rest/v1/rpc/${name}`, {
    method: "POST",
    headers: {
      apikey: config.key,
      Authorization: `Bearer ${config.key}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(args),
    cache: "no-store",
    signal: AbortSignal.timeout(20000),
  });

  const data: unknown = await result.json().catch(() => null);

  if (!result.ok) {
    const details =
      data && typeof data === "object" && "message" in data
        ? String((data as { message: unknown }).message)
        : "";

    throw new Error(details || `RPC ${name} failed (${result.status}).`);
  }

  return data as T;
}

function inFilter(ids: string[]) {
  return `in.(${ids.join(",")})`;
}

/**
 * GET /api/admin/discounts
 *
 * Загружает сетевые кампании, области действия, коды
 * и случаи, ожидающие ручной проверки.
 *
 * Данные относятся ко всей платформе, поэтому необходимы
 * оба платформенных разрешения.
 */
export async function GET(request: NextRequest) {
  const campaignAccess = await requirePlatformPermission(
    request,
    "discounts.network.manage",
  );

  if (!campaignAccess.ok) {
    return campaignAccess.response;
  }

  const reviewAccess = await requirePlatformPermission(
    request,
    "discounts.review",
  );

  if (!reviewAccess.ok) {
    return reviewAccess.response;
  }

  try {
    const [
      campaigns,
      scopes,
      codes,
      cities,
      studios,
      services,
      passPlans,
      reviews,
    ] = await Promise.all([
      selectRows<Record<string, unknown>>("discount_campaigns", {
        select: "*",
        order: "created_at.desc",
      }),
      selectRows<Record<string, unknown>>("discount_campaign_scopes", {
        select: "*",
        order: "created_at.asc",
      }),
      selectRows<Record<string, unknown>>("discount_codes", {
        select: "*",
        order: "created_at.asc",
      }),
      selectRows<Record<string, unknown>>("cities", {
        select: "id,name,timezone,is_active",
        order: "name.asc",
      }),
      selectRows<Record<string, unknown>>("studios", {
        select: "id,name,city_id,timezone,is_active",
        order: "name.asc",
      }),
      selectRows<Record<string, unknown>>("studio_services", {
        select: "id,studio_id,service_key,title,is_enabled",
        order: "title.asc",
      }),
      selectRows<Record<string, unknown>>("pass_plans", {
        select: "id,city_id,name,is_active",
        order: "name.asc",
      }),
      selectRows<Record<string, unknown>>("discount_redemptions", {
        select: "*",
        status: "eq.review_pending",
        order_type: "eq.pass_purchase",
        order: "created_at.desc",
        limit: "100",
      }),
    ]);

    const campaignIds = new Set(campaigns.map((item) => String(item.id)));

    const campaignScopes = scopes.filter((item) =>
      campaignIds.has(String(item.campaign_id)),
    );

    const campaignCodes = codes.filter((item) =>
      campaignIds.has(String(item.campaign_id)),
    );

    const reviewIds = reviews.map((item) => String(item.id));
    const userIds = [
      ...new Set(reviews.map((item) => String(item.user_id))),
    ];
    const reviewCampaignIds = [
      ...new Set(reviews.map((item) => String(item.campaign_id))),
    ];

    const [reviewItems, reviewUsers, reviewCampaigns] =
      reviewIds.length > 0
        ? await Promise.all([
            selectRows<Record<string, unknown>>(
              "discount_redemption_items",
              {
                select: "*",
                redemption_id: inFilter(reviewIds),
                order: "created_at.asc",
              },
            ),
            userIds.length > 0
              ? selectRows<Record<string, unknown>>("users", {
                  select: "id,phone,full_name",
                  id: inFilter(userIds),
                })
              : Promise.resolve([]),
            reviewCampaignIds.length > 0
              ? selectRows<Record<string, unknown>>("discount_campaigns", {
                  select: "id,name",
                  id: inFilter(reviewCampaignIds),
                })
              : Promise.resolve([]),
          ])
        : [[], [], []];

    const userById = new Map(
      reviewUsers.map((user) => [String(user.id), user]),
    );

    const campaignById = new Map(
      reviewCampaigns.map((campaign) => [
        String(campaign.id),
        campaign,
      ]),
    );

    const enrichedReviews = reviews.map((review) => ({
      ...review,

      requested_code_snapshot:
        review.requested_promo_code_snapshot ?? null,
      applied_code_snapshot:
        review.applied_promo_code_snapshot ?? null,

      user: userById.get(String(review.user_id)) ?? null,
      campaign:
        campaignById.get(String(review.campaign_id)) ?? null,
      items: reviewItems.filter(
        (item) => String(item.redemption_id) === String(review.id),
      ),
    }));

    return response({
      campaigns,
      scopes: campaignScopes,
      codes: campaignCodes,
      cities,
      studios,
      services,
      pass_plans: passPlans,
      review_pending: enrichedReviews,
    });
  } catch (error) {
    console.error("[admin-discounts] GET failed", {
      errorName: error instanceof Error ? error.name : "UnknownError",
    });

    return response(
      { error: "Не удалось загрузить настройки скидок и промокодов." },
      503,
    );
  }
}

/**
 * POST /api/admin/discounts
 *
 * Создание кампании через атомарный RPC.
 */
export async function POST(request: NextRequest) {
  if (!isTrustedOrigin(request.headers.get("origin"))) {
    return response({ error: "Недопустимый запрос." }, 403);
  }

  return saveCampaign(request, null);
}

/**
 * PATCH /api/admin/discounts
 *
 * Изменение существующей кампании через тот же атомарный RPC.
 */
export async function PATCH(request: NextRequest) {
  if (!isTrustedOrigin(request.headers.get("origin"))) {
    return response({ error: "Недопустимый запрос." }, 403);
  }

  let campaignId: string | null = null;

  try {
    const body: unknown = await request.clone().json();

    if (
      body &&
      typeof body === "object" &&
      !Array.isArray(body) &&
      isUuid((body as Record<string, unknown>).campaign_id)
    ) {
      campaignId = (body as Record<string, string>).campaign_id;
    }
  } catch {
    // Общая проверка тела запроса выполняется в saveCampaign.
  }

  if (!campaignId) {
    return response(
      { error: "Не указана кампания для изменения." },
      400,
    );
  }

  return saveCampaign(request, campaignId);
}

async function saveCampaign(
  request: NextRequest,
  campaignId: string | null,
) {
  const access = await requirePlatformPermission(
    request,
    "discounts.network.manage",
  );

  if (!access.ok) {
    return access.response;
  }

  let body: unknown;

  try {
    body = await request.json();
  } catch {
    return response({ error: "Некорректный запрос." }, 400);
  }

  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return response({ error: "Некорректный запрос." }, 400);
  }

  const input = body as Record<string, unknown>;
  const campaign = input.campaign;
  const scopes = input.scopes;
  const codes = input.codes;

  if (
    !campaign ||
    typeof campaign !== "object" ||
    Array.isArray(campaign) ||
    !Array.isArray(scopes) ||
    !Array.isArray(codes)
  ) {
    return response(
      { error: "Переданы некорректные данные кампании." },
      400,
    );
  }

  if (scopes.length < 1 || scopes.length > 100) {
    return response(
      { error: "Укажите хотя бы одну область действия скидки." },
      400,
    );
  }

  if (codes.length > 5000) {
    return response(
      { error: "В одной кампании допускается не более 5000 кодов." },
      400,
    );
  }

  try {
    const result = await callRpc<Record<string, unknown>>(
      "admin_save_discount_campaign",
      {
        p_actor_id: access.userId,
        p_campaign_id: campaignId,
        p_campaign: campaign,
        p_scopes: scopes,
        p_codes: codes,
      },
    );

    return response({ success: true, ...result });
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "";

    console.error("[admin-discounts] save failed", {
      campaignId,
      error: message,
    });

    const knownErrors = [
      "Invalid discount campaign",
      "Promo campaign requires",
      "Automatic campaign cannot",
      "Invalid discount code",
      "Invalid discount campaign scope",
      "Discount code already belongs",
      "Discount campaign not found",
      "Owner access required",
    ];

    if (knownErrors.some((item) => message.includes(item))) {
      return response(
        {
          error:
            "Не удалось сохранить кампанию. Проверьте параметры, области действия и промокоды.",
        },
        400,
      );
    }

    return response(
      { error: "Ошибка сохранения кампании. Попробуйте ещё раз." },
      503,
    );
  }
}
