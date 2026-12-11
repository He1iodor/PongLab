
import { NextRequest, NextResponse } from "next/server";
import { requireStudioPermission } from "@/app/lib/admin-auth";
import { isTrustedOrigin } from "@/lib/security/origin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type ServiceKey = "joint_play" | "coach_session";
type ChargeMode = "per_slot" | "per_group";

type AvailabilityRules = {
  weekdays?: number[];
  date_ranges?: Array<{ from: string; to: string }>;
  time_intervals?: Array<{ starts_at: string; ends_at: string }>;
};

type NormalizedAvailabilityRules = {
  weekdays: number[];
  date_ranges: Array<{ from: string; to: string }>;
  time_intervals: Array<{ starts_at: string; ends_at: string }>;
};

type StudioRow = {
  id: string;
  name: string;
  address: string | null;
  city_id: string;
  timezone: string;
  is_active: boolean;
};

type ServiceRow = {
  id: string;
  studio_id: string;
  service_key: ServiceKey;
  title: string;
  description: string | null;
  is_enabled: boolean;
  price_rub: number;
  charge_mode: ChargeMode;
  availability_rules: AvailabilityRules | null;
  updated_at: string;
};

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

function apiHeaders(key: string) {
  return {
    apikey: key,
    Authorization: `Bearer ${key}`,
    "Content-Type": "application/json",
  };
}

function isUuid(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)
  );
}

async function selectRows<T>(
  table: string,
  params: Record<string, string>,
): Promise<T[]> {
  const config = getConfig();

  if (!config) {
    throw new Error("Supabase configuration is unavailable.");
  }

  const target = new URL(`${config.url}/rest/v1/${table}`);

  for (const [key, value] of Object.entries(params)) {
    target.searchParams.set(key, value);
  }

  const result = await fetch(target, {
    headers: apiHeaders(config.key),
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

function validateAvailabilityRules(value: unknown): value is AvailabilityRules {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }

  const rules = value as Record<string, unknown>;

  if (rules.weekdays !== undefined) {
    if (
      !Array.isArray(rules.weekdays) ||
      rules.weekdays.some(
        (day) =>
          !Number.isInteger(day) ||
          Number(day) < 1 ||
          Number(day) > 7,
      )
    ) {
      return false;
    }
  }

  if (rules.date_ranges !== undefined) {
    if (
      !Array.isArray(rules.date_ranges) ||
      rules.date_ranges.some((range) => {
        if (!range || typeof range !== "object" || Array.isArray(range)) {
          return true;
        }

        const item = range as Record<string, unknown>;

        return (
          typeof item.from !== "string" ||
          typeof item.to !== "string" ||
          !/^\d{4}-\d{2}-\d{2}$/.test(item.from) ||
          !/^\d{4}-\d{2}-\d{2}$/.test(item.to) ||
          item.from > item.to
        );
      })
    ) {
      return false;
    }
  }

  if (rules.time_intervals !== undefined) {
    if (
      !Array.isArray(rules.time_intervals) ||
      rules.time_intervals.some((interval) => {
        if (
          !interval ||
          typeof interval !== "object" ||
          Array.isArray(interval)
        ) {
          return true;
        }

        const item = interval as Record<string, unknown>;

        return (
          typeof item.starts_at !== "string" ||
          typeof item.ends_at !== "string" ||
          !/^([01]\d|2[0-3]):[0-5]\d$/.test(item.starts_at) ||
          !/^([01]\d|2[0-3]):[0-5]\d$/.test(item.ends_at) ||
          item.starts_at >= item.ends_at
        );
      })
    ) {
      return false;
    }
  }

  return true;
}

/**
 * Приводит правила доступности к единой структуре.
 *
 * null, {}, отсутствующие поля и пустые массивы
 * должны давать одинаковый результат.
 *
 * Порядок элементов также не должен влиять
 * на сравнение настроек.
 */
function normalizeAvailabilityRules(
  value: AvailabilityRules | null | undefined,
): NormalizedAvailabilityRules {
  const weekdays = Array.isArray(value?.weekdays)
    ? [...new Set(value.weekdays)].sort((a, b) => a - b)
    : [];

  const dateRanges = Array.isArray(value?.date_ranges)
    ? value.date_ranges
        .map((item) => ({
          from: item.from,
          to: item.to,
        }))
        .sort(
          (a, b) =>
            a.from.localeCompare(b.from) ||
            a.to.localeCompare(b.to),
        )
    : [];

  const timeIntervals = Array.isArray(value?.time_intervals)
    ? value.time_intervals
        .map((item) => ({
          starts_at: item.starts_at,
          ends_at: item.ends_at,
        }))
        .sort(
          (a, b) =>
            a.starts_at.localeCompare(b.starts_at) ||
            a.ends_at.localeCompare(b.ends_at),
        )
    : [];

  return {
    weekdays,
    date_ranges: dateRanges,
    time_intervals: timeIntervals,
  };
}

function stableJson(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(stableJson).join(",")}]`;
  }

  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record).sort();

    return `{${keys
      .map((key) => `${JSON.stringify(key)}:${stableJson(record[key])}`)
      .join(",")}}`;
  }

  return JSON.stringify(value) ?? "null";
}

export async function GET(request: NextRequest) {
  try {
    const studios = await selectRows<StudioRow>("studios", {
      select: "id,name,address,city_id,timezone,is_active",
      is_active: "eq.true",
      order: "name.asc",
    });

    const permittedStudios: StudioRow[] = [];

    for (const studio of studios) {
      const access = await requireStudioPermission(
        request,
        studio.id,
        "services.view",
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
      return response({ studios: [], services: [] });
    }

    const studioIds = permittedStudios.map((studio) => studio.id);

    const services = await selectRows<ServiceRow>("studio_services", {
      select:
        "id,studio_id,service_key,title,description,is_enabled,price_rub,charge_mode,availability_rules,updated_at",
      studio_id: `in.(${studioIds.join(",")})`,
      order: "studio_id.asc,service_key.asc",
    });

    return response({
      studios: permittedStudios,
      services,
    });
  } catch (error) {
    console.error("[admin-services] GET failed", {
      errorName: error instanceof Error ? error.name : "UnknownError",
    });

    return response(
      { error: "Не удалось загрузить настройки услуг." },
      503,
    );
  }
}

export async function PUT(request: NextRequest) {
  if (!isTrustedOrigin(request.headers.get("origin"))) {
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

  const studioId = input.studio_id;
  const serviceKey = input.service_key;
  const title =
    typeof input.title === "string" ? input.title.trim() : "";
  const description =
    typeof input.description === "string"
      ? input.description.trim()
      : null;
  const price = input.price_rub;
  const enabled = input.is_enabled;
  const chargeMode = input.charge_mode;
  const rules = input.availability_rules;

  if (
    !isUuid(studioId) ||
    (serviceKey !== "joint_play" && serviceKey !== "coach_session") ||
    title.length < 1 ||
    title.length > 120 ||
    (description !== null && description.length > 1000) ||
    !Number.isSafeInteger(price) ||
    Number(price) < 0 ||
    typeof enabled !== "boolean" ||
    (chargeMode !== "per_slot" && chargeMode !== "per_group") ||
    !validateAvailabilityRules(rules)
  ) {
    return response(
      {
        error:
          "Проверьте название, цену и правила доступности услуги.",
      },
      400,
    );
  }

  if (enabled && Number(price) < 1) {
    return response(
      { error: "Для включённой услуги укажите цену больше нуля." },
      400,
    );
  }

  const config = getConfig();

  if (!config) {
    return response({ error: "Сервис временно недоступен." }, 503);
  }

  try {
    const currentRows = await selectRows<ServiceRow>("studio_services", {
      select:
        "id,studio_id,service_key,title,description,is_enabled,price_rub,charge_mode,availability_rules,updated_at",
      studio_id: `eq.${studioId}`,
      service_key: `eq.${serviceKey}`,
      limit: "1",
    });

    const current = currentRows[0] ?? null;

    const settingsChanged =
      !current ||
      current.title !== title ||
      (current.description ?? null) !== (description || null) ||
      Number(current.price_rub) !== Number(price) ||
      current.charge_mode !== chargeMode ||
      stableJson(
        normalizeAvailabilityRules(current.availability_rules),
      ) !==
        stableJson(normalizeAvailabilityRules(rules));

    const permissionKey = settingsChanged
      ? "services.manage"
      : "services.availability.manage";

    const access = await requireStudioPermission(
      request,
      studioId,
      permissionKey,
    );

    if (!access.ok) {
      return access.response;
    }

    if (!settingsChanged && current) {
      const target = new URL(
        `${config.url}/rest/v1/studio_services`,
      );

      target.searchParams.set("studio_id", `eq.${studioId}`);
      target.searchParams.set("service_key", `eq.${serviceKey}`);

      const result = await fetch(target, {
        method: "PATCH",
        headers: {
          ...apiHeaders(config.key),
          Prefer: "return=representation",
        },
        body: JSON.stringify({
          is_enabled: enabled,
          updated_at: new Date().toISOString(),
        }),
        cache: "no-store",
        signal: AbortSignal.timeout(10000),
      });

      if (!result.ok) {
        console.error("[admin-services] availability update failed", {
          status: result.status,
        });

        return response(
          { error: "Не удалось изменить доступность услуги." },
          503,
        );
      }

      const rows: unknown = await result.json();
      const service = Array.isArray(rows) ? rows[0] : null;

      if (!service) {
        return response(
          { error: "Услуга не найдена или уже удалена." },
          404,
        );
      }

      return response({ success: true, service });
    }

    const target = new URL(
      `${config.url}/rest/v1/studio_services`,
    );

    target.searchParams.set("on_conflict", "studio_id,service_key");

    const result = await fetch(target, {
      method: "POST",
      headers: {
        ...apiHeaders(config.key),
        Prefer: "resolution=merge-duplicates,return=representation",
      },
      body: JSON.stringify({
        studio_id: studioId,
        service_key: serviceKey as ServiceKey,
        title,
        description: description || null,
        price_rub: Number(price),
        is_enabled: enabled,
        charge_mode: chargeMode as ChargeMode,
        availability_rules: normalizeAvailabilityRules(rules),
        updated_at: new Date().toISOString(),
      }),
      cache: "no-store",
      signal: AbortSignal.timeout(10000),
    });

    if (!result.ok) {
      console.error("[admin-services] upsert failed", {
        status: result.status,
      });

      return response({ error: "Не удалось сохранить услугу." }, 503);
    }

    const rows: unknown = await result.json();

    return response({
      success: true,
      service: Array.isArray(rows) ? rows[0] : null,
    });
  } catch (error) {
    console.error("[admin-services] PUT failed", {
      errorName: error instanceof Error ? error.name : "UnknownError",
    });

    return response(
      { error: "Не удалось сохранить услугу." },
      503,
    );
  }
}
