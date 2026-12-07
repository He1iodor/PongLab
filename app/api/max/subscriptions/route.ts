
import { NextRequest, NextResponse } from "next/server";
import { requireOwner } from "@/app/lib/owner-auth";
import { maxApiRequest, MaxApiError } from "@/lib/max/api";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const LEGACY_WEBHOOK_URL =
  "https://ponglab-git-feature-heliodor-s-projects.vercel.app/api/max/webhook";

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

function isOurWebhookUrl(
  value: unknown,
  configuredWebhookUrl: string,
): value is string {
  const displayUrl = getDisplayWebhookUrl(value);

  return (
    displayUrl === configuredWebhookUrl ||
    displayUrl === LEGACY_WEBHOOK_URL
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

export async function GET(request: NextRequest) {
  const access = await requireOwner(request);

  if (!access.ok) return access.response;

  try {
    const result: unknown = await maxApiRequest("/subscriptions");
    const failure = maxApiFailure(result);

    if (failure) {
      return json({ ok: false, error: failure }, 502);
    }

    if (!isRecord(result) || !Array.isArray(result.subscriptions)) {
      return json(
        { ok: false, error: "MAX вернул неожиданный формат списка подписок." },
        502,
      );
    }

    const subscriptions = (result.subscriptions as MaxSubscription[]).map(
      (item) => ({
        url: getDisplayWebhookUrl(item.url),
        time: typeof item.time === "number" ? item.time : null,
        update_types: Array.isArray(item.update_types)
          ? item.update_types.filter(
              (value): value is string => typeof value === "string",
            )
          : [],
      }),
    );

    return json({ ok: true, subscriptions });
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
    // Получаем существующие подписки.
    const current: unknown = await maxApiRequest("/subscriptions");
    const currentFailure = maxApiFailure(current);

    if (currentFailure) {
      return json({ ok: false, error: currentFailure }, 502);
    }

    if (!isRecord(current) || !Array.isArray(current.subscriptions)) {
      return json(
        { ok: false, error: "MAX вернул неожиданный формат списка подписок." },
        502,
      );
    }

    // Находим подписки PongLab: старый Vercel и текущий адрес.
    const existingUrls = new Set<string>();

    for (const item of current.subscriptions as MaxSubscription[]) {
      if (isOurWebhookUrl(item.url, webhookUrl) && typeof item.url === "string") {
        existingUrls.add(item.url);
      }
    }

    // Удаляем предыдущие подписки PongLab.
    for (const existingUrl of existingUrls) {
      const query = new URLSearchParams({ url: existingUrl }).toString();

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
        return json(
          {
            ok: false,
            error: "MAX не подтвердил удаление предыдущей подписки.",
          },
          502,
        );
      }
    }

    // Регистрируем подписку на новом хостинге.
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
        { ok: false, error: "MAX не подтвердил создание подписки." },
        502,
      );
    }

    return json({
      ok: true,
      message: "Подписка MAX зарегистрирована.",
      url: webhookUrl,
      update_types: [...UPDATE_TYPES],
    });
  } catch (error) {
    logApiError(error);
    return json(
      { ok: false, error: "Не удалось зарегистрировать webhook MAX." },
      502,
    );
  }
}
