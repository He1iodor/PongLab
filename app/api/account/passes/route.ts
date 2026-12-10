import { NextRequest, NextResponse } from "next/server";
import { isTrustedOrigin } from "@/lib/security/origin";
import {
  getSessionTokenFromRequest,
  isYooKassaReadyForPayments,
  resolveSessionUserId,
} from "@/lib/yookassa";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type PassRow = {
  id: string;
  plan_id: string | null;
  city_id: string;
  purchase_payment_group_id: string | null;
  plan_name_snapshot: string;
  plan_price_rub_snapshot: number;
  discount_amount_rub: number;
  net_purchase_price_rub: number;
  total_hours: number;
  remaining_hours: number;
  reserved_hours: number;
  status: string;
  starts_at: string | null;
  expires_at: string | null;
  purchased_at: string | null;
  purchase_local_date: string | null;
  timezone_snapshot: string | null;
  created_at: string;
};

type PassPlanRow = {
  id: string;
  city_id: string;
  name: string;
  description: string | null;
  price_rub: number;
  hours_count: number;
  is_active: boolean;
};

type CityRow = {
  id: string;
  name: string;
  timezone: string | null;
  is_active: boolean;
};

type PaymentGroupRow = {
  id: string;
  status: string;
  hold_expires_at: string | null;
  provider_payment_id: string | null;
  payment_init_started_at: string | null;
};

type PurchaseOrderResult = {
  state?: string;
  pass_id?: string;
  payment_group_id?: string;
  amount_rub?: number;
  gross_amount_rub?: number;
  discount_amount_rub?: number;
  net_amount_rub?: number;
  campaign_name?: string | null;
  applied_promo_code?: string | null;
  requested_promo_code?: string | null;
  hold_expires_at?: string | null;
};

function response(body: unknown, status = 200) {
  return NextResponse.json(body, {
    status,
    headers: { "Cache-Control": "no-store" },
  });
}

function isUuid(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)
  );
}

function getConfig() {
  const url = process.env.SUPABASE_URL?.replace(/\/+$/, "");
  const key = process.env.SUPABASE_SECRET_KEY;
  return url && key ? { url, key } : null;
}

async function callRpc<T>(
  functionName: string,
  payload: Record<string, unknown>,
): Promise<T> {
  const config = getConfig();
  if (!config) throw new Error("SUPABASE_CONFIGURATION_UNAVAILABLE");

  const result = await fetch(`${config.url}/rest/v1/rpc/${functionName}`, {
    method: "POST",
    headers: {
      apikey: config.key,
      Authorization: `Bearer ${config.key}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(payload),
    cache: "no-store",
    signal: AbortSignal.timeout(15000),
  });

  if (!result.ok) {
    const data = await result.json().catch(() => ({}));
    const message = typeof data?.message === "string"
      ? data.message
      : typeof data?.details === "string"
        ? data.details
        : `SUPABASE_RPC_FAILED_${result.status}`;
    throw new Error(message.slice(0, 240));
  }

  return (await result.json()) as T;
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
    signal: AbortSignal.timeout(10000),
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

async function getUserId(request: NextRequest) {
  const token = getSessionTokenFromRequest(request);
  if (!token) return null;
  return resolveSessionUserId(token);
}/**
 * Продолжение оплаты разрешается только для ещё действующего заказа:
 * - платёж уже создан в YooKassa и его можно получить повторно;
 * - либо инициализация началась менее 5 минут назад;
 * - либо инициализация ещё не начиналась и срок резерва не истёк.
 *
 * Окончательное решение всё равно принимает begin_payment_initialization
 * внутри /api/payments/create.
 */
function canResumePassPurchase(
  group: PaymentGroupRow | undefined,
  now: number,
) {
  if (!group || group.status !== "pending") return false;

  if (group.provider_payment_id) return true;

  if (group.payment_init_started_at) {
    const startedAt = Date.parse(group.payment_init_started_at);
    return (
      Number.isFinite(startedAt) &&
      startedAt + 5 * 60 * 1000 > now
    );
  }

  if (!group.hold_expires_at) return false;

  const holdExpiresAt = Date.parse(group.hold_expires_at);
  return Number.isFinite(holdExpiresAt) && holdExpiresAt > now;
}

export async function GET(request: NextRequest) {
  try {
    const userId = await getUserId(request);
    if (!userId) {
      return response({ error: "Войдите в личный кабинет." }, 401);
    }

    const [passes, plans, cities] = await Promise.all([
      selectRows<PassRow>("user_passes", {
        select:
          "id,plan_id,city_id,purchase_payment_group_id,plan_name_snapshot,plan_price_rub_snapshot,discount_amount_rub,net_purchase_price_rub,total_hours,remaining_hours,reserved_hours,status,starts_at,expires_at,purchased_at,purchase_local_date,timezone_snapshot,created_at",
        user_id: `eq.${userId}`,
        order: "created_at.desc",
      }),
      selectRows<PassPlanRow>("pass_plans", {
        select: "id,city_id,name,description,price_rub,hours_count,is_active",
        is_active: "eq.true",
        order: "created_at.asc",
      }),
      selectRows<CityRow>("cities", {
        select: "id,name,timezone,is_active",
        order: "name.asc",
      }),
    ]);

    const purchaseGroupIds = passes
      .map((pass) => pass.purchase_payment_group_id)
      .filter((id): id is string => Boolean(id));

    const [lateGroups, purchaseGroups] = await Promise.all([
      purchaseGroupIds.length > 0
        ? selectRows<{ id: string }>("payment_groups", {
            select: "id",
            id: `in.(${purchaseGroupIds.join(",")})`,
            failure_reason: "like.*late_pass_purchase_review_required*",
          })
        : Promise.resolve([] as { id: string }[]),

      purchaseGroupIds.length > 0
        ? selectRows<PaymentGroupRow>("payment_groups", {
            select:
              "id,status,hold_expires_at,provider_payment_id,payment_init_started_at",
            id: `in.(${purchaseGroupIds.join(",")})`,
          })
        : Promise.resolve([] as PaymentGroupRow[]),
    ]);

    const lateReviewGroupIds = new Set(
      lateGroups.map((group) => group.id),
    );
    const paymentGroupById = new Map(
      purchaseGroups.map((group) => [group.id, group]),
    );
    const cityById = new Map(
      cities.map((city) => [city.id, city]),
    );
    const now = Date.now();

    return response({
      passes: passes.map((pass) => {
        const paymentGroup = pass.purchase_payment_group_id
          ? paymentGroupById.get(pass.purchase_payment_group_id)
          : undefined;

        const latePaymentReview =
          pass.status === "cancelled" &&
          Boolean(
            pass.purchase_payment_group_id &&
            lateReviewGroupIds.has(pass.purchase_payment_group_id),
          );

        return {
          ...pass,
          late_payment_review: latePaymentReview,
          city_name:
            cityById.get(pass.city_id)?.name ?? "Город не указан",
          purchase_can_resume:
            pass.status === "pending_payment" &&
            !latePaymentReview &&
            canResumePassPurchase(paymentGroup, now),
          purchase_hold_expires_at:
            paymentGroup?.hold_expires_at ?? null,
        };
      }),

      plans: plans
        .filter((plan) => cityById.get(plan.city_id)?.is_active)
        .map((plan) => ({
          ...plan,
          city_name:
            cityById.get(plan.city_id)?.name ?? "Город не указан",
          timezone:
            cityById.get(plan.city_id)?.timezone ?? null,
          validity_label: "1 календарный месяц",
        })),
    });
  } catch (error) {
    console.error("[account-passes] GET failed", {
      errorName:
        error instanceof Error ? error.name : "UnknownError",
    });

    return response(
      { error: "Не удалось загрузить абонементы." },
      503,
    );
  }
}export async function POST(request: NextRequest) {
 const origin = request.headers.get("origin");
if (!isTrustedOrigin(origin)) {
  return response({ error: "Недопустимый запрос." }, 403);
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
  if (!isUuid(input.plan_id) || !isUuid(input.request_key)) {
    return response(
      { error: "Укажите корректный тариф абонемента." },
      400,
    );
  }

  if (
    input.promo_code !== undefined &&
    input.promo_code !== null &&
    (typeof input.promo_code !== "string" ||
      input.promo_code.trim().length < 3 ||
      input.promo_code.trim().length > 64)
  ) {
    return response({ error: "Промокод должен содержать от 3 до 64 символов." }, 400);
  }

  const promoCode =
    typeof input.promo_code === "string" && input.promo_code.trim()
      ? input.promo_code.trim().toUpperCase()
      : null;

  try {
    const userId = await getUserId(request);
    if (!userId) {
      return response({ error: "Войдите в личный кабинет." }, 401);
    }

    const result = await callRpc<PurchaseOrderResult>(
      "create_customer_pass_purchase_order",
      {
        p_user_id: userId,
        p_plan_id: input.plan_id,
        p_request_key: input.request_key,
        p_promo_code: promoCode,
      },
    );

    if (result?.state === "expired") {
      return response(
        {
          error:
            "Срок предыдущего резерва покупки истёк. Создайте новый заказ.",
        },
        409,
      );
    }

    if (result?.state === "succeeded") {
      return response({
        success: true,
        state: "succeeded",
        pass_id: result.pass_id,
        gross_amount_rub: Number(result.gross_amount_rub ?? 0),
        discount_amount_rub: Number(result.discount_amount_rub ?? 0),
        net_amount_rub: Number(result.net_amount_rub ?? result.amount_rub ?? 0),
        campaign_name: result.campaign_name ?? null,
        applied_promo_code: result.applied_promo_code ?? null,
        requested_promo_code: result.requested_promo_code ?? null,
      });
    }

    if (
      result?.state !== "pending" ||
      !isUuid(result.payment_group_id)
    ) {
      return response(
        { error: "Не удалось создать заказ абонемента." },
        409,
      );
    }

    if (!isYooKassaReadyForPayments()) {
      const groups = await selectRows<PaymentGroupRow>("payment_groups", {
        select: "id,status,hold_expires_at,provider_payment_id,payment_init_started_at",
        id: `eq.${result.payment_group_id}`,
        limit: "1",
      });
      const group = groups[0];

      // Не отменяем заказ, если платёж мог уже уйти в YooKassa.
      // Такой заказ должен пройти штатную обработку тайм-аута/позднего ответа.
      if (
        group &&
        group.status === "pending" &&
        !group.provider_payment_id &&
        !group.payment_init_started_at
      ) {
        await callRpc<string>("apply_payment_group_failure", {
          p_payment_group_id: result.payment_group_id,
          p_final_status: "failed",
          p_provider_payment_id: null,
          p_failure_reason: "payment_provider_not_configured",
        });
        return response(
          {
            error: "Покупка абонемента временно недоступна: платёжный сервис не настроен. Резерв отменён, лимит скидки освобождён.",
          },
          503,
        );
      }

      return response(
        {
          error: "Платёжная инициализация уже началась. Не создавайте повторный заказ; проверьте статус абонемента в личном кабинете.",
        },
        503,
      );
    }

    return response({
      success: true,
      state: "pending",
      pass_id: result.pass_id,
      payment_group_id: result.payment_group_id,
      amount_rub: result.net_amount_rub ?? result.amount_rub,
      gross_amount_rub: result.gross_amount_rub,
      discount_amount_rub: result.discount_amount_rub,
      net_amount_rub: result.net_amount_rub ?? result.amount_rub,
      campaign_name: result.campaign_name ?? null,
      applied_promo_code: result.applied_promo_code ?? null,
      requested_promo_code: result.requested_promo_code ?? null,
      hold_expires_at: result.hold_expires_at,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "";

    const promoErrors: Record<string, { error: string; status: number }> = {
      PROMO_CODE_INVALID: { error: "Промокод не найден, неактивен или больше не действует.", status: 400 },
      PROMO_CODE_NOT_APPLICABLE: { error: "Этот промокод не подходит для выбранного абонемента.", status: 400 },
      PROMO_CODE_LIMIT_REACHED: { error: "Лимит использований этого промокода исчерпан.", status: 409 },
      PROMO_CODE_USER_LIMIT_REACHED: { error: "Вы уже использовали доступное количество скидок по этой акции.", status: 409 },
      DISCOUNT_REQUEST_KEY_REUSED: { error: "Промокод изменился. Повторите создание заказа.", status: 409 },
    };

    const mapped = promoErrors[message];
    if (mapped) return response({ error: mapped.error }, mapped.status);

    console.error("[account-passes] purchase order failed", {
      errorName: error instanceof Error ? error.name : "UnknownError",
      message: message.slice(0, 180),
    });

    return response(
      { error: "Не удалось создать заказ абонемента. Повторите попытку." },
      503,
    );
  }
}
