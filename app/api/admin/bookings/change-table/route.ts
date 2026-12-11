
import { NextRequest, NextResponse } from "next/server";
import { isTrustedOrigin } from "@/lib/security/origin";
import {
  getBookingGroupMembers,
} from "@/lib/booking-groups";
import { requireAdminIdentity } from "@/app/lib/admin-auth";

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

type BookingRow = {
  id: string;
  table_id: string;
  start_at: string;
  end_at: string;
  status: string;
};

type TableRow = {
  id: string;
  name: string;
  studio_id: string;
  is_active: boolean;
};

type OccupiedBookingRow = {
  id: string;
  table_id: string;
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

function apiHeaders(key: string) {
  return {
    apikey: key,
    Authorization: `Bearer ${key}`,
    "Content-Type": "application/json",
  };
}

function buildInFilter(ids: string[]) {
  return `in.(${ids.join(",")})`;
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
      `Change-table query failed (${table}):`,
      response.status,
      await response.text(),
    );

    throw new Error("Не удалось загрузить данные столов.");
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
      "Change-table permission check failed:",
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

async function requireChangeTablePermission(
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
    "bookings.change_table",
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

  if (message.includes("owner access required")) {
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

  if (message.includes("target table is occupied")) {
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
 * GET /api/admin/bookings/change-table?booking_id=UUID
 *
 * Возвращает столы только того клуба, в котором находится бронь.
 * Требует bookings.change_table для исходного клуба.
 * Занятые на это время столы не предлагаются.
 * Никаких изменений в базе не выполняет.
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
    const bookings = await getRows<BookingRow>(
      config.url,
      config.key,
      "bookings",
      {
        select: "id,table_id,start_at,end_at,status",
        id: `eq.${bookingId}`,
        limit: "1",
      },
    );

    const booking = bookings[0];

    if (!booking) {
      return errorResponse("Бронирование не найдено.", 404);
    }

    if (
      !["pending_payment", "confirmed"].includes(booking.status)
    ) {
      return errorResponse(
        "Изменять стол можно только у активного бронирования.",
        409,
      );
    }

    const sourceTables = await getRows<TableRow>(
      config.url,
      config.key,
      "studio_tables",
      {
        select: "id,name,studio_id,is_active",
        id: `eq.${booking.table_id}`,
        limit: "1",
      },
    );

    const sourceTable = sourceTables[0];

    if (!sourceTable || !isUuid(sourceTable.studio_id)) {
      return errorResponse(
        "Не удалось определить клуб текущего стола.",
        404,
      );
    }

    const permitted = await requireChangeTablePermission(
      config.url,
      config.key,
      access.userId,
      sourceTable.studio_id,
    );

    if (!permitted) {
      return errorResponse(
        "У вас нет разрешения изменять столы бронирований этого клуба.",
        403,
      );
    }

    const groupMembers = await getBookingGroupMembers(config, booking.id);
    if (groupMembers.length > 8) {
      return errorResponse("Группа бронирований превышает допустимый размер.", 409);
    }
    const groupIds = groupMembers.map((member) => member.id);
    const groupStartAt = groupMembers.reduce(
      (earliest, member) => member.start_at < earliest ? member.start_at : earliest,
      booking.start_at,
    );
    const groupEndAt = groupMembers.reduce(
      (latest, member) => member.end_at > latest ? member.end_at : latest,
      booking.end_at,
    );

    const tables = await getRows<TableRow>(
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
    );

    const tableIds = tables.map((table) => table.id);

    if (tableIds.length === 0) {
      return NextResponse.json(
        {
          booking_id: booking.id,
          current_table_id: booking.table_id,
          tables: [],
        },
        { headers: { "Cache-Control": "no-store" } },
      );
    }

    const occupiedRows = await getRows<OccupiedBookingRow>(
      config.url,
      config.key,
      "bookings",
      {
        select: "id,table_id",
        table_id: buildInFilter(tableIds),
        id: groupIds.length > 1
          ? `not.in.(${groupIds.join(",")})`
          : `neq.${booking.id}`,
        status: "in.(pending_payment,confirmed)",
        start_at: `lt.${groupEndAt}`,
        end_at: `gt.${groupStartAt}`,
        limit: "2000",
      },
    );

    const occupiedTableIds = new Set(
      occupiedRows.map((row) => row.table_id),
    );

    const result = tables.map((table) => ({
      id: table.id,
      name: table.name,
      is_current: table.id === booking.table_id,
      is_available:
        table.id !== booking.table_id &&
        !occupiedTableIds.has(table.id),
    }));

    return NextResponse.json(
      {
        booking_id: booking.id,
        booking_group_size: groupMembers.length,
        current_table_id: booking.table_id,
        tables: result,
      },
      {
        headers: { "Cache-Control": "no-store" },
      },
    );
  } catch (error) {
    console.error("Change-table GET error:", error);

    return errorResponse(
      "Не удалось загрузить список столов.",
      503,
    );
  }
}

/**
 * POST /api/admin/bookings/change-table
 *
 * Ручная смена стола.
 * Требует bookings.change_table для исходного клуба.
 * Дата, время, стоимость и платёжные данные не изменяются.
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
    const bookings = await getRows<BookingRow>(
      config.url,
      config.key,
      "bookings",
      {
        select: "id,table_id,start_at,end_at,status",
        id: `eq.${data.booking_id}`,
        limit: "1",
      },
    );

    const booking = bookings[0];

    if (!booking) {
      return errorResponse("Бронирование не найдено.", 404);
    }

    if (
      !["pending_payment", "confirmed"].includes(booking.status)
    ) {
      return errorResponse(
        "Изменять стол можно только у активного бронирования.",
        409,
      );
    }

    const sourceTables = await getRows<TableRow>(
      config.url,
      config.key,
      "studio_tables",
      {
        select: "id,name,studio_id,is_active",
        id: `eq.${booking.table_id}`,
        limit: "1",
      },
    );

    const sourceTable = sourceTables[0];

    if (!sourceTable || !isUuid(sourceTable.studio_id)) {
      return errorResponse(
        "Не удалось определить клуб текущего стола.",
        404,
      );
    }

    const permitted = await requireChangeTablePermission(
      config.url,
      config.key,
      access.userId,
      sourceTable.studio_id,
    );

    if (!permitted) {
      return errorResponse(
        "У вас нет разрешения изменять столы бронирований этого клуба.",
        403,
      );
    }

    const response = await fetch(
      `${config.url}/rest/v1/rpc/owner_change_booking_table_group`,
      {
        method: "POST",
        headers: {
          ...apiHeaders(config.key),
          Accept: "application/json",
        },
        body: JSON.stringify({
          p_booking_id: data.booking_id,
          p_target_table_id: data.target_table_id,
          p_owner_user_id: access.userId,
          p_idempotency_key: data.idempotency_key.trim(),
        }),
        cache: "no-store",
        signal: AbortSignal.timeout(15000),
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
      // Некорректный ответ будет обработан ниже.
    }

    if (!response.ok) {
      console.error(
        "Owner change booking table RPC failed:",
        response.status,
        rpcError,
      );

      const mapped = mapRpcError(rpcError);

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
