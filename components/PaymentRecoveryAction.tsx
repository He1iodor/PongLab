
"use client";

import { useState } from "react";
import { CreditCard, RefreshCw } from "lucide-react";

type Props = {
  paymentGroupId: string;
  returnTo?: string;
};

export default function PaymentRecoveryAction({
  paymentGroupId,
  returnTo = "/account?tab=bookings",
}: Props) {
  const [working, setWorking] = useState(false);
  const [error, setError] = useState("");

  const resumePayment = async () => {
    if (working) return;

    setWorking(true);
    setError("");

    try {
      const response = await fetch("/api/payments/create", {
        method: "POST",
        credentials: "same-origin",
        cache: "no-store",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          payment_group_id: paymentGroupId,
          return_to: returnTo,
        }),
      });

      const result = await response.json().catch(() => ({}));

      if (!response.ok) {
        throw new Error(
          result.error || "Не удалось восстановить переход к оплате.",
        );
      }

      if (result.state === "succeeded") {
        window.location.assign(
          `/payment/return?payment_group_id=${encodeURIComponent(
            paymentGroupId,
          )}&return_to=${encodeURIComponent(returnTo)}`,
        );
        return;
      }

      if (
        result.state !== "pending" ||
        typeof result.confirmation_url !== "string"
      ) {
        throw new Error(
          "Сервер не подтвердил возможность продолжить оплату.",
        );
      }

      const paymentUrl = new URL(result.confirmation_url);

      if (paymentUrl.protocol !== "https:") {
        throw new Error("Получена небезопасная ссылка оплаты.");
      }

      window.location.assign(paymentUrl.toString());
    } catch (caught) {
      setError(
        caught instanceof Error
          ? caught.message
          : "Не удалось восстановить оплату. Повторите попытку позже.",
      );
    } finally {
      setWorking(false);
    }
  };

  return (
    <div className="mt-3 rounded-xl border border-amber-300/20 bg-amber-300/[0.06] p-3">
      <p className="text-xs leading-5 text-amber-100/80">
        Платёж уже инициирован. Можно повторно открыть страницу оплаты.
        Новый резерв и новый платёж создаваться не будут.
      </p>

      <button
        type="button"
        onClick={() => void resumePayment()}
        disabled={working}
        className="mt-3 inline-flex h-10 items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-[#6B30CE] to-[#8F5BFF] px-4 text-sm font-semibold text-white hover:brightness-110 disabled:opacity-50"
      >
        {working ? (
          <RefreshCw size={15} className="animate-spin" />
        ) : (
          <CreditCard size={15} />
        )}
        Повторно открыть оплату
      </button>

      {error && (
        <p role="alert" className="mt-3 text-xs leading-5 text-red-300">
          {error}
        </p>
      )}
    </div>
  );
}
