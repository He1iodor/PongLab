
"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import {
  CheckCircle2,
  Clock3,
  RefreshCw,
  XCircle,
  AlertTriangle,
} from "lucide-react";

type PaymentState =
  | "loading"
  | "pending"
  | "succeeded"
  | "cancelled"
  | "refunded"
  | "refund_required"
  | "transfer_completed"
  | "transfer_pending"
  | "transfer_cancelled"
  | "transfer_refund_required"
  | "transfer_refunded"
  | "transfer_monitoring"
  | "transfer_review"
  | "extension_completed"
  | "extension_review"
  | "extension_monitoring"
  | "extension_pending"
  | "extension_cancelled"
  | "pass_activated"
  | "pass_review"
  | "pass_pending"
  | "pass_cancelled"
  | "review_required"
  | "late_refund_pending"
  | "late_refunded"
  | "late_refund_review"
  | "error";

type PaymentStatusResponse = {
  state?: PaymentState;
  error?: string;
  amount_rub?: number;
  booking_count?: number;
  monitor_late_payment?: boolean;
  refund_required?: boolean;
  confirmation_missing?: boolean;
  purpose?: "booking" | "booking_services" | "transfer_adjustment" | "extension" | "pass_purchase";
  extension_status?: string | null;
  extension_completed_at?: string | null;
  pass_status?: string | null;
  transfer_status?: string | null;
  transfer_completed_at?: string | null;
  transfer_manual_resolution_required?: boolean;
};

function money(value: number) {
  return new Intl.NumberFormat("ru-RU", {
    style: "currency",
    currency: "RUB",
    maximumFractionDigits: 0,
  }).format(value);
}

function resolvedState(result: PaymentStatusResponse): PaymentState {
  if (
    result.state === "late_refunded" ||
    result.state?.startsWith("late_refund_")
  ) {
    return result.state;
  }

  if (
    result.state?.startsWith("transfer_") ||
    result.state?.startsWith("extension_") ||
    result.state?.startsWith("pass_")
  ) {
    return result.state;
  }

  if (result.refund_required) return "refund_required";
  if (result.confirmation_missing) return "review_required";

  return result.state ?? "pending";
}

function isTerminalState(state: PaymentState) {
  return [
    "succeeded",
    "refunded",
    "refund_required",
    "cancelled",
    "transfer_completed",
    "transfer_cancelled",
    "transfer_refund_required",
    "transfer_refunded",
    "transfer_review",
    "extension_completed",
    "extension_cancelled",
    "extension_review",
    "pass_activated",
    "pass_cancelled",
    "pass_review",
    "review_required",
    "late_refunded",
    "late_refund_review",
  ].includes(state);
}

type DisplayInfo = {
  title: string;
  description: string;
  kind: "success" | "pending" | "error" | "warning";
};

function getDisplayInfo(
  state: PaymentState,
  monitoringLatePayment: boolean,
  manualResolutionRequired: boolean,
): DisplayInfo {
  switch (state) {
    case "late_refund_pending":
      return {
        title: "Возврат обрабатывается",
        description:
          "YooKassa подтвердила позднюю оплату после закрытия резерва. Бронирование не восстановлено. Мы отправили полный возврат и проверяем его подтверждение. Не создавайте новую оплату.",
        kind: "pending",
      };

    case "late_refunded":
      return {
        title: "Оплата возвращена",
        description:
          "YooKassa подтвердила полный возврат поздней оплаты. Бронирование не восстановлено. Срок поступления средств на счёт зависит от банка.",
        kind: "success",
      };

    case "late_refund_review":
      return {
        title: "Возврат требует проверки",
        description:
          "YooKassa подтвердила позднюю оплату, но автоматический возврат не завершён. Бронирование не восстановлено. Не оплачивайте повторно и обратитесь к администрации PongLab.",
        kind: "warning",
      };

    case "transfer_completed":
      return {
        title: "Перенос выполнен",
        description:
          "Доплата подтверждена. Перенос бронирования завершён. Новые клуб, дата и время доступны в личном кабинете.",
        kind: "success",
      };

    case "transfer_pending":
      return {
        title: "Ожидаем доплату за перенос",
        description:
          "YooKassa ещё обрабатывает платёж. Исходное бронирование остаётся активным до подтверждения доплаты. Проверяем статус автоматически. Не оплачивайте повторно.",
        kind: "pending",
      };

    case "transfer_monitoring":
      return {
        title: "Проверяем платёж за перенос",
        description:
          "Время ожидания подтверждения истекло, поэтому перенос пока не выполнен. Мы продолжаем проверять YooKassa на случай задержки ответа. Исходная бронь остаётся без изменений. Не создавайте повторную оплату.",
        kind: "pending",
      };

    case "transfer_cancelled":
      return {
        title: "Доплата не прошла",
        description:
          "Перенос не выполнен. Исходное бронирование сохранено без изменений. Если условия переноса ещё соблюдаются, можно начать новую операцию из личного кабинета.",
        kind: "error",
      };

    case "transfer_refund_required":
      return {
        title: "Требуется возврат доплаты",
        description:
          "YooKassa подтвердила платёж после закрытия резерва для переноса. Перенос не выполнен, исходная бронь сохранена. Не создавайте повторную оплату или перенос. Обратитесь к администрации PongLab для сверки и возврата.",
        kind: "warning",
      };

    case "transfer_refunded":
      return {
        title: "Доплата возвращена",
        description:
          "Возврат доплаты за перенос подтверждён. Исходное бронирование не изменено. Срок поступления средств зависит от банка.",
        kind: "success",
      };

    case "transfer_review":
      return {
        title: "Перенос требует проверки",
        description:
          "Платёжная группа и операция переноса находятся в несогласованном состоянии. Мы не можем подтвердить завершение переноса автоматически. Не создавайте новую оплату или перенос. Обратитесь к администрации PongLab.",
        kind: "warning",
      };

    case "extension_completed":
      return {
        title: "Продление успешно",
        description:
          "Оплата подтверждена, и дополнительный час добавлен к вашей тренировке. Новое время окончания можно проверить в личном кабинете.",
        kind: "success",
      };

    case "extension_pending":
      return {
        title: "Ожидаем оплату продления",
        description:
          "YooKassa ещё обрабатывает платёж за дополнительный час. Проверяем статус автоматически. Не создавайте повторную оплату.",
        kind: "pending",
      };

    case "extension_monitoring":
      return {
        title: "Проверяем оплату продления",
        description:
          "Ответ платёжного сервиса задерживается. Мы продолжаем проверять статус. Не оплачивайте продление повторно, пока не выяснено состояние текущего платежа.",
        kind: "pending",
      };

    case "extension_cancelled":
      return {
        title: "Оплата продления не завершена",
        description:
          "Дополнительный час не подтверждён. Проверьте состояние платежа в личном кабинете. Если деньги были списаны, обратитесь к администрации PongLab.",
        kind: "error",
      };

    case "extension_review":
      return {
        title: "Продление требует проверки",
        description:
          "Платёж отмечен как успешный, но система не подтвердила завершение продления. Не создавайте повторную оплату. Обратитесь к администрации PongLab для проверки операции.",
        kind: "warning",
      };

    case "pass_activated":
      return {
        title: "Абонемент активирован",
        description:
          "Оплата прошла успешно. Абонемент активирован и доступен в личном кабинете. Там можно проверить количество оставшихся занятий и срок действия.",
        kind: "success",
      };

    case "pass_pending":
      return {
        title: "Ожидаем оплату абонемента",
        description:
          "YooKassa ещё обрабатывает платёж. Проверяем статус автоматически. Не создавайте повторную оплату.",
        kind: "pending",
      };

    case "pass_cancelled":
      return {
        title: "Покупка абонемента не завершена",
        description:
          "Оплата не была подтверждена. Абонемент не активирован. Проверьте состояние платежа перед повторной покупкой.",
        kind: "error",
      };

    case "pass_review":
      return {
        title: "Покупка абонемента требует проверки",
        description:
          "Платёж отмечен как успешный, но система не подтвердила активацию абонемента. Не оплачивайте покупку повторно. Обратитесь к администрации PongLab.",
        kind: "warning",
      };

    case "succeeded":
      return {
        title: "Оплата прошла успешно",
        description:
          "Бронирование подтверждено. Информация о нём появится в личном кабинете.",
        kind: "success",
      };

    case "refunded":
      return {
        title: "Возврат оформлен",
        description:
          "Возврат подтверждён PongLab. Срок поступления средств на счёт зависит от банка и платёжной системы.",
        kind: "success",
      };

    case "refund_required":
      return {
        title: "Нужна проверка возврата",
        description:
          "Платёж подтвердился уже после закрытия временного резерва. Бронь не восстановлена, чтобы не занять время, которое могло быть выбрано другим клиентом. Свяжитесь с администрацией PongLab: мы сверим операцию и оформим возврат.",
        kind: "warning",
      };

    case "review_required":
      return {
        title: "Требуется проверка бронирования",
        description:
          "Платёж отмечен как успешный, но система не подтвердила активное бронирование. Не создавайте новую оплату. Обратитесь к администрации PongLab для сверки операции.",
        kind: "warning",
      };

    case "cancelled":
      return {
        title: monitoringLatePayment
          ? "Резерв закрыт — проверяем платёж"
          : "Платёж не завершён",
        description: monitoringLatePayment
          ? "Подтверждение не поступило в отведённые 5 минут, поэтому резерв закрыт. Мы продолжаем проверять статус у YooKassa на случай задержки. Не оплачивайте бронирование повторно."
          : "Оплата не была подтверждена в течение 5 минут или YooKassa отклонила операцию. Резерв закрыт. Если деньги всё же списались, не создавайте повторную оплату — свяжитесь с администрацией PongLab.",
        kind: "error",
      };

    case "pending":
    case "loading":
      return {
        title: "Проверяем оплату",
        description:
          "Платёж ещё обрабатывается или уведомление от платёжного сервиса не поступило. Проверяем статус автоматически. Не оплачивайте бронирование повторно.",
        kind: "pending",
      };

    default:
      return {
        title: "Не удалось проверить оплату",
        description:
          "Не удалось получить актуальный статус платежа. Автоматическая проверка будет повторена. Не создавайте новый платёж, пока не выяснено состояние текущего.",
        kind: "warning",
      };
  }
}

export default function PaymentReturnClient({
  paymentGroupId,
  returnTo = "/account?tab=bookings",
}: {
  paymentGroupId: string;
  returnTo?: string;
}) {
  const [state, setState] = useState<PaymentState>("loading");
  const [amount, setAmount] = useState<number | null>(null);
  const [error, setError] = useState("");
  const [checking, setChecking] = useState(false);
  const [monitoringLatePayment, setMonitoringLatePayment] = useState(false);
  const [manualResolutionRequired, setManualResolutionRequired] = useState(false);

  useEffect(() => {
    const url = new URL(window.location.href);

    const hadBypassParameters =
      url.searchParams.has("x-vercel-protection-bypass") ||
      url.searchParams.has("x-vercel-set-bypass-cookie");

    if (!hadBypassParameters) return;

    url.searchParams.delete("x-vercel-protection-bypass");
    url.searchParams.delete("x-vercel-set-bypass-cookie");

    window.history.replaceState(
      window.history.state,
      "",
      `${url.pathname}${url.search}${url.hash}`,
    );
  }, []);

  const applyResult = useCallback((result: PaymentStatusResponse) => {
    setAmount(
      typeof result.amount_rub === "number"
        ? result.amount_rub
        : null,
    );

    setMonitoringLatePayment(Boolean(result.monitor_late_payment));
    setManualResolutionRequired(
      Boolean(result.transfer_manual_resolution_required),
    );

    setError("");
    setState(resolvedState(result));
  }, []);

  const checkPayment = useCallback(
    async (manual = false) => {
      if (!paymentGroupId) {
        setState("error");
        setError("Не найден идентификатор бронирования.");
        return;
      }

      if (manual) setChecking(true);

      try {
        const params = new URLSearchParams({
          payment_group_id: paymentGroupId,
        });

        const response = await fetch(
          `/api/payments/status?${params.toString()}`,
          {
            cache: "no-store",
            credentials: "same-origin",
          },
        );

        const result = (
          await response.json().catch(() => ({}))
        ) as PaymentStatusResponse;

        if (!response.ok) {
          throw new Error(
            result.error || "Не удалось проверить оплату.",
          );
        }

        applyResult(result);
      } catch (caught) {
        setState("error");
        setError(
          caught instanceof Error
            ? caught.message
            : "Ошибка проверки оплаты.",
        );
      } finally {
        if (manual) setChecking(false);
      }
    },
    [paymentGroupId, applyResult],
  );

  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const poll = async () => {
      if (stopped) return;

      if (!paymentGroupId) {
        setState("error");
        setError("Не найден идентификатор бронирования.");
        return;
      }

      let nextDelay = 15_000;

      try {
        const params = new URLSearchParams({
          payment_group_id: paymentGroupId,
        });

        const response = await fetch(
          `/api/payments/status?${params.toString()}`,
          {
            cache: "no-store",
            credentials: "same-origin",
          },
        );

        const result = (
          await response.json().catch(() => ({}))
        ) as PaymentStatusResponse;

        if (!response.ok) {
          throw new Error(
            result.error || "Не удалось проверить оплату.",
          );
        }

        if (stopped) return;

        applyResult(result);

        const nextState = resolvedState(result);

        if (isTerminalState(nextState)) return;

        if (
          nextState === "transfer_monitoring" ||
          nextState === "extension_monitoring" ||
          result.monitor_late_payment
        ) {
          nextDelay = 30_000;
        }
      } catch (caught) {
        if (stopped) return;

        setState("error");
        setError(
          caught instanceof Error
            ? caught.message
            : "Не удалось связаться с сервером. Проверка будет повторена автоматически.",
        );

        nextDelay = 30_000;
      }

      if (!stopped) {
        timer = setTimeout(poll, nextDelay);
      }
    };

    void poll();

    return () => {
      stopped = true;
      if (timer) clearTimeout(timer);
    };
  }, [paymentGroupId, applyResult]);

  const showManualCheck =
    state === "pending" ||
    state === "error" ||
    (state === "cancelled" && monitoringLatePayment) ||
    state === "transfer_pending" ||
    state === "transfer_monitoring" ||
    state === "extension_pending" ||
    state === "extension_monitoring" ||
    state === "pass_pending" ||
    state === "late_refund_pending";

  const display = getDisplayInfo(
    state,
    monitoringLatePayment,
    manualResolutionRequired,
  );

  const Icon =
    display.kind === "success"
      ? CheckCircle2
      : display.kind === "pending"
        ? Clock3
        : display.kind === "error"
          ? XCircle
          : AlertTriangle;

  const iconColor =
    display.kind === "success"
      ? "text-emerald-300"
      : display.kind === "pending"
        ? "text-[#A77BFF]"
        : display.kind === "error"
          ? "text-rose-300"
          : "text-amber-300";

  return (
    <main className="flex min-h-screen items-center justify-center bg-[#090B18] px-4 py-10 text-white">
      <section className="w-full max-w-xl rounded-3xl border border-white/10 bg-[#111427] p-6 shadow-2xl sm:p-8">
        <Icon size={44} className={iconColor} />

        <h1 className="mt-5 text-2xl font-semibold">
          {display.title}
        </h1>

        <p className="mt-3 text-sm leading-6 text-white/65">
          {state === "error" && error
            ? error
            : display.description}
        </p>

        {state === "transfer_review" && manualResolutionRequired && (
          <p className="mt-3 text-xs leading-5 text-amber-200">
            Для операции установлена необходимость ручного разрешения.
          </p>
        )}

        {amount !== null && (
          <p className="mt-4 text-lg font-semibold">
            {money(amount)}
          </p>
        )}

        {state === "error" && (
          <p className="mt-2 text-xs leading-5 text-white/45">
            Автоматическая проверка будет повторена. Не создавайте новый
            платёж, пока не выяснено состояние текущего.
          </p>
        )}

        {showManualCheck && (
          <button
            type="button"
            onClick={() => void checkPayment(true)}
            disabled={checking}
            className="mt-6 inline-flex h-11 w-full items-center justify-center gap-2 rounded-xl border border-white/15 bg-white/[0.04] px-4 text-sm font-medium transition hover:bg-white/[0.08] disabled:opacity-50"
          >
            <RefreshCw
              size={16}
              className={checking ? "animate-spin" : ""}
            />
            Проверить сейчас
          </button>
        )}

        <Link
          href={returnTo}
          className="mt-4 inline-flex h-11 w-full items-center justify-center rounded-xl bg-[#8F5BFF] px-4 text-sm font-semibold text-white transition hover:bg-[#A77BFF]"
        >
          Вернуться в приложение
        </Link>
      </section>
    </main>
  );
}
