import { isTrustedOrigin } from "@/lib/security/origin";
import { NextRequest, NextResponse } from "next/server";
import {
  requireAdminIdentity,
  requirePlatformPermission,
} from "@/app/lib/admin-auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type StudioRow = {
  id: string;
  city_id: string | null;
  name: string;
  address: string | null;
  timezone: string | null;
  is_active: boolean;
  created_at: string;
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

function apiHeaders(key: string) {
  return {
    apikey: key,
    Authorization: `Bearer ${key}`,
  };
}

function isUuid(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
      value,
    )
  );
}

function isValidTimezone(value: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

function buildInFilter(ids: string[]) {
  return `in.(${ids.join(",")})`;
}

/**
 * GET /api/admin/clubs
 *
 * super_owner:
 *   возвращает все клубы после дополнительной парольной авторизации.
 *
 * club_owner / staff:
 *   возвращает только клубы с активным членством пользователя.
 *
 * Список доступных клубов определяется исключительно сервером.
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

  try {
    const target = new URL(`${config.url}/rest/v1/studios`);

    target.searchParams.set(
      "select",
      "id,city_id,name,address,timezone,is_active,created_at",
    );
    target.searchParams.set("order", "name.asc");
    target.searchParams.set("limit", "2000");

    if (access.role !== "super_owner") {
      const studioIds = [
        ...new Set(
          access.memberships
            .filter(
              (membership) =>
                membership.status === "active" &&
                isUuid(membership.studio_id),
            )
            .map((membership) => membership.studio_id),
        ),
      ];

      if (studioIds.length === 0) {
        return NextResponse.json(
          { clubs: [] },
          {
            headers: { "Cache-Control": "no-store" },
          },
        );
      }

      target.searchParams.set("id", buildInFilter(studioIds));
    }

    const response = await fetch(target, {
      headers: apiHeaders(config.key),
      cache: "no-store",
      signal: AbortSignal.timeout(10000),
    });

    if (!response.ok) {
      console.error(
        "Admin clubs GET failed:",
        response.status,
        await response.text(),
      );

      return errorResponse("Не удалось загрузить клубы.", 503);
    }

    const rows: unknown = await response.json();

    if (!Array.isArray(rows)) {
      return errorResponse(
        "Сервер вернул некорректный список клубов.",
        503,
      );
    }

    return NextResponse.json(
      { clubs: rows as StudioRow[] },
      {
        headers: { "Cache-Control": "no-store" },
      },
    );
  } catch (error) {
    console.error("Admin clubs GET error:", error);

    return errorResponse("Не удалось загрузить клубы.", 503);
  }
}

/**
 * POST /api/admin/clubs
 *
 * Создание клуба — только платформенная операция.
 */
export async function POST(request: NextRequest) {
  const origin = request.headers.get("origin");

  if (!isTrustedOrigin(origin)) {
    return errorResponse("Недопустимый запрос.", 403);
  }

  const access = await requirePlatformPermission(
    request,
    "clubs.create",
  );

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

  if (
    !body ||
    typeof body !== "object" ||
    Array.isArray(body)
  ) {
    return errorResponse("Некорректный запрос.", 400);
  }

  const data = body as Record<string, unknown>;

  const cityId = data.city_id;
  const name = data.name;
  const address = data.address;
  const timezone = data.timezone ?? "Europe/Moscow";

  if (!isUuid(cityId)) {
    return errorResponse("Выберите корректный город.", 400);
  }

  if (
    typeof name !== "string" ||
    name.trim().length < 2 ||
    name.trim().length > 120
  ) {
    return errorResponse(
      "Название клуба должно содержать от 2 до 120 символов.",
      400,
    );
  }

  if (
    typeof address !== "string" ||
    address.trim().length < 5 ||
    address.trim().length > 300
  ) {
    return errorResponse(
      "Укажите адрес клуба (от 5 до 300 символов).",
      400,
    );
  }

  if (
    typeof timezone !== "string" ||
    timezone.length > 100 ||
    !isValidTimezone(timezone)
  ) {
    return errorResponse(
      "Укажите корректный часовой пояс.",
      400,
    );
  }

  try {
    const cityUrl = new URL(`${config.url}/rest/v1/cities`);

    cityUrl.searchParams.set("select", "id");
    cityUrl.searchParams.set("id", `eq.${cityId}`);
    cityUrl.searchParams.set("is_active", "eq.true");
    cityUrl.searchParams.set("limit", "1");

    const cityResponse = await fetch(cityUrl, {
      headers: apiHeaders(config.key),
      cache: "no-store",
      signal: AbortSignal.timeout(10000),
    });

    if (!cityResponse.ok) {
      console.error(
        "Club city check failed:",
        cityResponse.status,
        await cityResponse.text(),
      );

      return errorResponse("Не удалось проверить город.", 503);
    }

    const cities: unknown = await cityResponse.json();

    if (!Array.isArray(cities) || cities.length === 0) {
      return errorResponse(
        "Город не найден или отключён. Обновите список городов.",
        400,
      );
    }

    const response = await fetch(
      `${config.url}/rest/v1/studios`,
      {
        method: "POST",
        headers: {
          ...apiHeaders(config.key),
          "Content-Type": "application/json",
          Prefer: "return=representation",
        },
        body: JSON.stringify({
          city_id: cityId,
          name: name.trim(),
          address: address.trim(),
          timezone,
        }),
        cache: "no-store",
        signal: AbortSignal.timeout(10000),
      },
    );

    if (!response.ok) {
      console.error(
        "Clubs POST failed:",
        response.status,
        await response.text(),
      );

      return errorResponse("Не удалось создать клуб.", 503);
    }

    const rows: unknown = await response.json();
    const club =
      Array.isArray(rows) ? rows[0] : null;

    if (!club) {
      return errorResponse(
        "Не удалось подтвердить создание клуба.",
        503,
      );
    }

    return NextResponse.json(
      { club },
      {
        status: 201,
        headers: { "Cache-Control": "no-store" },
      },
    );
  } catch (error) {
    console.error("Clubs POST error:", error);

    return errorResponse(
      "Сервис временно недоступен.",
      503,
    );
  }
}
