
"use client";

import { useState } from "react";

type Props = {
  bookingId: string;
  effectiveStatus: string;
  bookingGroupSize: number;
  onComplete: () => void;
};

type TransferData = {
  booking_id: string;
  booking_group_size: number;
  studio_name: string;
  timezone: string;
  current_table_id: string;
  current_start_at: string;
  current_end_at: string;
  tables: Array<{
    id: string;
    name: string;
    is_current: boolean;
  }>;
};

function localDateTime(value: string, timezone: string) {
  const date = new Date(value);

  if (Number.isNaN(date.getTime())) return "";

  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);

  const part = (name: string) =>
    parts.find((item) => item.type === name)?.value ?? "";

  return `${part("year")}-${part("month")}-${part("day")}T${part("hour")}:${part("minute")}`;
}

export default function OwnerBookingTransfer({
  bookingId,
  effectiveStatus,
  bookingGroupSize,
  onComplete,
}: Props) {
  const [opened, setOpened] = useState(false);
  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [data, setData] = useState<TransferData | null>(null);
  const [targetStart, setTargetStart] = useState("");
  const [targetTableId, setTargetTableId] = useState("");
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");

  const canTransfer = ["pending_payment", "confirmed"].includes(
    effectiveStatus,
  );

  async function openTransfer() {
    if (opened) {
      setOpened(false);
      setError("");
      setMessage("");
      return;
    }

    setOpened(true);
    setLoading(true);
    setError("");
    setMessage("");
    setData(null);

    try {
      const query = new URLSearchParams({
        booking_id: bookingId,
      });

      const response = await fetch(
        `/api/admin/bookings/transfer?${query.toString()}`,
        {
          method: "GET",
          credentials: "same-origin",
          cache: "no-store",
        },
      );

      const result = await response.json().catch(() => ({}));

      if (!response.ok) {
        throw new Error(
          result.error || "Не удалось загрузить данные бронирования.",
        );
      }

      const transferData = result as TransferData;

      if (
        !transferData.timezone ||
        !Array.isArray(transferData.tables)
      ) {
        throw new Error("Сервер вернул неполные данные.");
      }

      setData(transferData);
      setTargetStart(
        localDateTime(
          transferData.current_start_at,
          transferData.timezone,
        ),
      );
      setTargetTableId("");
    } catch (loadError) {
      setError(
        loadError instanceof Error
          ? loadError.message
          : "Ошибка загрузки данных.",
      );
    } finally {
      setLoading(false);
    }
  }

  async function submitTransfer() {
    if (!data || !targetStart || submitting) return;

    const selectedTable = targetTableId
      ? data.tables.find((table) => table.id === targetTableId)
      : null;

    const tableDescription = selectedTable
      ? `стол «${selectedTable.name}»`
      : "автоматически подобранный стол";

    const confirmed = window.confirm(
      `Перенести ${bookingGroupSize > 1 ? `всю группу из ${bookingGroupSize} часов` : "бронирование"} на ${targetStart.replace("T", " ")}?\n\nКлуб останется прежним. Для всех часов будет выбран ${tableDescription}.\n\nИсходная стоимость и условия оплаты сохранятся.`,
    );

    if (!confirmed) return;

    setSubmitting(true);
    setError("");
    setMessage("");

    try {
      const response = await fetch("/api/admin/bookings/transfer", {
        method: "POST",
        credentials: "same-origin",
        cache: "no-store",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          booking_id: bookingId,
          target_start_local: targetStart,
          target_table_id: targetTableId || null,
          idempotency_key: crypto.randomUUID(),
        }),
      });

      const result = await response.json().catch(() => ({}));

      if (!response.ok) {
        throw new Error(
          result.error || "Не удалось перенести бронирование.",
        );
      }

      if (
        result.success !== true ||
        result.operation?.state !== "completed"
      ) {
        throw new Error("Сервер не подтвердил перенос бронирования.");
      }

      setMessage(
        bookingGroupSize > 1
          ? `Вся группа из ${bookingGroupSize} часов перенесена. Исходная стоимость и условия оплаты сохранены.`
          : "Бронирование перенесено. Исходная стоимость и условия оплаты сохранены.",
      );
      setOpened(false);
      setData(null);
      onComplete();
    } catch (submitError) {
      setError(
        submitError instanceof Error
          ? submitError.message
          : "Ошибка переноса бронирования.",
      );
    } finally {
      setSubmitting(false);
    }
  }

  if (!canTransfer) return null;

  return (
    <div className="mt-3">
      <button
        type="button"
        onClick={() => void openTransfer()}
        disabled={loading || submitting}
        className="rounded-xl border border-amber-300/25 px-4 py-2.5 text-sm font-medium text-amber-200 transition hover:bg-amber-300/10 disabled:cursor-not-allowed disabled:opacity-50"
      >
        {loading
          ? "Загружаем данные…"
          : opened
            ? "Закрыть перенос"
            : bookingGroupSize > 1
              ? "Перенести всю группу"
              : "Перенести бронирование"}
      </button>

      {message && (
        <p className="mt-3 rounded-xl border border-emerald-400/20 bg-emerald-400/10 p-3 text-sm text-emerald-200">
          {message}
        </p>
      )}

      {error && (
        <p
          role="alert"
          className="mt-3 rounded-xl border border-red-400/20 bg-red-400/10 p-3 text-sm text-red-200"
        >
          {error}
        </p>
      )}

      {opened && (
        <div className="mt-4 rounded-xl border border-amber-300/15 bg-amber-300/[0.04] p-4">
          <h3 className="font-semibold">
            {bookingGroupSize > 1
              ? "Принудительный перенос группы бронирований"
              : "Принудительный перенос бронирования"}
          </h3>

          {loading ? (
            <p className="mt-3 text-sm text-white/55">
              Загружаем клуб и список столов…
            </p>
          ) : data ? (
            <>
              <p className="mt-2 text-sm text-white/60">
                Клуб: {data.studio_name}. {bookingGroupSize > 1
                  ? `Будут перенесены все ${bookingGroupSize} последовательных часа.`
                  : "Перенос между клубами невозможен."} Время указывается по часовому поясу клуба.
              </p>

              <label className="mt-4 block text-sm">
                Новые дата и время
                <input
                  type="datetime-local"
                  value={targetStart}
                  onChange={(event) =>
                    setTargetStart(event.target.value)
                  }
                  disabled={submitting}
                  className="mt-2 w-full rounded-xl border border-white/10 bg-[#201a2e] px-3 py-3 text-sm text-white outline-none focus:border-violet-400"
                  style={{ colorScheme: "dark" }}
                />
              </label>

              <label className="mt-4 block text-sm">
                Стол
                <select
                  value={targetTableId}
                  onChange={(event) =>
                    setTargetTableId(event.target.value)
                  }
                  disabled={submitting}
                  className="mt-2 w-full rounded-xl border border-white/10 bg-[#201a2e] px-3 py-3 text-sm text-white outline-none focus:border-violet-400"
                >
                  <option value="">
                    Автоматический подбор свободного стола
                  </option>

                  {data.tables.map((table) => (
                    <option key={table.id} value={table.id}>
                      {table.name}
                      {table.is_current ? " (текущий)" : ""}
                    </option>
                  ))}
                </select>
              </label>

              <p className="mt-3 text-xs leading-5 text-white/45">
                Система повторно проверит расписание, доступность
                стола и услуг непосредственно при переносе.
                Если выбранный стол занят, перенос не выполнится.
                Стоимость, платёжные данные и списание абонемента
                не изменяются.
              </p>

              <div className="mt-4 flex flex-wrap gap-3">
                <button
                  type="button"
                  onClick={() => void submitTransfer()}
                  disabled={!targetStart || submitting}
                  className="rounded-xl bg-violet-500 px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-violet-400 disabled:cursor-not-allowed disabled:opacity-40"
                >
                  {submitting
                    ? "Переносим…"
                    : "Подтвердить перенос"}
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setOpened(false);
                    setData(null);
                    setError("");
                  }}
                  disabled={submitting}
                  className="rounded-xl border border-white/15 px-4 py-2.5 text-sm text-white/70 transition hover:bg-white/5 disabled:opacity-50"
                >
                  Отмена
                </button>
              </div>
            </>
          ) : (
            <p className="mt-3 text-sm text-white/55">
              Не удалось загрузить данные для переноса.
            </p>
          )}
        </div>
      )}
    </div>
  );
}
