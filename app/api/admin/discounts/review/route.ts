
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

function isUuid(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
      value,
    )
  );
}

function getConfig() {
  const url = process.env.SUPABASE_URL?.replace(/\/+$/, "");
  const key = process.env.SUPABASE_SECRET_KEY;

  return url && key ? { url, key } : null;
}

async function resolveReview(args: Record<string, unknown>) {
  const config = getConfig();

  if (!config) {
    throw new Error("Supabase configuration is unavailable.");
  }

  const result = await fetch(
    `${config.url}/rest/v1/rpc/admin_resolve_discount_redemption_review`,
    {
      method: "POST",
      headers: {
        apikey: config.key,
        Authorization: `Bearer ${config.key}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(args),
      cache: "no-store",
      signal: AbortSignal.timeout(20000),
    },
  );

  const data: unknown = await result.json().catch(() => null);

  if (!result.ok) {
    const message =
      data &&
      typeof data === "object" &&
      "message" in data
        ? String((data as { message: unknown }).message)
        : "";

    throw new Error(
      message || `Discount review RPC failed (${result.status}).`,
    );
  }

  return data;
}

/**
 * POST /api/admin/discounts/review
 *
 * Фиксирует результат ручной проверки покупки абонемента.
 *
 * Важно: endpoint НЕ инициирует возврат в YooKassa.
 * При full_refund_confirmed возврат должен быть предварительно
 * выполнен вручную в кабинете YooKassa.
 */
export async function POST(request: NextRequest) {
  if (!isTrustedOrigin(request.headers.get("origin"))) {
    return response({ error: "Недопустимый запрос." }, 403);
  }

  const access = await requirePlatformPermission(
    request,
    "discounts.review",
  );

  if (!access.ok) return access.response;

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

  const redemptionId = input.redemption_id;
  const resolution = input.resolution;
  const providerRefundId = input.provider_refund_id;
  const providerRefundAmount = input.provider_refund_amount_rub;
  const reviewNote = input.review_note;

  if (!isUuid(redemptionId)) {
    return response(
      { error: "Не указан корректный идентификатор операции." },
      400,
    );
  }

  if (
    resolution !== "full_refund_confirmed" &&
    resolution !== "kept_used"
  ) {
    return response(
      { error: "Неизвестный результат проверки." },
      400,
    );
  }

  if (
    reviewNote !== undefined &&
    reviewNote !== null &&
    (typeof reviewNote !== "string" || reviewNote.length > 2000)
  ) {
    return response(
      { error: "Комментарий не должен превышать 2000 символов." },
      400,
    );
  }

  let refundId: string | null = null;
  let refundAmount: number | null = null;

  if (resolution === "full_refund_confirmed") {
    if (
      typeof providerRefundId !== "string" ||
      providerRefundId.trim().length < 1 ||
      providerRefundId.trim().length > 200
    ) {
      return response(
        {
          error:
            "Укажите корректный идентификатор фактически выполненного возврата в YooKassa (до 200 символов).",
        },
        400,
      );
    }

    if (
      typeof providerRefundAmount !== "number" ||
      !Number.isSafeInteger(providerRefundAmount) ||
      providerRefundAmount <= 0
    ) {
      return response(
        {
          error: "Укажите корректную сумму выполненного возврата в рублях.",
        },
        400,
      );
    }

    refundId = providerRefundId.trim();
    refundAmount = providerRefundAmount;
  }

  try {
    const result = await resolveReview({
      p_actor_id: access.userId,
      p_redemption_id: redemptionId,
      p_resolution: resolution,
      p_provider_refund_id: refundId,
      p_provider_refund_amount_rub: refundAmount,
      p_review_note:
        typeof reviewNote === "string"
          ? reviewNote.trim() || null
          : null,
    });

    return response({
      success: true,
      result,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "";

    console.error("[admin-discounts-review] failed", {
      redemptionId,
      resolution,
      error: message,
    });

    const knownErrors = [
      "Owner access required",
      "Discount redemption is not awaiting pass purchase review",
      "Invalid discount review parameters",
      "Confirmed full refund ID and amount are required",
      "Discount usage could not be restored",
    ];

    if (knownErrors.some((item) => message.includes(item))) {
      return response(
        {
          error:
            "Не удалось применить результат проверки. Обновите список и проверьте состояние операции.",
        },
        400,
      );
    }

    return response(
      {
        error:
          "Ошибка сохранения результата проверки. Попробуйте ещё раз.",
      },
      503,
    );
  }
}
