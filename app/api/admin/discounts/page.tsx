
"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import {
  AlertTriangle,
  CheckCircle2,
  Plus,
  RefreshCw,
  Save,
  Trash2,
  X,
} from "lucide-react";

type City = {
  id: string;
  name: string;
  timezone: string | null;
  is_active: boolean;
};

type Studio = {
  id: string;
  name: string;
  city_id: string;
  timezone: string | null;
  is_active: boolean;
};

type Service = {
  id: string;
  studio_id: string;
  service_key: string;
  title: string;
  is_enabled: boolean;
};

type PassPlan = {
  id: string;
  city_id: string;
  name: string;
  is_active: boolean;
};

type Customer = {
  id: string;
  phone: string | null;
};

type Campaign = {
  id: string;
  name: string;
  campaign_type: "automatic" | "promo";
  discount_type: "percent" | "fixed";
  discount_value: number;
  max_discount_rub: number | null;
  min_order_rub: number;
  global_usage_limit: number | null;
  per_user_usage_limit: number | null;
  active_from: string | null;
  active_until: string | null;
  display_timezone: string | null;
  is_active: boolean;
  created_at: string;
};

type Scope = {
  id?: string;
  campaign_id?: string;
  item_type: "booking" | "service" | "pass_purchase";
  city_id: string | null;
  studio_id: string | null;
  studio_service_id: string | null;
  service_key: string | null;
  pass_plan_id: string | null;
};

type DiscountCode = {
  id?: string;
  campaign_id?: string;
  display_code: string;
  assigned_user_id: string | null;
  usage_limit: number | null;
  is_active?: boolean;
};

type ReviewItem = {
  id: string;
  item_type: string;
  item_name_snapshot: string | null;
  gross_amount_rub: number;
  discount_amount_rub: number;
  net_amount_rub: number;
};

type Review = {
  id: string;
  user_id: string;
  campaign_id: string;
  order_type: string;
  status: string;
  gross_total_rub: number;
  discount_total_rub: number;
  net_total_rub: number;
  requested_code_snapshot: string | null;
  applied_code_snapshot: string | null;
  campaign_name_snapshot: string | null;
  created_at: string;
  user: {
    id: string;
    phone: string | null;
    full_name?: string | null;
  } | null;
  campaign: {
    id: string;
    name: string;
  } | null;
  items: ReviewItem[];
};

type CampaignDraft = {
  name: string;
  campaign_type: "automatic" | "promo";
  discount_type: "percent" | "fixed";
  discount_value: string;
  max_discount_rub: string;
  min_order_rub: string;
  global_usage_limit: string;
  per_user_usage_limit: string;
  active_from: string;
  active_until: string;
  display_timezone: string;
  is_active: boolean;
};

type PageData = {
  campaigns: Campaign[];
  scopes: Scope[];
  codes: DiscountCode[];
  cities: City[];
  studios: Studio[];
  services: Service[];
  pass_plans: PassPlan[];
  review_pending: Review[];
};

const cardClass =
  "rounded-2xl border border-white/10 bg-[#151121] p-5 sm:p-6";

const inputClass =
  "mt-2 w-full rounded-xl border border-white/10 bg-[#201a2e] px-3 py-3 text-sm text-white outline-none focus:border-violet-400 disabled:opacity-50";

const selectClass =
  "mt-2 w-full rounded-xl border border-white/10 bg-[#201a2e] px-3 py-3 text-sm text-white outline-none focus:border-violet-400 disabled:opacity-50";

const buttonClass =
  "inline-flex items-center justify-center gap-2 rounded-xl border border-white/15 px-4 py-2.5 text-sm font-medium transition hover:bg-white/5 disabled:cursor-not-allowed disabled:opacity-50";

const emptyDraft: CampaignDraft = {
  name: "",
  campaign_type: "automatic",
  discount_type: "percent",
  discount_value: "10",
  max_discount_rub: "",
  min_order_rub: "0",
  global_usage_limit: "",
  per_user_usage_limit: "",
  active_from: "",
  active_until: "",
  display_timezone:
    typeof Intl !== "undefined"
      ? Intl.DateTimeFormat().resolvedOptions().timeZone
      : "Europe/Moscow",
  is_active: true,
};

function emptyScope(
  itemType: Scope["item_type"] = "booking",
): Scope {
  return {
    item_type: itemType,
    city_id: null,
    studio_id: null,
    studio_service_id: null,
    service_key: null,
    pass_plan_id: null,
  };
}

function formatRubles(value: number | null | undefined) {
  return new Intl.NumberFormat("ru-RU", {
    style: "currency",
    currency: "RUB",
    maximumFractionDigits: 0,
  }).format(Number(value || 0));
}

function formatDate(value: string | null | undefined) {
  if (!value) return "Не задано";

  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "Не задано";

  return new Intl.DateTimeFormat("ru-RU", {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(date);
}

function nullableNumber(value: string): number | null {
  if (!value.trim()) return null;

  const number = Number(value);
  return Number.isSafeInteger(number) ? number : null;
}

function localDateTimeToIso(
  value: string,
  timeZone: string,
): string | null {
  if (!value) return null;

  const match = value.match(
    /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/,
  );

  if (!match) return null;

  const [, year, month, day, hour, minute] = match;
  const desired = Date.UTC(
    Number(year),
    Number(month) - 1,
    Number(day),
    Number(hour),
    Number(minute),
  );

  try {
    let candidate = desired;

    for (let i = 0; i < 3; i += 1) {
      const parts = new Intl.DateTimeFormat("en-GB", {
        timeZone,
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        hourCycle: "h23",
      }).formatToParts(new Date(candidate));

      const values = Object.fromEntries(
        parts.map((part) => [part.type, part.value]),
      );

      const represented = Date.UTC(
        Number(values.year),
        Number(values.month) - 1,
        Number(values.day),
        Number(values.hour),
        Number(values.minute),
      );

      candidate += desired - represented;
    }

    return new Date(candidate).toISOString();
  } catch {
    return null;
  }
}

function isoToLocalDateTime(
  value: string | null,
  timeZone: string,
): string {
  if (!value) return "";

  try {
    const parts = new Intl.DateTimeFormat("en-GB", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    }).formatToParts(new Date(value));

    const values = Object.fromEntries(
      parts.map((part) => [part.type, part.value]),
    );

    return `${values.year}-${values.month}-${values.day}T${values.hour}:${values.minute}`;
  } catch {
    return "";
  }
}

function makeCode(prefix: string) {
  const cleanPrefix = prefix
    .trim()
    .toUpperCase()
    .replace(/[^A-ZА-Я0-9_-]/g, "")
    .slice(0, 20);

  const random = Math.random()
    .toString(36)
    .slice(2, 8)
    .toUpperCase();

  return `${cleanPrefix || "PONG"}${random}`;
}

function campaignTypeLabel(type: Campaign["campaign_type"]) {
  return type === "automatic"
    ? "Автоматическая скидка"
    : "Промокод";
}

function discountLabel(campaign: Campaign) {
  return campaign.discount_type === "percent"
    ? `${campaign.discount_value}%`
    : formatRubles(campaign.discount_value);
}

function scopeLabel(scope: Scope) {
  switch (scope.item_type) {
    case "booking":
      return "Бронирование";
    case "service":
      return "Дополнительная услуга";
    case "pass_purchase":
      return "Покупка абонемента";
    default:
      return scope.item_type;
  }
}

function itemTypeLabel(type: string) {
  switch (type) {
    case "booking":
      return "Бронирование";
    case "service":
      return "Дополнительная услуга";
    case "pass_purchase":
      return "Покупка абонемента";
    default:
      return type;
  }
}

export default function AdminDiscountsPage() {
  const [data, setData] = useState<PageData>({
    campaigns: [],
    scopes: [],
    codes: [],
    cities: [],
    studios: [],
    services: [],
    pass_plans: [],
    review_pending: [],
  });

  const [customers, setCustomers] = useState<Customer[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [reviewSavingId, setReviewSavingId] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");

  const [editingId, setEditingId] = useState<string | null>(null);
  const [draft, setDraft] = useState<CampaignDraft>(emptyDraft);
  const [scopes, setScopes] = useState<Scope[]>([
    emptyScope("booking"),
  ]);
  const [codes, setCodes] = useState<DiscountCode[]>([]);

  const [newCode, setNewCode] = useState("");
  const [codePrefix, setCodePrefix] = useState("PONG");
  const [codeBatchCount, setCodeBatchCount] = useState("10");
  const [codeSearch, setCodeSearch] = useState("");
  const [reviewRefundId, setReviewRefundId] = useState<
    Record<string, string>
  >({});
  const [reviewRefundAmount, setReviewRefundAmount] = useState<
    Record<string, string>
  >({});
  const [reviewNotes, setReviewNotes] = useState<
    Record<string, string>
  >({});

  const loadData = useCallback(async () => {
    setLoading(true);
    setError("");

    try {
      const [discountResponse, customersResponse] = await Promise.all([
        fetch("/api/admin/discounts", {
          cache: "no-store",
          credentials: "same-origin",
        }),
        fetch("/api/admin/customers", {
          cache: "no-store",
          credentials: "same-origin",
        }),
      ]);

      const discountData = await discountResponse.json().catch(() => ({}));

      if (!discountResponse.ok) {
        throw new Error(
          discountData.error || "Не удалось загрузить скидки.",
        );
      }

      const customerData = await customersResponse.json().catch(() => ({}));

      setData({
        campaigns: Array.isArray(discountData.campaigns)
          ? discountData.campaigns
          : [],
        scopes: Array.isArray(discountData.scopes)
          ? discountData.scopes
          : [],
        codes: Array.isArray(discountData.codes)
          ? discountData.codes
          : [],
        cities: Array.isArray(discountData.cities)
          ? discountData.cities
          : [],
        studios: Array.isArray(discountData.studios)
          ? discountData.studios
          : [],
        services: Array.isArray(discountData.services)
          ? discountData.services
          : [],
        pass_plans: Array.isArray(discountData.pass_plans)
          ? discountData.pass_plans
          : [],
        review_pending: Array.isArray(discountData.review_pending)
          ? discountData.review_pending
          : [],
      });

      setCustomers(
        customersResponse.ok && Array.isArray(customerData.customers)
          ? customerData.customers
          : [],
      );
    } catch (loadError) {
      setError(
        loadError instanceof Error
          ? loadError.message
          : "Ошибка загрузки данных.",
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const activeCities = useMemo(
    () => data.cities.filter((city) => city.is_active),
    [data.cities],
  );

  const visibleCustomers = useMemo(() => {
    const normalized = codeSearch.trim().toLowerCase();

    if (!normalized) return customers.slice(0, 100);

    return customers
      .filter((customer) =>
        (customer.phone || "").toLowerCase().includes(normalized),
      )
      .slice(0, 100);
  }, [customers, codeSearch]);

  function updateDraft<K extends keyof CampaignDraft>(
    key: K,
    value: CampaignDraft[K],
  ) {
    setDraft((current) => ({ ...current, [key]: value }));
  }

  function resetEditor() {
    setEditingId(null);
    setDraft({
      ...emptyDraft,
      display_timezone:
        activeCities[0]?.timezone ||
        emptyDraft.display_timezone,
    });
    setScopes([emptyScope("booking")]);
    setCodes([]);
    setNewCode("");
    setCodeSearch("");
    setMessage("");
    setError("");
  }

  function editCampaign(campaign: Campaign) {
    const campaignScopes = data.scopes
      .filter((scope) => scope.campaign_id === campaign.id)
      .map((scope) => ({
        item_type: scope.item_type,
        city_id: scope.city_id,
        studio_id: scope.studio_id,
        studio_service_id: scope.studio_service_id,
        service_key: scope.service_key,
        pass_plan_id: scope.pass_plan_id,
      }));

    const campaignCodes = data.codes
      .filter(
        (code) =>
          code.campaign_id === campaign.id && code.is_active !== false,
      )
      .map((code) => ({
        id: code.id,
        display_code: code.display_code,
        assigned_user_id: code.assigned_user_id,
        usage_limit: code.usage_limit,
        is_active: true,
      }));

    const timezone =
      campaign.display_timezone ||
      activeCities[0]?.timezone ||
      emptyDraft.display_timezone;

    setEditingId(campaign.id);
    setDraft({
      name: campaign.name,
      campaign_type: campaign.campaign_type,
      discount_type: campaign.discount_type,
      discount_value: String(campaign.discount_value),
      max_discount_rub:
        campaign.max_discount_rub === null
          ? ""
          : String(campaign.max_discount_rub),
      min_order_rub: String(campaign.min_order_rub ?? 0),
      global_usage_limit:
        campaign.global_usage_limit === null
          ? ""
          : String(campaign.global_usage_limit),
      per_user_usage_limit:
        campaign.per_user_usage_limit === null
          ? ""
          : String(campaign.per_user_usage_limit),
      active_from: isoToLocalDateTime(
        campaign.active_from,
        timezone,
      ),
      active_until: isoToLocalDateTime(
        campaign.active_until,
        timezone,
      ),
      display_timezone: timezone,
      is_active: campaign.is_active,
    });

    setScopes(
      campaignScopes.length > 0
        ? campaignScopes
        : [emptyScope("booking")],
    );
    setCodes(campaignCodes);
    setMessage("");
    setError("");
    setNewCode("");
    setCodeSearch("");
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  function addScope() {
    setScopes((current) => [
      ...current,
      emptyScope("booking"),
    ]);
  }

  function updateScope(
    index: number,
    changes: Partial<Scope>,
  ) {
    setScopes((current) =>
      current.map((scope, i) => {
        if (i !== index) return scope;

        const next = { ...scope, ...changes };

        if (changes.item_type) {
          return emptyScope(changes.item_type);
        }

        return next;
      }),
    );
  }

  function removeScope(index: number) {
    setScopes((current) => current.filter((_, i) => i !== index));
  }

  function addSingleCode() {
    const value = newCode.trim();

    if (value.length < 3 || value.length > 64) {
      setError("Промокод должен содержать от 3 до 64 символов.");
      return;
    }

    const normalized = value.toUpperCase();

    if (
      codes.some(
        (code) => code.display_code.trim().toUpperCase() === normalized,
      )
    ) {
      setError("Такой промокод уже добавлен в эту кампанию.");
      return;
    }

    setCodes((current) => [
      ...current,
      {
        display_code: value,
        assigned_user_id: null,
        usage_limit: null,
        is_active: true,
      },
    ]);

    setNewCode("");
    setError("");
  }

  function addCodeBatch() {
    const count = Number(codeBatchCount);

    if (!Number.isInteger(count) || count < 1 || count > 500) {
      setError("Количество кодов должно быть от 1 до 500 за один раз.");
      return;
    }

    const existing = new Set(
      codes.map((code) => code.display_code.trim().toUpperCase()),
    );

    const generated: DiscountCode[] = [];

    for (let i = 0; i < count; i += 1) {
      let candidate = makeCode(codePrefix);
      let attempts = 0;

      while (
        (existing.has(candidate) ||
          generated.some(
            (code) => code.display_code === candidate,
          )) &&
        attempts < 20
      ) {
        candidate = makeCode(codePrefix);
        attempts += 1;
      }

      if (
        existing.has(candidate) ||
        generated.some((code) => code.display_code === candidate)
      ) {
        setError("Не удалось создать уникальные коды. Повторите попытку.");
        return;
      }

      generated.push({
        display_code: candidate,
        assigned_user_id: null,
        usage_limit: 1,
        is_active: true,
      });
    }

    if (codes.length + generated.length > 5000) {
      setError("В кампании не может быть более 5000 промокодов.");
      return;
    }

    setCodes((current) => [...current, ...generated]);
    setError("");
  }

  function updateCode(
    index: number,
    changes: Partial<DiscountCode>,
  ) {
    setCodes((current) =>
      current.map((code, i) =>
        i === index ? { ...code, ...changes } : code,
      ),
    );
  }

  function removeCode(index: number) {
    setCodes((current) => current.filter((_, i) => i !== index));
  }

  function validateDraft() {
    if (!draft.name.trim()) {
      return "Укажите название кампании.";
    }

    if (draft.name.trim().length > 120) {
      return "Название кампании не должно превышать 120 символов.";
    }

    const discountValue = Number(draft.discount_value);

    if (
      !Number.isSafeInteger(discountValue) ||
      discountValue < 1 ||
      (draft.discount_type === "percent" && discountValue > 100)
    ) {
      return draft.discount_type === "percent"
        ? "Процент скидки должен быть от 1 до 100."
        : "Укажите корректную сумму скидки.";
    }

    for (const [label, value] of [
      ["Максимальная скидка", draft.max_discount_rub],
      ["Минимальная сумма заказа", draft.min_order_rub],
      ["Общий лимит", draft.global_usage_limit],
      ["Лимит на клиента", draft.per_user_usage_limit],
    ] as const) {
      if (!value.trim()) continue;

      const number = Number(value);

      if (!Number.isSafeInteger(number) || number < 0) {
        return `${label}: укажите целое неотрицательное число.`;
      }

      if (
        (label === "Максимальная скидка" ||
          label === "Общий лимит" ||
          label === "Лимит на клиента") &&
        number === 0
      ) {
        return `${label}: значение должно быть больше нуля.`;
      }
    }

    if (draft.campaign_type === "promo" && codes.length === 0) {
      return "Для кампании с промокодами добавьте хотя бы один код.";
    }

    if (draft.campaign_type === "automatic" && codes.length > 0) {
      return "У автоматической кампании не должно быть промокодов.";
    }

    if (scopes.length === 0) {
      return "Добавьте хотя бы одну область действия скидки.";
    }

    for (const scope of scopes) {
      if (
        scope.item_type === "pass_purchase" &&
        !scope.city_id
      ) {
        return "Для скидки на покупку абонемента необходимо выбрать город.";
      }
    }

    const normalizedCodes = codes.map((code) =>
      code.display_code.trim().toUpperCase(),
    );

    if (new Set(normalizedCodes).size !== normalizedCodes.length) {
      return "В списке есть повторяющиеся промокоды.";
    }

    for (const code of codes) {
      const value = code.display_code.trim();

      if (value.length < 3 || value.length > 64) {
        return "Каждый промокод должен содержать от 3 до 64 символов.";
      }

      if (
        code.usage_limit !== null &&
        (!Number.isSafeInteger(code.usage_limit) ||
          code.usage_limit < 1)
      ) {
        return "Лимит использования отдельного промокода должен быть больше нуля.";
      }
    }

    if (draft.active_from && draft.active_until) {
      const from = localDateTimeToIso(
        draft.active_from,
        draft.display_timezone,
      );
      const until = localDateTimeToIso(
        draft.active_until,
        draft.display_timezone,
      );

      if (!from || !until || new Date(until) <= new Date(from)) {
        return "Дата окончания должна быть позже даты начала.";
      }
    }

    return "";
  }

  async function saveCampaign() {
    if (saving) return;

    setError("");
    setMessage("");

    const validation = validateDraft();

    if (validation) {
      setError(validation);
      return;
    }

    const activeFrom = draft.active_from
      ? localDateTimeToIso(
          draft.active_from,
          draft.display_timezone,
        )
      : null;

    const activeUntil = draft.active_until
      ? localDateTimeToIso(
          draft.active_until,
          draft.display_timezone,
        )
      : null;

    if (
      (draft.active_from && !activeFrom) ||
      (draft.active_until && !activeUntil)
    ) {
      setError("Не удалось преобразовать дату с выбранным часовым поясом.");
      return;
    }

    const campaign = {
      name: draft.name.trim(),
      campaign_type: draft.campaign_type,
      discount_type: draft.discount_type,
      discount_value: Number(draft.discount_value),
      max_discount_rub: nullableNumber(draft.max_discount_rub),
      min_order_rub: Number(draft.min_order_rub || 0),
      global_usage_limit: nullableNumber(draft.global_usage_limit),
      per_user_usage_limit: nullableNumber(draft.per_user_usage_limit),
      active_from: activeFrom,
      active_until: activeUntil,
      display_timezone: draft.display_timezone || null,
      is_active: draft.is_active,
    };

    const normalizedScopes = scopes.map((scope) => ({
      item_type: scope.item_type,
      city_id: scope.city_id || null,
      studio_id:
        scope.item_type === "pass_purchase"
          ? null
          : scope.studio_id || null,
      studio_service_id:
        scope.item_type === "service"
          ? scope.studio_service_id || null
          : null,
      service_key:
        scope.item_type === "service"
          ? scope.service_key || null
          : null,
      pass_plan_id:
        scope.item_type === "pass_purchase"
          ? scope.pass_plan_id || null
          : null,
    }));

    const normalizedCodes =
      draft.campaign_type === "promo"
        ? codes.map((code) => ({
            display_code: code.display_code.trim(),
            assigned_user_id: code.assigned_user_id || null,
            usage_limit: code.usage_limit,
          }))
        : [];

    setSaving(true);

    try {
      const endpoint = "/api/admin/discounts";
      const response = await fetch(endpoint, {
        method: editingId ? "PATCH" : "POST",
        headers: {
          "Content-Type": "application/json",
        },
        credentials: "same-origin",
        cache: "no-store",
        body: JSON.stringify({
          campaign_id: editingId,
          campaign,
          scopes: normalizedScopes,
          codes: normalizedCodes,
        }),
      });

      const result = await response.json().catch(() => ({}));

      if (!response.ok) {
        throw new Error(result.error || "Не удалось сохранить кампанию.");
      }

      setMessage(
        editingId
          ? "Кампания обновлена."
          : "Кампания создана.",
      );

      resetEditor();
      await loadData();
    } catch (saveError) {
      setError(
        saveError instanceof Error
          ? saveError.message
          : "Ошибка сохранения кампании.",
      );
    } finally {
      setSaving(false);
    }
  }

  async function resolveReview(
    review: Review,
    resolution: "full_refund_confirmed" | "kept_used",
  ) {
    if (reviewSavingId) return;

    setError("");
    setMessage("");

    const refundId = reviewRefundId[review.id]?.trim() || "";
    const amountText = reviewRefundAmount[review.id] || "";
    const amount = Number(amountText);

    if (resolution === "full_refund_confirmed") {
      if (!refundId) {
        setError("Укажите идентификатор возврата из YooKassa.");
        return;
      }

      if (
        !Number.isSafeInteger(amount) ||
        amount <= 0 ||
        amount < Number(review.net_total_rub)
      ) {
        setError(
          `Сумма возврата должна быть не меньше ${formatRubles(
            review.net_total_rub,
          )}.`,
        );
        return;
      }

      if (
        !window.confirm(
          "Подтверждаете, что полный возврат уже фактически выполнен в YooKassa? Эта операция восстановит использование скидки или промокода.",
        )
      ) {
        return;
      }
    } else if (
      !window.confirm(
        "Оставить использование скидки или промокода использованным без восстановления лимита?",
      )
    ) {
      return;
    }

    setReviewSavingId(review.id);

    try {
      const response = await fetch("/api/admin/discounts/review", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        credentials: "same-origin",
        cache: "no-store",
        body: JSON.stringify({
          redemption_id: review.id,
          resolution,
          provider_refund_id:
            resolution === "full_refund_confirmed" ? refundId : null,
          provider_refund_amount_rub:
            resolution === "full_refund_confirmed" ? amount : null,
          review_note: reviewNotes[review.id] || null,
        }),
      });

      const result = await response.json().catch(() => ({}));

      if (!response.ok) {
        throw new Error(
          result.error || "Не удалось сохранить результат проверки.",
        );
      }

      setMessage(
        resolution === "full_refund_confirmed"
          ? "Полный возврат зафиксирован. Использование скидки восстановлено, если выполнены все условия возврата."
          : "Использование скидки оставлено подтверждённым.",
      );

      await loadData();
    } catch (reviewError) {
      setError(
        reviewError instanceof Error
          ? reviewError.message
          : "Ошибка проверки операции.",
      );
    } finally {
      setReviewSavingId(null);
    }
  }

  return (
    <main className="min-h-screen bg-[#0b0914] px-4 py-8 text-white sm:px-8">
      <div className="mx-auto max-w-7xl">
        <Link
          href="/admin"
          className="text-sm text-violet-300 transition hover:text-violet-200"
        >
          ← Панель владельца
        </Link>

        <header className="mt-6 flex flex-col gap-4 border-b border-white/10 pb-6 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <p className="text-xs font-semibold tracking-[0.24em] text-violet-300">
              PONGLAB · УПРАВЛЕНИЕ
            </p>
            <h1 className="mt-3 text-3xl font-semibold">
              Скидки и промокоды
            </h1>
            <p className="mt-3 max-w-3xl text-sm leading-6 text-white/60">
              Создание автоматических акций, общих и персональных промокодов,
              настройка ограничений и проверка спорных оплат абонементов.
            </p>
          </div>

          <button
            type="button"
            onClick={() => void loadData()}
            disabled={loading}
            className={buttonClass}
          >
            <RefreshCw
              size={15}
              className={loading ? "animate-spin" : ""}
            />
            Обновить данные
          </button>
        </header>

        {(error || message) && (
          <div
            role={error ? "alert" : "status"}
            className={`mt-6 flex items-start gap-2 rounded-xl border p-4 text-sm ${
              error
                ? "border-red-400/20 bg-red-400/[0.06] text-red-100"
                : "border-emerald-400/20 bg-emerald-400/[0.06] text-emerald-100"
            }`}
          >
            {error ? (
              <AlertTriangle size={17} className="mt-0.5 shrink-0" />
            ) : (
              <CheckCircle2 size={17} className="mt-0.5 shrink-0" />
            )}
            <span>{error || message}</span>
            <button
              type="button"
              onClick={() => {
                setError("");
                setMessage("");
              }}
              className="ml-auto shrink-0 opacity-60 hover:opacity-100"
              aria-label="Закрыть сообщение"
            >
              <X size={16} />
            </button>
          </div>
        )}

        <section className="mt-6 grid gap-4 sm:grid-cols-3">
          <div className={cardClass}>
            <p className="text-sm text-white/50">Всего кампаний</p>
            <p className="mt-2 text-2xl font-semibold">
              {data.campaigns.length}
            </p>
          </div>
          <div className={cardClass}>
            <p className="text-sm text-white/50">Активных кампаний</p>
            <p className="mt-2 text-2xl font-semibold">
              {data.campaigns.filter((item) => item.is_active).length}
            </p>
          </div>
          <div className={cardClass}>
            <p className="text-sm text-white/50">
              Ожидают ручной проверки
            </p>
            <p className="mt-2 text-2xl font-semibold">
              {data.review_pending.length}
            </p>
          </div>
        </section>

        <section className={`${cardClass} mt-6`}>
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div>
              <h2 className="text-xl font-semibold">
                {editingId ? "Редактирование кампании" : "Новая кампания"}
              </h2>
              <p className="mt-2 text-sm leading-6 text-white/50">
                Процентная или фиксированная скидка. Одна кампания может
                распространяться на несколько категорий и областей действия.
              </p>
            </div>

            {editingId && (
              <button
                type="button"
                onClick={resetEditor}
                className={buttonClass}
              >
                <X size={15} />
                Отменить редактирование
              </button>
            )}
          </div>

          <div className="mt-6 grid gap-4 md:grid-cols-2 xl:grid-cols-3">
            <label className="text-sm">
              Название кампании
              <input
                value={draft.name}
                onChange={(event) =>
                  updateDraft("name", event.target.value)
                }
                maxLength={120}
                placeholder="Например, Скидка на первый визит"
                className={inputClass}
              />
            </label>

            <label className="text-sm">
              Тип кампании
              <select
                value={draft.campaign_type}
                onChange={(event) =>
                  updateDraft(
                    "campaign_type",
                    event.target.value as CampaignDraft["campaign_type"],
                  )
                }
                className={selectClass}
              >
                <option value="automatic">Автоматическая скидка</option>
                <option value="promo">По промокоду</option>
              </select>
            </label>

            <label className="text-sm">
              Тип скидки
              <select
                value={draft.discount_type}
                onChange={(event) =>
                  updateDraft(
                    "discount_type",
                    event.target.value as CampaignDraft["discount_type"],
                  )
                }
                className={selectClass}
              >
                <option value="percent">Процент</option>
                <option value="fixed">Фиксированная сумма, ₽</option>
              </select>
            </label>

            <label className="text-sm">
              Размер скидки{" "}
              {draft.discount_type === "percent" ? "(%)" : "(₽)"}
              <input
                type="number"
                min="1"
                max={draft.discount_type === "percent" ? 100 : undefined}
                step="1"
                value={draft.discount_value}
                onChange={(event) =>
                  updateDraft("discount_value", event.target.value)
                }
                className={inputClass}
              />
            </label>

            <label className="text-sm">
              Максимальная скидка, ₽
              <input
                type="number"
                min="1"
                step="1"
                value={draft.max_discount_rub}
                onChange={(event) =>
                  updateDraft("max_discount_rub", event.target.value)
                }
                placeholder="Без ограничения"
                className={inputClass}
              />
            </label>

            <label className="text-sm">
              Минимальная сумма заказа, ₽
              <input
                type="number"
                min="0"
                step="1"
                value={draft.min_order_rub}
                onChange={(event) =>
                  updateDraft("min_order_rub", event.target.value)
                }
                className={inputClass}
              />
            </label>

            <label className="text-sm">
              Общий лимит использований
              <input
                type="number"
                min="1"
                step="1"
                value={draft.global_usage_limit}
                onChange={(event) =>
                  updateDraft("global_usage_limit", event.target.value)
                }
                placeholder="Без ограничения"
                className={inputClass}
              />
            </label>

            <label className="text-sm">
              Лимит на одного клиента
              <input
                type="number"
                min="1"
                step="1"
                value={draft.per_user_usage_limit}
                onChange={(event) =>
                  updateDraft("per_user_usage_limit", event.target.value)
                }
                placeholder="Без ограничения"
                className={inputClass}
              />
            </label>

            <label className="text-sm">
              Часовой пояс кампании
              <select
                value={draft.display_timezone}
                onChange={(event) =>
                  updateDraft("display_timezone", event.target.value)
                }
                className={selectClass}
              >
                {[...new Set([
                  draft.display_timezone,
                  ...data.cities
                    .map((city) => city.timezone)
                    .filter((value): value is string => Boolean(value)),
                  ...data.studios
                    .map((studio) => studio.timezone)
                    .filter((value): value is string => Boolean(value)),
                ])].map((timezone) => (
                  <option key={timezone} value={timezone}>
                    {timezone}
                  </option>
                ))}
              </select>
            </label>

            <label className="text-sm">
              Начало действия
              <input
                type="datetime-local"
                value={draft.active_from}
                onChange={(event) =>
                  updateDraft("active_from", event.target.value)
                }
                className={inputClass}
              />
            </label>

            <label className="text-sm">
              Окончание действия
              <input
                type="datetime-local"
                value={draft.active_until}
                onChange={(event) =>
                  updateDraft("active_until", event.target.value)
                }
                className={inputClass}
              />
            </label>

            <label className="flex items-center gap-3 self-end rounded-xl border border-white/10 bg-white/[0.03] px-4 py-3 text-sm">
              <input
                type="checkbox"
                checked={draft.is_active}
                onChange={(event) =>
                  updateDraft("is_active", event.target.checked)
                }
                className="h-4 w-4 accent-violet-500"
              />
              Кампания активна
            </label>
          </div>

          <div className="mt-6 rounded-xl border border-white/10 bg-black/10 p-4">
            <p className="text-sm font-medium">Правила скидки</p>
            <p className="mt-2 text-xs leading-5 text-white/50">
              Скидка не может превышать стоимость подходящих позиций.
              Процентная скидка рассчитывается с округлением вниз до целого
              рубля. Продление бронирования не входит в эту систему скидок:
              для него остаётся отдельная настройка владельца.
            </p>
          </div>

          <div className="mt-8 border-t border-white/10 pt-6">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="text-lg font-semibold">
                  Области действия
                </h3>
                <p className="mt-1 text-xs leading-5 text-white/45">
                  Каждая строка — отдельная область применения. Несколько
                  строк объединяются по принципу «ИЛИ».
                </p>
              </div>

              <button
                type="button"
                onClick={addScope}
                className={buttonClass}
              >
                <Plus size={15} />
                Добавить область
              </button>
            </div>

            <div className="mt-4 space-y-3">
              {scopes.map((scope, index) => {
                const availableStudios = data.studios.filter(
                  (studio) =>
                    !scope.city_id || studio.city_id === scope.city_id,
                );

                const availableServices = data.services.filter(
                  (service) =>
                    !scope.studio_id ||
                    service.studio_id === scope.studio_id,
                );

                const availablePassPlans = data.pass_plans.filter(
                  (plan) =>
                    (!scope.city_id || plan.city_id === scope.city_id),
                );

                return (
                  <article
                    key={`scope-${index}`}
                    className="rounded-xl border border-white/10 bg-black/10 p-4"
                  >
                    <div className="flex items-center justify-between gap-3">
                      <p className="text-sm font-medium">
                        Область {index + 1}
                      </p>
                      <button
                        type="button"
                        onClick={() => removeScope(index)}
                        disabled={scopes.length === 1}
                        className="rounded-lg p-2 text-red-200/70 transition hover:bg-red-400/10 disabled:opacity-30"
                        aria-label="Удалить область"
                      >
                        <Trash2 size={15} />
                      </button>
                    </div>

                    <div className="mt-3 grid gap-3 md:grid-cols-2 xl:grid-cols-3">
                      <label className="text-xs text-white/65">
                        Категория
                        <select
                          value={scope.item_type}
                          onChange={(event) =>
                            updateScope(index, {
                              item_type: event.target.value as Scope["item_type"],
                            })
                          }
                          className={selectClass}
                        >
                          <option value="booking">Бронирование</option>
                          <option value="service">Дополнительная услуга</option>
                          <option value="pass_purchase">Покупка абонемента</option>
                        </select>
                      </label>

                      <label className="text-xs text-white/65">
                        Город
                        <select
                          value={scope.city_id || ""}
                          onChange={(event) =>
                            updateScope(index, {
                              city_id: event.target.value || null,
                              studio_id: null,
                              studio_service_id: null,
                              service_key: null,
                              pass_plan_id: null,
                            })
                          }
                          className={selectClass}
                        >
                          <option value="">
                            {scope.item_type === "pass_purchase"
                              ? "Выберите город"
                              : "Все города"}
                          </option>
                          {activeCities.map((city) => (
                            <option key={city.id} value={city.id}>
                              {city.name}
                            </option>
                          ))}
                        </select>
                      </label>

                      {scope.item_type !== "pass_purchase" && (
                        <label className="text-xs text-white/65">
                          Клуб
                          <select
                            value={scope.studio_id || ""}
                            onChange={(event) =>
                              updateScope(index, {
                                studio_id: event.target.value || null,
                                studio_service_id: null,
                                service_key: null,
                              })
                            }
                            className={selectClass}
                          >
                            <option value="">Все клубы</option>
                            {availableStudios.map((studio) => (
                              <option key={studio.id} value={studio.id}>
                                {studio.name}
                              </option>
                            ))}
                          </select>
                        </label>
                      )}

                      {scope.item_type === "service" && (
                        <label className="text-xs text-white/65 md:col-span-2">
                          Дополнительная услуга
                          <select
                            value={scope.studio_service_id || ""}
                            onChange={(event) => {
                              const selected = data.services.find(
                                (service) => service.id === event.target.value,
                              );

                              updateScope(index, {
                                studio_service_id: selected?.id || null,
                                service_key: selected?.service_key || null,
                              });
                            }}
                            className={selectClass}
                          >
                            <option value="">Все дополнительные услуги</option>
                            {availableServices.map((service) => (
                              <option key={service.id} value={service.id}>
                                {service.title}
                              </option>
                            ))}
                          </select>
                        </label>
                      )}

                      {scope.item_type === "pass_purchase" && (
                        <label className="text-xs text-white/65 md:col-span-2">
                          Абонемент
                          <select
                            value={scope.pass_plan_id || ""}
                            onChange={(event) =>
                              updateScope(index, {
                                pass_plan_id: event.target.value || null,
                              })
                            }
                            className={selectClass}
                          >
                            <option value="">Все абонементы города</option>
                            {availablePassPlans.map((plan) => (
                              <option key={plan.id} value={plan.id}>
                                {plan.name}
                              </option>
                            ))}
                          </select>
                        </label>
                      )}
                    </div>

                    {scope.item_type === "pass_purchase" && (
                      <p className="mt-3 text-xs leading-5 text-white/40">
                        Для покупки абонемента обязательно выбирается город.
                        Если акция действует в нескольких городах, добавьте
                        отдельную строку для каждого города.
                      </p>
                    )}
                  </article>
                );
              })}
            </div>
          </div>

          {draft.campaign_type === "promo" && (
            <div className="mt-8 border-t border-white/10 pt-6">
              <div>
                <h3 className="text-lg font-semibold">
                  Промокоды
                </h3>
                <p className="mt-1 text-xs leading-5 text-white/45">
                  Можно добавить общий код, персональный код для клиента
                  или сгенерировать пакет уникальных кодов.
                </p>
              </div>

              <div className="mt-4 grid gap-4 lg:grid-cols-2">
                <div className="rounded-xl border border-white/10 bg-black/10 p-4">
                  <p className="text-sm font-medium">Добавить один код</p>
                  <div className="mt-3 flex flex-col gap-2 sm:flex-row">
                    <input
                      value={newCode}
                      onChange={(event) => setNewCode(event.target.value)}
                      maxLength={64}
                      placeholder="Например, PONG10"
                      className="min-w-0 flex-1 rounded-xl border border-white/10 bg-[#201a2e] px-3 py-3 text-sm text-white outline-none focus:border-violet-400"
                    />
                    <button
                      type="button"
                      onClick={addSingleCode}
                      className={buttonClass}
                    >
                      <Plus size={15} />
                      Добавить
                    </button>
                  </div>
                </div>

                <div className="rounded-xl border border-white/10 bg-black/10 p-4">
                  <p className="text-sm font-medium">
                    Пакет уникальных кодов
                  </p>
                  <div className="mt-3 grid grid-cols-2 gap-2">
                    <input
                      value={codePrefix}
                      onChange={(event) =>
                        setCodePrefix(event.target.value)
                      }
                      maxLength={20}
                      placeholder="Префикс"
                      className="min-w-0 rounded-xl border border-white/10 bg-[#201a2e] px-3 py-3 text-sm text-white outline-none focus:border-violet-400"
                    />
                    <input
                      type="number"
                      min="1"
                      max="500"
                      value={codeBatchCount}
                      onChange={(event) =>
                        setCodeBatchCount(event.target.value)
                      }
                      className="min-w-0 rounded-xl border border-white/10 bg-[#201a2e] px-3 py-3 text-sm text-white outline-none focus:border-violet-400"
                    />
                  </div>
                  <button
                    type="button"
                    onClick={addCodeBatch}
                    className={`${buttonClass} mt-3`}
                  >
                    <Plus size={15} />
                    Сгенерировать коды
                  </button>
                </div>
              </div>

              <div className="mt-5 rounded-xl border border-white/10 bg-black/10 p-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <p className="text-sm font-medium">
                      Добавленные коды: {codes.length}
                    </p>
                    <p className="mt-1 text-xs text-white/40">
                      Пустой лимит означает отсутствие отдельного лимита
                      для кода.
                    </p>
                  </div>

                  <input
                    value={codeSearch}
                    onChange={(event) => setCodeSearch(event.target.value)}
                    placeholder="Поиск по телефону клиента"
                    className="w-full rounded-xl border border-white/10 bg-[#201a2e] px-3 py-2.5 text-sm text-white outline-none focus:border-violet-400 sm:max-w-xs"
                  />
                </div>

                {codes.length === 0 ? (
                  <p className="mt-4 text-sm text-white/45">
                    Пока нет добавленных промокодов.
                  </p>
                ) : (
                  <div className="mt-4 space-y-3">
                    {codes.map((code, index) => (
                      <div
                        key={`${code.id || code.display_code}-${index}`}
                        className="rounded-xl border border-white/10 bg-[#171323] p-3"
                      >
                        <div className="flex flex-wrap items-start justify-between gap-2">
                          <div className="min-w-0 flex-1">
                            <p className="break-all text-sm font-semibold">
                              {code.display_code}
                            </p>
                            {code.id && (
                              <p className="mt-1 text-[10px] text-white/30">
                                Существующий код
                              </p>
                            )}
                          </div>
                          <button
                            type="button"
                            onClick={() => removeCode(index)}
                            className="rounded-lg p-2 text-red-200/70 transition hover:bg-red-400/10"
                            aria-label="Удалить промокод"
                          >
                            <Trash2 size={14} />
                          </button>
                        </div>

                        <div className="mt-3 grid gap-3 md:grid-cols-2">
                          <label className="text-xs text-white/60">
                            Получатель
                            <select
                              value={code.assigned_user_id || ""}
                              onChange={(event) =>
                                updateCode(index, {
                                  assigned_user_id:
                                    event.target.value || null,
                                })
                              }
                              className={selectClass}
                            >
                              <option value="">Общий код — для всех клиентов</option>
                              {visibleCustomers.map((customer) => (
                                <option
                                  key={customer.id}
                                  value={customer.id}
                                >
                                  {customer.phone || customer.id}
                                </option>
                              ))}
                            </select>
                          </label>

                          <label className="text-xs text-white/60">
                            Лимит использования этого кода
                            <input
                              type="number"
                              min="1"
                              step="1"
                              value={
                                code.usage_limit === null
                                  ? ""
                                  : String(code.usage_limit)
                              }
                              onChange={(event) =>
                                updateCode(index, {
                                  usage_limit: event.target.value.trim()
                                    ? Number(event.target.value)
                                    : null,
                                })
                              }
                              placeholder="Без ограничения"
                              className={inputClass}
                            />
                          </label>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <p className="mt-3 text-xs leading-5 text-white/40">
                При выборе персонального получателя код будет действовать
                только для указанного клиента. Список клиентов загружается
                из панели управления; поиск выполняется по телефону.
              </p>
            </div>
          )}

          <div className="mt-8 flex flex-wrap items-center gap-3 border-t border-white/10 pt-6">
            <button
              type="button"
              onClick={() => void saveCampaign()}
              disabled={saving || loading}
              className="inline-flex items-center gap-2 rounded-xl bg-violet-500 px-5 py-3 text-sm font-semibold text-white transition hover:bg-violet-400 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {saving ? (
                <RefreshCw size={16} className="animate-spin" />
              ) : (
                <Save size={16} />
              )}
              {saving
                ? "Сохраняем…"
                : editingId
                  ? "Сохранить изменения"
                  : "Создать кампанию"}
            </button>

            <button
              type="button"
              onClick={resetEditor}
              disabled={saving}
              className={buttonClass}
            >
              Очистить форму
            </button>
          </div>
        </section>

        <section className="mt-8">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div>
              <h2 className="text-xl font-semibold">
                Существующие кампании
              </h2>
              <p className="mt-1 text-sm text-white/45">
                Изменение параметров, областей действия и кодов.
              </p>
            </div>
          </div>

          {loading ? (
            <div className={`${cardClass} mt-4`}>
              <p className="text-sm text-white/50">
                Загружаем кампании…
              </p>
            </div>
          ) : data.campaigns.length === 0 ? (
            <div className={`${cardClass} mt-4`}>
              <p className="text-sm text-white/50">
                Кампаний пока нет. Создайте первую кампанию выше.
              </p>
            </div>
          ) : (
            <div className="mt-4 space-y-3">
              {data.campaigns.map((campaign) => {
                const campaignScopes = data.scopes.filter(
                  (scope) => scope.campaign_id === campaign.id,
                );
                const campaignCodes = data.codes.filter(
                  (code) =>
                    code.campaign_id === campaign.id &&
                    code.is_active !== false,
                );

                return (
                  <article
                    key={campaign.id}
                    className={cardClass}
                  >
                    <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <h3 className="text-lg font-semibold">
                            {campaign.name}
                          </h3>
                          <span
                            className={`rounded-full border px-3 py-1 text-xs ${
                              campaign.is_active
                                ? "border-emerald-300/20 bg-emerald-300/10 text-emerald-200"
                                : "border-white/10 bg-white/[0.04] text-white/45"
                            }`}
                          >
                            {campaign.is_active ? "Активна" : "Выключена"}
                          </span>
                        </div>

                        <p className="mt-2 text-sm text-violet-200">
                          {campaignTypeLabel(campaign.campaign_type)} ·{" "}
                          {discountLabel(campaign)}
                        </p>

                        <div className="mt-3 grid gap-2 text-xs text-white/45 sm:grid-cols-2">
                          <p>
                            Действует: {formatDate(campaign.active_from)} —{" "}
                            {formatDate(campaign.active_until)}
                          </p>
                          <p>
                            Минимальный заказ:{" "}
                            {formatRubles(campaign.min_order_rub)}
                          </p>
                          <p>
                            Общий лимит:{" "}
                            {campaign.global_usage_limit ?? "Без ограничения"}
                          </p>
                          <p>
                            Лимит на клиента:{" "}
                            {campaign.per_user_usage_limit ?? "Без ограничения"}
                          </p>
                          <p>
                            Областей действия: {campaignScopes.length}
                          </p>
                          {campaign.campaign_type === "promo" && (
                            <p>Активных кодов: {campaignCodes.length}</p>
                          )}
                        </div>

                        <div className="mt-3 flex flex-wrap gap-2">
                          {campaignScopes.map((scope, index) => (
                            <span
                              key={`${campaign.id}-scope-${index}`}
                              className="rounded-lg border border-white/10 px-2.5 py-1.5 text-[11px] text-white/60"
                            >
                              {scopeLabel(scope)}
                            </span>
                          ))}
                        </div>
                      </div>

                      <button
                        type="button"
                        onClick={() => editCampaign(campaign)}
                        className={buttonClass}
                      >
                        Редактировать
                      </button>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </section>

        <section className="mt-10">
          <div>
            <h2 className="text-xl font-semibold">
              Ручная проверка оплат абонементов
            </h2>
            <p className="mt-2 max-w-3xl text-sm leading-6 text-white/50">
              Здесь отображаются покупки, результат которых требует
              решения владельца. Это может произойти, если платёж был
              инициирован, но его итог не удалось подтвердить автоматически.
            </p>
          </div>

          <div className="mt-4 rounded-xl border border-amber-300/20 bg-amber-300/[0.05] p-4 text-sm leading-6 text-amber-100/80">
            Подтверждение полного возврата здесь не отправляет деньги.
            Сначала выполните возврат в YooKassa и получите его
            идентификатор. Только после этого фиксируйте результат ниже.
          </div>

          {data.review_pending.length === 0 ? (
            <div className={`${cardClass} mt-4`}>
              <p className="text-sm text-white/50">
                Операций, ожидающих ручной проверки, нет.
              </p>
            </div>
          ) : (
            <div className="mt-4 space-y-4">
              {data.review_pending.map((review) => (
                <article
                  key={review.id}
                  className={cardClass}
                >
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                      <p className="text-xs text-white/40">
                        Клиент
                      </p>
                      <h3 className="mt-1 text-lg font-semibold">
                        {review.user?.phone || review.user_id}
                      </h3>
                      <p className="mt-1 text-xs text-white/45">
                        Создано: {formatDate(review.created_at)}
                      </p>
                    </div>

                    <span className="rounded-full border border-amber-300/20 bg-amber-300/10 px-3 py-1.5 text-xs text-amber-100">
                      Требуется решение
                    </span>
                  </div>

                  <div className="mt-5 grid gap-3 border-t border-white/10 pt-4 sm:grid-cols-2 lg:grid-cols-4">
                    <div>
                      <p className="text-xs text-white/40">Кампания</p>
                      <p className="mt-1 text-sm">
                        {review.campaign?.name ||
                          review.campaign_name_snapshot ||
                          "Не указана"}
                      </p>
                    </div>
                    <div>
                      <p className="text-xs text-white/40">Промокод</p>
                      <p className="mt-1 text-sm">
                        {review.applied_code_snapshot ||
                          review.requested_code_snapshot ||
                          "Автоматическая скидка"}
                      </p>
                    </div>
                    <div>
                      <p className="text-xs text-white/40">До скидки</p>
                      <p className="mt-1 text-sm">
                        {formatRubles(review.gross_total_rub)}
                      </p>
                    </div>
                    <div>
                      <p className="text-xs text-white/40">Скидка</p>
                      <p className="mt-1 text-sm">
                        {formatRubles(review.discount_total_rub)}
                      </p>
                    </div>
                  </div>

                  <div className="mt-4 rounded-xl border border-white/10 bg-black/10 p-4">
                    <p className="text-xs text-white/40">
                      Итоговая сумма покупки
                    </p>
                    <p className="mt-1 text-xl font-semibold">
                      {formatRubles(review.net_total_rub)}
                    </p>
                    {review.items?.length > 0 && (
                      <div className="mt-3 space-y-2 border-t border-white/10 pt-3">
                        {review.items.map((item) => (
                          <div
                            key={item.id}
                            className="flex flex-wrap justify-between gap-2 text-xs text-white/55"
                          >
                            <span>
                              {item.item_name_snapshot ||
                                itemTypeLabel(item.item_type)}
                            </span>
                            <span>
                              {formatRubles(item.net_amount_rub)}
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  <div className="mt-5 grid gap-3 md:grid-cols-2">
                    <label className="text-xs text-white/60">
                      Идентификатор возврата YooKassa
                      <input
                        value={reviewRefundId[review.id] || ""}
                        onChange={(event) =>
                          setReviewRefundId((current) => ({
                            ...current,
                            [review.id]: event.target.value,
                          }))
                        }
                        maxLength={255}
                        placeholder="Укажите после выполнения возврата"
                        className={inputClass}
                      />
                    </label>

                    <label className="text-xs text-white/60">
                      Фактическая сумма возврата, ₽
                      <input
                        type="number"
                        min="1"
                        step="1"
                        value={reviewRefundAmount[review.id] || ""}
                        onChange={(event) =>
                          setReviewRefundAmount((current) => ({
                            ...current,
                            [review.id]: event.target.value,
                          }))
                        }
                        placeholder={String(review.net_total_rub)}
                        className={inputClass}
                      />
                    </label>

                    <label className="text-xs text-white/60 md:col-span-2">
                      Комментарий владельца
                      <input
                        value={reviewNotes[review.id] || ""}
                        onChange={(event) =>
                          setReviewNotes((current) => ({
                            ...current,
                            [review.id]: event.target.value,
                          }))
                        }
                        maxLength={1000}
                        placeholder="Необязательно"
                        className={inputClass}
                      />
                    </label>
                  </div>

                  <div className="mt-4 flex flex-wrap gap-3">
                    <button
                      type="button"
                      onClick={() =>
                        void resolveReview(
                          review,
                          "full_refund_confirmed",
                        )
                      }
                      disabled={Boolean(reviewSavingId)}
                      className="inline-flex items-center gap-2 rounded-xl border border-emerald-300/25 bg-emerald-300/[0.08] px-4 py-2.5 text-sm font-medium text-emerald-100 transition hover:bg-emerald-300/[0.14] disabled:opacity-50"
                    >
                      {reviewSavingId === review.id ? (
                        <RefreshCw size={15} className="animate-spin" />
                      ) : (
                        <CheckCircle2 size={15} />
                      )}
                      Подтвердить полный возврат
                    </button>

                    <button
                      type="button"
                      onClick={() =>
                        void resolveReview(review, "kept_used")
                      }
                      disabled={Boolean(reviewSavingId)}
                      className={buttonClass}
                    >
                      Оставить использование
                    </button>
                  </div>
                </article>
              ))}
            </div>
          )}
        </section>

        <p className="mt-8 text-xs leading-5 text-white/30">
          Панель доступна владельцу. Все операции сохранения и проверки
          выполняются серверными API с дополнительной проверкой прав
          владельца и ограничениями на уровне базы данных.
        </p>
      </div>
    </main>
  );
}
