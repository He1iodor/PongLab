
"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import BookingTransferAction from "@/components/BookingTransferAction";
import UnpaidHoldActions from "@/components/UnpaidHoldActions";
import PaymentRecoveryAction from "@/components/PaymentRecoveryAction";
import {
  CalendarDays,
  Clock3,
  DoorOpen,
  MapPin,
  RefreshCw,
  Table2,
  Wifi,
  WifiOff,
  X,
  AlertTriangle,
  CheckCircle2,
  RotateCcw,
} from "lucide-react";

type Booking = {
  id: string;
  booking_group_size: number;
  booking_group_first_id: string;
  start_at: string;
  end_at: string;
  status: string;
  effective_status: string;
  payment_status: string;
  funding_method: "cash" | "pass";
  payment_failure_reason: string | null;
  price_rub: number;
  created_at: string;
  payment_init_started_at: string | null;
  payment_id: string | null;
  payment_group_id: string | null;
  hold_expires_at: string | null;
  table_name: string;
  studio_id: string | null;
  studio_name: string;
  studio_address: string | null;
  timezone: string;
  door_controller_available: boolean;
  door_controller_online: boolean;
  door_state: "open" | "closed" | "unknown" | null;
  door_last_seen_at: string | null;
  transfer_used: boolean;
  transfer_blocked: boolean;
  transfer_operation_id: string | null;
  transfer_status: string | null;
  transfer_adjustment_payment_group_id: string | null;
  transfer_completed_at: string | null;
  transfer_manual_resolution_required: boolean;
  transfer_adjustment_payment_status: string | null;
  transfer_refund_status: string | null;
  transfer_refund_amount_rub: number | null;
  transfer_refund_failure_reason: string | null;
  transfer_purchase_at: string | null;
  transfer_deadline_at: string | null;
  late_payment_refund_operation_id: string | null;
  late_payment_refund_payment_group_id: string | null;
  late_payment_refund_operation_status: string | null;
  late_payment_refund_status: string | null;
  late_payment_refund_amount_rub: number | null;
  late_payment_refund_failure_reason: string | null;
  late_payment_refund_active: boolean;
};

type CancellationState = {
  status: "confirm" | "processing" | "completed" | "error";
  message?: string;
};

function money(value: number) {
  return new Intl.NumberFormat("ru-RU", {
    style: "currency",
    currency: "RUB",
    maximumFractionDigits: 0,
  }).format(value || 0);
}

function dateTime(value: string, timezone: string) {
  return new Intl.DateTimeFormat("ru-RU", {
    weekday: "short",
    day: "2-digit",
    month: "long",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: timezone || "Europe/Moscow",
  }).format(new Date(value));
}

function clockTime(value: string, timezone: string) {
  return new Intl.DateTimeFormat("ru-RU", {
    hour: "2-digit",
    minute: "2-digit",
    timeZone: timezone || "Europe/Moscow",
  }).format(new Date(value));
}

function formatLastSeen(value: string | null) {
  if (!value) return "время сигнала неизвестно";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "время сигнала неизвестно";
  return new Intl.DateTimeFormat("ru-RU", {
    dateStyle: "short",
    timeStyle: "short",
  }).format(date);
}

function statusLabel(booking: Booking, now: number) {
  if (
    booking.effective_status === "expired" ||
    booking.status === "expired"
  ) {
    return "Резерв истёк";
  }

  if (booking.status === "cancelled") return "Отменена";

  if (
    booking.status === "completed" ||
    (booking.status === "confirmed" &&
      booking.payment_status === "succeeded" &&
      Number.isFinite(Date.parse(booking.end_at)) &&
      Date.parse(booking.end_at) <= now)
  ) {
    return "Сессия состоялась";
  }

  if (
    booking.status === "confirmed" &&
    booking.payment_status === "succeeded"
  ) {
    return booking.funding_method === "pass"
      ? "Подтверждена абонементом"
      : "Оплачена и подтверждена";
  }

  if (booking.status === "pending_payment") {
    return "Ожидает оплаты";
  }

  return booking.status;
}

function isPaymentPending(booking: Booking) {
  return (
    booking.status === "pending_payment" &&
    booking.payment_status === "pending" &&
    Boolean(booking.payment_init_started_at || booking.payment_id) &&
    Boolean(booking.payment_group_id)
  );
}

function isActiveUnpaidHold(booking: Booking, now: number) {
  const expiresAt = Date.parse(booking.hold_expires_at || "");

  return (
    booking.status === "pending_payment" &&
    booking.payment_status === "pending" &&
    !booking.payment_init_started_at &&
    !booking.payment_id &&
    Boolean(booking.payment_group_id) &&
    Number.isFinite(expiresAt) &&
    expiresAt > now
  );
}

function canCancelBooking(booking: Booking, now: number) {
  const start = Date.parse(booking.start_at);

  return (
    (booking.booking_group_size <= 1 ||
      booking.id === booking.booking_group_first_id) &&
    booking.status === "confirmed" &&
    booking.payment_status === "succeeded" &&
    Number.isFinite(start) &&
    start >= now + 24 * 60 * 60 * 1000
  );
}

function TransferStatus({ booking }: { booking: Booking }) {
  if (booking.transfer_used) {
    return (
      <div className="mt-3 rounded-xl border border-emerald-400/20 bg-emerald-400/[0.06] p-3">
        <div className="flex items-center gap-2 text-sm font-medium text-emerald-200">
          <CheckCircle2 size={16} />
          Перенос уже использован
        </div>
        <p className="mt-1 text-xs leading-5 text-white/55">
          Для этого бронирования повторный перенос не предусмотрен.
        </p>
      </div>
    );
  }

  if (!booking.transfer_blocked) return null;

  let message =
    "Перенос уже начат. Дождитесь завершения текущей операции.";

  if (booking.transfer_manual_resolution_required) {
    message =
      "По переносу требуется ручная проверка. Не создавайте новую операцию. Обратитесь к администратору.";
  } else if (booking.transfer_refund_status === "pending") {
    message =
      "Возврат разницы обрабатывается YooKassa. Исходная бронь остаётся активной до подтверждения.";
  } else if (booking.transfer_refund_status === "succeeded") {
    message =
      "Возврат уже подтверждён. Операция требует дополнительной проверки перед повторным действием.";
  } else if (booking.transfer_adjustment_payment_status === "pending") {
    message =
      "Ожидается подтверждение доплаты. Проверьте статус операции, прежде чем начинать новый перенос.";
  }

  return (
    <div className="mt-3 rounded-xl border border-amber-300/20 bg-amber-300/[0.06] p-3">
      <div className="flex items-center gap-2 text-sm font-medium text-amber-100">
        <Clock3 size={16} />
        Перенос не завершён
      </div>
      <p className="mt-1 text-xs leading-5 text-white/65">{message}</p>
    </div>
  );
}

function LatePaymentRefundStatus({ booking }: { booking: Booking }) {
  if (!booking.late_payment_refund_status) return null;

  const refunded =
    booking.late_payment_refund_status === "succeeded" ||
    booking.late_payment_refund_operation_status === "completed";

  const needsReview =
    booking.late_payment_refund_status === "cancelled" ||
    booking.late_payment_refund_status === "failed" ||
    booking.late_payment_refund_operation_status === "failed";

  if (refunded) {
    return (
      <div className="mt-3 rounded-xl border border-emerald-400/20 bg-emerald-400/[0.06] p-3">
        <div className="flex items-center gap-2 text-sm font-medium text-emerald-200">
          <CheckCircle2 size={16} />
          Поздний платёж возвращён
        </div>
        <p className="mt-1 text-xs leading-5 text-white/60">
          YooKassa подтвердила возврат. Резерв не восстановлен.
          Срок зачисления средств зависит от банка.
        </p>
        {booking.late_payment_refund_amount_rub !== null && (
          <p className="mt-2 text-sm font-semibold text-white/85">
            {money(booking.late_payment_refund_amount_rub)}
          </p>
        )}
      </div>
    );
  }

  return (
    <div className="mt-3 rounded-xl border border-amber-300/20 bg-amber-300/[0.06] p-3">
      <div className="flex items-center gap-2 text-sm font-medium text-amber-100">
        {needsReview ? <AlertTriangle size={16} /> : <Clock3 size={16} />}
        {needsReview
          ? "Возврат требует проверки"
          : "Возвращаем поздний платёж"}
      </div>
      <p className="mt-1 text-xs leading-5 text-white/65">
        {needsReview
          ? "YooKassa не подтвердила завершение возврата. Бронирование не восстановлено. Обратитесь к администрации PongLab для сверки."
          : "Оплата подтвердилась после закрытия резерва. Система оформляет полный возврат. Бронирование не восстановлено; не создавайте повторную оплату."}
      </p>
      {booking.late_payment_refund_amount_rub !== null && (
        <p className="mt-2 text-sm font-semibold text-white/85">
          {money(booking.late_payment_refund_amount_rub)}
        </p>
      )}
    </div>
  );
}

function DoorAccess({
  booking,
  now,
  requestChannel,
}: {
  booking: Booking;
  now: number;
  requestChannel: "web" | "telegram";
}) {
  const [sending, setSending] = useState(false);
  const [expiresAt, setExpiresAt] = useState<string | null>(null);
  const [message, setMessage] = useState("");
  const [messageKind, setMessageKind] = useState<
    "info" | "success" | "error"
  >("info");

  const start = Date.parse(booking.start_at);
  const end = Date.parse(booking.end_at);

  const inWindow =
    Number.isFinite(start) &&
    Number.isFinite(end) &&
    start <= now &&
    now < end;

  const paid =
    booking.payment_status === "succeeded" &&
    (booking.status === "confirmed" || booking.status === "completed");

  const active =
    booking.status === "confirmed" &&
    booking.payment_status === "succeeded" &&
    inWindow;

  useEffect(() => {
    if (!expiresAt) return;

    if (booking.door_controller_online && booking.door_state === "open") {
      setMessage("Датчик подтвердил открытое состояние двери.");
      setMessageKind("success");
      setExpiresAt(null);
      return;
    }

    if (Date.parse(expiresAt) <= now) {
      setMessage(
        "Контроллер не подтвердил открытие за отведённое время. Проверьте дверь или обратитесь к администратору.",
      );
      setMessageKind("error");
      setExpiresAt(null);
    }
  }, [
    expiresAt,
    now,
    booking.door_controller_online,
    booking.door_state,
  ]);

  const openDoor = async () => {
    if (
      sending ||
      !active ||
      !booking.door_controller_available ||
      !booking.door_controller_online
    ) {
      return;
    }

    setSending(true);
    setMessage("");

    try {
      const response = await fetch("/api/account/door/unlock", {
        method: "POST",
        credentials: "same-origin",
        cache: "no-store",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          booking_id: booking.id,
          request_channel: requestChannel,
        }),
      });

      const result = await response.json().catch(() => ({}));

      if (!response.ok) {
        throw new Error(result.error || "Не удалось отправить команду.");
      }

      setExpiresAt(
        result.expires_at || new Date(Date.now() + 15000).toISOString(),
      );

      setMessage(
        "Команда поставлена в очередь. Ожидаем подтверждение от датчика двери.",
      );
      setMessageKind("info");
    } catch (caught) {
      setMessage(
        caught instanceof Error
          ? caught.message
          : "Ошибка отправки команды.",
      );
      setMessageKind("error");
    } finally {
      setSending(false);
    }
  };

  if (
    !paid ||
    booking.status === "completed" ||
    (Number.isFinite(end) && end <= now)
  ) {
    return null;
  }

  if (!active) {
    return (
      <p className="mt-4 border-t border-white/10 pt-4 text-xs leading-5 text-white/50">
        Кнопка доступа активируется только во время оплаченного бронирования.
      </p>
    );
  }

  return (
    <div className="mt-4 rounded-xl border border-white/10 bg-black/15 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-sm font-semibold text-white">
          <DoorOpen size={17} className="text-[#B99AFF]" />
          Доступ в студию
        </div>

        {booking.door_controller_online ? (
          <span className="inline-flex items-center gap-1 text-xs text-emerald-300">
            <Wifi size={14} />
            Контроллер на связи
          </span>
        ) : (
          <span className="inline-flex items-center gap-1 text-xs text-amber-200">
            <WifiOff size={14} />
            Нет связи
          </span>
        )}
      </div>

      {booking.door_controller_available ? (
        <p className="mt-2 text-xs leading-5 text-white/55">
          {booking.door_controller_online
            ? `Последний сигнал: ${formatLastSeen(booking.door_last_seen_at)}. Состояние двери: ${booking.door_state === "open" ? "открыта" : booking.door_state === "closed" ? "закрыта" : "не определено"}.`
            : `Последнее известное состояние: ${booking.door_state === "open" ? "открыта" : booking.door_state === "closed" ? "закрыта" : "не определено"}. Последний сигнал: ${formatLastSeen(booking.door_last_seen_at)}. Это не текущее состояние двери.`}
        </p>
      ) : (
        <p className="mt-2 text-xs leading-5 text-white/55">
          В клубе нет единственного активного дверного контроллера. Открытие через кабинет недоступно.
        </p>
      )}

      {booking.door_controller_online && booking.door_state === "open" ? (
        <p className="mt-3 text-sm font-medium text-emerald-300">
          Датчик сообщает, что дверь открыта.
        </p>
      ) : (
        <button
          onClick={() => void openDoor()}
          disabled={
            !booking.door_controller_available ||
            !booking.door_controller_online ||
            sending
          }
          className="mt-3 inline-flex h-11 items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-[#6B30CE] to-[#8F5BFF] px-4 text-sm font-semibold text-white hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-40"
        >
          {sending ? (
            <RefreshCw size={15} className="animate-spin" />
          ) : (
            <DoorOpen size={16} />
          )}
          {sending ? "Отправляем..." : "Открыть дверь"}
        </button>
      )}

      {!booking.door_controller_online &&
        booking.door_controller_available && (
          <p className="mt-2 text-xs text-amber-100/70">
            Команда заблокирована до восстановления связи с контроллером.
          </p>
        )}

      {message && (
        <p
          role="status"
          className={`mt-3 text-xs leading-5 ${
            messageKind === "success"
              ? "text-emerald-300"
              : messageKind === "error"
                ? "text-red-300"
                : "text-[#D6C5FF]"
          }`}
        >
          {message}
        </p>
      )}
    </div>
  );
}

export default function AccountBookingsPanel({
  onCreateBooking,
  showTransferActions = true,
  doorRequestChannel = "web",
  paymentReturnTo = "/account?tab=bookings",
}: {
  onCreateBooking: () => void;
  showTransferActions?: boolean;
  doorRequestChannel?: "web" | "telegram";
  paymentReturnTo?: string;
}) {
  const [bookings, setBookings] = useState<Booking[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState("");
  const [now, setNow] = useState(Date.now());
  const [cancellation, setCancellation] = useState<
    Record<string, CancellationState>
  >({});
  const [cancelingId, setCancelingId] = useState<string | null>(null);

  const load = useCallback(async (manual = false) => {
    if (manual) setRefreshing(true);
    else setLoading(true);

    setError("");

    try {
      const response = await fetch("/api/account/bookings", {
        credentials: "same-origin",
        cache: "no-store",
      });

      const result = await response.json().catch(() => ({}));

      if (!response.ok) {
        throw new Error(
          result.error || "Не удалось загрузить бронирования.",
        );
      }

      setBookings(Array.isArray(result.bookings) ? result.bookings : []);
    } catch (caught) {
      setError(
        caught instanceof Error
          ? caught.message
          : "Ошибка загрузки бронирований.",
      );
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  const refreshBookings = useCallback(() => {
    void load(true);
  }, [load]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    const refresh = () => void load(true);
    window.addEventListener("ponglab:bookings-refresh", refresh);
    return () => window.removeEventListener("ponglab:bookings-refresh", refresh);
  }, [load]);

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 5000);
    return () => window.clearInterval(timer);
  }, []);

  const pendingIds = useMemo(
    () =>
      [
        ...new Set(
          bookings.flatMap((booking) => [
            ...(isPaymentPending(booking) && booking.payment_group_id
              ? [booking.payment_group_id]
              : []),
            ...(booking.late_payment_refund_active &&
            booking.late_payment_refund_payment_group_id &&
            booking.late_payment_refund_status === "pending"
              ? [booking.late_payment_refund_payment_group_id]
              : []),
          ]),
        ),
      ].slice(0, 5),
    [bookings],
  );

  useEffect(() => {
    if (pendingIds.length === 0) return;

    let stopped = false;

    const check = async () => {
      const results = await Promise.all(
        pendingIds.map(async (id) => {
          try {
            const response = await fetch(
              `/api/payments/status?payment_group_id=${encodeURIComponent(id)}`,
              {
                credentials: "same-origin",
                cache: "no-store",
              },
            );

            if (!response.ok) return false;

            const result = await response.json().catch(() => ({}));

            return (
              result.state === "succeeded" ||
              result.state === "cancelled" ||
              result.state === "late_refunded" ||
              result.state === "late_refund_review"
            );
          } catch {
            return false;
          }
        }),
      );

      if (!stopped && results.some(Boolean)) {
        await load(true);
      }
    };

    void check();

    const timer = window.setInterval(() => void check(), 30000);

    return () => {
      stopped = true;
      window.clearInterval(timer);
    };
  }, [pendingIds, load]);

  const activeConfirmed = bookings.some(
    (booking) =>
      booking.status === "confirmed" &&
      booking.payment_status === "succeeded" &&
      Date.parse(booking.start_at) <= now &&
      now < Date.parse(booking.end_at),
  );

  useEffect(() => {
    if (!activeConfirmed) return;

    const timer = window.setInterval(() => void load(true), 15000);
    return () => window.clearInterval(timer);
  }, [activeConfirmed, load]);

  const sorted = [...bookings].sort((a, b) => {
    const aHold = isActiveUnpaidHold(a, now);
    const bHold = isActiveUnpaidHold(b, now);

    // Только действующие временные резервы имеют отдельный приоритет.
    if (aHold !== bHold) return aHold ? -1 : 1;

    // Остальные записи сортируются по времени оплаты,
    // а при отсутствии оплаты — по времени создания.
    const aPurchaseAt = Date.parse(a.transfer_purchase_at || a.created_at || "");
    const bPurchaseAt = Date.parse(b.transfer_purchase_at || b.created_at || "");

    const aTime = Number.isFinite(aPurchaseAt) ? aPurchaseAt : 0;
    const bTime = Number.isFinite(bPurchaseAt) ? bPurchaseAt : 0;

    return bTime - aTime;
  });

  const cancelBooking = async (bookingId: string) => {
    if (cancelingId) return;

    setCancelingId(bookingId);

    setCancellation((current) => ({
      ...current,
      [bookingId]: {
        status: "processing",
        message: "Проверяем возможность возврата...",
      },
    }));

    try {
      const response = await fetch("/api/account/bookings/cancel", {
        method: "POST",
        credentials: "same-origin",
        cache: "no-store",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ booking_id: bookingId }),
      });

      const result = await response.json().catch(() => ({}));

      if (response.status === 202 || result.state === "processing") {
        setCancellation((current) => ({
          ...current,
          [bookingId]: {
            status: "processing",
            message:
              result.message ||
              "Возврат обрабатывается. Бронирование пока остаётся активным. Нажмите «Проверить возврат» позже.",
          },
        }));
        return;
      }

      if (!response.ok) {
        throw new Error(result.error || "Не удалось выполнить отмену.");
      }

      if (result.state === "completed") {
        setCancellation((current) => ({
          ...current,
          [bookingId]: {
            status: "completed",
            message:
              typeof result.message === "string"
                ? result.message
                : result.funding_method === "pass"
                  ? "Бронирование отменено. Час восстановлен на абонементе."
                  : "Возврат подтверждён. Бронирование отменено.",
          },
        }));

        await load(true);
        return;
      }

      throw new Error("Сервер не подтвердил завершение возврата.");
    } catch (caught) {
      setCancellation((current) => ({
        ...current,
        [bookingId]: {
          status: "error",
          message:
            caught instanceof Error
              ? caught.message
              : "Ошибка проверки возврата. Попробуйте позже.",
        },
      }));
    } finally {
      window.dispatchEvent(new Event("ponglab:bookings-refresh"));
      setCancelingId(null);
    }
  };

  if (loading) {
    return (
      <div className="flex items-center gap-3 py-8 text-sm text-white/60">
        <RefreshCw size={18} className="animate-spin" />
        Загружаем бронирования...
      </div>
    );
  }

  return (
    <section className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-white/50">
          Будущие брони, текущие посещения и история.
        </p>

        <button
          onClick={() => void load(true)}
          disabled={refreshing}
          className="inline-flex h-10 items-center gap-2 rounded-xl border border-white/10 px-3 text-sm text-white/70 hover:bg-white/[0.06] disabled:opacity-50"
        >
          <RefreshCw
            size={15}
            className={refreshing ? "animate-spin" : ""}
          />
          Обновить
        </button>
      </div>

      {error && (
        <p
          role="alert"
          className="rounded-xl border border-red-400/20 bg-red-400/10 p-3 text-sm text-red-200"
        >
          {error}
        </p>
      )}

      {sorted.length === 0 ? (
        <div className="rounded-2xl border border-white/10 bg-white/[0.035] p-6 text-center">
          <CalendarDays size={26} className="mx-auto text-[#B99AFF]" />
          <h3 className="mt-3 font-semibold text-white">
            Бронирований пока нет
          </h3>
          <p className="mt-2 text-sm text-white/50">
            Создайте первую бронь, чтобы она появилась здесь.
          </p>
          <button
            onClick={onCreateBooking}
            className="mt-4 h-11 rounded-xl bg-[#7540D8] px-5 text-sm font-semibold text-white"
          >
            Создать бронь
          </button>
        </div>
      ) : (
        <div className="space-y-3">
          {sorted.map((booking) => {
            const pending = isPaymentPending(booking);
            const activeHold = isActiveUnpaidHold(booking, now);
            const cancellationState = cancellation[booking.id];
            const cancellable = canCancelBooking(booking, now);

            const confirmed =
              booking.status === "confirmed" &&
              booking.payment_status === "succeeded";

            const canShowTransfer =
              confirmed &&
              booking.booking_group_size <= 1 &&
              !booking.transfer_used &&
              !booking.transfer_blocked;

            const canRecoverTransfer =
              confirmed &&
              booking.booking_group_size <= 1 &&
              !booking.transfer_used &&
              !booking.transfer_manual_resolution_required &&
              !booking.late_payment_refund_active &&
              Boolean(booking.transfer_operation_id) &&
              ((booking.transfer_status === "awaiting_payment" &&
                Boolean(booking.transfer_adjustment_payment_group_id)) ||
                booking.transfer_status === "processing");

            return (
              <article
                key={booking.id}
                className="rounded-2xl border border-white/10 bg-white/[0.035] p-4 sm:p-5"
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <h3 className="flex items-center gap-2 font-semibold text-white">
                      <CalendarDays size={16} className="text-[#B99AFF]" />
                      {dateTime(booking.start_at, booking.timezone)}
                    </h3>
                    <p className="mt-2 flex items-center gap-2 text-sm text-white/55">
                      <Clock3 size={14} />
                      До {clockTime(booking.end_at, booking.timezone)}
                    </p>
                  </div>

                  <span
                    className={`rounded-full border px-3 py-1.5 text-xs font-semibold ${
                      booking.status === "completed" ||
                      (booking.status === "confirmed" &&
                        booking.payment_status === "succeeded" &&
                        Number.isFinite(Date.parse(booking.end_at)) &&
                        Date.parse(booking.end_at) <= now)
                        ? "border-sky-300/30 bg-sky-400/15 text-sky-200"
                        : booking.status === "confirmed" &&
                            booking.payment_status === "succeeded"
                          ? "border-emerald-400/40 bg-emerald-500/20 text-emerald-200 shadow-[0_0_16px_rgba(16,185,129,0.12)]"
                          : "border-white/10 bg-white/[0.04] text-white/70"
                    }`}
                  >
                    {statusLabel(booking, now)}
                  </span>
                </div>

                <div className="mt-4 grid gap-3 border-t border-white/10 pt-4 sm:grid-cols-2">
                  <div className="flex gap-2">
                    <MapPin size={15} className="mt-0.5 text-white/40" />
                    <div>
                      <p className="text-xs text-white/40">Клуб</p>
                      <p className="mt-1 text-sm text-white/80">
                        {booking.studio_name}
                      </p>
                      {booking.studio_address && (
                        <p className="mt-1 text-xs text-white/45">
                          {booking.studio_address}
                        </p>
                      )}
                    </div>
                  </div>

                  <div className="flex gap-2">
                    <Table2 size={15} className="mt-0.5 text-white/40" />
                    <div>
                      <p className="text-xs text-white/40">Стол</p>
                      <p className="mt-1 text-sm text-white/80">
                        {booking.table_name}
                      </p>
                    </div>
                  </div>
                </div>

                <div className="mt-4 flex items-center justify-between border-t border-white/10 pt-4">
                  <span className="text-sm text-white/50">
                    {booking.funding_method === "pass" ? "Оплата" : "Стоимость"}
                  </span>
                  <span className="font-semibold text-white">
                    {booking.funding_method === "pass" ? "1 час абонемента" : money(booking.price_rub)}
                  </span>
                </div>

                {activeHold &&
                  booking.payment_group_id &&
                  booking.hold_expires_at && (
                    <UnpaidHoldActions
                      bookingId={booking.id}
                      paymentGroupId={booking.payment_group_id}
                      expiresAt={booking.hold_expires_at}
                      returnTo={paymentReturnTo}
                      onComplete={refreshBookings}
                    />
                  )}

                {confirmed && (
                  <>
                    <TransferStatus booking={booking} />

                    {showTransferActions &&
                      booking.id === booking.booking_group_first_id &&
                      booking.booking_group_size > 1 &&
                      !booking.transfer_used &&
                      !booking.transfer_blocked && (
                        <div className="mt-3 rounded-xl border border-amber-300/20 bg-amber-300/[0.06] p-3">
                          <p className="text-xs leading-5 text-amber-100/85">
                            Перенос всей группы выполняет администратор клуба.
                          </p>
                        </div>
                      )}

                    {showTransferActions &&
                      (canShowTransfer || canRecoverTransfer) && (
                        <BookingTransferAction
                          bookingId={booking.id}
                          startAt={booking.start_at}
                          studioId={booking.studio_id}
                          timezone={booking.timezone}
                          sourcePrice={booking.price_rub}
                          transferDeadlineAt={booking.transfer_deadline_at}
                          recoveryOperationId={
                            canRecoverTransfer
                              ? booking.transfer_operation_id
                              : null
                          }
                          recoveryStatus={
                            canRecoverTransfer
                              ? booking.transfer_status
                              : null
                          }
                          adjustmentPaymentGroupId={
                            canRecoverTransfer
                              ? booking.transfer_adjustment_payment_group_id
                              : null
                          }
                          refundStatus={
                            canRecoverTransfer
                              ? booking.transfer_refund_status
                              : null
                          }
                          manualResolutionRequired={
                            booking.transfer_manual_resolution_required
                          }
                          onComplete={() => void load(true)}
                        />
                      )}
                  </>
                )}

                {pending && (
                  <>
                    <div className="mt-3 rounded-xl border border-amber-300/20 bg-amber-300/[0.06] p-3 text-xs leading-5 text-amber-100/80">
                      Система проверяет статус платежа каждые 30 секунд,
                      пока этот раздел открыт. Не создавайте повторную бронь
                      до окончательного статуса.
                    </div>
                    {booking.payment_group_id && (
                      <PaymentRecoveryAction
                        paymentGroupId={booking.payment_group_id}
                        returnTo={paymentReturnTo}
                      />
                    )}
                  </>
                )}

                <LatePaymentRefundStatus booking={booking} />

                {booking.id === booking.booking_group_first_id &&
                  booking.booking_group_size > 1 &&
                  ["pending_payment", "confirmed"].includes(booking.status) &&
                  Date.parse(booking.start_at) > now + 24 * 60 * 60 * 1000 && (
                    <p className="mt-3 rounded-xl border border-amber-300/20 bg-amber-300/[0.06] p-3 text-xs leading-5 text-amber-100/80">
                      Отмена этой многочасовой брони обрабатывает всю группу целиком.
                    </p>
                  )}

                {cancellable && !cancellationState && (
                  <div className="mt-4 border-t border-white/10 pt-4">
                    <button
                      onClick={() =>
                        setCancellation((current) => ({
                          ...current,
                          [booking.id]: { status: "confirm" },
                        }))
                      }
                      className="inline-flex h-10 items-center gap-2 rounded-xl border border-red-400/25 px-4 text-sm text-red-200 transition hover:bg-red-400/10"
                    >
                      <X size={15} />
                      {booking.booking_group_size > 1
                        ? "Отменить всю группу"
                        : "Отменить бронирование"}
                    </button>
                    <p className="mt-2 text-xs leading-5 text-white/40">
                      {booking.funding_method === "pass"
                        ? booking.booking_group_size > 1
                          ? `При отмене не менее чем за 24 часа все ${booking.booking_group_size} часов будут восстановлены на абонементе.`
                          : "При отмене не менее чем за 24 часа час будет восстановлен на абонементе."
                        : booking.booking_group_size > 1
                          ? `При отмене не менее чем за 24 часа возвращается полная стоимость всех ${booking.booking_group_size} часов.`
                          : "При отмене не менее чем за 24 часа до начала возвращается полная стоимость."}
                    </p>
                  </div>
                )}

                {cancellationState?.status === "confirm" && (
                  <div className="mt-4 rounded-xl border border-amber-300/20 bg-amber-300/[0.06] p-4">
                    <div className="flex items-start gap-2">
                      <AlertTriangle
                        size={18}
                        className="mt-0.5 shrink-0 text-amber-200"
                      />
                      <div>
                        <p className="text-sm font-semibold text-white">
                          {booking.booking_group_size > 1
                            ? `Подтвердить отмену всей группы из ${booking.booking_group_size} часов?`
                            : "Подтвердить отмену?"}
                        </p>
                        <p className="mt-1 text-xs leading-5 text-white/60">
                          {booking.funding_method === "pass"
                            ? booking.booking_group_size > 1
                              ? `Все ${booking.booking_group_size} часов будут восстановлены на абонементе. Стоимость дополнительных услуг возвращается отдельно.`
                              : "Час будет восстановлен на абонементе. Стоимость дополнительных услуг возвращается отдельно, если до начала брони осталось не менее 24 часов."
                            : booking.booking_group_size > 1
                              ? `Будет запрошен полный возврат за все ${booking.booking_group_size} часов на исходный способ оплаты. Группа отменится целиком после подтверждения всех возвратов YooKassa.`
                              : "Будет запрошен полный возврат стоимости бронирования на исходный способ оплаты. Бронь отменится только после подтверждения возврата YooKassa."}
                        </p>
                      </div>
                    </div>

                    <div className="mt-4 flex flex-wrap gap-2">
                      <button
                        onClick={() => void cancelBooking(booking.id)}
                        disabled={Boolean(cancelingId)}
                        className="inline-flex h-10 items-center gap-2 rounded-xl bg-red-500/90 px-4 text-sm font-semibold text-white hover:bg-red-500 disabled:opacity-50"
                      >
                        Подтвердить отмену{booking.booking_group_size > 1 ? " группы" : ""}
                      </button>

                      <button
                        onClick={() =>
                          setCancellation((current) => {
                            const next = { ...current };
                            delete next[booking.id];
                            return next;
                          })
                        }
                        className="h-10 rounded-xl border border-white/10 px-4 text-sm text-white/70 hover:bg-white/[0.06]"
                      >
                        Не отменять
                      </button>
                    </div>
                  </div>
                )}

                {(cancellationState?.status === "processing" ||
                  cancellationState?.status === "error" ||
                  cancellationState?.status === "completed") && (
                  <div
                    className={`mt-4 rounded-xl border p-3 ${
                      cancellationState.status === "completed"
                        ? "border-emerald-400/20 bg-emerald-400/[0.06]"
                        : cancellationState.status === "error"
                          ? "border-red-400/20 bg-red-400/[0.06]"
                          : "border-amber-300/20 bg-amber-300/[0.06]"
                    }`}
                  >
                    <div className="flex items-start gap-2">
                      {cancellationState.status === "completed" ? (
                        <CheckCircle2
                          size={17}
                          className="mt-0.5 shrink-0 text-emerald-300"
                        />
                      ) : cancellationState.status === "error" ? (
                        <AlertTriangle
                          size={17}
                          className="mt-0.5 shrink-0 text-red-300"
                        />
                      ) : (
                        <RefreshCw
                          size={17}
                          className="mt-0.5 shrink-0 animate-spin text-amber-200"
                        />
                      )}

                      <p className="text-xs leading-5 text-white/80">
                        {cancellationState.message}
                      </p>
                    </div>

                    {(cancellationState.status === "processing" ||
                      cancellationState.status === "error") && (
                      <button
                        onClick={() => void cancelBooking(booking.id)}
                        disabled={Boolean(cancelingId)}
                        className="mt-3 inline-flex h-9 items-center gap-2 rounded-lg border border-white/15 px-3 text-xs text-white/80 hover:bg-white/[0.06] disabled:opacity-50"
                      >
                        <RotateCcw size={13} />
                        Проверить возврат
                      </button>
                    )}
                  </div>
                )}

                {confirmed &&
                  !cancellable &&
                  Date.parse(booking.start_at) > now &&
                  !cancellationState && (
                    <p className="mt-3 text-xs leading-5 text-white/40">
                      Самостоятельная отмена доступна только не менее
                      чем за 24 часа до начала. Для обращения по более
                      поздней отмене свяжитесь с администратором.
                    </p>
                  )}

                {confirmed && (
                  <DoorAccess
                    booking={booking}
                    now={now}
                    requestChannel={doorRequestChannel}
                  />
                )}
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}
