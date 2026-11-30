
"use client";

import { useEffect, useMemo, useState } from "react";
import {
  ArrowLeftRight,
  CalendarDays,
  CheckCircle2,
  Clock3,
  Loader2,
  RefreshCw,
  X,
} from "lucide-react";

type Studio = {
  id: string;
  name: string;
  address: string | null;
  timezone: string;
};

type Slot = {
  start_at: string;
  end_at: string;
  duration_minutes: number;
  price_rub: number;
  available_tables: Array<{ id: string; name: string }>;
};

type Props = {
  bookingId: string;
  startAt: string;
  studioId: string | null;
  timezone: string;
  sourcePrice: number;
  transferDeadlineAt?: string | null;
  recoveryOperationId?: string | null;
  recoveryStatus?: string | null;
  adjustmentPaymentGroupId?: string | null;
  refundStatus?: string | null;
  manualResolutionRequired?: boolean;
  onComplete: () => void;
};

function localDateInZone(value: Date | string, timezone: string) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone || "Europe/Moscow",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(value instanceof Date ? value : new Date(value));

  const get = (type: string) =>
    parts.find((part) => part.type === type)?.value ?? "";

  return `${get("year")}-${get("month")}-${get("day")}`;
}

function money(value: number) {
  return new Intl.NumberFormat("ru-RU", {
    style: "currency",
    currency: "RUB",
    maximumFractionDigits: 0,
  }).format(value);
}

function formatSlot(value: string, timezone: string) {
  return new Intl.DateTimeFormat("ru-RU", {
    weekday: "short",
    day: "2-digit",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: timezone || "Europe/Moscow",
  }).format(new Date(value));
}

export default function BookingTransferAction({
  bookingId,
  startAt,
  studioId,
  timezone,
  sourcePrice,
  transferDeadlineAt = null,
  recoveryOperationId = null,
  recoveryStatus = null,
  adjustmentPaymentGroupId = null,
  refundStatus = null,
  manualResolutionRequired = false,
  onComplete,
}: Props) {
  const paymentReturnTo =
    typeof window !== "undefined" && window.location.pathname.startsWith("/maxapp")
      ? "/maxapp?tab=bookings"
      : typeof window !== "undefined" && window.location.pathname.startsWith("/miniapp")
        ? "/miniapp?tab=bookings"
        : "/account?tab=bookings";

  const [open, setOpen] = useState(false);
  const [studios, setStudios] = useState<Studio[]>([]);
  const [studioLoading, setStudioLoading] = useState(false);
  const [studioIdSelected, setStudioIdSelected] = useState(studioId || "");
  const [date, setDate] = useState("");
  const [slots, setSlots] = useState<Slot[]>([]);
  const [slotsLoading, setSlotsLoading] = useState(false);
  const [selectedSlot, setSelectedSlot] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [messageKind, setMessageKind] = useState<"info" | "error" | "success">("info");
  const [operationId, setOperationId] = useState("");
  const [idempotencyKey, setIdempotencyKey] = useState("");
  const [refundPending, setRefundPending] = useState(false);
  const [recoveryBusy, setRecoveryBusy] = useState(false);
  const [recoveryMessage, setRecoveryMessage] = useState("");
  const [recoveryMessageKind, setRecoveryMessageKind] = useState<"info" | "error" | "success">("info");

  const startMs = Date.parse(startAt);
  const deadlineMs = transferDeadlineAt ? Date.parse(transferDeadlineAt) : Number.NaN;
  const hoursUntilStart = (startMs - Date.now()) / 3_600_000;

  const canSelfTransfer =
    Number.isFinite(startMs) &&
    startMs > Date.now() &&
    hoursUntilStart >= 2 &&
    Number.isFinite(deadlineMs) &&
    deadlineMs > Date.now();

  const isRecoveryMode =
    Boolean(recoveryOperationId) &&
    !manualResolutionRequired &&
    ((recoveryStatus === "awaiting_payment" && Boolean(adjustmentPaymentGroupId)) ||
      recoveryStatus === "processing");

  const selectedStudio = studios.find((studio) => studio.id === studioIdSelected);
  const targetTimezone = selectedStudio?.timezone || "Europe/Moscow";

  const deadlineDate = Number.isFinite(deadlineMs)
    ? localDateInZone(new Date(deadlineMs), targetTimezone)
    : "";

  useEffect(() => {
    if (!open || studios.length > 0) return;

    let cancelled = false;
    setStudioLoading(true);

    fetch("/api/studios", {
      cache: "no-store",
      credentials: "same-origin",
    })
      .then(async (response) => {
        const result = await response.json().catch(() => ({}));
        if (!response.ok) {
          throw new Error(result.error || "Не удалось загрузить список клубов.");
        }
        return Array.isArray(result.studios) ? (result.studios as Studio[]) : [];
      })
      .then((items) => {
        if (cancelled) return;

        setStudios(items);

        const initial = items.some((item) => item.id === studioId)
          ? (studioId as string)
          : (items[0]?.id || "");

        setStudioIdSelected(initial);

        const target = items.find((item) => item.id === initial);
        if (target) setDate(localDateInZone(new Date(), target.timezone));
      })
      .catch((error) => {
        if (!cancelled) {
          setMessage(error instanceof Error ? error.message : "Ошибка загрузки клубов.");
          setMessageKind("error");
        }
      })
      .finally(() => {
        if (!cancelled) setStudioLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [open, studios.length, studioId]);

  useEffect(() => {
    if (!open || !studioIdSelected || !date) return;

    let cancelled = false;
    setSlotsLoading(true);
    setSlots([]);
    setSelectedSlot("");

    const params = new URLSearchParams({
      studio_id: studioIdSelected,
      date,
      duration_minutes: "60",
    });

    fetch("/api/availability?" + params.toString(), {
      cache: "no-store",
      credentials: "same-origin",
    })
      .then(async (response) => {
        const result = await response.json().catch(() => ({}));
        if (!response.ok) {
          throw new Error(result.error || "Не удалось загрузить свободное время.");
        }
        return Array.isArray(result.slots) ? (result.slots as Slot[]) : [];
      })
      .then((items) => {
        if (cancelled) return;

        const eligible = items.filter(
          (slot) =>
            slot.duration_minutes === 60 &&
            Array.isArray(slot.available_tables) &&
            slot.available_tables.length > 0 &&
            Number.isFinite(deadlineMs) &&
            Date.parse(slot.start_at) <= deadlineMs,
        );

        setSlots(eligible);

        if (!eligible.length) {
          setMessage("На выбранную дату нет свободных часовых слотов.");
          setMessageKind("info");
        } else {
          setMessage("");
        }
      })
      .catch((error) => {
        if (!cancelled) {
          setMessage(error instanceof Error ? error.message : "Ошибка загрузки слотов.");
          setMessageKind("error");
        }
      })
      .finally(() => {
        if (!cancelled) setSlotsLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [open, studioIdSelected, date, deadlineMs]);

  const slot = useMemo(
    () => slots.find((item) => item.start_at === selectedSlot),
    [slots, selectedSlot],
  );

  const priceDifference = slot ? slot.price_rub - sourcePrice : 0;

  const chooseStudio = (value: string) => {
    setStudioIdSelected(value);

    const target = studios.find((studio) => studio.id === value);
    if (target) setDate(localDateInZone(new Date(), target.timezone));

    setSelectedSlot("");
    setMessage("");
    setIdempotencyKey("");
  };
