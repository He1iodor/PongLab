import { NextRequest, NextResponse } from "next/server";
import { requireOwner } from "@/app/lib/owner-auth";
import { maxApiRequest, MaxApiError } from "@/lib/max/api";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const LEGACY_WEBHOOK_URLS = [
  "https://ponglab-git-feature-heliodor-s-projects.vercel.app/api/max/webhook",
] as const;

const UPDATE_TYPES = ["bot_started", "bot_stopped"] as const;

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

function isLegacyWebhookUrl(value: unknown): value is string {
  const displayUrl = getDisplayWebhookUrl(value);

  return LEGACY_WEBHOOK_URLS.some(
    (legacyUrl) => displayUrl === legacyUrl,
  );
}

function isConfiguredWebhookUrl(
  value: unknown,
  configuredWebhookUrl: string,
): boolean {
  return getDisplayWebhookUrl(value) === configuredWebhookUrl;
}

function hasRequiredUpdateTypes(
  subscription: MaxSubscription,
): boolean {
  if (!Array.isArray(subscription.update_types)) {
    return false;
  }

  return UPDATE_TYPES.every((requiredType) =>
    subscription.update_types!.includes(requiredType),
  );
}

function maxApiFailure(result: unknown) {
  if (!isRecord(result) || result.success !== false) return null;

  return {
    success: false,
    code: typeof result.code === "string"
      ? result.code.slice(0, 100)
      : undefined,
    message: typeof result.message === "string"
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

    return json(
      { ok: false, error: "Не удалось получить подписки MAX." },
      502,
    );
  }
}

export async function POST(request: NextRequest) {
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
        error: "PONGLAB_APP_URL отсутствует или имеет недопустимый формат HTTPS URL.",
      },
      503,
    );
  }

  try {
    // 1. Получаем действующие подписки MAX.
    const currentSubscriptions = await getSubscriptions();

    // 2. Проверяем, зарегистрирован ли уже новый адрес.
    const currentWebhookSubscriptions = currentSubscriptions.filter(
      (item) => isConfiguredWebhookUrl(item.url, webhookUrl),
    );

    const existingCurrentSubscription =
      currentWebhookSubscriptions.find(hasRequiredUpdateTypes);

    if (
      currentWebhookSubscriptions.length > 0 &&
      !existingCurrentSubscription
    ) {
      // Не создаём дубликат и не удаляем старые подписки,
      // если MAX уже содержит новый URL с неподходящими событиями.
      return json(
        {
          ok: false,
          error:
            "Новая подписка MAX уже существует, но список событий отличается от требуемого. Старые подписки сохранены. Требуется отдельная проверка.",
          url: webhookUrl,
        },
        409,
      );
    }

    let registrationCreated = false;

    // 3. Если нового адреса ещё нет — регистрируем его.
    if (!existingCurrentSubscription) {
      const result: unknown = await maxApiRequest("/subscriptions", {
        method: "POST",
        body: JSON.stringify({
          url: webhookUrl,
          update_types: [...UPDATE_TYPES],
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
            error: "MAX не подтвердил создание подписки. Старые подписки сохранены.",
          },
          502,
        );
      }

      registrationCreated = true;
    }

    // 4. Повторно запрашиваем список и проверяем регистрацию.
    // До этой проверки старые подписки не удаляются.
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
          error:
            "MAX не подтвердил наличие новой подписки после регистрации. Старые подписки сохранены.",
          url: webhookUrl,
        },
        502,
      );
    }

    // 5. Только теперь удаляем известные старые адреса Vercel.
    // Если удаление не удалось, новая подписка остаётся активной.
    const legacyUrls = new Set<string>();

    for (const item of verifiedSubscriptions) {
      if (
        isLegacyWebhookUrl(item.url) &&
        typeof item.url === "string"
      ) {
        legacyUrls.add(item.url);
      }
    }

    const cleanupErrors: string[] = [];

    for (const legacyUrl of legacyUrls) {
      try {
        const query = new URLSearchParams({
          url: legacyUrl,
        }).toString();

        const deleted: unknown = await maxApiRequest(
          `/subscriptions?${query}`,
          { method: "DELETE" },
        );

        const deleteFailure = maxApiFailure(deleted);

        if (
          deleteFailure ||
          !isRecord(deleted) ||
          deleted.success !== true
        ) {
          cleanupErrors.push(legacyUrl);
        }
      } catch (error) {
        logApiError(error);
        cleanupErrors.push(legacyUrl);
      }
    }

    return json({
      ok: true,
      message: registrationCreated
        ? "Новая подписка MAX зарегистрирована и проверена."
        : "Подписка MAX уже была зарегистрирована и проверена.",
      url: webhookUrl,
      update_types: [...UPDATE_TYPES],
      legacy_cleanup: cleanupErrors.length === 0
        ? "completed"
        : "incomplete",
      legacy_cleanup_errors: cleanupErrors,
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
