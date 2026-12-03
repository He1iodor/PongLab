
import { NextRequest, NextResponse } from "next/server";
import {
  createHash,
  createHmac,
  timingSafeEqual,
} from "node:crypto";

export const runtime = "nodejs";

export type AdminRole = "super_owner" | "club_owner" | "staff";

export type AdminMembership = {
  studio_id: string;
  membership_type: "club_owner" | "staff";
  status: "active";
};

export type AdminActor = {
  userId: string;
  phone: string;
  userRole: string;
  effectiveRole: AdminRole | null;
  memberships: AdminMembership[];
};

type Failure = {
  ok: false;
  response: NextResponse;
};

type Success<T> = {
  ok: true;
  value: T;
};

type Result<T> = Success<T> | Failure;

export type AdminAccess = {
  ok: true;
  userId: string;
  role: AdminRole;
  memberships: AdminMembership[];
};

function deny(status: number, message: string): Failure {
  return {
    ok: false,
    response: NextResponse.json(
      { error: message },
      {
        status,
        headers: {
          "Cache-Control": "no-store",
        },
      },
    ),
  };
}

function getConfig() {
  const url = process.env.SUPABASE_URL?.replace(/\/+$/, "");
  const key = process.env.SUPABASE_SECRET_KEY;

  if (!url || !key) return null;

  return { url, key };
}

function apiHeaders(key: string) {
  return {
    apikey: key,
    Authorization: `Bearer ${key}`,
    "Content-Type": "application/json",
  };
}

function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a, "utf8");
  const right = Buffer.from(b, "utf8");

  return (
    left.length === right.length &&
    timingSafeEqual(left, right)
  );
}

function isUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
    value,
  );
}

async function databaseGet<T>(
  path: string,
  params: Record<string, string>,
): Promise<T | null> {
  const config = getConfig();

  if (!config) {
    throw new Error("Supabase configuration is missing.");
  }

  const url = new URL(`${config.url}/rest/v1/${path}`);

  for (const [key, value] of Object.entries(params)) {
    url.searchParams.set(key, value);
  }

  const response = await fetch(url, {
    method: "GET",
    headers: apiHeaders(config.key),
    cache: "no-store",
    signal: AbortSignal.timeout(10000),
  });

  if (!response.ok) {
    throw new Error(
      `Supabase GET failed: ${response.status}`,
    );
  }

  return (await response.json()) as T;
}

async function databaseRpc<T>(
  functionName: string,
  payload: Record<string, unknown>,
): Promise<T> {
  const config = getConfig();

  if (!config) {
    throw new Error("Supabase configuration is missing.");
  }

  const response = await fetch(
    `${config.url}/rest/v1/rpc/${functionName}`,
    {
      method: "POST",
      headers: apiHeaders(config.key),
      body: JSON.stringify(payload),
      cache: "no-store",
      signal: AbortSignal.timeout(10000),
    },
  );

  if (!response.ok) {
    throw new Error(
      `Supabase RPC ${functionName} failed: ${response.status}`,
    );
  }

  return (await response.json()) as T;
}

async function verifyOwnerPasswordSession(
  request: NextRequest,
  userId: string,
): Promise<Failure | null> {
  const ownerToken =
    request.cookies.get("ponglab_owner")?.value;

  const secret = process.env.OWNER_SESSION_SECRET;

  if (!secret) {
    console.error(
      "Admin auth: OWNER_SESSION_SECRET is missing.",
    );

    return deny(
      503,
      "Сервис временно недоступен.",
    );
  }

  if (!ownerToken) {
    return deny(
      401,
      "Требуется дополнительная авторизация владельца.",
    );
  }

  const parts = ownerToken.split(".");

  if (parts.length !== 2) {
    return deny(
      401,
      "Сессия владельца недействительна.",
    );
  }

  const [payload, signature] = parts;

  if (
    !/^[A-Za-z0-9_-]+$/.test(payload) ||
    !/^[A-Za-z0-9_-]+$/.test(signature)
  ) {
    return deny(
      401,
      "Сессия владельца недействительна.",
    );
  }

  const expectedSignature = createHmac(
    "sha256",
    secret,
  )
    .update(payload)
    .digest("base64url");

  if (!safeEqual(signature, expectedSignature)) {
    return deny(
      401,
      "Сессия владельца недействительна.",
    );
  }

  let claims: {
    sub?: unknown;
    role?: unknown;
    exp?: unknown;
  };

  try {
    claims = JSON.parse(
      Buffer.from(payload, "base64url").toString("utf8"),
    );
  } catch {
    return deny(
      401,
      "Сессия владельца недействительна.",
    );
  }

  if (
    claims.sub !== userId ||
    claims.role !== "owner" ||
    typeof claims.exp !== "number" ||
    !Number.isSafeInteger(claims.exp) ||
    claims.exp <= Math.floor(Date.now() / 1000)
  ) {
    return deny(
      401,
      "Дополнительная сессия владельца истекла.",
    );
  }

  return null;
}

/**
 * Проверяет основную телефонную сессию и определяет
 * фактическую роль пользователя по новым таблицам.
 *
 * Эта функция не требует пароль владельца:
 * она используется, в частности, для получения профиля.
 */
export async function resolveAdminActor(
  request: NextRequest,
): Promise<Result<AdminActor>> {
  const sessionToken =
    request.cookies.get("ponglab_session")?.value;

  if (
    !sessionToken ||
    !/^[a-f0-9]{64}$/i.test(sessionToken)
  ) {
    return deny(
      401,
      "Требуется подтверждённая телефонная авторизация.",
    );
  }

  const config = getConfig();

  if (!config) {
    return deny(
      503,
      "Сервис временно недоступен.",
    );
  }

  try {
    const tokenHash = createHash("sha256")
      .update(sessionToken)
      .digest("hex");

    const sessions = await databaseGet<
      Array<{ user_id: string }>
    >("user_sessions", {
      select: "user_id",
      token_hash: `eq.${tokenHash}`,
      expires_at: `gt.${new Date().toISOString()}`,
      limit: "1",
    });

    if (
      !Array.isArray(sessions) ||
      sessions.length !== 1 ||
      !isUuid(sessions[0].user_id)
    ) {
      return deny(
        401,
        "Основная телефонная сессия недействительна.",
      );
    }

    const userId = sessions[0].user_id;

    const users = await databaseGet<
      Array<{
        id: string;
        phone: string;
        role: string;
      }>
    >("users", {
      select: "id,phone,role",
      id: `eq.${userId}`,
      limit: "1",
    });

    if (!Array.isArray(users) || users.length !== 1) {
      return deny(
        401,
        "Пользователь не найден.",
      );
    }

    const user = users[0];

    const isSuperOwner = await databaseRpc<boolean>(
      "is_platform_super_owner",
      {
        p_user_id: userId,
      },
    );

    if (typeof isSuperOwner !== "boolean") {
      throw new Error(
        "Unexpected super owner verification response.",
      );
    }

    const membershipRows = await databaseGet<
      AdminMembership[]
    >("staff_studio_access", {
      select: "studio_id,membership_type,status",
      user_id: `eq.${userId}`,
      status: "eq.active",
    });

    const memberships = Array.isArray(membershipRows)
      ? membershipRows.filter(
          (item) =>
            isUuid(item.studio_id) &&
            item.status === "active" &&
            (
              item.membership_type === "club_owner" ||
              item.membership_type === "staff"
            ),
        )
      : [];

    let effectiveRole: AdminRole | null = null;

    if (isSuperOwner) {
      effectiveRole = "super_owner";
    } else if (
      memberships.some(
        (item) => item.membership_type === "club_owner",
      )
    ) {
      effectiveRole = "club_owner";
    } else if (memberships.length > 0) {
      effectiveRole = "staff";
    }

    return {
      ok: true,
      value: {
        userId,
        phone: user.phone,
        userRole: user.role,
        effectiveRole,
        memberships,
      },
    };
  } catch {
    console.error(
      "Admin auth: failed to resolve authenticated actor.",
    );

    return deny(
      503,
      "Не удалось проверить сессию и права пользователя.",
    );
  }
}

/**
 * Общая проверка доступа в административную систему.
 *
 * super_owner дополнительно подтверждает пароль.
 * club_owner и staff используют только телефонную сессию.
 */
export async function requireAdminIdentity(
  request: NextRequest,
): Promise<AdminAccess | Failure> {
  const actorResult = await resolveAdminActor(request);

  if (!actorResult.ok) {
    return actorResult;
  }

  const actor = actorResult.value;

  if (!actor.effectiveRole) {
    return deny(
      403,
      "У пользователя нет активных административных прав.",
    );
  }

  if (actor.effectiveRole === "super_owner") {
    const ownerSessionFailure =
      await verifyOwnerPasswordSession(
        request,
        actor.userId,
      );

    if (ownerSessionFailure) {
      return ownerSessionFailure;
    }

    if (actor.userRole !== "owner") {
      return deny(
        403,
        "Недостаточно прав для управления платформой.",
      );
    }
  }

  return {
    ok: true,
    userId: actor.userId,
    role: actor.effectiveRole,
    memberships: actor.memberships,
  };
}

/**
 * Проверка конкретного разрешения в конкретном клубе.
 *
 * studioId и permissionKey должны определяться серверной
 * логикой маршрута. ID пользователя всегда берётся
 * из подтверждённой сессии.
 */
export async function requireStudioPermission(
  request: NextRequest,
  studioId: string,
  permissionKey: string,
): Promise<AdminAccess | Failure> {
  if (!isUuid(studioId)) {
    return deny(
      400,
      "Некорректный идентификатор клуба.",
    );
  }

  if (
    typeof permissionKey !== "string" ||
    permissionKey.length < 3 ||
    permissionKey.length > 120
  ) {
    return deny(
      400,
      "Некорректный ключ разрешения.",
    );
  }

  const access = await requireAdminIdentity(request);

  if (!access.ok) {
    return access;
  }

  try {
    const allowed = await databaseRpc<boolean>(
      "has_studio_permission",
      {
        p_user_id: access.userId,
        p_studio_id: studioId,
        p_permission_key: permissionKey,
      },
    );

    if (allowed !== true) {
      return deny(
        403,
        "Недостаточно прав для этой операции в выбранном клубе.",
      );
    }

    return access;
  } catch {
    console.error(
      "Admin auth: studio permission check failed.",
    );

    return deny(
      503,
      "Не удалось проверить разрешения клуба.",
    );
  }
}

/**
 * Проверка глобального платформенного разрешения.
 * Платформенные права доступны только super_owner.
 */
export async function requirePlatformPermission(
  request: NextRequest,
  permissionKey: string,
): Promise<AdminAccess | Failure> {
  const access = await requireAdminIdentity(request);

  if (!access.ok) {
    return access;
  }

  if (access.role !== "super_owner") {
    return deny(
      403,
      "Это действие доступно только владельцу платформы.",
    );
  }

  if (
    typeof permissionKey !== "string" ||
    permissionKey.length < 3 ||
    permissionKey.length > 120
  ) {
    return deny(
      400,
      "Некорректный ключ разрешения.",
    );
  }

  try {
    const allowed = await databaseRpc<boolean>(
      "has_platform_permission",
      {
        p_user_id: access.userId,
        p_permission_key: permissionKey,
      },
    );

    if (allowed !== true) {
      return deny(
        403,
        "Недостаточно прав для этой операции на платформе.",
      );
    }

    return access;
  } catch {
    console.error(
      "Admin auth: platform permission check failed.",
    );

    return deny(
      503,
      "Не удалось проверить платформенные разрешения.",
    );
  }
}

/**
 * Совместимая проверка только super_owner.
 * Для глобальных административных операций.
 */
export async function requireSuperOwner(
  request: NextRequest,
): Promise<AdminAccess | Failure> {
  const access = await requireAdminIdentity(request);

  if (!access.ok) {
    return access;
  }

  if (access.role !== "super_owner") {
    return deny(
      403,
      "Доступ разрешён только владельцу платформы.",
    );
  }

  return access;
}
