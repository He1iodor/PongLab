
import { NextRequest, NextResponse } from "next/server";
import { requireStudioPermission } from "@/app/lib/admin-auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type TemplateRow = {
  id: string;
  studio_id: string | null;
  is_active: boolean;
};

type TemplateAction = "apply" | "sync";

type TemplateRpcResult = {
  success?: boolean;
  action?: "apply_template" | "sync_template";
  template_id?: string;
  target_user_id?: string;
  studio_id?: string;
  template_permission_count?: number;
  revoked_count?: number;
  granted_or_reactivated_count?: number;
  full_replacement?: boolean;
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

async function callTemplateRpc(
  config: { url: string; key: string },
  params: {
    actorUserId: string;
    targetUserId: string;
    studioId: string;
    templateId: string;
    action: TemplateAction;
    reason: string | null;
  },
): Promise<TemplateRpcResult> {
  const functionName =
    params.action === "apply"
      ? "admin_apply_staff_permission_template"
      : "admin_sync_staff_permissions_with_template";

  const result = await fetch(
    `${config.url}/rest/v1/rpc/${functionName}`,
    {
      method: "POST",
      headers: {
        ...apiHeaders(config.key),
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        p_actor_user_id: params.actorUserId,
        p_target_user_id: params.targetUserId,
        p_studio_id: params.studioId,
        p_template_id: params.templateId,
        p_reason: params.reason,
      }),
      cache: "no-store",
      signal: AbortSignal.timeout(20000),
    },
  );

  if (!result.ok) {
    console.error(
      `Staff template RPC ${functionName} failed:`,
      result.status,
    );

    throw new Error(
      result.status === 400
        ? "operation_rejected"
        : "database_unavailable",
    );
  }

  const data: unknown = await result.json();

  if (
    !data ||
    typeof data !== "object" ||
    Array.isArray(data) ||
    (data as TemplateRpcResult).success !== true
  ) {
    throw new Error("invalid_rpc_response");
  }

  return data as TemplateRpcResult;
}

/**
 * POST /api/admin/staff/templates/apply
 *
 * Применение или синхронизация глобального шаблона
 * разрешений для сотрудника в конкретном клубе.
 *
 * Body:
 *   studio_id
 *   target_user_id
 *   template_id
 *   action: apply | sync
 *   reason?
 *
 * apply:
 *   Добавляет права шаблона.
 *   Сохраняет индивидуальные права сотрудника.
 *
 * sync:
 *   Оставляет ровно права шаблона.
 *   Отзывает остальные активные права.
 *
 * Actor ID берётся только из проверенной сессии.
 * Все изменения выполняются атомарной SQL-функцией.
 */
export async function POST(request: NextRequest) {
  if (!checkSameOrigin(request)) {
    return errorResponse(
      "Недопустимый запрос.",
      403,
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

  const data = body as Record<string, unknown>;

  const studioId = data.studio_id;
  const targetUserId = data.target_user_id;
  const templateId = data.template_id;
  const action = data.action;

  if (!isUuid(studioId)) {
    return errorResponse(
      "Укажите корректный идентификатор клуба.",
      400,
    );
  }

  if (!isUuid(targetUserId)) {
    return errorResponse(
      "Укажите корректный идентификатор сотрудника.",
      400,
    );
  }

  if (!isUuid(templateId)) {
    return errorResponse(
      "Укажите корректный идентификатор шаблона.",
      400,
    );
  }

  if (
    action !== "apply" &&
    action !== "sync"
  ) {
    return errorResponse(
      "Неизвестный режим применения шаблона.",
      400,
    );
  }

  let reason: string | null = null;

  if (
    data.reason !== undefined &&
    data.reason !== null
  ) {
    if (
      typeof data.reason !== "string" ||
      data.reason.trim().length > 1000
    ) {
      return errorResponse(
        "Причина не должна превышать 1000 символов.",
        400,
      );
    }

    reason = data.reason.trim() || null;
  }

  const access = await requireStudioPermission(
    request,
    studioId,
    "staff.manage",
  );

  if (!access.ok) {
    return access.response;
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
        "Нельзя применять неактивный шаблон.",
        409,
      );
    }

    const result = await callTemplateRpc(
      config,
      {
        actorUserId: access.userId,
        targetUserId,
        studioId,
        templateId,
        action,
        reason,
      },
    );

    return json({
      success: true,
      action,
      template_id: templateId,
      target_user_id: targetUserId,
      studio_id: studioId,
      template_permission_count:
        result.template_permission_count ?? 0,
      granted_or_reactivated_count:
        result.granted_or_reactivated_count ?? 0,
      revoked_count:
        result.revoked_count ?? 0,
      full_replacement:
        result.full_replacement ?? action === "sync",
    });
  } catch (error) {
    if (
      error instanceof Error &&
      error.message === "operation_rejected"
    ) {
      return errorResponse(
        "Операция отклонена. Проверьте активное членство сотрудника, активность шаблона и полномочия владельца.",
        400,
      );
    }

    console.error(
      "Admin staff template apply POST failed:",
      error,
    );

    return errorResponse(
      "Не удалось применить шаблон. Проверьте доступность базы данных и наличие SQL-функций.",
      503,
    );
  }
}
