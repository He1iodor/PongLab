import { isTrustedOrigin } from "@/lib/security/origin";
import { NextRequest, NextResponse } from "next/server";
import { requireStudioPermission } from "@/app/lib/admin-auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NOTIFICATION_CHANNELS = [
  "panel",
  "telegram",
  "max",
] as const;

const NOTIFICATION_EVENTS = [
  "booking",
  "payment",
  "support",
  "equipment",
  "system",
  "extension_offer",
  "training",
  "schedule",
  "booking_cancelled",
  "booking_transfer",
  "payment_status",
  "refund_request",
  "task",
] as const;

type NotificationChannel =
  (typeof NOTIFICATION_CHANNELS)[number];

type NotificationEvent =
  (typeof NOTIFICATION_EVENTS)[number];

type MembershipRow = {
  user_id: string;
  membership_type: "club_owner" | "staff";
  status: "active" | "suspended" | "revoked";
};

type NotificationGrantRow = {
  user_id: string;
  studio_id: string;
  event_type: NotificationEvent;
  channel: NotificationChannel;
  enabled: boolean;
  is_mandatory: boolean;
  granted_by: string | null;
  created_at: string;
  updated_at: string;
  updated_by: string | null;
  revoked_at: string | null;
  revoked_by: string | null;
  reason: string | null;
};

type NotificationRpcResult = {
  success?: boolean;
  event_type?: NotificationEvent;
  channel?: NotificationChannel;
  enabled?: boolean;
  is_mandatory?: boolean;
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

function isNotificationChannel(
  value: unknown,
): value is NotificationChannel {
  return (
    typeof value === "string" &&
    NOTIFICATION_CHANNELS.includes(
      value as NotificationChannel,
    )
  );
}

function isNotificationEvent(
  value: unknown,
): value is NotificationEvent {
  return (
    typeof value === "string" &&
    NOTIFICATION_EVENTS.includes(
      value as NotificationEvent,
    )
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

async function callNotificationRpc(
  config: { url: string; key: string },
  params: {
    actorUserId: string;
    targetUserId: string;
    studioId: string;
    eventType: NotificationEvent;
    channel: NotificationChannel;
    enabled: boolean;
    isMandatory: boolean;
    reason: string | null;
  },
): Promise<NotificationRpcResult> {
  const result = await fetch(
    `${config.url}/rest/v1/rpc/admin_set_staff_notification_grant`,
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
        p_event_type: params.eventType,
        p_channel: params.channel,
        p_enabled: params.enabled,
        p_is_mandatory: params.isMandatory,
        p_reason: params.reason,
      }),
      cache: "no-store",
      signal: AbortSignal.timeout(15000),
    },
  );

  if (!result.ok) {
    const responseText = await result.text();

    if (
      responseText.includes(
        "Mandatory notification cannot be disabled",
      )
    ) {
      throw new Error("mandatory_notification");
    }

    console.error(
      "Staff notification RPC failed:",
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
    (data as NotificationRpcResult).success !== true
  ) {
    throw new Error("invalid_rpc_response");
  }

  return data as NotificationRpcResult;
}

async function verifyActiveStaffMembership(
  config: { url: string; key: string },
  studioId: string,
  targetUserId: string,
): Promise<boolean> {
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

  return Boolean(
    membership &&
    membership.membership_type === "staff" &&
    membership.status === "active",
  );
}

/**
 * GET /api/admin/staff/notifications
 *
 * Query:
 *   studio_id — UUID клуба;
 *   user_id   — UUID сотрудника.
 *
 * Возвращает текущие настройки уведомлений сотрудника,
 * список доступных каналов и типов событий.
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
    const isActiveStaff =
      await verifyActiveStaffMembership(
        config,
        studioId,
        targetUserId,
      );

    if (!isActiveStaff) {
      return errorResponse(
        "Активный сотрудник этого клуба не найден.",
        404,
      );
    }

    const grants =
      await selectRows<NotificationGrantRow>(
        config,
        "staff_notification_grants",
        {
          select:
            "user_id,studio_id,event_type,channel,enabled,is_mandatory,granted_by,created_at,updated_at,updated_by,revoked_at,revoked_by,reason",
          user_id: `eq.${targetUserId}`,
          studio_id: `eq.${studioId}`,
          revoked_at: "is.null",
          order: "event_type.asc,channel.asc",
          limit: "1000",
        },
      );

    return json({
      success: true,
      studio_id: studioId,
      user_id: targetUserId,
      channels: NOTIFICATION_CHANNELS,
      event_types: NOTIFICATION_EVENTS,
      grants,
    });
  } catch (error) {
    console.error(
      "Admin staff notifications GET failed:",
      error,
    );

    return errorResponse(
      "Не удалось загрузить настройки уведомлений сотрудника.",
      503,
    );
  }
}

/**
 * POST /api/admin/staff/notifications
 *
 * Body:
 *   studio_id
 *   target_user_id
 *   event_type
 *   channel
 *   enabled
 *   is_mandatory
 *   reason?
 *
 * Actor ID берётся только из проверенной серверной сессии.
 *
 * Аудит изменений выполняется SQL-триггером.
 * Отдельный вызов append_audit_event не требуется.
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
  const eventType = data.event_type;
  const channel = data.channel;
  const enabled = data.enabled;
  const isMandatory = data.is_mandatory;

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

  if (!isNotificationEvent(eventType)) {
    return errorResponse(
      "Укажите допустимый тип уведомления.",
      400,
    );
  }

  if (!isNotificationChannel(channel)) {
    return errorResponse(
      "Укажите допустимый канал уведомлений.",
      400,
    );
  }

  if (typeof enabled !== "boolean") {
    return errorResponse(
      "Необходимо указать состояние уведомления.",
      400,
    );
  }

  if (typeof isMandatory !== "boolean") {
    return errorResponse(
      "Необходимо указать признак обязательного уведомления.",
      400,
    );
  }

  if (isMandatory && !enabled) {
    return errorResponse(
      "Обязательное уведомление должно оставаться включённым.",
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
    const isActiveStaff =
      await verifyActiveStaffMembership(
        config,
        studioId,
        targetUserId,
      );

    if (!isActiveStaff) {
      return errorResponse(
        "Активный сотрудник этого клуба не найден.",
        404,
      );
    }

    const result = await callNotificationRpc(
      config,
      {
        actorUserId: access.userId,
        targetUserId,
        studioId,
        eventType,
        channel,
        enabled,
        isMandatory,
        reason,
      },
    );

    return json({
      success: true,
      event_type: result.event_type ?? eventType,
      channel: result.channel ?? channel,
      enabled: result.enabled ?? enabled,
      is_mandatory:
        result.is_mandatory ?? isMandatory,
      user_id: targetUserId,
      studio_id: studioId,
    });
  } catch (error) {
    if (
      error instanceof Error &&
      error.message === "mandatory_notification"
    ) {
      return errorResponse(
        "Это уведомление обязательно. Сначала снимите признак обязательности, оставив уведомление включённым.",
        400,
      );
    }

    if (
      error instanceof Error &&
      error.message === "operation_rejected"
    ) {
      return errorResponse(
        "Операция отклонена. Проверьте активное членство сотрудника и полномочия.",
        400,
      );
    }

    console.error(
      "Admin staff notifications POST failed:",
      error,
    );

    return errorResponse(
      "Не удалось изменить настройки уведомлений сотрудника.",
      503,
    );
  }
}
