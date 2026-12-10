import { isTrustedOrigin } from "@/lib/security/origin";
import { randomBytes, createHash } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import {
  requireAdminIdentity,
  requireStudioPermission,
  requirePlatformPermission,
} from "@/app/lib/admin-auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type StudioRow = {
  id: string;
  name: string;
  is_active: boolean;
};

type DeviceRow = {
  id: string;
  studio_id: string;
  name: string;
  device_code: string;
  status: "active" | "disabled";
  door_state: "open" | "closed" | "unknown";
  last_seen_at: string | null;
  firmware_version: string | null;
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
  };
}

async function readRows<T>(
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
    headers: apiHeaders(key),
    cache: "no-store",
    signal: AbortSignal.timeout(10000),
  });

  if (!result.ok) {
    console.error(
      `Equipment query failed (${table}):`,
      result.status,
    );
    throw new Error("Не удалось загрузить данные оборудования.");
  }

  const rows: unknown = await result.json();

  if (!Array.isArray(rows)) {
    throw new Error("Некорректный ответ базы данных.");
  }

  return rows as T[];
}

export async function GET(request: NextRequest) {
  const identity = await requireAdminIdentity(request);

  if (!identity.ok) {
    return identity.response;
  }

  const config = getConfig();

  if (!config) {
    return errorResponse("Сервис временно недоступен.", 503);
  }

  try {
    const studios = await readRows<StudioRow>(
      config.url,
      config.key,
      "studios",
      {
        select: "id,name,is_active",
        order: "name.asc",
        limit: "1000",
      },
    );

    const permittedStudios: StudioRow[] = [];

    for (const studio of studios) {
      const access = await requireStudioPermission(
        request,
        studio.id,
        "equipment.view",
      );

      if (!access.ok) {
        if (access.response.status === 403) {
          continue;
        }

        return access.response;
      }

      permittedStudios.push(studio);
    }

    if (permittedStudios.length === 0) {
      return NextResponse.json(
        {
          devices: [],
          studios: [],
          permissions: {
            can_disable: false,
          },
        },
        {
          headers: { "Cache-Control": "no-store" },
        },
      );
    }

    const studioPermissions = new Map<
      string,
      {
        can_register: boolean;
        can_unlock: boolean;
      }
    >();

    for (const studio of permittedStudios) {
      const [registerAccess, unlockAccess] = await Promise.all([
        requireStudioPermission(
          request,
          studio.id,
          "equipment.register",
        ),
        requireStudioPermission(
          request,
          studio.id,
          "equipment.unlock",
        ),
      ]);

      if (
        !registerAccess.ok &&
        registerAccess.response.status !== 403
      ) {
        return registerAccess.response;
      }

      if (
        !unlockAccess.ok &&
        unlockAccess.response.status !== 403
      ) {
        return unlockAccess.response;
      }

      studioPermissions.set(studio.id, {
        can_register: registerAccess.ok,
        can_unlock: unlockAccess.ok,
      });
    }

    const disableAccess = await requirePlatformPermission(
      request,
      "equipment.disable",
    );

    if (
      !disableAccess.ok &&
      disableAccess.response.status !== 403
    ) {
      return disableAccess.response;
    }

    const studioIds = permittedStudios.map((studio) => studio.id);

    const devices = await readRows<DeviceRow>(
      config.url,
      config.key,
      "access_devices",
      {
        select:
          "id,studio_id,name,device_code,status,door_state,last_seen_at,firmware_version,created_at",
        studio_id: `in.(${studioIds.join(",")})`,
        order: "created_at.desc",
        limit: "500",
      },
    );

    const studioMap = new Map(
      permittedStudios.map((studio) => [studio.id, studio]),
    );

    const result = devices.map((device) => {
      const permissions = studioPermissions.get(device.studio_id);

      return {
        ...device,
        studio_name:
          studioMap.get(device.studio_id)?.name ?? "Клуб не найден",
        studio_is_active:
          studioMap.get(device.studio_id)?.is_active ?? false,
        permissions: {
          can_unlock: permissions?.can_unlock ?? false,
          can_disable: disableAccess.ok,
        },
      };
    });

    return NextResponse.json(
      {
        devices: result,
        studios: permittedStudios.map((studio) => ({
          ...studio,
          can_register:
            studioPermissions.get(studio.id)?.can_register ?? false,
        })),
        permissions: {
          can_disable: disableAccess.ok,
        },
      },
      {
        headers: { "Cache-Control": "no-store" },
      },
    );
  } catch {
    console.error("Admin equipment GET failed.");
    return errorResponse("Не удалось загрузить оборудование.", 503);
  }
}

export async function POST(request: NextRequest) {
  const origin = request.headers.get("origin");

  if (!isTrustedOrigin(origin)) {
    return errorResponse("Недопустимый запрос.", 403);
  }

  const identity = await requireAdminIdentity(request);

  if (!identity.ok) {
    return identity.response;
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

  if (data.action === "disable") {
    if (!isUuid(data.device_id)) {
      return errorResponse("Укажите корректное устройство.", 400);
    }

    const permission = await requirePlatformPermission(
      request,
      "equipment.disable",
    );

    if (!permission.ok) {
      return permission.response;
    }

    try {
      const target = new URL(
        `${config.url}/rest/v1/access_devices`,
      );

      target.searchParams.set("id", `eq.${data.device_id}`);
      target.searchParams.set("status", "eq.active");

      const result = await fetch(target, {
        method: "PATCH",
        headers: {
          ...apiHeaders(config.key),
          "Content-Type": "application/json",
          Prefer: "return=representation",
        },
        body: JSON.stringify({
          status: "disabled",
          updated_at: new Date().toISOString(),
        }),
        cache: "no-store",
        signal: AbortSignal.timeout(10000),
      });

      if (!result.ok) {
        console.error(
          "Disable device failed:",
          result.status,
        );

        return errorResponse(
          "Не удалось отключить устройство.",
          503,
        );
      }

      const rows: unknown = await result.json();

      if (!Array.isArray(rows) || rows.length === 0) {
        return errorResponse(
          "Устройство не найдено или уже отключено.",
          404,
        );
      }

      return NextResponse.json(
        { success: true },
        {
          headers: { "Cache-Control": "no-store" },
        },
      );
    } catch {
      console.error("Disable device operation failed.");

      return errorResponse(
        "Не удалось отключить устройство.",
        503,
      );
    }
  }

  const studioId = data.studio_id;
  const name = data.name;

  if (!isUuid(studioId)) {
    return errorResponse("Выберите клуб.", 400);
  }

  if (
    typeof name !== "string" ||
    name.trim().length < 2 ||
    name.trim().length > 100
  ) {
    return errorResponse(
      "Название устройства должно содержать от 2 до 100 символов.",
      400,
    );
  }

  const permission = await requireStudioPermission(
    request,
    studioId,
    "equipment.register",
  );

  if (!permission.ok) {
    return permission.response;
  }

  try {
    const studios = await readRows<StudioRow>(
      config.url,
      config.key,
      "studios",
      {
        select: "id,name,is_active",
        id: `eq.${studioId}`,
        is_active: "eq.true",
        limit: "1",
      },
    );

    if (studios.length === 0) {
      return errorResponse(
        "Клуб не найден или отключён.",
        400,
      );
    }

    // Секрет показывается только в ответе регистрации.
    // В базе сохраняется только SHA-256 хеш.
    const deviceToken = randomBytes(32).toString("base64url");

    const tokenHash = createHash("sha256")
      .update(deviceToken)
      .digest("hex");

    const deviceCode = randomBytes(5)
      .toString("hex")
      .toUpperCase();

    const result = await fetch(
      `${config.url}/rest/v1/access_devices`,
      {
        method: "POST",
        headers: {
          ...apiHeaders(config.key),
          "Content-Type": "application/json",
          Prefer: "return=representation",
        },
        body: JSON.stringify({
          studio_id: studioId,
          name: name.trim(),
          device_code: deviceCode,
          token_hash: tokenHash,
          status: "active",
          door_state: "unknown",
        }),
        cache: "no-store",
        signal: AbortSignal.timeout(10000),
      },
    );

    if (!result.ok) {
      console.error(
        "Create device failed:",
        result.status,
      );

      return errorResponse(
        "Не удалось зарегистрировать устройство.",
        503,
      );
    }

    const rows: unknown = await result.json();

    const device = Array.isArray(rows)
      ? (rows[0] as DeviceRow | undefined)
      : undefined;

    if (!device) {
      return errorResponse(
        "Не удалось подтвердить регистрацию устройства.",
        503,
      );
    }

    return NextResponse.json(
      {
        device: {
          id: device.id,
          studio_id: device.studio_id,
          name: device.name,
          device_code: device.device_code,
          status: device.status,
          door_state: device.door_state,
          created_at: device.created_at,
          studio_name: studios[0].name,
        },
        device_token: deviceToken,
        token_warning:
          "Сохраните токен сейчас. Повторно показать его нельзя.",
      },
      {
        status: 201,
        headers: { "Cache-Control": "no-store" },
      },
    );
  } catch {
    console.error("Create device operation failed.");

    return errorResponse(
      "Не удалось зарегистрировать устройство.",
      503,
    );
  }
}
