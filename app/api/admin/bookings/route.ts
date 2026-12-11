
import { NextRequest, NextResponse } from "next/server";
import { isTrustedOrigin } from "@/lib/security/origin";
import { getBookingGroupSize } from "@/lib/booking-groups";
import {
  requireAdminIdentity,
} from "@/app/lib/admin-auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type BookingRow = {
  id: string;
  user_id: string;
  booking_request_key: string | null;
  table_id: string;
  start_at: string;
  end_at: string;
  status: string;
  payment_status: string;
  price_rub: number;
  payment_provider: string | null;
  payment_id: string | null;
  payment_init_started_at: string | null;
  hold_expires_at: string | null;
  customer_comment: string | null;
  created_at: string;
  updated_at: string;
};

type TableRow = {
  id: string;
  name: string;
  studio_id: string;
};

type StudioRow = {
  id: string;
  name: string;
  address: string | null;
  timezone: string | null;
};

type UserRow = {
  id: string;
  phone: string | null;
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
    const details = await response.text();

    console.error(
      `Admin bookings query failed (${table}):`,
      response.status,
      details,
    );

    throw new Error("Не удалось загрузить данные бронирований.");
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
    const details = await response.text();

    console.error(
      "Admin bookings permission check failed:",
      permissionKey,
      response.status,
      details,
    );

    throw new Error("Не удалось проверить разрешения клуба.");
  }

  const result: unknown = await response.json();

  if (typeof result !== "boolean") {
    throw new Error("Некорректный ответ проверки разрешений.");
  }

  return result;
}

function buildInFilter(ids: string[]) {
  return `in.(${ids.join(",")})`;
}

function quotedPostgrestList(values: string[]) {
  return `in.(${values.map((value) => `"${value.replace(/\\/g, "\\\\").replace(/"/g, "\\\"")}"`).join(",")})`;
}

async function getAllowedStudioIds(
  url: string,
  key: string,
  userId: string,
  memberships: Array<{ studio_id: string }>,
): Promise<string[]> {
  const studioIds = [
    ...new Set(
      memberships
        .map((membership) => membership.studio_id)
        .filter(isUuid),
    ),
  ];

  const checks = await Promise.all(
    studioIds.map(async (studioId) => ({
      studioId,
      allowed: await hasStudioPermission(
        url,
        key,
        userId,
        studioId,
        "bookings.view",
      ),
    })),
  );

  return checks
    .filter((item) => item.allowed)
    .map((item) => item.studioId);
}

async function getVisibility(
  url: string,
  key: string,
  userId: string,
  studioIds: string[],
) {
  const result = new Map<
    string,
    {
      phone: boolean;
      paymentStatus: boolean;
      financial: boolean;
    }
  >();

  await Promise.all(
    studioIds.map(async (studioId) => {
      const [
        phone,
        paymentStatus,
        finance,
        paymentHistory,
      ] = await Promise.all([
        hasStudioPermission(
          url,
          key,
          userId,
          studioId,
          "clients.phone.view",
        ),
        hasStudioPermission(
          url,
          key,
          userId,
          studioId,
          "payments.status.view",
        ),
        hasStudioPermission(
          url,
          key,
          userId,
          studioId,
          "finance.club.view",
        ),
        hasStudioPermission(
          url,
          key,
          userId,
          studioId,
          "payments.history.view",
        ),
      ]);

      result.set(studioId, {
        phone,
        paymentStatus,
        financial: finance || paymentHistory,
      });
    }),
  );

  return result;
}

/**
 * GET /api/admin/bookings
 *
 * Возвращает бронирования только тех клубов,
 * в которых у пользователя есть bookings.view.
 *
 * Финансовые и персональные поля дополнительно
 * фильтруются по отдельным разрешениям.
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

  const studioId = request.nextUrl.searchParams.get("studio_id");

  if (studioId && studioId !== "all" && !isUuid(studioId)) {
    return errorResponse("Указан некорректный клуб.", 400);
  }

  try {
    let allowedStudioIds: string[] | null = null;

    if (access.role !== "super_owner") {
      allowedStudioIds = await getAllowedStudioIds(
        config.url,
        config.key,
        access.userId,
        access.memberships,
      );

      if (studioId && studioId !== "all") {
        if (!allowedStudioIds.includes(studioId)) {
          return errorResponse(
            "У вас нет разрешения просматривать бронирования этого клуба.",
            403,
          );
        }

        allowedStudioIds = [studioId];
      }

      if (allowedStudioIds.length === 0) {
        return NextResponse.json(
          {
            bookings: [],
            limit: 500,
          },
          {
            headers: { "Cache-Control": "no-store" },
          },
        );
      }
    } else if (studioId && studioId !== "all") {
      allowedStudioIds = [studioId];
    }

    const tableParams: Record<string, string> = {
      select: "id,name,studio_id",
      order: "name.asc",
      limit: "2000",
    };

    if (allowedStudioIds !== null) {
      tableParams.studio_id = buildInFilter(allowedStudioIds);
    }

    const tables = await getRows<TableRow>(
      config.url,
      config.key,
      "studio_tables",
      tableParams,
    );

    const tableIds = tables.map((table) => table.id);

    if (tableIds.length === 0) {
      return NextResponse.json(
        {
          bookings: [],
          limit: 500,
        },
        {
          headers: { "Cache-Control": "no-store" },
        },
      );
    }

    const bookingParams: Record<string, string> = {
      select:
        "id,user_id,booking_request_key,table_id,start_at,end_at,status,payment_status,price_rub,payment_provider,payment_id,payment_init_started_at,hold_expires_at,customer_comment,created_at,updated_at",
      order: "created_at.desc",
      limit: "500",
      table_id: buildInFilter(tableIds),
    };

    const bookingRows = await getRows<BookingRow>(
      config.url,
      config.key,
      "bookings",
      bookingParams,
    );

    const selectedTableIds = new Set(tableIds);

    const relevantBookings = bookingRows.filter((booking) =>
      selectedTableIds.has(booking.table_id),
    );

    const bookingRequestKeys = [
      ...new Set(
        relevantBookings
          .map((booking) => booking.booking_request_key)
          .filter((key): key is string => Boolean(key)),
      ),
    ];
    const groupRows = bookingRequestKeys.length
      ? await getRows<Pick<BookingRow, "id" | "user_id" | "booking_request_key" | "start_at" | "status">>(
          config.url,
          config.key,
          "bookings",
          {
            select: "id,user_id,booking_request_key,start_at,status",
            booking_request_key: quotedPostgrestList(bookingRequestKeys),
            status: "in.(pending_payment,confirmed)",
            order: "start_at.asc,id.asc",
            limit: "2000",
          },
        )
      : [];

    const groupMembers = new Map<string, Array<Pick<BookingRow, "id" | "start_at">>>();
    for (const row of groupRows) {
      if (!row.booking_request_key) continue;
      const groupMapKey = `${row.user_id}:${row.booking_request_key}`;
      const members = groupMembers.get(groupMapKey) ?? [];
      members.push({ id: row.id, start_at: row.start_at });
      groupMembers.set(groupMapKey, members);
    }

    const tableMap = new Map(
      tables.map((table) => [table.id, table]),
    );

    const studioIds = [
      ...new Set(tables.map((table) => table.studio_id)),
    ];

    const userIds = [
      ...new Set(relevantBookings.map((booking) => booking.user_id)),
    ];

    const [studios, users, visibilityMap] = await Promise.all([
      studioIds.length
        ? getRows<StudioRow>(
            config.url,
            config.key,
            "studios",
            {
              select: "id,name,address,timezone",
              id: buildInFilter(studioIds),
              limit: "2000",
            },
          )
        : Promise.resolve([] as StudioRow[]),

      userIds.length
        ? getRows<UserRow>(
            config.url,
            config.key,
            "users",
            {
              select: "id,phone",
              id: buildInFilter(userIds),
              limit: "2000",
            },
          )
        : Promise.resolve([] as UserRow[]),

      getVisibility(
        config.url,
        config.key,
        access.userId,
        studioIds,
      ),
    ]);

    const studioMap = new Map(
      studios.map((studio) => [studio.id, studio]),
    );

    const userMap = new Map(
      users.map((user) => [user.id, user]),
    );

    const now = Date.now();

    const bookings = relevantBookings.map((booking) => {
      const table = tableMap.get(booking.table_id);

      const studio = table
        ? studioMap.get(table.studio_id)
        : undefined;

      const user = userMap.get(booking.user_id);

      const visibility = table
        ? visibilityMap.get(table.studio_id)
        : undefined;

      const holdDeadline = booking.hold_expires_at
        ? Date.parse(booking.hold_expires_at)
        : Number.NaN;

      // Истёкшим считаем только неоплаченный резерв,
      // для которого платёжная операция ещё не начиналась.
      const isExpiredHold =
        booking.status === "pending_payment" &&
        booking.payment_status !== "succeeded" &&
        !booking.payment_id &&
        !booking.payment_init_started_at &&
        Number.isFinite(holdDeadline) &&
        holdDeadline <= now;

      const financialVisible =
        visibility?.financial === true;
      const groupMapKey = booking.booking_request_key
        ? `${booking.user_id}:${booking.booking_request_key}`
        : "";
      const bookingMembers = groupMapKey
        ? groupMembers.get(groupMapKey)
        : null;

      return {
        id: booking.id,
        user_id: booking.user_id,
        booking_group_size: booking.booking_request_key
          ? bookingMembers?.length ?? 1
          : 1,
        booking_group_first_id: booking.booking_request_key
          ? bookingMembers?.[0]?.id ?? booking.id
          : booking.id,

        client_phone:
          visibility?.phone === true
            ? user?.phone ?? null
            : null,

        table_id: booking.table_id,
        table_name: table?.name ?? "Стол не найден",

        studio_id: table?.studio_id ?? null,
        studio_name: studio?.name ?? "Клуб не найден",
        studio_address: studio?.address ?? null,
        timezone: studio?.timezone ?? "Europe/Moscow",

        start_at: booking.start_at,
        end_at: booking.end_at,

        status: booking.status,
        effective_status: isExpiredHold
          ? "expired"
          : booking.status,

        payment_status:
          visibility?.paymentStatus === true
            ? booking.payment_status
            : null,

        price_rub: financialVisible
          ? Number(booking.price_rub)
          : null,

        payment_provider: financialVisible
          ? booking.payment_provider
          : null,

        financial_data_visible: financialVisible,
        payment_status_visible:
          visibility?.paymentStatus === true,

        hold_expires_at: booking.hold_expires_at,

        // Комментарий клиента сохраняется как часть
        // операционной информации о бронировании.
        customer_comment: booking.customer_comment ?? null,

        payment_started: Boolean(
          booking.payment_id ||
            booking.payment_init_started_at,
        ),

        created_at: booking.created_at,
        updated_at: booking.updated_at,
      };
    });

    return NextResponse.json(
      {
        bookings,
        limit: 500,
      },
      {
        headers: { "Cache-Control": "no-store" },
      },
    );
  } catch (error) {
    console.error("Admin bookings GET error:", error);

    return errorResponse(
      "Не удалось загрузить бронирования.",
      503,
    );
  }
}

/**
 * POST /api/admin/bookings
 *
 * Отмена только временного резерва без начатого платежа.
 * Разрешение проверяется по клубу исходного бронирования.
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

  if (
    data.action !== "cancel" ||
    !isUuid(data.booking_id)
  ) {
    return errorResponse("Укажите бронь для отмены.", 400);
  }

  try {
    const currentRows = await getRows<BookingRow>(
      config.url,
      config.key,
      "bookings",
      {
        select:
          "id,status,payment_status,payment_id,payment_init_started_at,user_id,table_id,start_at,end_at,price_rub,payment_provider,hold_expires_at,customer_comment,created_at,updated_at",
        id: `eq.${data.booking_id}`,
        limit: "1",
      },
    );

    const current = currentRows[0];

    if (!current) {
      return errorResponse("Бронь не найдена.", 404);
    }

    const sourceTables = await getRows<TableRow>(
      config.url,
      config.key,
      "studio_tables",
      {
        select: "id,name,studio_id",
        id: `eq.${current.table_id}`,
        limit: "1",
      },
    );

    const sourceTable = sourceTables[0];

    if (!sourceTable || !isUuid(sourceTable.studio_id)) {
      return errorResponse(
        "Не удалось определить клуб бронирования.",
        409,
      );
    }

    const permission = await hasStudioPermission(
      config.url,
      config.key,
      access.userId,
      sourceTable.studio_id,
      "bookings.cancel",
    );

    if (!permission) {
      return errorResponse(
        "У вас нет разрешения отменять бронирования этого клуба.",
        403,
      );
    }

    const bookingGroupSize = await getBookingGroupSize(
      config,
      data.booking_id,
      current.user_id,
    );

    if (
      current.status !== "pending_payment" ||
      current.payment_status !== "pending" ||
      current.payment_id ||
      current.payment_init_started_at
    ) {
      return errorResponse(
        "Эту бронь нельзя отменить автоматически: платёж мог начаться или бронь уже подтверждена.",
        409,
      );
    }

    if (bookingGroupSize > 1) {
      const cancelGroupResponse = await fetch(
        `${config.url}/rest/v1/rpc/cancel_unpaid_booking_hold`,
        {
          method: "POST",
          headers: apiHeaders(config.key),
          body: JSON.stringify({
            p_booking_id: data.booking_id,
            p_user_id: current.user_id,
          }),
          cache: "no-store",
          signal: AbortSignal.timeout(10000),
        },
      );
      const cancellation: unknown = await cancelGroupResponse.json().catch(() => null);
      if (!cancelGroupResponse.ok || !cancellation || typeof cancellation !== "object") {
        console.error("Admin grouped hold cancellation failed:", cancelGroupResponse.status);
        return errorResponse("Не удалось отменить многочасовой резерв.", 503);
      }

      const state = (cancellation as Record<string, unknown>).state;
      if (state === "expired") {
        return errorResponse("Время временного резерва истекло. Слоты уже освобождены.", 409);
      }
      if (state !== "cancelled" && state !== "already_cancelled") {
        return errorResponse(
          "Оплата уже начата или состояние резерва изменилось. Обновите список и попробуйте снова.",
          409,
        );
      }

      const updatedRows = await getRows<BookingRow>(
        config.url,
        config.key,
        "bookings",
        {
          select:
            "id,status,payment_status,payment_id,payment_init_started_at,user_id,table_id,start_at,end_at,price_rub,payment_provider,hold_expires_at,customer_comment,created_at,updated_at",
          id: `eq.${data.booking_id}`,
          user_id: `eq.${current.user_id}`,
          limit: "1",
        },
      );
      if (updatedRows.length === 0) {
        return errorResponse("Резерв отменён, но не удалось перечитать его состояние.", 503);
      }

      return NextResponse.json(
        { success: true, booking: updatedRows[0] },
        { headers: { "Cache-Control": "no-store" } },
      );
    }

    // Повторная проверка состояния и исходного стола в UPDATE
    // защищает от отмены, если бронь изменилась после чтения
    // или была перенесена в другой клуб.
    const updateUrl = new URL(
      `${config.url}/rest/v1/bookings`,
    );

    updateUrl.searchParams.set(
      "id",
      `eq.${data.booking_id}`,
    );
    updateUrl.searchParams.set(
      "table_id",
      `eq.${current.table_id}`,
    );
    updateUrl.searchParams.set(
      "status",
      "eq.pending_payment",
    );
    updateUrl.searchParams.set(
      "payment_status",
      "eq.pending",
    );
    updateUrl.searchParams.set(
      "payment_id",
      "is.null",
    );
    updateUrl.searchParams.set(
      "payment_init_started_at",
      "is.null",
    );

    const updateResponse = await fetch(updateUrl, {
      method: "PATCH",
      headers: {
        ...apiHeaders(config.key),
        Prefer: "return=representation",
      },
      body: JSON.stringify({
        status: "cancelled",
        updated_at: new Date().toISOString(),
      }),
      cache: "no-store",
      signal: AbortSignal.timeout(10000),
    });

    if (!updateResponse.ok) {
      console.error(
        "Admin booking cancel failed:",
        updateResponse.status,
        await updateResponse.text(),
      );

      return errorResponse("Не удалось отменить бронь.", 503);
    }

    const updatedRows: unknown =
      await updateResponse.json();

    if (
      !Array.isArray(updatedRows) ||
      updatedRows.length === 0
    ) {
      return errorResponse(
        "Состояние брони изменилось. Обновите список и попробуйте снова.",
        409,
      );
    }

    return NextResponse.json(
      {
        success: true,
        booking: updatedRows[0],
      },
      {
        headers: { "Cache-Control": "no-store" },
      },
    );
  } catch (error) {
    console.error("Admin bookings POST error:", error);

    return errorResponse(
      "Не удалось отменить бронь.",
      503,
    );
  }
}
