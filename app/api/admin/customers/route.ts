
import { NextRequest, NextResponse } from "next/server";
import { requireAdminIdentity } from "@/app/lib/admin-auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type UserRow = {
  id: string;
  phone: string | null;
  created_at: string;
  role: string;
};

type StudioRow = {
  id: string;
  name: string;
  is_active: boolean;
};

type StudioTableRow = {
  id: string;
  studio_id: string;
};

type BookingRow = {
  id: string;
  user_id: string;
  table_id: string;
  start_at: string;
  end_at: string;
  status: string;
  payment_status: string;
  price_rub: number | string | null;
  created_at: string;
};

const PERMISSIONS = [
  "clients.list.view",
  "clients.profile.view",
  "clients.bookings.view",
  "clients.phone.view",
  "payments.status.view",
  "payments.history.view",
] as const;

type ClientPermission = (typeof PERMISSIONS)[number];

type StudioPermissions = Record<ClientPermission, boolean>;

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

function inFilter(ids: string[]) {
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

  const result = await fetch(target, {
    headers: {
      apikey: key,
      Authorization: `Bearer ${key}`,
    },
    cache: "no-store",
    signal: AbortSignal.timeout(15000),
  });

  if (!result.ok) {
    throw new Error(
      `Supabase ${table} lookup failed (${result.status}).`,
    );
  }

  const data: unknown = await result.json();

  if (!Array.isArray(data)) {
    throw new Error(
      `Supabase ${table} returned an invalid result.`,
    );
  }

  return data as T[];
}

async function hasStudioPermission(
  url: string,
  key: string,
  userId: string,
  studioId: string,
  permissionKey: ClientPermission,
): Promise<boolean> {
  const result = await fetch(
    `${url}/rest/v1/rpc/has_studio_permission`,
    {
      method: "POST",
      headers: {
        apikey: key,
        Authorization: `Bearer ${key}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        p_user_id: userId,
        p_studio_id: studioId,
        p_permission_key: permissionKey,
      }),
      cache: "no-store",
      signal: AbortSignal.timeout(10000),
    },
  );

  if (!result.ok) {
    throw new Error(
      `Permission check failed (${permissionKey}): ${result.status}.`,
    );
  }

  const allowed: unknown = await result.json();

  if (typeof allowed !== "boolean") {
    throw new Error(
      `Invalid permission response (${permissionKey}).`,
    );
  }

  return allowed;
}

async function getStudioPermissions(
  url: string,
  key: string,
  userId: string,
  studioId: string,
): Promise<StudioPermissions> {
  const entries = await Promise.all(
    PERMISSIONS.map(async (permission) => [
      permission,
      await hasStudioPermission(
        url,
        key,
        userId,
        studioId,
        permission,
      ),
    ] as const),
  );

  return Object.fromEntries(entries) as StudioPermissions;
}

/**
 * GET /api/admin/customers
 *
 * Клиенты формируются только по бронированиям клубов,
 * в которых у администратора есть clients.list.view.
 *
 * Связь бронирования с клубом:
 * bookings.table_id -> studio_tables.id -> studio_id.
 *
 * Телефон, профиль, история и финансовые сведения
 * возвращаются независимо, согласно разрешениям клуба.
 */
export async function GET(request: NextRequest) {
  const access = await requireAdminIdentity(request);

  if (!access.ok) return access.response;

  const config = getConfig();

  if (!config) {
    return response(
      { error: "Сервис временно недоступен." },
      503,
    );
  }

  try {
    let candidateStudios: StudioRow[];

    if (access.role === "super_owner") {
      candidateStudios = await getRows<StudioRow>(
        config.url,
        config.key,
        "studios",
        {
          select: "id,name,is_active",
          is_active: "eq.true",
          order: "name.asc",
        },
      );
    } else {
      const membershipStudioIds = [
        ...new Set(
          access.memberships
            .map((membership) => membership.studio_id)
            .filter(isUuid),
        ),
      ];

      if (membershipStudioIds.length === 0) {
        return response({
          customers: [],
          limit: 1000,
          booking_history_limit: 5,
        });
      }

      candidateStudios = await getRows<StudioRow>(
        config.url,
        config.key,
        "studios",
        {
          select: "id,name,is_active",
          id: inFilter(membershipStudioIds),
          is_active: "eq.true",
          order: "name.asc",
        },
      );
    }

    if (candidateStudios.length === 0) {
      return response({
        customers: [],
        limit: 1000,
        booking_history_limit: 5,
      });
    }

    // Проверяем каждое разрешение отдельно для каждого клуба.
    const permissionEntries = await Promise.all(
      candidateStudios.map(async (studio) => [
        studio.id,
        await getStudioPermissions(
          config.url,
          config.key,
          access.userId,
          studio.id,
        ),
      ] as const),
    );

    const permissionsByStudio = new Map(
      permissionEntries,
    );

    const listStudioIds = candidateStudios
      .filter(
        (studio) =>
          permissionsByStudio.get(studio.id)?.[
            "clients.list.view"
          ] === true,
      )
      .map((studio) => studio.id);

    if (listStudioIds.length === 0) {
      return response({
        customers: [],
        limit: 1000,
        booking_history_limit: 5,
      });
    }

    // Получаем только столы клубов, где разрешён список клиентов.
    const studioTables = await getRows<StudioTableRow>(
      config.url,
      config.key,
      "studio_tables",
      {
        select: "id,studio_id",
        studio_id: inFilter(listStudioIds),
      },
    );

    if (studioTables.length === 0) {
      return response({
        customers: [],
        limit: 1000,
        booking_history_limit: 5,
      });
    }

    const tableIds = [
      ...new Set(
        studioTables
          .map((table) => table.id)
          .filter(isUuid),
      ),
    ];

    if (tableIds.length === 0) {
      return response({
        customers: [],
        limit: 1000,
        booking_history_limit: 5,
      });
    }

    const users = await getRows<UserRow>(
      config.url,
      config.key,
      "users",
      {
        select: "id,phone,created_at,role",
        role: "eq.customer",
        order: "created_at.desc",
        limit: "1000",
      },
    );

    if (users.length === 0) {
      return response({
        customers: [],
        limit: 1000,
        booking_history_limit: 5,
      });
    }

    const userIds = [
      ...new Set(
        users
          .map((user) => user.id)
          .filter(isUuid),
      ),
    ];

    const bookings = await getRows<BookingRow>(
      config.url,
      config.key,
      "bookings",
      {
        select:
          "id,user_id,table_id,start_at,end_at,status,payment_status,price_rub,created_at",
        table_id: inFilter(tableIds),
        user_id: inFilter(userIds),
        order: "created_at.desc",
        limit: "5000",
      },
    );

    const studioByTableId = new Map(
      studioTables.map((table) => [
        table.id,
        table.studio_id,
      ]),
    );

    const bookingsByUser = new Map<
      string,
      Array<BookingRow & { studio_id: string }>
    >();

    for (const booking of bookings) {
      const studioId = studioByTableId.get(
        booking.table_id,
      );

      if (!studioId || !listStudioIds.includes(studioId)) {
        continue;
      }

      const list = bookingsByUser.get(booking.user_id) ?? [];

      list.push({
        ...booking,
        studio_id: studioId,
      });

      bookingsByUser.set(booking.user_id, list);
    }

    const customers = users
      .filter((user) => bookingsByUser.has(user.id))
      .map((user) => {
        const allClubBookings =
          bookingsByUser.get(user.id) ?? [];

        const canViewPhone = allClubBookings.some(
          (booking) =>
            permissionsByStudio.get(booking.studio_id)?.[
              "clients.phone.view"
            ] === true,
        );

        const canViewProfile = allClubBookings.some(
          (booking) =>
            permissionsByStudio.get(booking.studio_id)?.[
              "clients.profile.view"
            ] === true,
        );

        const visibleBookings = allClubBookings
          .filter(
            (booking) =>
              permissionsByStudio.get(booking.studio_id)?.[
                "clients.bookings.view"
              ] === true,
          )
          .sort(
            (a, b) =>
              new Date(b.created_at).getTime() -
              new Date(a.created_at).getTime(),
          );

        const canViewPaymentStatus = visibleBookings.some(
          (booking) =>
            permissionsByStudio.get(booking.studio_id)?.[
              "payments.status.view"
            ] === true,
        );

        const canViewPaymentAmounts = visibleBookings.some(
          (booking) =>
            permissionsByStudio.get(booking.studio_id)?.[
              "payments.history.view"
            ] === true,
        );

        const statusVisibleBookings = visibleBookings.filter(
          (booking) =>
            permissionsByStudio.get(booking.studio_id)?.[
              "payments.status.view"
            ] === true,
        );

        const amountVisibleBookings = visibleBookings.filter(
          (booking) =>
            permissionsByStudio.get(booking.studio_id)?.[
              "payments.history.view"
            ] === true,
        );

        const paidBookingCount = statusVisibleBookings.filter(
          (booking) => booking.payment_status === "succeeded",
        ).length;

        const paidTotal = amountVisibleBookings
          .filter(
            (booking) =>
              booking.payment_status === "succeeded",
          )
          .reduce(
            (sum, booking) =>
              sum + Number(booking.price_rub || 0),
            0,
          );

        return {
          id: user.id,

          phone: canViewPhone ? user.phone : null,
          created_at: canViewProfile
            ? user.created_at
            : null,

          phone_visible: canViewPhone,
          profile_visible: canViewProfile,
          bookings_visible: visibleBookings.length > 0,
          payment_status_visible: canViewPaymentStatus,
          financial_data_visible: canViewPaymentAmounts,

          booking_count:
            visibleBookings.length > 0
              ? visibleBookings.length
              : null,

          paid_booking_count: canViewPaymentStatus
            ? paidBookingCount
            : null,

          paid_total_rub: canViewPaymentAmounts
            ? paidTotal
            : null,

          last_booking_at:
            visibleBookings[0]?.created_at ?? null,

          bookings: visibleBookings
            .slice(0, 5)
            .map((booking) => {
              const studioPermissions =
                permissionsByStudio.get(
                  booking.studio_id,
                );

              const canViewStatus =
                studioPermissions?.[
                  "payments.status.view"
                ] === true;

              const canViewAmount =
                studioPermissions?.[
                  "payments.history.view"
                ] === true;

              return {
                id: booking.id,
                start_at: booking.start_at,
                end_at: booking.end_at,
                status: booking.status,

                payment_status: canViewStatus
                  ? booking.payment_status
                  : null,

                price_rub: canViewAmount
                  ? Number(booking.price_rub || 0)
                  : null,

                created_at: booking.created_at,
              };
            }),
        };
      });

    return response({
      customers,
      limit: 1000,
      booking_history_limit: 5,
    });
  } catch (error) {
    console.error("[admin-customers] GET failed", {
      errorName:
        error instanceof Error ? error.name : "UnknownError",
    });

    return response(
      { error: "Не удалось загрузить клиентов." },
      503,
    );
  }
}
