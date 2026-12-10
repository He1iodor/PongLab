import { isTrustedOrigin } from "@/lib/security/origin";
import { NextRequest, NextResponse } from "next/server";
import { requireStudioPermission } from "@/app/lib/admin-auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type MembershipRow = {
  user_id: string;
  membership_type: "club_owner" | "staff";
  status: "active" | "suspended" | "revoked";
};

type PermissionCatalogRow = {
  permission_key: string;
  scope_type: "club" | "platform";
  category: string;
  display_name: string;
  description: string | null;
  is_assignable: boolean;
  is_deprecated: boolean;
  is_sensitive: boolean;
};

type StaffPermissionRow = {
  permission_key: string;
  granted_by: string | null;
  created_at: string;
  updated_at: string;
  reason: string | null;
};

type PermissionRpcResult = {
  success?: boolean;
  action?: "grant" | "revoke";
  permission_key?: string;
  changed?: boolean;
};

type PermissionAction = "grant" | "revoke";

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

async function callPermissionRpc(
  config: { url: string; key: string },
  params: {
    actorUserId: string;
    targetUserId: string;
    studioId: string;
    permissionKey: string;
    action: PermissionAction;
    reason: string | null;
  },
): Promise<PermissionRpcResult> {
  const result = await fetch(
    `${config.url}/rest/v1/rpc/admin_set_staff_permission`,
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
        p_permission_key: params.permissionKey,
        p_action: params.action,
        p_reason: params.reason,
      }),
      cache: "no-store",
      signal: AbortSignal.timeout(15000),
    },
  );

  if (!result.ok) {
    console.error(
      "Staff permission RPC failed:",
      result.status,
    );

    throw new Error(
      result.status >= 500
        ? "database_unavailable"
        : "operation_rejected",
    );
  }

  const data: unknown = await result.json();

  if (
    !data ||
    typeof data !== "object" ||
    Array.isArray(data) ||
    (data as PermissionRpcResult).success !== true
  ) {
    throw new Error("invalid_rpc_response");
  }

  return data as PermissionRpcResult;
}

/**
 * GET /api/admin/staff/permissions
 *
 * Query:
 *   studio_id — UUID клуба;
 *   user_id   — UUID сотрудника.
 *
 * Возвращает доступный каталог разрешений
 * и активные разрешения выбранного сотрудника.
 */
export async function GET(request: NextRequest) {
  const studioId =
    request.nextUrl.searchParams.get("studio_id");

  const targetUserId =
    request.nextUrl.searchParams.get("user_id");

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
    const memberships = await selectRows<MembershipRow>(
      config,
      "staff_studio_access",
      {
        select: "user_id,membership_type,status",
        user_id: `eq.${targetUserId}`,
        studio_id: `eq.${studioId}`,
        limit: "1",
      },
    );

    const membership = memberships[0];

    if (
      !membership ||
      membership.membership_type !== "staff" ||
      membership.status !== "active"
    ) {
      return errorResponse(
        "Активный сотрудник этого клуба не найден.",
        404,
      );
    }

    const [catalog, grants] = await Promise.all([
      selectRows<PermissionCatalogRow>(
        config,
        "permission_catalog",
        {
          select:
            "permission_key,scope_type,category,display_name,description,is_assignable,is_deprecated,is_sensitive",
          scope_type: "eq.club",
          is_assignable: "eq.true",
          is_deprecated: "eq.false",
          order: "category.asc,display_name.asc",
          limit: "1000",
        },
      ),

      selectRows<StaffPermissionRow>(
        config,
        "staff_permissions",
        {
          select:
            "permission_key,granted_by,created_at,updated_at,reason",
          user_id: `eq.${targetUserId}`,
          studio_id: `eq.${studioId}`,
          revoked_at: "is.null",
          order: "created_at.asc",
          limit: "1000",
        },
      ),
    ]);

    const activePermissionKeys = new Set(
      grants.map((grant) => grant.permission_key),
    );

    const permissions = catalog.map((permission) => ({
      ...permission,
      granted: activePermissionKeys.has(
        permission.permission_key,
      ),
    }));

    return json({
      success: true,
      studio_id: studioId,
      user_id: targetUserId,
      permissions,
      active_grants: grants,
    });
  } catch (error) {
    console.error(
      "Admin staff permissions GET failed:",
      error,
    );

    return errorResponse(
      "Не удалось загрузить разрешения сотрудника.",
      503,
    );
  }
}

/**
 * POST /api/admin/staff/permissions
 *
 * Body:
 *   studio_id
 *   target_user_id
 *   permission_key
 *   action: grant | revoke
 *   reason?: string
 *
 * Actor ID берётся только из проверенной серверной сессии.
 */
export async function POST(request: NextRequest) {
  const origin = request.headers.get("origin");

  if (!isTrustedOrigin(origin)) {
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
  const permissionKey = data.permission_key;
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

  if (
    typeof permissionKey !== "string" ||
    permissionKey.trim().length < 3 ||
    permissionKey.trim().length > 120
  ) {
    return errorResponse(
      "Укажите корректный ключ разрешения.",
      400,
    );
  }

  if (
    action !== "grant" &&
    action !== "revoke"
  ) {
    return errorResponse(
      "Неизвестная операция с разрешением.",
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
    const result = await callPermissionRpc(
      config,
      {
        actorUserId: access.userId,
        targetUserId,
        studioId,
        permissionKey: permissionKey.trim(),
        action,
        reason,
      },
    );

    return json({
      success: true,
      action,
      changed: result.changed ?? true,
      permission_key:
        result.permission_key ?? permissionKey.trim(),
      user_id: targetUserId,
      studio_id: studioId,
    });
  } catch (error) {
    if (
      error instanceof Error &&
      error.message === "operation_rejected"
    ) {
      return errorResponse(
        "Операция отклонена. Проверьте активное членство сотрудника и возможность выдачи этого разрешения.",
        400,
      );
    }

    console.error(
      "Admin staff permissions POST failed:",
      error,
    );

    return errorResponse(
      "Не удалось изменить разрешение сотрудника.",
      503,
    );
  }
}
