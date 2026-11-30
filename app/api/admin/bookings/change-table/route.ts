
import { NextRequest, NextResponse } from "next/server";
import { requireOwner } from "@/app/lib/owner-auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type RpcError = {
  code?: string;
  message?: string;
  details?: string;
  hint?: string;
};

type ChangeTableResult = {
  state?: string;
  operation_id?: string;
  booking_id?: string;
  source_table_id?: string;
  target_table_id?: string;
  start_at?: string;
  end_at?: string;
  price_rub?: number;
};

function errorResponse(message: string, status: number) {
  return NextResponse.json(
    { error: message },
    {
      status,
      headers: { "Cache-Control": "no-store" },
    },
  );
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

function mapRpcError(error: RpcError): {
  message: string;
  status: number;
} {
  const message = [
    error.message,
    error.details,
    error.hint,
  ]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();

  if (
    message.includes("owner access required")
  ) {
    return {
      message: "Недостаточно прав для выполнения операции.",
      status: 403,
    };
  }

  if (
    message.includes("booking or source studio was not found")
  ) {
    return {
      message: "Бронирование не найдено или его стол больше не существует.",
      status: 404,
    };
  }

  if (
    message.includes("target table must be active") ||
    message.includes("selected table is already assigned")
  ) {
    return {
      message: "Выбранный стол недоступен для этой операции.",
      status: 400,
    };
  }

  if (
    message.includes("target table is occupied")
  ) {
    return {
      message: "На выбранное время этот стол уже занят.",
      status: 409,
    };
  }

  if (
    message.includes("another booking operation is active") ||
    message.includes("booking changed concurrently") ||
    message.includes("unpaid booking hold has expired") ||
    message.includes("inconsistent payment status") ||
    message.includes("only active bookings")
  ) {
    return {
      message: "Бронирование изменилось или сейчас недоступно для смены стола. Обновите список.",
      status: 409,
    };
  }

  if (
    message.includes("idempotency key was used for another operation")
  ) {
    return {
      message: "Ключ операции уже использован для другого действия. Обновите страницу и повторите запрос.",
      status: 409,
    };
  }

  if (
    error.code === "23P01" ||
    error.code === "23505"
  ) {
    return {
      message: "Не удалось назначить этот стол: обнаружен конфликт с другой бронью.",
      status: 409,
    };
  }

  return {
    message: "Не удалось изменить стол бронирования.",
    status: 503,
  };
}

/**
 * POST /api/admin/bookings/change-table
 *
 * Ручная смена стола владельцем.
 * Дата, время, стоимость и платёжные данные не изменяются.
 */
export async function POST(request: NextRequest) {
  const origin = request.headers.get("origin");

  if (!origin || origin !== new URL(request.url).origin) {
    return errorResponse("Недопустимый запрос.", 403);
  }

  const access = await requireOwner(request);

  if (!access.ok) {
    return access.response;
  }

  const config = getConfig();

  if (!config) {
    return errorResponse("Сервис временно недоступен.", 503);
  }

  let body: unknown;

  try {
    body = await request.json();
  } catch {
    return errorResponse("Некорректный запрос.", 400);
  }

  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return errorResponse("Некорректный запрос.", 400);
  }

  const data = body as Record<string, unknown>;

  if (!isUuid(data.booking_id)) {
    return errorResponse("Укажите корректное бронирование.", 400);
  }

  if (!isUuid(data.target_table_id)) {
    return errorResponse("Укажите корректный целевой стол.", 400);
  }

  if (
    typeof data.idempotency_key !== "string" ||
    data.idempotency_key.trim().length < 1 ||
    data.idempotency_key.length > 200
  ) {
    return errorResponse("Не указан корректный ключ операции.", 400);
  }

  try {
    const response = await fetch(
      `${config.url}/rest/v1/rpc/owner_change_booking_table`,
      {
        method: "POST",
        headers: {
          apikey: config.key,
          Authorization: `Bearer ${config.key}`,
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify({
          p_booking_id: data.booking_id,
          p_target_table_id: data.target_table_id,
          p_owner_user_id: access.userId,
          p_idempotency_key: data.idempotency_key.trim(),
        }),
        cache: "no-store",
      },
    );

    const responseText = await response.text();

    let result: ChangeTableResult | null = null;
    let rpcError: RpcError = {};

    try {
      const parsed: unknown = responseText
        ? JSON.parse(responseText)
        : null;

      if (response.ok) {
        if (
          parsed &&
          typeof parsed === "object" &&
          !Array.isArray(parsed)
        ) {
          result = parsed as ChangeTableResult;
        }
      } else if (
        parsed &&
        typeof parsed === "object" &&
        !Array.isArray(parsed)
      ) {
        rpcError = parsed as RpcError;
      }
    } catch {
      // Ответ будет обработан как некорректный ниже.
    }

    if (!response.ok) {
      console.error(
        "Owner change booking table RPC failed:",
        response.status,
        rpcError,
      );

      const mapped = mapRpcError({
        ...rpcError,
        code: rpcError.code,
      });

      return errorResponse(mapped.message, mapped.status);
    }

    if (!result || result.state !== "completed") {
      console.error(
        "Owner change booking table returned unexpected response:",
        responseText,
      );

      return errorResponse(
        "Сервер не подтвердил изменение стола.",
        503,
      );
    }

    return NextResponse.json(
      {
        success: true,
        operation: result,
      },
      {
        headers: { "Cache-Control": "no-store" },
      },
    );
  } catch (error) {
    console.error(
      "Owner change booking table API error:",
      error,
    );

    return errorResponse(
      "Не удалось выполнить смену стола. Повторите попытку позже.",
      503,
    );
  }
}
