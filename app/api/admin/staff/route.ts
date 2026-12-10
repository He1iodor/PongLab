import { isTrustedOrigin } from "@/lib/security/origin";
import { NextRequest, NextResponse } from "next/server";
import { requireStudioPermission } from "@/app/lib/admin-auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type MembershipRow = {
  user_id: string;
  studio_id: string;
  granted_by: string | null;
  membership_type: "club_owner" | "staff";
  status: "active" | "suspended" | "revoked";
  created_at: string;
  updated_at: string;
  updated_by: string | null;
  revoked_at: string | null;
  revoked_by: string | null;
  reason: string | null;
};

type UserRow = {
  id: string;
  phone: string;
  full_name: string | null;
  created_at: string;
};

type MembershipRpcResult = {
  success?: boolean;
  changed?: boolean;
  status?: string;
  membership_type?: string;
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

async function callMembershipRpc(
  config: { url: string; key: string },
  params: {
    actorUserId: string;
    targetUserId: string;
    studioId: string;
    action: "grant" | "suspend" | "revoke";
    reason: string | null;
  },
): Promise<MembershipRpcResult> {
  const result = await fetch(
    `${config.url}/rest/v1/rpc/admin_set_staff_membership`,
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
        p_action: params.action,
        p_membership_type: "staff",
        p_reason: params.reason,
      }),
      cache: "no-store",
      signal: AbortSignal.timeout(15000),
    },
  );

  if (!result.ok) {
    console.error(
      "Staff membership RPC failed:",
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
    (data as MembershipRpcResult).success !== true
  ) {
    throw new Error("invalid_rpc_response");
  }

  return data as MembershipRpcResult;
}

/**
 * GET /api/admin/staff?studio_id=<uuid>
 *
 * Возвращает историю членства сотрудников выбранного клуба.
 * Доступ разрешён только пользователям с staff.manage.
 */
export async function GET(request: NextRequest) {
  const studioId = request.nextUrl.searchParams.get("studio_id");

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
        select:
          "user_id,studio_id,granted_by,membership_type,status,created_at,updated_at,updated_by,revoked_at,revoked_by,reason",
        studio_id: `eq.${studioId}`,
        membership_type: "eq.staff",
        order: "created_at.desc",
        limit: "1000",
      },
    );

    if (memberships.length === 0) {
      return json({
        success: true,
        studio_id: studioId,
        employees: [],
      });
    }

    const userIds = [
      ...new Set(
        memberships
          .map((membership) => membership.user_id)
          .filter(isUuid),
      ),
    ];

    if (userIds.length === 0) {
      return json({
        success: true,
        studio_id: studioId,
        employees: [],
      });
    }

    const users = await selectRows<UserRow>(
      config,
      "users",
      {
        select: "id,phone,full_name,created_at",
        id: `in.(${userIds.join(",")})`,
        limit: "1000",
      },
    );

    const usersById = new Map(
      users.map((user) => [user.id, user]),
    );

    const employees = memberships.map((membership) => {
      const user = usersById.get(membership.user_id);

      return {
        user_id: membership.user_id,
        studio_id: membership.studio_id,
        full_name: user?.full_name ?? null,
        phone: user?.phone ?? null,
        user_created_at: user?.created_at ?? null,
        membership_type: membership.membership_type,
        status: membership.status,
        granted_by: membership.granted_by,
        created_at: membership.created_at,
        updated_at: membership.updated_at,
        updated_by: membership.updated_by,
        revoked_at: membership.revoked_at,
        revoked_by: membership.revoked_by,
        reason: membership.reason,
      };
    });

    return json({
      success: true,
      studio_id: studioId,
      employees,
    });
  } catch (error) {
    console.error("Admin staff GET failed:", error);

    return errorResponse(
      "Не удалось загрузить список сотрудников.",
      503,
    );
  }
}

/**
 * POST /api/admin/staff
 *
 * Actions:
 *   grant   — добавить или повторно активировать сотрудника;
 *   suspend — временно приостановить доступ;
 *   revoke  — отозвать доступ.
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
  const action = data.action;

  if (!isUuid(studioId)) {
    return errorResponse(
      "Укажите корректный идентификатор клуба.",
      400,
    );
  }

  if (!isUuid(targetUserId)) {
    return errorResponse(
      "Укажите корректный идентификатор пользователя.",
      400,
    );
  }

  if (
    action !== "grant" &&
    action !== "suspend" &&
    action !== "revoke"
  ) {
    return errorResponse(
      "Неизвестная операция с доступом сотрудника.",
      400,
    );
  }

  let reason: string | null = null;

  if (data.reason !== undefined && data.reason !== null) {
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

  if (
    (action === "suspend" || action === "revoke") &&
    !reason
  ) {
    return errorResponse(
      "Для приостановки или отзыва доступа необходимо указать причину.",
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
    const result = await callMembershipRpc(
      config,
      {
        actorUserId: access.userId,
        targetUserId,
        studioId,
        action,
        reason,
      },
    );

    return json({
      success: true,
      changed: result.changed ?? true,
      action,
      status: result.status ?? (
        action === "grant"
          ? "active"
          : action === "suspend"
            ? "suspended"
            : "revoked"
      ),
      membership_type: "staff",
      user_id: targetUserId,
      studio_id: studioId,
    });
  } catch (error) {
    if (
      error instanceof Error &&
      error.message === "operation_rejected"
    ) {
      return errorResponse(
        "Операция отклонена. Проверьте существование пользователя, членство и полномочия.",
        400,
      );
    }

    console.error("Admin staff POST failed:", error);

    return errorResponse(
      "Не удалось изменить доступ сотрудника.",
      503,
    );
  }
}
