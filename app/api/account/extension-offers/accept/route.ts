import { NextRequest, NextResponse } from "next/server";
import { isTrustedOrigin } from "@/lib/security/origin";
import { getBookingGroupSize } from "@/lib/booking-groups";
import {
  getSessionTokenFromRequest,
  isUuid,
  isYooKassaReadyForPayments,
  resolveSessionUserId,
  supabaseRpc,
} from "@/lib/yookassa";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function errorResponse(message: string, status: number) {
  return NextResponse.json({ error: message }, {
    status,
    headers: { "Cache-Control": "no-store" },
  });
}

export async function POST(request: NextRequest) {
const origin = request.headers.get("origin");
if (!isTrustedOrigin(origin)) {
  return errorResponse("Недопустимый запрос.", 403);
}

  if (!isYooKassaReadyForPayments()) {
    return errorResponse("Онлайн-оплата временно недоступна.", 503);
  }

  const token = getSessionTokenFromRequest(request);
  if (!token) return errorResponse("Войдите в личный кабинет.", 401);

  let userId: string | null;
  try {
    userId = await resolveSessionUserId(token);
  } catch {
    return errorResponse("Не удалось проверить сессию.", 503);
  }
  if (!userId) return errorResponse("Сессия истекла. Войдите повторно.", 401);

  let body: unknown;
  try { body = await request.json(); }
  catch { return errorResponse("Некорректный запрос.", 400); }

  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return errorResponse("Некорректный запрос.", 400);
  }

  const operationId = (body as Record<string, unknown>).operation_id;
  if (!isUuid(operationId)) return errorResponse("Некорректное предложение.", 400);

  try {
    const supabaseUrl = process.env.SUPABASE_URL?.replace(/\/+$/, "");
    const serviceKey = process.env.SUPABASE_SECRET_KEY;
    if (!supabaseUrl || !serviceKey) {
      return errorResponse("Сервис временно недоступен.", 503);
    }

    const operationUrl = new URL(`${supabaseUrl}/rest/v1/booking_operations`);
    operationUrl.searchParams.set("select", "booking_id");
    operationUrl.searchParams.set("id", `eq.${operationId}`);
    operationUrl.searchParams.set("user_id", `eq.${userId}`);
    operationUrl.searchParams.set("operation_type", "eq.extension_offer");
    operationUrl.searchParams.set("limit", "1");

    const operationResponse = await fetch(operationUrl, {
      headers: {
        apikey: serviceKey,
        Authorization: `Bearer ${serviceKey}`,
      },
      cache: "no-store",
      signal: AbortSignal.timeout(10000),
    });
    if (!operationResponse.ok) {
      return errorResponse("Не удалось проверить предложение продления.", 503);
    }

    const operations: unknown = await operationResponse.json();
    if (!Array.isArray(operations)) {
      return errorResponse("Не удалось проверить предложение продления.", 503);
    }

    const operation = operations[0] as { booking_id?: unknown } | undefined;
    if (!operation || typeof operation.booking_id !== "string") {
      return errorResponse("Предложение больше недоступно.", 409);
    }

    const bookingGroupSize = await getBookingGroupSize(
      { url: supabaseUrl, key: serviceKey },
      operation.booking_id,
      userId,
    );
    if (bookingGroupSize >= 8) {
      return errorResponse(
        "Для этого заказа достигнут предел в 8 последовательных часов.",
        409,
      );
    }

    const result = await supabaseRpc<{
      state?: string;
      operation_id?: string;
      payment_group_id?: string;
      amount_rub?: number;
      hold_expires_at?: string;
    }>("accept_booking_extension_offer", {
      p_operation_id: operationId,
      p_user_id: userId,
    });

    if (
      !result ||
      result.state !== "awaiting_payment" ||
      !isUuid(result.payment_group_id) ||
      typeof result.amount_rub !== "number" ||
      !Number.isSafeInteger(result.amount_rub) ||
      result.amount_rub < 1
    ) {
      return errorResponse("Предложение больше недоступно. Обновите бронирования.", 409);
    }

    return NextResponse.json({
      state: result.state,
      operation_id: result.operation_id,
      payment_group_id: result.payment_group_id,
      amount_rub: result.amount_rub,
      hold_expires_at: result.hold_expires_at ?? null,
    }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    console.warn("Extension offer acceptance rejected:", error);
    return errorResponse("Предложение больше недоступно или следующий час уже занят.", 409);
  }
}
