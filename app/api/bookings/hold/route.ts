import { isTrustedOrigin } from "@/lib/security/origin";
import { NextRequest, NextResponse } from "next/server";
import { GET as getAvailability } from "@/app/api/availability/route";
import {
  consumeApiRateLimit,
  createInternalAvailabilityToken,
} from "@/lib/api-rate-limit";
import { createHash } from "node:crypto";
import { isYooKassaReadyForPayments, supabaseRpc } from "@/lib/yookassa";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type AvailableSlot = {
  start_at: string;
  end_at: string;
  duration_minutes: number;
  price_rub: number;
  available_tables: Array<{ id: string; name: string }>;
};

type RequestedGroup = {
  start_at: string;
  duration_minutes: 60;
};

type AdvancedOrderResult = {
  state?: string;
  next_step?: string;
  payment_group_id?: string | null;
  studio_id?: string | null;
  bookings?: Array<{
    id: string;
    start_at: string;
    end_at: string;
    price_rub: number;
    status: string;
    hold_expires_at: string | null;
    discount_amount_rub?: number;
    net_price_rub?: number;
  }>;
  total_price_rub?: number;
  gross_total_rub?: number;
  discount_amount_rub?: number;
  net_total_rub?: number;
  campaign_name?: string | null;
  applied_promo_code?: string | null;
  requested_promo_code?: string | null;
  hold_expires_at?: string | null;
  funding_method?: "cash" | "pass";
  user_pass_id?: string | null;
  service_ids?: string[];
  pass_hours_consumed?: number;
  pass_hours_reserved?: number;
};

function errorResponse(message: string, status: number) {
  return NextResponse.json(
    { error: message },
    { status, headers: { "Cache-Control": "no-store" } },
  );
}



function getConfig() {
  const url = process.env.SUPABASE_URL?.replace(/\/+$/, "");
  const key = process.env.SUPABASE_SECRET_KEY;
  return url && key ? { url, key } : null;
}

function isUuid(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)
  );
}

function isValidDate(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

function headers(key: string) {
  return { apikey: key, Authorization: `Bearer ${key}` };
}

async function readRows(
  url: string,
  key: string,
  table: string,
  query: Record<string, string>,
) {
  const target = new URL(`${url}/rest/v1/${table}`);
  for (const [name, value] of Object.entries(query)) target.searchParams.set(name, value);
  const response = await fetch(target, {
    headers: headers(key),
    cache: "no-store",
    signal: AbortSignal.timeout(10000),
  });
  if (!response.ok) {
    console.error(`Booking hold query failed (${table}). HTTP status:`, response.status);
    throw new Error("Не удалось проверить данные бронирования.");
  }
  return response.json();
}

async function expireOldHolds(url: string, key: string, nowIso: string) {
  // Атомарная очистка групповых резервов без начатой инициализации оплаты.
  const groupedResponse = await fetch(`${url}/rest/v1/rpc/expire_unpaid_payment_holds`, {
    method: "POST",
    headers: { ...headers(key), "Content-Type": "application/json" },
    body: JSON.stringify({}),
    cache: "no-store",
  });
  if (!groupedResponse.ok) {
    console.error("Expired grouped payment cleanup failed. HTTP status:", groupedResponse.status);
    throw new Error("Не удалось освободить истёкшие групповые бронирования. Повторите попытку.");
  }

  // Совместимость со старыми бронями без payment_group_id.
  const legacyUrl = new URL(`${url}/rest/v1/bookings`);
  legacyUrl.searchParams.set("status", "eq.pending_payment");
  legacyUrl.searchParams.set("hold_expires_at", `lte.${nowIso}`);
  legacyUrl.searchParams.set("payment_group_id", "is.null");
  legacyUrl.searchParams.set("payment_init_started_at", "is.null");
  legacyUrl.searchParams.set("payment_id", "is.null");

  const legacyResponse = await fetch(legacyUrl, {
    method: "PATCH",
    headers: {
      ...headers(key),
      "Content-Type": "application/json",
      Prefer: "return=minimal",
    },
    body: JSON.stringify({ status: "expired" }),
    cache: "no-store",
  });
  if (!legacyResponse.ok) {
    console.error("Expired legacy booking cleanup failed. HTTP status:", legacyResponse.status);
    throw new Error("Не удалось освободить истёкшие бронирования. Повторите попытку.");
  }
}

function parseRequestedGroups(data: Record<string, unknown>): RequestedGroup[] | null {
  // Каждая запись — ровно один час. table_id от клиента не принимается.
  const rawGroups = Array.isArray(data.groups)
    ? data.groups
    : typeof data.start_at === "string"
      ? [{ start_at: data.start_at, duration_minutes: data.duration_minutes }]
      : null;
  if (!rawGroups || rawGroups.length < 2 || rawGroups.length > 8) return null;

  const groups: RequestedGroup[] = [];
  for (const raw of rawGroups) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
    const item = raw as Record<string, unknown>;
    if (
      typeof item.start_at !== "string" ||
      !Number.isFinite(Date.parse(item.start_at)) ||
      item.duration_minutes !== 60
    ) return null;
    groups.push({ start_at: new Date(item.start_at).toISOString(), duration_minutes: 60 });
  }
  return groups.sort((left, right) => Date.parse(left.start_at) - Date.parse(right.start_at));
}

function parseServiceIds(value: unknown): string[] | null {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.length > 2) return null;
  const ids: string[] = [];
  for (const item of value) {
    if (!isUuid(item)) return null;
    if (!ids.includes(item)) ids.push(item);
  }
  return ids;
}

function normalizeAdvancedOrder(value: AdvancedOrderResult) {
  if (!value || !Array.isArray(value.bookings)) return null;
  const bookings = value.bookings.map((row) => ({
    id: row.id,
    start_at: row.start_at,
    end_at: row.end_at,
    price_rub: Number(row.price_rub),
    discount_amount_rub: Number(row.discount_amount_rub ?? 0),
    net_price_rub: Number(row.net_price_rub ?? row.price_rub),
    status: row.status,
    hold_expires_at: row.hold_expires_at ?? null,
  }));
  if (bookings.some((row) => !isUuid(row.id) || !Number.isFinite(Date.parse(row.start_at)) || !Number.isFinite(Date.parse(row.end_at)))) return null;
  const state = typeof value.state === "string" ? value.state : "pending";
  return {
    payment_group_id: isUuid(value.payment_group_id) ? value.payment_group_id : null,
    bookings,
    total_price_rub: Number(value.total_price_rub ?? 0),
    gross_total_rub: Number(value.gross_total_rub ?? value.total_price_rub ?? 0),
    discount_amount_rub: Number(value.discount_amount_rub ?? 0),
    net_total_rub: Number(value.net_total_rub ?? value.total_price_rub ?? 0),
    campaign_name: typeof value.campaign_name === "string" ? value.campaign_name : null,
    applied_promo_code: typeof value.applied_promo_code === "string" ? value.applied_promo_code : null,
    requested_promo_code: typeof value.requested_promo_code === "string" ? value.requested_promo_code : null,
    hold_expires_at: value.hold_expires_at ?? null,
    next_step: value.next_step === "confirmed" || state === "confirmed" ? "confirmed" : "payment",
    funding_method: value.funding_method === "pass" ? "pass" : "cash",
    pass_hours_consumed: Number(value.pass_hours_consumed ?? 0),
    pass_hours_reserved: Number(value.pass_hours_reserved ?? 0),
  };
}

function sameUuidList(left: string[], right: string[]) {
  const normalize = (items: string[]) => items.map((item) => item.toLowerCase()).sort();
  const a = normalize(left);
  const b = normalize(right);
  return a.length === b.length && a.every((item, index) => item === b[index]);
}

async function getExistingAdvancedOrder(
  config: { url: string; key: string },
  userId: string,
  requestKey: string,
) {
  return supabaseRpc<AdvancedOrderResult>("get_customer_booking_order_by_request_key", {
    p_user_id: userId,
    p_request_key: requestKey,
  });
}

export async function POST(request: NextRequest) {
  // Проверяем источник относительно публичного адреса приложения.
  const origin = request.headers.get("origin");

  if (!process.env.PONGLAB_APP_URL?.trim()) {
    console.error("Booking hold: PONGLAB_APP_URL is missing.");
    return errorResponse("Сервис временно недоступен.", 503);
  }

  if (!isTrustedOrigin(origin)) {
    return errorResponse("Недопустимый запрос.", 403);
  }

  const sessionToken = request.cookies.get("ponglab_session")?.value;
  if (!sessionToken || !/^[a-f0-9]{64}$/i.test(sessionToken)) {
    return errorResponse("Сначала войдите в личный кабинет и подтвердите номер телефона.", 401);
  }

  const config = getConfig();
  if (!config) return errorResponse("Сервис временно недоступен.", 503);

  let body: unknown;
  try { body = await request.json(); } catch { return errorResponse("Некорректный запрос.", 400); }
  if (!body || typeof body !== "object" || Array.isArray(body)) return errorResponse("Некорректный запрос.", 400);
  const data = body as Record<string, unknown>;

  const rawCustomerComment = data.customer_comment;
  if (rawCustomerComment !== undefined && rawCustomerComment !== null && typeof rawCustomerComment !== "string") {
    return errorResponse("Некорректный формат комментария.", 400);
  }
  const customerComment = typeof rawCustomerComment === "string" ? rawCustomerComment.trim() : "";
  if ([...customerComment].length > 500) return errorResponse("Комментарий не должен превышать 500 символов.", 400);

  const studioId = data.studio_id;
  const date = data.date;
  const groups = parseRequestedGroups(data);
  if (!isUuid(studioId)) return errorResponse("Не удалось определить клуб.", 400);
  if (!isValidDate(date)) return errorResponse("Укажите корректную дату бронирования.", 400);
  if (!groups) {
    return errorResponse("Выберите от 2 до 8 слотов по 60 минут. Обновите календарь и попробуйте снова.", 400);
  }
  if (new Set(groups.map((group) => group.start_at)).size !== groups.length) {
    return errorResponse("Один и тот же временной слот выбран несколько раз.", 400);
  }
  if (groups.some((group, index) =>
    index > 0 && Date.parse(group.start_at) !== Date.parse(groups[index - 1].start_at) + 60 * 60_000,
  )) {
    return errorResponse("Выберите от 2 до 8 последовательных часовых слотов.", 400);
  }

  if (
    data.funding_method !== undefined &&
    data.funding_method !== "cash" &&
    data.funding_method !== "pass"
  ) {
    return errorResponse("Некорректный способ оплаты.", 400);
  }
  const fundingMethod = data.funding_method === "pass" ? "pass" : "cash";
  const userPassId = data.user_pass_id === undefined || data.user_pass_id === null ? null : data.user_pass_id;
  const serviceIds = parseServiceIds(data.service_ids);
  const requestKey = data.request_key;
  const rawPromoCode = data.promo_code;
  if (rawPromoCode !== undefined && rawPromoCode !== null && typeof rawPromoCode !== "string") {
    return errorResponse("Некорректный промокод.", 400);
  }
  const promoCode = typeof rawPromoCode === "string" ? rawPromoCode.trim() : "";
  if (promoCode.length > 64 || (promoCode.length > 0 && promoCode.length < 3)) {
    return errorResponse("Промокод должен содержать от 3 до 64 символов.", 400);
  }
  const normalizedPromoCode = promoCode.toUpperCase();

  if (serviceIds === null) return errorResponse("Выбраны некорректные дополнительные услуги.", 400);
  if (!isUuid(requestKey)) return errorResponse("Не удалось подтвердить ключ заказа. Обновите страницу.", 400);
  const advancedOrder = true;
  if (fundingMethod === "pass" && !isUuid(userPassId)) return errorResponse("Выберите действующий абонемент.", 400);
  if (fundingMethod === "cash" && userPassId !== null) return errorResponse("Некорректный способ оплаты.", 400);
  // Платёжная готовность проверяется после серверного расчёта скидки:
  // заказ с итогом 0 ₽ не должен зависеть от настройки YooKassa.

  const tokenHash = createHash("sha256").update(sessionToken).digest("hex");

  try {
    // Получаем пользователя исключительно по действующей серверной сессии.
    const sessions = await readRows(config.url, config.key, "user_sessions", {
      select: "user_id",
      token_hash: `eq.${tokenHash}`,
      expires_at: `gt.${new Date().toISOString()}`,
      limit: "1",
    });
    if (!Array.isArray(sessions) || !sessions[0]?.user_id) {
      return errorResponse("Сессия истекла. Войдите в личный кабинет повторно.", 401);
    }
    const userId = sessions[0].user_id as string;

    const rateLimit = await consumeApiRateLimit({
      supabaseUrl: config.url,
      serviceKey: config.key,
      routeKey: "booking_hold",
      subject: userId,
    });
    if (!rateLimit.allowed) {
      return NextResponse.json(
        { error: "Слишком много попыток бронирования. Подождите немного и повторите попытку." },
        {
          status: 429,
          headers: {
            "Cache-Control": "no-store",
            "Retry-After": String(rateLimit.retryAfterSeconds),
            "X-RateLimit-Limit": "5",
            "X-RateLimit-Remaining": "0",
          },
        },
      );
    }

    // Повтор того же запроса возвращает прежний заказ только при полном совпадении параметров.
    if (advancedOrder && isUuid(requestKey)) {
      const existing = await getExistingAdvancedOrder(config, userId, requestKey);
      if (existing) {
        if (existing.state === "expired" || existing.state === "cancelled") {
          return errorResponse("Предыдущий резерв истёк. Выберите слоты заново.", 409);
        }

        // RPC должен вернуть идентификаторы для полной проверки идемпотентности,
        // включая студию из миграции 20261130120000_harden_booking_order_studio_idempotency.sql.
        if (
          !isUuid(existing.studio_id) ||
          (existing.funding_method !== "cash" && existing.funding_method !== "pass") ||
          !Array.isArray(existing.service_ids) ||
          existing.service_ids.some((id) => !isUuid(id)) ||
          (existing.user_pass_id !== null && existing.user_pass_id !== undefined && !isUuid(existing.user_pass_id))
        ) {
          console.error("Existing booking order is missing idempotency identity fields.");
          return errorResponse("Не удалось проверить параметры предыдущего заказа. Повторите попытку позже.", 503);
        }

        if (existing.studio_id.toLowerCase() !== studioId.toLowerCase()) {
          return errorResponse(
            "Ключ предыдущего заказа уже использован для другого клуба. Обновите страницу и повторите выбор.",
            409,
          );
        }

        const existingPassId = existing.user_pass_id ?? null;
        const requestedPassId = isUuid(userPassId) ? userPassId : null;
        const existingPromoCode = typeof existing.requested_promo_code === "string"
          ? existing.requested_promo_code.trim().toUpperCase()
          : "";

        if (
          existing.funding_method !== fundingMethod ||
          existingPassId?.toLowerCase() !== requestedPassId?.toLowerCase() ||
          !sameUuidList(existing.service_ids, serviceIds) ||
          existingPromoCode !== normalizedPromoCode
        ) {
          return errorResponse(
            "Ключ предыдущего заказа уже использован с другим способом оплаты, абонементом или набором услуг. Обновите страницу и повторите выбор.",
            409,
          );
        }

        const normalized = normalizeAdvancedOrder(existing);
        if (!normalized || normalized.bookings.length !== groups.length) {
          return errorResponse("Сервер вернул неполные данные предыдущего заказа.", 503);
        }
        if (normalized.next_step === "payment" && !isYooKassaReadyForPayments()) {
          return errorResponse("Онлайн-оплата временно недоступна. Попробуйте позже.", 503);
        }

        const existingStarts = normalized.bookings.map((booking) => Date.parse(booking.start_at)).sort((a, b) => a - b);
        const requestedStarts = groups.map((group) => Date.parse(group.start_at)).sort((a, b) => a - b);

        if (existingStarts.some((start, index) => start !== requestedStarts[index])) {
          return errorResponse("Ключ предыдущего заказа уже использован для другого выбора слотов. Обновите страницу.", 409);
        }

        return NextResponse.json(normalized, { headers: { "Cache-Control": "no-store" } });
      }
    }

    await expireOldHolds(config.url, config.key, new Date().toISOString());

    const settingsRows = await readRows(config.url, config.key, "studio_booking_settings", {
      select: "hold_minutes",
      studio_id: `eq.${studioId}`,
      limit: "1",
    });
    const settings = Array.isArray(settingsRows) ? settingsRows[0] : null;
    if (!settings) return errorResponse("Настройки бронирования клуба не найдены.", 409);
    const holdMinutes = Number(settings.hold_minutes);
    if (!Number.isInteger(holdMinutes) || holdMinutes < 1 || holdMinutes > 60) {
      return errorResponse("У клуба некорректно настроено время удержания брони.", 503);
    }

    // Recheck the whole interval at once, then choose a table that is free for every hour.
    const availabilityUrl = new URL("/api/availability", request.url);
    availabilityUrl.searchParams.set("studio_id", studioId);
    availabilityUrl.searchParams.set("date", date);
    availabilityUrl.searchParams.set("duration_minutes", "60");
    const availabilityResponse = await getAvailability(
      new NextRequest(availabilityUrl, {
        headers: { "x-ponglab-internal-availability": createInternalAvailabilityToken(config.key) },
      }),
    );
    const availabilityData = await availabilityResponse.json().catch(() => ({}));
    if (!availabilityResponse.ok) {
      return errorResponse(
        availabilityData.error || "Не удалось проверить доступность слота.",
        availabilityResponse.status,
      );
    }

    const availableSlots = Array.isArray(availabilityData.slots)
      ? availabilityData.slots as AvailableSlot[]
      : [];
    const selectedAvailability: AvailableSlot[] = [];
    for (const group of groups) {
      const slot = availableSlots.find((candidate) =>
        Date.parse(candidate.start_at) === Date.parse(group.start_at) &&
        Number(candidate.duration_minutes) === 60 &&
        Array.isArray(candidate.available_tables) && candidate.available_tables.length > 0 &&
        Date.parse(candidate.end_at) === Date.parse(candidate.start_at) + 60 * 60_000 &&
        Number.isFinite(Number(candidate.price_rub)) && Number(candidate.price_rub) > 0,
      );
      if (!slot) {
        console.error("Booking hold slot is no longer available.");
        return errorResponse("Один из выбранных часовых слотов уже недоступен или тариф изменился. Обновите календарь.", 409);
      }
      selectedAvailability.push(slot);
    }

    let commonTableIds = selectedAvailability[0].available_tables.map((table) => table.id);
    for (const slot of selectedAvailability.slice(1)) {
      const availableIds = new Set(slot.available_tables.map((table) => table.id));
      commonTableIds = commonTableIds.filter((tableId) => availableIds.has(tableId));
    }
    if (commonTableIds.length === 0) {
      return errorResponse("На весь выбранный интервал нет одного свободного стола. Измените время бронирования.", 409);
    }

    const assignedTableId = commonTableIds[0];
    const validated = selectedAvailability.map((slot) => ({
      table_id: assignedTableId,
      start_at: slot.start_at,
      end_at: slot.end_at,
      price_rub: Number(slot.price_rub),
    }));

    const holdExpiresAt = new Date(Date.now() + holdMinutes * 60_000).toISOString();

    if (advancedOrder && isUuid(requestKey)) {
      const createOrderResponse = await fetch(
        `${config.url}/rest/v1/rpc/create_customer_booking_order`,
        {
          method: "POST",
          headers: {
            ...headers(config.key),
            "Content-Type": "application/json",
            Prefer: "return=representation",
          },
          body: JSON.stringify({
            p_user_id: userId,
            p_provider: "yookassa",
            p_hold_expires_at: holdExpiresAt,
            p_bookings: validated,
            p_customer_comment: customerComment || null,
            p_funding_method: fundingMethod,
            p_user_pass_id: isUuid(userPassId) ? userPassId : null,
            p_service_ids: serviceIds,
            p_request_key: requestKey,
            p_promo_code: promoCode || null,
          }),
          cache: "no-store",
          signal: AbortSignal.timeout(15000),
        },
      );

      if (!createOrderResponse.ok) {
        const rpcError = await createOrderResponse.json().catch(() => null);
        const rpcCode = typeof rpcError?.code === "string" ? rpcError.code : "";
        const rpcMessage = typeof rpcError?.message === "string" ? rpcError.message : "";
        const idempotencyConflict =
          rpcCode === "P0001" &&
          [
            "Booking request key was reused for a different studio",
            "Booking request key was reused with a different funding method",
            "Booking request key was reused with a different pass selection",
            "Booking request key was reused with a different service selection",
            "Booking request key was reused for a different slot selection",
            "DISCOUNT_REQUEST_KEY_REUSED",
          ].includes(rpcMessage);

        if (idempotencyConflict) {
          return errorResponse(
            "Ключ предыдущего заказа уже использован с другими параметрами. Обновите страницу и повторите выбор.",
            409,
          );
        }

        const promoErrors: Record<string, string> = {
          PROMO_CODE_INVALID: "Промокод не найден, отключён или уже недействителен.",
          PROMO_CODE_NOT_APPLICABLE: "Промокод не подходит к выбранному заказу или не выполнена минимальная сумма.",
          PROMO_CODE_LIMIT_REACHED: "Лимит использований этого промокода исчерпан.",
          PROMO_CODE_USER_LIMIT_REACHED: "Вы уже использовали этот промокод максимально допустимое число раз.",
        };
        if (promoErrors[rpcMessage]) return errorResponse(promoErrors[rpcMessage], 400);

        console.error(
          "Advanced booking order RPC failed. HTTP status:",
          createOrderResponse.status,
          "PostgreSQL code:",
          rpcCode || "unknown",
        );
        return errorResponse("Не удалось создать заказ бронирования. Повторите попытку позже.", 503);
      }

      const created = await createOrderResponse.json().catch(() => null) as AdvancedOrderResult | null;
      if (!created || typeof created.state !== "string") {
        return errorResponse("Не удалось создать заказ бронирования.", 503);
      }
      if (created.state === "expired" || created.state === "cancelled") {
        return errorResponse("Предыдущий резерв истёк. Выберите слоты заново.", 409);
      }
      const normalized = normalizeAdvancedOrder(created);
      if (!normalized || normalized.bookings.length !== validated.length) {
        return errorResponse("Сервер не подтвердил создание всей группы бронирования.", 503);
      }

      if (normalized.next_step === "payment" && !isYooKassaReadyForPayments()) {
        try {
          await supabaseRpc("cancel_unpaid_booking_hold", {
            p_booking_id: normalized.bookings[0].id,
            p_user_id: userId,
          });
        } catch (cancelError) {
          console.error("Could not release booking hold while YooKassa is unavailable.", {
            errorName: cancelError instanceof Error ? cancelError.name : "UnknownError",
          });
        }
        return errorResponse("Онлайн-оплата временно недоступна. Резерв отменён; попробуйте позже.", 503);
      }

      return NextResponse.json(normalized, {
        status: created.state === "confirmed" ? 201 : 201,
        headers: { "Cache-Control": "no-store" },
      });
    }

    // Существующий денежный сценарий оставлен без изменений.
    const rpcResponse = await fetch(`${config.url}/rest/v1/rpc/create_payment_group_with_bookings`, {
      method: "POST",
      headers: {
        ...headers(config.key),
        "Content-Type": "application/json",
        Prefer: "return=representation",
      },
      body: JSON.stringify({
        p_user_id: userId,
        p_provider: "yookassa",
        p_hold_expires_at: holdExpiresAt,
        p_bookings: validated.map((item) => ({
          table_id: item.table_id,
          start_at: item.start_at,
          end_at: item.end_at,
          price_rub: item.price_rub,
        })),
        p_customer_comment: customerComment || null,
      }),
      cache: "no-store",
    });

    if (!rpcResponse.ok) {
      const details = await rpcResponse.text();
      console.error("Atomic payment group creation failed. HTTP status:", rpcResponse.status);
      if (rpcResponse.status === 409 || details.includes("bookings_no_overlap") || details.includes("23P01")) {
        return errorResponse("Кто-то успел занять один из выбранных периодов. Обновите календарь и выберите другое время.", 409);
      }
      return errorResponse("Не удалось создать группу бронирования. Повторите попытку.", 503);
    }

    const createdGroup = await rpcResponse.json().catch(() => null);
    if (
      !createdGroup || typeof createdGroup !== "object" ||
      !createdGroup.payment_group_id || !Array.isArray(createdGroup.bookings) ||
      createdGroup.bookings.length !== validated.length || Number(createdGroup.total_price_rub) <= 0
    ) {
      console.error("Atomic payment group creation returned an unexpected response.", {
        hasPaymentGroupId: Boolean(createdGroup?.payment_group_id),
        bookingsIsArray: Array.isArray(createdGroup?.bookings),
        bookingCount: Array.isArray(createdGroup?.bookings) ? createdGroup.bookings.length : null,
        hasPositiveTotal: Number.isFinite(Number(createdGroup?.total_price_rub)) && Number(createdGroup.total_price_rub) > 0,
      });
      return errorResponse("Сервер не подтвердил создание всей группы бронирования.", 503);
    }

    const bookings = createdGroup.bookings.map((row: {
      id: string; start_at: string; end_at: string; price_rub: number; status: string; hold_expires_at: string;
    }) => ({
      id: row.id,
      start_at: row.start_at,
      end_at: row.end_at,
      price_rub: row.price_rub,
      status: row.status,
      hold_expires_at: row.hold_expires_at,
    }));

    return NextResponse.json(
      {
        payment_group_id: createdGroup.payment_group_id,
        bookings,
        total_price_rub: Number(createdGroup.total_price_rub),
        hold_expires_at: createdGroup.hold_expires_at ?? holdExpiresAt,
        next_step: "payment",
      },
      { status: 201, headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    console.error("Booking hold POST failed.", {
      errorName: error instanceof Error ? error.name : "UnknownError",
    });
    return errorResponse("Не удалось создать временную бронь. Попробуйте позже.", 503);
  }
}
