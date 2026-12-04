
import { NextRequest, NextResponse } from "next/server";
import { requireSuperOwner } from "@/app/lib/admin-auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type TemplateRow = {
  id: string;
  studio_id: string | null;
  is_active: boolean;
};

type TemplateItemRow = {
  template_id: string;
  permission_key: string;
  scope_type: "club";
  created_by: string | null;
  updated_by: string | null;
  reason: string | null;
};

type PermissionRow = {
  permission_key: string;
  scope_type: "club" | "platform";
  is_assignable: boolean;
  is_deprecated: boolean;
};

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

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

async function insertTemplateItem(
  config: { url: string; key: string },
  data: {
    template_id: string;
    permission_key: string;
    scope_type: "club";
    created_by: string;
    updated_by: string;
    reason: string | null;
  },
): Promise<void> {
  const target = new URL(
    `${config.url}/rest/v1/staff_permission_template_items`,
  );

  const result = await fetch(target, {
    method: "POST",
    headers: {
      ...apiHeaders(config.key),
      "Content-Type": "application/json",
      Prefer: "return=minimal",
    },
    body: JSON.stringify(data),
    cache: "no-store",
    signal: AbortSignal.timeout(15000),
  });

  if (result.status === 409) {
    throw new Error("permission_already_in_template");
  }

  if (!result.ok) {
    console.error(
      "Staff template item INSERT failed:",
      result.status,
      await result.text().catch(() => ""),
    );

    throw new Error("template_item_insert_failed");
  }
}

async function updateTemplateItemActor(
  config: { url: string; key: string },
  templateId: string,
  permissionKey: string,
  actorUserId: string,
  reason: string | null,
): Promise<boolean> {
  const target = new URL(
    `${config.url}/rest/v1/staff_permission_template_items`,
  );

  target.searchParams.set(
    "template_id",
    `eq.${templateId}`,
  );
  target.searchParams.set(
    "permission_key",
    `eq.${permissionKey}`,
  );
  target.searchParams.set("select", "template_id");

  const result = await fetch(target, {
    method: "PATCH",
    headers: {
      ...apiHeaders(config.key),
      "Content-Type": "application/json",
      Prefer: "return=representation",
    },
    body: JSON.stringify({
      updated_by: actorUserId,
      reason,
    }),
    cache: "no-store",
    signal: AbortSignal.timeout(15000),
  });

  if (!result.ok) {
    console.error(
      "Staff template item actor update failed:",
      result.status,
      await result.text().catch(() => ""),
    );

    throw new Error("template_item_update_failed");
  }

  const rows: unknown = await result.json();

  return Array.isArray(rows) && rows.length === 1;
}

async function deleteTemplateItem(
  config: { url: string; key: string },
  templateId: string,
  permissionKey: string,
): Promise<boolean> {
  const target = new URL(
    `${config.url}/rest/v1/staff_permission_template_items`,
  );

  target.searchParams.set(
    "template_id",
    `eq.${templateId}`,
  );
  target.searchParams.set(
    "permission_key",
    `eq.${permissionKey}`,
  );
  target.searchParams.set("select", "template_id");

  const result = await fetch(target, {
    method: "DELETE",
    headers: {
      ...apiHeaders(config.key),
      Prefer: "return=representation",
    },
    cache: "no-store",
    signal: AbortSignal.timeout(15000),
  });

  if (!result.ok) {
    console.error(
      "Staff template item DELETE failed:",
      result.status,
      await result.text().catch(() => ""),
    );

    throw new Error("template_item_delete_failed");
  }

  const rows: unknown = await result.json();

  return Array.isArray(rows) && rows.length === 1;
}

async function findGlobalTemplate(
  config: { url: string; key: string },
  templateId: string,
): Promise<TemplateRow | null> {
  const templates = await selectRows<TemplateRow>(
    config,
    "staff_permission_templates",
    {
      select: "id,studio_id,is_active",
      id: `eq.${templateId}`,
      studio_id: "is.null",
      limit: "1",
    },
  );

  return templates[0] ?? null;
}

function parseReason(value: unknown): string | null | false {
  if (value === undefined || value === null) {
    return null;
  }

  if (
    typeof value !== "string" ||
    value.trim().length > 1000
  ) {
    return false;
  }

  return value.trim() || null;
}

/**
 * POST /api/admin/staff/templates/permissions
 *
 * Добавляет разрешение в глобальный шаблон.
 *
 * Body:
 *   template_id
 *   permission_key
 *   reason?
 *
 * Только super_owner.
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
  const templateId = data.template_id;
  const permissionKey =
    typeof data.permission_key === "string"
      ? data.permission_key.trim()
      : "";

  const reason = parseReason(data.reason);

  if (!isUuid(templateId)) {
    return errorResponse(
      "Укажите корректный идентификатор шаблона.",
      400,
    );
  }

  if (
    permissionKey.length < 3 ||
    permissionKey.length > 120
  ) {
    return errorResponse(
      "Укажите корректный ключ разрешения.",
      400,
    );
  }

  if (reason === false) {
    return errorResponse(
      "Причина не должна превышать 1000 символов.",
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
    const template = await findGlobalTemplate(
      config,
      templateId,
    );

    if (!template) {
      return errorResponse(
        "Глобальный шаблон не найден.",
        404,
      );
    }

    if (!template.is_active) {
      return errorResponse(
        "Нельзя изменять состав неактивного шаблона.",
        409,
      );
    }

    const permissions = await selectRows<PermissionRow>(
      config,
      "permission_catalog",
      {
        select:
          "permission_key,scope_type,is_assignable,is_deprecated",
        permission_key: `eq.${permissionKey}`,
        limit: "1",
      },
    );

    const permission = permissions[0];

    if (
      !permission ||
      permission.scope_type !== "club" ||
      !permission.is_assignable ||
      permission.is_deprecated
    ) {
      return errorResponse(
        "Это разрешение нельзя включить в шаблон.",
        400,
      );
    }

    await insertTemplateItem(
      config,
      {
        template_id: templateId,
        permission_key: permissionKey,
        scope_type: "club",
        created_by: access.userId,
        updated_by: access.userId,
        reason,
      },
    );

    return json({
      success: true,
      action: "added",
      template_id: templateId,
      permission_key: permissionKey,
    }, 201);
  } catch (error) {
    if (
      error instanceof Error &&
      error.message === "permission_already_in_template"
    ) {
      return errorResponse(
        "Это разрешение уже включено в шаблон.",
        409,
      );
    }

    console.error(
      "Admin staff template permission POST failed:",
      error,
    );

    return errorResponse(
      "Не удалось добавить разрешение в шаблон.",
      503,
    );
  }
}

/**
 * DELETE /api/admin/staff/templates/permissions
 *
 * Удаляет разрешение из глобального шаблона.
 *
 * Query:
 *   template_id
 *   permission_key
 *
 * Body:
 *   reason?
 *
 * Только super_owner.
 *
 * Перед удалением фиксируется actor в updated_by,
 * чтобы DELETE audit trigger сохранил инициатора операции.
 */
export async function DELETE(request: NextRequest) {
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
    request.nextUrl.searchParams.get("template_id");

  const permissionKey =
    request.nextUrl.searchParams.get("permission_key");

  if (!isUuid(templateId)) {
    return errorResponse(
      "Укажите корректный идентификатор шаблона.",
      400,
    );
  }

  if (
    !permissionKey ||
    permissionKey.trim().length < 3 ||
    permissionKey.trim().length > 120
  ) {
    return errorResponse(
      "Укажите корректный ключ разрешения.",
      400,
    );
  }

  let body: unknown = {};
  const rawBody = await request.text();

  if (rawBody.trim()) {
    try {
      body = JSON.parse(rawBody);
    } catch {
      return errorResponse(
        "Некорректный запрос.",
        400,
      );
    }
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

  const reason = parseReason(
    (body as Record<string, unknown>).reason,
  );

  if (reason === false) {
    return errorResponse(
      "Причина не должна превышать 1000 символов.",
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
    const template = await findGlobalTemplate(
      config,
      templateId,
    );

    if (!template) {
      return errorResponse(
        "Глобальный шаблон не найден.",
        404,
      );
    }

    if (!template.is_active) {
      return errorResponse(
        "Нельзя изменять состав неактивного шаблона.",
        409,
      );
    }

    const items = await selectRows<TemplateItemRow>(
      config,
      "staff_permission_template_items",
      {
        select:
          "template_id,permission_key,scope_type,created_by,updated_by,reason",
        template_id: `eq.${templateId}`,
        permission_key: `eq.${permissionKey}`,
        limit: "1",
      },
    );

    if (items.length === 0) {
      return errorResponse(
        "Разрешение не найдено в этом шаблоне.",
        404,
      );
    }

    const actorUpdated = await updateTemplateItemActor(
      config,
      templateId,
      permissionKey,
      access.userId,
      reason,
    );

    if (!actorUpdated) {
      return errorResponse(
        "Разрешение изменилось параллельно. Обновите список и повторите операцию.",
        409,
      );
    }

    const deleted = await deleteTemplateItem(
      config,
      templateId,
      permissionKey,
    );

    if (!deleted) {
      return errorResponse(
        "Разрешение уже было удалено.",
        409,
      );
    }

    return json({
      success: true,
      action: "removed",
      template_id: templateId,
      permission_key: permissionKey,
    });
  } catch (error) {
    console.error(
      "Admin staff template permission DELETE failed:",
      error,
    );

    return errorResponse(
      "Не удалось удалить разрешение из шаблона.",
      503,
    );
  }
}
