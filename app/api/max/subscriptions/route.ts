import { NextRequest, NextResponse } from "next/server";
import { requireOwner } from "@/app/lib/owner-auth";
import { maxApiRequest, MaxApiError } from "@/lib/max/api";
import { isTrustedOrigin } from "@/lib/security/origin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const UPDATE_TYPES =
  process.env.SUPPORT_ENABLED === "true"
    ? ["bot_started", "bot_stopped", "message_created"]
    : ["bot_started", "bot_stopped"];

type MaxSubscription = {
  url?: unknown;
  time?: unknown;
  update_types?: unknown;
};

function json(body: unknown, status = 200) {
  return NextResponse.json(body, {
    status,
    headers: { "Cache-Control": "no-store" },
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

function getWebhookSecret(): string | null {
  const secret = process.env.MAX_WEBHOOK_SECRET?.trim();

  if (
    !secret ||
    secret.length < 5 ||
    secret.length > 256 ||
    !/^[A-Za-z0-9_-]+$/.test(secret)
  ) {
    return null;
  }

  return secret;
}

function getConfiguredWebhookUrl(): string | null {
  const appUrl = process.env.PONGLAB_APP_URL?.trim();

  if (!appUrl) return null;

  try {
    const url = new URL(appUrl);

    if (
      url.protocol !== "https:" ||
      url.username ||
      url.password ||
      (url.pathname !== "" && url.pathname !== "/") ||
      url.search ||
      url.hash
    ) {
      return null;
    }

    return `${url.origin}/api/max/webhook`;
  } catch {
    return null;
  }
}

function getDisplayWebhookUrl(value: unknown): string | null {
  if (typeof value !== "string") return null;

  try {
    const url = new URL(value);

    if (url.protocol !== "https:") return null;

    return `${url.origin}${url.pathname}`;
  } catch {
    return null;
  }
}

function isConfiguredWebhookUrl(
  value: unknown,
  configuredWebhookUrl: string,
): boolean {
  return getDisplayWebhookUrl(value) === configuredWebhookUrl;
}

function hasRequiredUpdateTypes(subscription: MaxSubscription): boolean {
  const updateTypes = subscription.update_types;

  if (!Array.isArray(updateTypes)) {
    return false;
  }

  const updateTypeSet = new Set(
    updateTypes.filter((value): value is string => typeof value === "string"),
  );

  return UPDATE_TYPES.every((requiredType) => updateTypeSet.has(requiredType));
}

function maxApiFailure(result: unknown) {
  if (!isRecord(result) || result.success !== false) return null;

  return {
    success: false,
    code:
      typeof result.code === "string" ? result.code.slice(0, 100) : undefined,
    message:
      typeof result.message === "string"
        ? result.message.slice(0, 300)
        : undefined,
  };
}

function logApiError(error: unknown) {
  if (error instanceof MaxApiError) {
    console.error("MAX subscriptions API HTTP status:", error.status);
    return;
  }

  console.error(
    "MAX subscriptions API failed:",
    error instanceof Error ? error.message.slice(0, 300) : "Unknown error",
  );
}

async function getSubscriptions(): Promise<MaxSubscription[]> {
  const result: unknown = await maxApiRequest("/subscriptions");
  const failure = maxApiFailure(result);

  if (failure) {
    throw new Error("MAX вернул ошибку при получении подписок.");
  }

  if (!isRecord(result) || !Array.isArray(result.subscriptions)) {
    throw new Error("MAX вернул неожиданный формат списка подписок.");
  }

  return result.subscriptions as MaxSubscription[];
}

export async function GET(request: NextRequest) {
  const access = await requireOwner(request);

  if (!access.ok) return access.response;

  try {
    const subscriptions = await getSubscriptions();

    const displaySubscriptions = subscriptions.map((item) => ({
      url: getDisplayWebhookUrl(item.url),
      time: typeof item.time === "number" ? item.time : null,
      update_types: Array.isArray(item.update_types)
        ? item.update_types.filter(
            (value): value is string => typeof value === "string",
          )
        : [],
    }));

    return json({
      ok: true,
      subscriptions: displaySubscriptions,
    });
  } catch (error) {
    logApiError(error);

    return json({ ok: false, error: "Не удалось получить подписки MAX." }, 502);
  }
}

export async function POST(request: NextRequest) {
  if (!isTrustedOrigin(request.headers.get("origin"))) {
    return json({ ok: false, error: "Недопустимый запрос." }, 403);
  }

  const access = await requireOwner(request);

  if (!access.ok) return access.response;

  const secret = getWebhookSecret();

  if (!secret) {
    return json(
      {
        ok: false,
        error: "MAX_WEBHOOK_SECRET отсутствует или имеет недопустимый формат.",
      },
      503,
    );
  }

  const webhookUrl = getConfiguredWebhookUrl();

  if (!webhookUrl) {
    return json(
      {
        ok: false,
        error:
          "PONGLAB_APP_URL отсутствует или имеет недопустимый формат HTTPS URL.",
      },
      503,
    );
  }

  try {
    // 1. Получаем действующие подписки MAX.
    const currentSubscriptions = await getSubscriptions();

    // 2. Проверяем, зарегистрирован ли уже новый адрес.
    const currentWebhookSubscriptions = currentSubscriptions.filter((item) =>
      isConfiguredWebhookUrl(item.url, webhookUrl),
    );

    const existingCurrentSubscription = currentWebhookSubscriptions.find(
      hasRequiredUpdateTypes,
    );

    const types = new Set<string>(UPDATE_TYPES);
    for (const sub of currentWebhookSubscriptions) {
      if (
        sub.url !== webhookUrl ||
        !Array.isArray(sub.update_types) ||
        !sub.update_types.length
      )
        return json(
          { ok: false, error: "Проверьте адрес и список событий MAX вручную." },
          409,
        );
      for (const type of sub.update_types)
        if (typeof type === "string") types.add(type);
    }

    let registrationCreated = false;

    // 3. Если нового адреса ещё нет — регистрируем его.
    if (!existingCurrentSubscription) {
      const result: unknown = await maxApiRequest("/subscriptions", {
        method: "POST",
        body: JSON.stringify({
          url: webhookUrl,
          update_types: [...types],
          secret,
        }),
      });

      const failure = maxApiFailure(result);

      if (failure) {
        return json({ ok: false, error: failure }, 502);
      }

      if (!isRecord(result) || result.success !== true) {
        return json(
          {
            ok: false,
            error: "MAX не подтвердил создание подписки.",
          },
          502,
        );
      }

      registrationCreated = true;
    }

    // 4. Повторно запрашиваем список и проверяем регистрацию.
    const verifiedSubscriptions = await getSubscriptions();

    const verifiedCurrentSubscription = verifiedSubscriptions.find(
      (item) =>
        isConfiguredWebhookUrl(item.url, webhookUrl) &&
        hasRequiredUpdateTypes(item),
    );

    if (!verifiedCurrentSubscription) {
      return json(
        {
          ok: false,
          error: "MAX не подтвердил наличие новой подписки после регистрации.",
          url: webhookUrl,
        },
        502,
      );
    }

    // 5. Возвращаем подтверждённый результат.
    return json({
      ok: true,
      message: registrationCreated
        ? "Новая подписка MAX зарегистрирована и проверена."
        : "Подписка MAX уже была зарегистрирована и проверена.",
      url: webhookUrl,
      update_types: [...types],
    });
  } catch (error) {
    logApiError(error);

    return json(
      {
        ok: false,
        error: "Не удалось проверить или зарегистрировать webhook MAX.",
      },
      502,
    );
  }
}
