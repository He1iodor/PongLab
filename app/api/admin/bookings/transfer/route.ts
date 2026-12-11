
import { NextRequest, NextResponse } from "next/server";
import { isTrustedOrigin } from "@/lib/security/origin";
import { getBookingGroupMembers } from "@/lib/booking-groups";
import { requireAdminIdentity } from "@/app/lib/admin-auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type RpcError = {
  code?: string;
  message?: string;
  details?: string;
  hint?: string;
};

type BookingRow = {
  id: string;
  table_id: string;
  status: string;
  start_at: string;
  end_at: string;
};

type TableRow = {
  id: string;
  name: string;
  studio_id: string;
  is_active: boolean;
};

type StudioRow = {
  id: string;
  name: string;
  timezone: string;
};

type TransferResult = {
  state?: string;
  operation_id?: string;
  booking_id?: string;
  source_table_id?: string;
  target_table_id?: string;
  target_table_name?: string;
  source_start_at?: string;
  source_end_at?: string;
  target_start_at?: string;
  target_end_at?: string;
  price_rub?: number;
  target_tariff_rub?: number;
  price_preserved?: boolean;
  group_size?: number;
  group_operations?: TransferResult[];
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

function isLocalDateTime(value: unknown): value is string {
  if (
    typeof value !== "string" ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)
  ) {
    return false;
  }

  const [datePart, timePart] = value.split("T");
  const [year, month, day] = datePart.split("-").map(Number);
  const [hour, minute] = timePart.split(":").map(Number);

  const date = new Date(Date.UTC(year, month - 1, day));

  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day &&
    hour >= 0 &&
    hour <= 23 &&
    minute >= 0 &&
    minute <= 59
  );
}

function apiHeaders(key: string) {
  return {
    apikey: key,
    Authorization: `Bearer ${key}`,
    "Content-Type": "application/json",
  };
}

async function getRows<T>(
  url: string,
  key: string,
  table: string,
  params: Record<string, string>,
): Promise<T[]> {
  const target = new URL(`${url}/rest/v1/${table}`);

  for (const [name, value] of Object.entries(params)) {
    target.searchParams.set(name, value);
  }

  const response = await fetch(target, {
    headers: apiHeaders(key),
    cache: "no-store",
    signal: AbortSignal.timeout(10000),
  });

  if (!response.ok) {
    console.error(
      `Admin transfer query failed (${table}):`,
      response.status,
      await response.text(),
    );

    throw new Error("Не удалось загрузить данные для переноса.");
  }

  const rows: unknown = await response.json();

  if (!Array.isArray(rows)) {
    throw new Error("Сервер вернул некорректные данные.");
  }

  return rows as T[];
}

async function hasStudioPermission(
  url: string,
  key: string,
  userId: string,
  studioId: string,
  permissionKey: string,
): Promise<boolean> {
  const response = await fetch(
    `${url}/rest/v1/rpc/has_studio_permission`,
    {
      method: "POST",
      headers: apiHeaders(key),
      body: JSON.stringify({
        p_user_id: userId,
        p_studio_id: studioId,
        p_permission_key: permissionKey,
      }),
      cache: "no-store",
      signal: AbortSignal.timeout(10000),
    },
  );

  if (!response.ok) {
    console.error(
      "Admin transfer permission check failed:",
      permissionKey,
      response.status,
      await response.text(),
    );

    throw new Error("Не удалось проверить разрешения клуба.");
  }

  const result: unknown = await response.json();

  if (typeof result !== "boolean") {
    throw new Error("Некорректный ответ проверки разрешений.");
  }

  return result;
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

  if (message.includes("owner access required")) {
    return {
      message: "Недостаточно прав для выполнения операции.",
      status: 403,
    };
  }

  if (
    message.includes("source booking, studio or timezone was not found") ||
    message.includes("booking not found")
  ) {
    return {
      message: "Бронирование или клуб не найдены.",
      status: 404,
    };
  }

  if (
    message.includes("target table is occupied") ||
    message.includes("no available table") ||
    message.includes("target slot overlaps another active booking") ||
    message.includes("another booking operation is active") ||
    message.includes("another booking operation is active or unresolved") ||
    message.includes("booking changed concurrently") ||
    message.includes("unpaid booking hold has expired") ||
    message.includes("payment has already been started") ||
    message.includes("inconsistent payment status") ||
    message.includes("only active bookings")
    || message.includes("only a complete paid hourly booking group")
    || message.includes("no available table for the entire booking group")
  ) {
    return {
      message:
        "Перенос сейчас невозможен: время или стол заняты либо состояние бронирования изменилось. Обновите данные.",
      status: 409,
    };
  }

  if (
    message.includes("invalid owner transfer parameters") ||
    message.includes("target start must be aligned to a whole minute") ||
    message.includes("target table must be active") ||
    message.includes("target slot is outside") ||
    message.includes("target start does not match") ||
    message.includes("selected services are unavailable") ||
    message.includes("no unique active 60-minute tariff") ||
    message.includes("local time does not exist") ||
    message.includes("crosses a local date") ||
    message.includes("daylight-saving boundary") ||
    message.includes("must be in the future") ||
    message.includes("source and target booking are identical") ||
    message.includes("target studio is closed") ||
    message.includes("schedule is ambiguous") ||
    message.includes("studio timezone is invalid")
  ) {
    return {
      message:
        "Выбранные дата, время или стол не подходят. Проверьте расписание клуба, доступность услуг и корректность времени.",
      status: 400,
    };
  }

  if (
    message.includes("idempotency key was used for another operation")
  ) {
    return {
      message:
        "Ключ операции уже использован. Обновите страницу и повторите запрос.",
      status: 409,
    };
  }

  if (
    error.code === "23P01" ||
    error.code === "23505"
  ) {
    return {
      message:
        "Не удалось перенести бронь: обнаружен конфликт с другой бронью.",
      status: 409,
    };
  }

  console.error("Unmapped owner transfer RPC error:", error);

  return {
    message: "Не удалось выполнить перенос бронирования.",
    status: 503,
  };
}

async function getSourceBooking(
  url: string,
  key: string,
  bookingId: string,
): Promise<{
  booking: BookingRow;
  sourceTable: TableRow;
} | null> {
  const bookings = await getRows<BookingRow>(
    url,
    key,
    "bookings",
    {
      select: "id,table_id,status,start_at,end_at",
      id: `eq.${bookingId}`,
      limit: "1",
    },
  );

  const booking = bookings[0];

  if (!booking) {
    return null;
  }

  const tables = await getRows<TableRow>(
    url,
    key,
    "studio_tables",
    {
      select: "id,name,studio_id,is_active",
      id: `eq.${booking.table_id}`,
      limit: "1",
    },
  );

  const sourceTable = tables[0];

  if (!sourceTable || !isUuid(sourceTable.studio_id)) {
    return null;
  }

  return { booking, sourceTable };
}

async function requireTransferPermission(
  url: string,
  key: string,
  userId: string,
  studioId: string,
): Promise<boolean> {
  return hasStudioPermission(
    url,
    key,
    userId,
    studioId,
    "bookings.transfer",
  );
}

/**
 * GET /api/admin/bookings/transfer?booking_id=UUID
 *
 * Возвращает активные столы исходного клуба.
 * Требует bookings.transfer для исходного клуба.
 * Перенос между клубами не допускается.
 *
 * Занятость проверяется повторно в SQL-функции
 * непосредственно при выполнении переноса.
 */
export async function GET(request: NextRequest) {
  const access = await requireAdminIdentity(request);

  if (!access.ok) {
    return access.response;
  }

  const config = getConfig();

  if (!config) {
    return errorResponse("Сервис временно недоступен.", 503);
  }

  const bookingId = request.nextUrl.searchParams.get("booking_id");

  if (!isUuid(bookingId)) {
    return errorResponse("Укажите корректное бронирование.", 400);
  }

  try {
    const source = await getSourceBooking(
      config.url,
      config.key,
      bookingId,
    );

    if (!source) {
      return errorResponse("Бронирование или клуб не найдены.", 404);
    }

    const { booking, sourceTable } = source;

    if (
      !["pending_payment", "confirmed"].includes(booking.status)
    ) {
      return errorResponse(
        "Переносить можно только активное бронирование.",
        409,
      );
    }

    const permitted = await requireTransferPermission(
      config.url,
      config.key,
      access.userId,
      sourceTable.studio_id,
    );

    if (!permitted) {
      return errorResponse(
        "У вас нет разрешения переносить бронирования этого клуба.",
        403,
      );
    }

    const groupMembers = await getBookingGroupMembers(config, booking.id);
    if (groupMembers.length > 8) {
      return errorResponse("Группа бронирований превышает допустимый размер.", 409);
    }

    const [tables, studios] = await Promise.all([
      getRows<TableRow>(
        config.url,
        config.key,
        "studio_tables",
        {
          select: "id,name,studio_id,is_active",
          studio_id: `eq.${sourceTable.studio_id}`,
          is_active: "eq.true",
          order: "name.asc",
          limit: "200",
        },
      ),

      getRows<StudioRow>(
        config.url,
        config.key,
        "studios",
        {
          select: "id,name,timezone",
          id: `eq.${sourceTable.studio_id}`,
          limit: "1",
        },
      ),
    ]);

    const studio = studios[0];

    if (!studio?.timezone) {
      return errorResponse(
        "Не удалось определить часовой пояс клуба.",
        503,
      );
    }

    return NextResponse.json(
      {
        booking_id: booking.id,
        booking_group_size: groupMembers.length,
        studio_id: sourceTable.studio_id,
        studio_name: studio.name,
        timezone: studio.timezone,
        current_table_id: booking.table_id,
        current_start_at: booking.start_at,
        current_end_at: booking.end_at,
        tables: tables.map((table) => ({
          id: table.id,
          name: table.name,
          is_current: table.id === booking.table_id,
        })),
      },
      {
        headers: { "Cache-Control": "no-store" },
      },
    );
  } catch (error) {
    console.error("Admin transfer GET error:", error);

    return errorResponse(
      "Не удалось загрузить данные для переноса.",
      503,
    );
  }
}

/**
 * POST /api/admin/bookings/transfer
 *
 * Перенос бронирования.
 * Требует bookings.transfer для исходного клуба.
 *
 * target_table_id:
 * - UUID — выбрать конкретный стол;
 * - null — автоматический подбор.
 *
 * target_start_local:
 * - локальная дата и время клуба в формате YYYY-MM-DDTHH:mm.
 */
export async function POST(request: NextRequest) {
 const origin = request.headers.get("origin");

if (!isTrustedOrigin(origin)) {
  return errorResponse("Недопустимый запрос.", 403);
}

  const access = await requireAdminIdentity(request);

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

  if (!isLocalDateTime(data.target_start_local)) {
    return errorResponse(
      "Укажите дату и время переноса в формате YYYY-MM-DDTHH:mm.",
      400,
    );
  }

  if (
    data.target_table_id !== null &&
    !isUuid(data.target_table_id)
  ) {
    return errorResponse(
      "Укажите корректный стол или выберите автоматический подбор.",
      400,
    );
  }

  if (
    typeof data.idempotency_key !== "string" ||
    data.idempotency_key.trim().length < 1 ||
    data.idempotency_key.length > 200
  ) {
    return errorResponse(
      "Не указан корректный ключ операции.",
      400,
    );
  }

  try {
    const source = await getSourceBooking(
      config.url,
      config.key,
      data.booking_id,
    );

    if (!source) {
      return errorResponse("Бронирование или клуб не найдены.", 404);
    }

    const { booking, sourceTable } = source;

    if (
      !["pending_payment", "confirmed"].includes(booking.status)
    ) {
      return errorResponse(
        "Переносить можно только активное бронирование.",
        409,
      );
    }

    const permitted = await requireTransferPermission(
      config.url,
      config.key,
      access.userId,
      sourceTable.studio_id,
    );

    if (!permitted) {
      return errorResponse(
        "У вас нет разрешения переносить бронирования этого клуба.",
        403,
      );
    }

    const response = await fetch(
      `${config.url}/rest/v1/rpc/owner_transfer_booking_group`,
      {
        method: "POST",
        headers: {
          ...apiHeaders(config.key),
          Accept: "application/json",
        },
        body: JSON.stringify({
          p_booking_id: data.booking_id,
          p_target_start_local: data.target_start_local,
          p_target_table_id: data.target_table_id,
          p_owner_user_id: access.userId,
          p_idempotency_key: data.idempotency_key.trim(),
        }),
        cache: "no-store",
        signal: AbortSignal.timeout(20000),
      },
    );

    const responseText = await response.text();

    let result: TransferResult | null = null;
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
          result = parsed as TransferResult;
        }
      } else if (
        parsed &&
        typeof parsed === "object" &&
        !Array.isArray(parsed)
      ) {
        rpcError = parsed as RpcError;
      }
    } catch {
      // Некорректный ответ будет обработан ниже.
    }

    if (!response.ok) {
      console.error(
        "Owner transfer RPC failed:",
        response.status,
        rpcError,
      );

      const mapped = mapRpcError(rpcError);

      return errorResponse(mapped.message, mapped.status);
    }

    if (
      !result ||
      result.state !== "completed" ||
      !result.operation_id ||
      !result.booking_id
    ) {
      console.error(
        "Owner transfer RPC returned unexpected response:",
        responseText,
      );

      return errorResponse(
        "Сервер не подтвердил перенос бронирования.",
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
    console.error("Admin transfer API error:", error);

    return errorResponse(
      "Не удалось выполнить перенос. Повторите попытку позже.",
      503,
    );
  }
}
