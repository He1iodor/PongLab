
import { NextRequest, NextResponse } from "next/server";
import {
  requireStudioPermission,
  requireSuperOwner,
} from "@/app/lib/admin-auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type TemplateRow = {
  id: string;
  studio_id: string | null;
  template_key: string;
  title: string;
  description: string | null;
  is_active: boolean;
  created_at: string;
  updated_at: string;
  staff_permission_template_items: Array<{
    permission_key: string;
    scope_type: "club";
  }>;
};

type PermissionRow = {
  permission_key: string;
  category: string;
  display_name: string;
  description: string | null;
  is_sensitive: boolean;
};

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const TEMPLATE_KEY_PATTERN =
  /^[a-z0-9][a-z0-9_-]{0,79}$/;

function json(body: unknown, status = 200) {
  return NextResponse.json(body, {
    status,
    headers: {
      "Cache-Control": "no-store",
    },
  });
}

function errorResponse(message: string, status: number) {
  return json({ error: message }, status);
}

function getConfig() {
  const url = process.env.SUPABASE_URL?.replace(/\/+$/, "");
  const key = process.env.SUPABASE_SECRET_KEY;

  return url && key ? { url, key } : null;
}

function isUuid(value: unknown): value is string {
  return (
    typeof value === "string" &&
    UUID_PATTERN.test(value)
  );
}

function apiHeaders(key: string) {
  return {
    apikey: key,
    Authorization: `Bearer ${key}`,
  };
}

function checkSameOrigin(request: NextRequest) {
  const origin = request.headers.get("origin");

  return Boolean(
    origin &&
    origin === new URL(request.url).origin,
  );
}

async function selectRows<T>(
  config: { url: string; key: string },
  table: string,
  params: Record<string, string>,
): Promise<T[]> {
  const target = new URL(
    `${config.url}/rest/v1/${table}`,
  );

  for (const [name, value] of Object.entries(params)) {
    target.searchParams.set(name, value);
  }

  const result = await fetch(target, {
    headers: apiHeaders(config.key),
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

async function insertTemplate(
  config: { url: string; key: string },
  data: {
    template_key: string;
    title: string;
    description: string | null;
    created_by: string;
    updated_by: string;
    studio_id: null;
    is_active: true;
  },
): Promise<TemplateRow> {
  const target = new URL(
    `${config.url}/rest/v1/staff_permission_templates`,
  );

  target.searchParams.set(
    "select",
    "id,studio_id,template_key,title,description,is_active,created_at,updated_at",
  );

  const result = await fetch(target, {
    method: "POST",
    headers: {
      ...apiHeaders(config.key),
      "Content-Type": "application/json",
      Prefer: "return=representation",
    },
    body: JSON.stringify(data),
    cache: "no-store",
    signal: AbortSignal.timeout(15000),
  });

  if (result.status === 409) {
    throw new Error("template_key_conflict");
  }

  if (!result.ok) {
    console.error(
      "Staff template INSERT failed:",
      result.status,
      await result.text().catch(() => ""),
    );

    throw new Error("template_insert_failed");
  }

  const rows: unknown = await result.json();

  if (!Array.isArray(rows) || rows.length !== 1) {
    throw new Error("invalid_template_insert_response");
  }

  return rows[0] as TemplateRow;
}

async function updateTemplate(
  config: { url: string; key: string },
  templateId: string,
  data: Record<string, unknown>,
): Promise<boolean> {
  const target = new URL(
    `${config.url}/rest/v1/staff_permission_templates`,
  );

  target.searchParams.set("id", `eq.${templateId}`);
  target.searchParams.set("studio_id", "is.null");
  target.searchParams.set("select", "id");

  const result = await fetch(target, {
    method: "PATCH",
    headers: {
      ...apiHeaders(config.key),
      "Content-Type": "application/json",
      Prefer: "return=representation",
    },
    body: JSON.stringify(data),
    cache: "no-store",
    signal: AbortSignal.timeout(15000),
  });

  if (!result.ok) {
    console.error(
      "Staff template UPDATE failed:",
      result.status,
      await result.text().catch(() => ""),
    );

    throw new Error("template_update_failed");
  }

  const rows: unknown = await result.json();

  return Array.isArray(rows) && rows.length === 1;
}

/**
 * GET /api/admin/staff/templates?studio_id=<uuid>
 *
 * Возвращает глобальные шаблоны и каталог разрешений,
 * доступных для включения в шаблоны.
 *
 * Владельцы клубов видят только активные шаблоны.
 * Super owner может запросить также неактивные.
 */
export async function GET(request: NextRequest) {
  const studioId =
    request.nextUrl.searchParams.get("studio_id");

  if (!isUuid(studioId)) {
    return errorResponse(
      "Укажите корректный идентификатор клуба.",
      400,
    );
  }

  const access = await requireStudioPermission(
    request,
    studioId,
    "staff.manage",
  );

  if (!access.ok) {
    return access.response;
  }

  const includeInactive =
    access.role === "super_owner" &&
    request.nextUrl.searchParams.get("include_inactive") === "true";

  const config = getConfig();

  if (!config) {
    return errorResponse(
      "Сервис временно недоступен.",
      503,
    );
  }

  try {
    const templateParams: Record<string, string> = {
      select:
        "id,studio_id,template_key,title,description,is_active,created_at,updated_at,staff_permission_template_items(permission_key,scope_type)",
      studio_id: "is.null",
      order: "title.asc",
      limit: "500",
    };

    if (!includeInactive) {
      templateParams.is_active = "eq.true";
    }

    const [templates, permissions] = await Promise.all([
      selectRows<TemplateRow>(
        config,
        "staff_permission_templates",
        templateParams,
      ),

      selectRows<PermissionRow>(
        config,
        "permission_catalog",
        {
          select:
            "permission_key,category,display_name,description,is_sensitive",
          scope_type: "eq.club",
          is_assignable: "eq.true",
          is_deprecated: "eq.false",
          order: "category.asc,display_name.asc",
          limit: "1000",
        },
      ),
    ]);

    return json({
      success: true,
      studio_id: studioId,
      scope: "global",
      templates,
      available_permissions: permissions,
    });
  } catch (error) {
    console.error(
      "Admin staff templates GET failed:",
      error,
    );

    return errorResponse(
      "Не удалось загрузить шаблоны разрешений.",
      503,
    );
  }
}

/**
 * POST /api/admin/staff/templates
 *
 * Создание глобального шаблона.
 * Доступно только super_owner.
 *
 * Body:
 *   template_key
 *   title
 *   description?
 */
export async function POST(request: NextRequest) {
  if (!checkSameOrigin(request)) {
    return errorResponse(
      "Недопустимый запрос.",
      403,
    );
  }

  const access = await requireSuperOwner(request);

  if (!access.ok) {
    return access.response;
  }

  let body: unknown;

  try {
    body = await request.json();
  } catch {
    return errorResponse(
      "Некорректный запрос.",
      400,
    );
  }

  if (
    !body ||
    typeof body !== "object" ||
    Array.isArray(body)
  ) {
    return errorResponse(
      "Некорректный запрос.",
      400,
    );
  }

  const data = body as Record<string, unknown>;

  const templateKey =
    typeof data.template_key === "string"
      ? data.template_key.trim()
      : "";

  const title =
    typeof data.title === "string"
      ? data.title.trim()
      : "";

  let description: string | null = null;

  if (
    data.description !== undefined &&
    data.description !== null
  ) {
    if (typeof data.description !== "string") {
      return errorResponse(
        "Описание должно быть текстом.",
        400,
      );
    }

    description = data.description.trim() || null;
  }

  if (!TEMPLATE_KEY_PATTERN.test(templateKey)) {
    return errorResponse(
      "Ключ шаблона должен содержать от 1 до 80 символов: латинские буквы в нижнем регистре, цифры, дефис или подчёркивание.",
      400,
    );
  }

  if (title.length < 1 || title.length > 120) {
    return errorResponse(
      "Название шаблона должно содержать от 1 до 120 символов.",
      400,
    );
  }

  if (description && description.length > 2000) {
    return errorResponse(
      "Описание не должно превышать 2000 символов.",
      400,
    );
  }

  const config = getConfig();

  if (!config) {
    return errorResponse(
      "Сервис временно недоступен.",
      503,
    );
  }

  try {
    const template = await insertTemplate(
      config,
      {
        template_key: templateKey,
        title,
        description,
        created_by: access.userId,
        updated_by: access.userId,
        studio_id: null,
        is_active: true,
      },
    );

    return json({
      success: true,
      template,
    }, 201);
  } catch (error) {
    if (
      error instanceof Error &&
      error.message === "template_key_conflict"
    ) {
      return errorResponse(
        "Шаблон с таким ключом уже существует.",
        409,
      );
    }

    console.error(
      "Admin staff templates POST failed:",
      error,
    );

    return errorResponse(
      "Не удалось создать шаблон.",
      503,
    );
  }
}

/**
 * PATCH /api/admin/staff/templates?id=<uuid>
 *
 * Изменение названия, описания или активности
 * глобального шаблона.
 *
 * Физическое удаление шаблонов не предусмотрено.
 */
export async function PATCH(request: NextRequest) {
  if (!checkSameOrigin(request)) {
    return errorResponse(
      "Недопустимый запрос.",
      403,
    );
  }

  const access = await requireSuperOwner(request);

  if (!access.ok) {
    return access.response;
  }

  const templateId =
    request.nextUrl.searchParams.get("id");

  if (!isUuid(templateId)) {
    return errorResponse(
      "Укажите корректный идентификатор шаблона.",
      400,
    );
  }

  let body: unknown;

  try {
    body = await request.json();
  } catch {
    return errorResponse(
      "Некорректный запрос.",
      400,
    );
  }

  if (
    !body ||
    typeof body !== "object" ||
    Array.isArray(body)
  ) {
    return errorResponse(
      "Некорректный запрос.",
      400,
    );
  }

  const input = body as Record<string, unknown>;
  const allowedFields = new Set([
    "title",
    "description",
    "is_active",
  ]);

  if (
    Object.keys(input).length === 0 ||
    Object.keys(input).some(
      (key) => !allowedFields.has(key),
    )
  ) {
    return errorResponse(
      "Укажите допустимые поля для изменения шаблона.",
      400,
    );
  }

  const update: Record<string, unknown> = {
    updated_by: access.userId,
    updated_at: new Date().toISOString(),
  };

  if (input.title !== undefined) {
    if (
      typeof input.title !== "string" ||
      input.title.trim().length < 1 ||
      input.title.trim().length > 120
    ) {
      return errorResponse(
        "Название шаблона должно содержать от 1 до 120 символов.",
        400,
      );
    }

    update.title = input.title.trim();
  }

  if (input.description !== undefined) {
    if (
      input.description !== null &&
      typeof input.description !== "string"
    ) {
      return errorResponse(
        "Описание должно быть текстом или null.",
        400,
      );
    }

    const description =
      typeof input.description === "string"
        ? input.description.trim()
        : null;

    if (description && description.length > 2000) {
      return errorResponse(
        "Описание не должно превышать 2000 символов.",
        400,
      );
    }

    update.description = description || null;
  }

  if (input.is_active !== undefined) {
    if (typeof input.is_active !== "boolean") {
      return errorResponse(
        "Поле is_active должно быть логическим значением.",
        400,
      );
    }

    update.is_active = input.is_active;
  }

  const config = getConfig();

  if (!config) {
    return errorResponse(
      "Сервис временно недоступен.",
      503,
    );
  }

  try {
    const updated = await updateTemplate(
      config,
      templateId,
      update,
    );

    if (!updated) {
      return errorResponse(
        "Глобальный шаблон не найден.",
        404,
      );
    }

    return json({
      success: true,
      template_id: templateId,
      updated: true,
      is_active:
        typeof update.is_active === "boolean"
          ? update.is_active
          : undefined,
    });
  } catch (error) {
    console.error(
      "Admin staff templates PATCH failed:",
      error,
    );

    return errorResponse(
      "Не удалось изменить шаблон.",
      503,
    );
  }
}
