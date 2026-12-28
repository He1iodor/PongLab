"use client";
import { pollWhileVisible } from "@/lib/poll-while-visible";
import { useEffect, useState, useRef } from "react";
const states: Record<string, string> = {
  new: "Новое",
  in_progress: "В работе",
  waiting_customer: "Ждём клиента",
  resolved: "Решено",
  closed: "Закрыто",
};
const topics: Record<string, string> = {
  access: "Доступ",
  booking: "Бронь",
  payment: "Оплата",
  technical: "Оборудование",
  other: "Другое",
};
const delivery: Record<string, string> = {
  sent: "Отправлено",
  pending: "В очереди",
  processing: "Отправка",
  dead: "Не отправлено",
};
type Ticket = {
  id: string;
  ticket_number: number;
  can_remove?: boolean;
  revision: string;
  deleted_at?: string | null;
  source: string;
  guest: boolean;
  source_display_name: string;
  preview: string;
  status: string;
  topic: string;
  studio_id: string | null;
  manage: boolean;
  reply: boolean;
  mine: boolean;
  taken: boolean;
  last_message_at: string;
  wait_minutes?: number | null;
  overdue?: boolean | null;
  expires_at?: string;
  days_left?: number;
};
type Data = {
  boss: boolean;
  snapshot?: string;
  can_remove?: boolean;
  clubs: { id: string; name: string }[];
  tickets: Ticket[];
};
type Message = {
  id: string;
  body: string;
  at: string;
  sender: string;
  delivery: string;
};
async function api<T>(
  cmd: string,
  id?: string,
  val?: string,
  key?: string,
): Promise<T> {
  const res = await fetch("/api/admin/support", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ cmd, id, val, key }),
  });
  if (!res.ok)
    throw Error(
      res.status === 403
        ? "Нет доступа"
        : res.status === 409
          ? cmd === "remove" || cmd === "restore" || cmd === "purge"
            ? "Обращение изменилось. Обновите страницу и проверьте переписку."
            : "Проверьте статус обращения и привязку аккаунта"
          : "Не удалось выполнить запрос. Повторите попытку.",
    );
  return res.json();
}
const field =
  "rounded-xl border border-white/15 bg-[#161931] px-3 py-2 text-sm text-white disabled:opacity-40";
const date = (v: string) =>
  new Date(v).toLocaleString("ru-RU", {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
function tag(t: Ticket) {
  return (
    <span className="flex flex-wrap gap-2 text-xs">
      <b
        className={t.source === "telegram" ? "text-sky-300" : "text-violet-300"}
      >
        {t.source === "telegram" ? "Telegram" : "MAX"}
      </b>
      <b
        className={
          t.guest
            ? "rounded bg-amber-400/15 px-2 text-amber-300"
            : "text-emerald-300"
        }
      >
        {t.guest ? "Гость · нет привязки" : "Клиент"}
      </b>
    </span>
  );
}
function options(obj: Record<string, string>) {
  return Object.entries(obj).map(([v, n]) => (
    <option key={v} value={v}>
      {n}
    </option>
  ));
}
function waitBadge(t: Ticket) {
  if (t.wait_minutes == null || t.deleted_at) return null;
  return (
    <p
      className={
        t.overdue
          ? "mt-2 text-sm font-semibold text-rose-300"
          : "mt-2 text-sm text-amber-200"
      }
    >
      {t.overdue ? "Просрочено" : "Ждёт ответа"} ·{" "}
      {t.wait_minutes ? t.wait_minutes + " мин без ответа" : "меньше минуты"}
    </p>
  );
}
function expiry(t: Ticket) {
  if (!t.expires_at) return null;
  return (
    <p className="mt-2 text-xs text-amber-200">
      {(t.days_left ?? 0) > 0
        ? "До удаления: " + t.days_left + " дн."
        : "Срок хранения истёк"}{" "}
      · {date(t.expires_at)}
    </p>
  );
}
function normalizeSearch(value: string) {
  return value.trim().toLowerCase().replace(/ё/g, "е").replace(/\s+/g, " ");
}
export default function Support() {
  const [query, setQuery] = useState("");
  const [owner, setOwner] = useState("");
  const [clearing, lock] = useState(false);
  const [trash, setTrash] = useState(false);
  const [notice, notify] = useState("");
  const [data, set] = useState<Data>(),
    [id, select] = useState(""),
    [kind, K] = useState(""),
    [channel, C] = useState(""),
    [status, S] = useState(""),
    [club, F] = useState(""),
    [error, E] = useState(""),
    [rev, R] = useState(0);
  useEffect(() => {
    select(new URLSearchParams(location.search).get("id") || "");
  }, []);
  useEffect(() => {
    let active = true;
    async function load() {
      try {
        const d = await api<Data>(
          "list",
          undefined,
          trash ? "trash" : undefined,
        );
        if (active) {
          set(d);
          E("");
        }
      } catch (e) {
        if (active) {
          set(undefined);
          E((e as Error).message);
        }
      }
    }
    const stop = pollWhileVisible(load, 10000);
    return () => {
      active = false;
      stop();
    };
  }, [rev, trash]);
  async function emptyTrash() {
    if (
      clearing ||
      !trash ||
      !data?.boss ||
      !data.snapshot ||
      !data.tickets.length
    )
      return;
    if (
      window.prompt(
        "Будут безвозвратно удалены все обращения в корзине по всем клубам (" +
          data.tickets.length +
          "), включая переписку и заметки. Введите УДАЛИТЬ для подтверждения.",
      ) !== "УДАЛИТЬ"
    )
      return;
    lock(true);
    try {
      await api("empty_trash", data.tickets[0].id, data.snapshot);
      select("");
      set(undefined);
      notify("Корзина очищена");
      R((x) => x + 1);
    } catch {
      notify(
        "Не удалось очистить корзину. Обновите страницу и проверьте её содержимое.",
      );
    } finally {
      lock(false);
    }
  }
  const t = data?.tickets.find((x) => x.id === id);
  const term = normalizeSearch(query);
  const number = term.match(/^[№#] *([0-9]+)$/)?.[1];
  const [queue, setQueue] = useState("");
  const filtered = Boolean(
    queue || term || owner || kind || channel || status || club,
  );
  function resetFilters() {
    setQueue("");
    setQuery("");
    setOwner("");
    S("");
    K("");
    C("");
    F("");
  }
  const matches = data?.tickets.filter(
    (x) =>
      (!term ||
        (number
          ? String(x.ticket_number) === number
          : String(x.ticket_number).includes(term) ||
            normalizeSearch(x.source_display_name || "").includes(term) ||
            normalizeSearch(x.preview || "").includes(term))) &&
      (!owner || (owner === "mine" ? x.mine : !x.mine && !x.taken)) &&
      (!kind || kind === (x.guest ? "g" : "c")) &&
      (!channel || channel === x.source) &&
      (!status || x.status === status) &&
      (!club || club === (x.studio_id || "none")),
  );
  const waiting = matches
    ?.filter((x) => x.wait_minutes != null)
    .sort((a, b) => (b.wait_minutes ?? 0) - (a.wait_minutes ?? 0));
  const overdue = waiting?.filter((x) => x.overdue);
  const list =
    queue === "late" ? overdue : queue === "waiting" ? waiting : matches;
  return (
    <main className="mx-auto max-w-6xl px-4 py-6 text-white">
      <h1 className="text-3xl font-semibold">
        {trash ? "Корзина" : "Обращения"} · {list?.length ?? "…"}
      </h1>
      {!trash && data && (
        <div className="mt-3 flex flex-wrap gap-2">
          {(
            [
              ["waiting", "Ждут ответа", waiting?.length],
              ["late", "Просрочено · от 15 мин", overdue?.length],
            ] as const
          ).map(([key, title, total]) => (
            <button
              key={key}
              type="button"
              aria-pressed={queue === key}
              className={
                "rounded-xl border px-3 py-2 text-sm " +
                (queue === key
                  ? "border-white bg-white/10 "
                  : "border-white/15 ") +
                (total
                  ? key === "late"
                    ? "text-rose-300"
                    : "text-amber-200"
                  : "text-white/60")
              }
              onClick={() => setQueue(queue === key ? "" : key)}
            >
              {title} · {total}
            </button>
          ))}
        </div>
      )}
      {trash && (
        <div className="mt-3 flex flex-wrap items-center gap-3">
          <p className="text-sm text-white/70">
            Через 30 дней после перемещения в корзину переписка и заметки
            удаляются навсегда.
          </p>
          {data?.boss &&
            data.snapshot &&
            data.tickets.length > 0 &&
            !filtered && (
              <button
                disabled={clearing}
                onClick={emptyTrash}
                className="rounded-lg border border-rose-400/40 px-3 py-2 text-sm text-rose-300"
              >
                Очистить корзину
              </button>
            )}
        </div>
      )}
      {notice && (
        <p role="status" className="mt-3 text-sm text-emerald-300">
          {notice}
        </p>
      )}
      <div className="my-5 flex flex-wrap gap-2">
        <input
          type="search"
          value={query}
          maxLength={200}
          className={field + " min-w-0 w-full sm:flex-1 sm:min-w-72"}
          placeholder="Номер, имя или текст из списка"
          aria-label="Поиск обращений"
          onChange={(e) => setQuery(e.target.value)}
        />
        {!trash && (
          <select
            aria-label="Ответственный"
            className={field}
            value={owner}
            onChange={(e) => setOwner(e.target.value)}
          >
            {options({
              "": "Все обращения",
              mine: "У меня",
              free: "Без ответственного",
            })}
          </select>
        )}
        <select
          aria-label="Клиент"
          className={field}
          value={kind}
          onChange={(e) => K(e.target.value)}
        >
          {options({ "": "Все отправители", g: "Гости", c: "Клиенты" })}
        </select>
        <select
          aria-label="Канал"
          className={field}
          value={channel}
          onChange={(e) => C(e.target.value)}
        >
          {options({ "": "Все каналы", telegram: "Telegram", max: "MAX" })}
        </select>
        <select
          aria-label="Статус"
          className={field}
          value={status}
          onChange={(e) => S(e.target.value)}
        >
          {options({ "": "Все статусы", ...states })}
        </select>
        <select
          aria-label="Клуб"
          className={field}
          value={club}
          onChange={(e) => F(e.target.value)}
        >
          <option value="">Все клубы</option>
          {data?.boss && <option value="none">Без клуба</option>}
          {data?.clubs.map((x) => (
            <option key={x.id} value={x.id}>
              {x.name}
            </option>
          ))}
        </select>
        {filtered && (
          <button className="px-2 text-sm text-sky-300" onClick={resetFilters}>
            Сбросить фильтры
          </button>
        )}
        {(data?.can_remove || trash) && (
          <button
            className={field + " ml-auto"}
            onClick={() => {
              setTrash(!trash);
              set(undefined);
              select("");
              resetFilters();
              notify("");
            }}
          >
            {trash ? "К обращениям" : "Корзина"}
          </button>
        )}
      </div>
      {error && <p role="alert">{error}</p>}
      <div className="grid gap-4 md:grid-cols-[340px_1fr]">
        <aside className="max-h-[36vh] space-y-2 overflow-auto md:max-h-[72vh]">
          {list?.length === 0 &&
            (filtered ? "По этим условиям ничего не найдено" : "Обращений нет")}
          {list?.map((x) => (
            <button
              key={x.id}
              onClick={() => {
                select(x.id);
                notify("");
              }}
              className={
                "block w-full rounded-2xl border p-4 text-left " +
                (id === x.id
                  ? "border-sky-400 bg-sky-400/10"
                  : "border-white/10 bg-white/5")
              }
            >
              {tag(x)}
              <div className="my-2 truncate font-medium">
                №{x.ticket_number} · {x.source_display_name || "Без имени"}
              </div>
              <div className="truncate text-sm text-white/75">{x.preview}</div>
              <div className="mt-2 text-xs text-white/60">
                {states[x.status]} · {date(x.last_message_at)}
                {!trash &&
                  (x.mine
                    ? " · У меня"
                    : !x.taken
                      ? " · Без ответственного"
                      : "")}
              </div>
              {waitBadge(x)}
              {expiry(x)}
            </button>
          ))}
        </aside>
        {t && data ? (
          <div className="min-w-0">
            {!list?.some((x) => x.id === t.id) && (
              <p role="status" className="mb-2 text-sm text-amber-200">
                Открытое обращение №{t.ticket_number} не входит в
                отфильтрованный список.
              </p>
            )}
            <Dialog
              key={id}
              t={t}
              data={data}
              refresh={(msg) => {
                if (msg) {
                  notify(msg);
                  select("");
                  set(undefined);
                }
                R((x) => x + 1);
              }}
            />
          </div>
        ) : (
          <p>{id && data ? "Обращение недоступно" : "Выберите обращение"}</p>
        )}
      </div>
    </main>
  );
}
function Dialog({
  t,
  data,
  refresh,
}: {
  t: Ticket;
  data: Data;
  refresh: (msg?: string) => void;
}) {
  const [messages, M] = useState<Message[]>([]),
    [body, B] = useState(""),
    [error, E] = useState(""),
    [busy, P] = useState(false),
    [rev, R] = useState(0);
  const key = useRef("");
  useEffect(() => {
    let active = true;
    async function load() {
      try {
        const m = await api<Message[]>("history", t.id);
        if (active) M(m);
      } catch (e) {
        if (active) {
          M([]);
          E((e as Error).message);
        }
      }
    }
    const stop = pollWhileVisible(load, 7000);
    return () => {
      active = false;
      stop();
    };
  }, [t.id, rev]);
  async function act(cmd: string, val?: string) {
    if (busy) return;
    P(true);
    E("");
    try {
      if (cmd === "reply" && !key.current) key.current = crypto.randomUUID();
      await api(cmd, t.id, val, cmd === "reply" ? key.current : undefined);
      if (cmd === "reply" || cmd === "note") {
        B("");
        key.current = "";
      }
      R((x) => x + 1);
      refresh(
        cmd === "remove"
          ? "Обращение №" + t.ticket_number + " в корзине"
          : cmd === "purge"
            ? "Обращение №" + t.ticket_number + " удалено навсегда"
            : cmd === "restore"
              ? "Обращение №" +
                t.ticket_number +
                " восстановлено в статусе «Закрыто»"
              : "",
      );
    } catch (e) {
      E((e as Error).message);
    } finally {
      P(false);
    }
  }
  return (
    <section className="min-w-0 rounded-2xl border border-white/10 bg-white/5 p-4">
      {tag(t)}
      <h2 className="my-3 break-words text-xl">
        №{t.ticket_number} · {t.source_display_name || "Без имени"}
      </h2>
      <p className="mb-3 text-sm text-white/70">
        {data.clubs.find((c) => c.id === t.studio_id)?.name || "Без клуба"} ·{" "}
        {t.mine
          ? "У меня"
          : t.taken
            ? "Назначен сотрудник"
            : "Без ответственного"}
      </p>
      {waitBadge(t)}
      {expiry(t)}
      {!t.deleted_at && (
        <fieldset disabled={busy} className="flex flex-wrap gap-2">
          {data.boss && (
            <select
              aria-label="Назначить клуб"
              className={field}
              value={t.studio_id || ""}
              onChange={(e) => act("route", e.target.value)}
            >
              <option value="" disabled>
                Назначить клуб
              </option>
              {data.clubs.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          )}
          <select
            aria-label="Сменить статус"
            disabled={!t.manage}
            value={t.status}
            className={field}
            onChange={(e) => act("status", e.target.value)}
          >
            {options(states)}
          </select>
          <select
            aria-label="Тема"
            disabled={!t.manage}
            value={t.topic}
            className={field}
            onChange={(e) => act("topic", e.target.value)}
          >
            {options(topics)}
          </select>
          {t.manage && !t.mine && (!t.taken || data.boss) && (
            <button className={field} onClick={() => act("take")}>
              Взять в работу
            </button>
          )}
        </fieldset>
      )}
      <div className="my-4 max-h-[45vh] overflow-auto space-y-3">
        {messages.map((m) => (
          <div
            key={m.id}
            className={
              "w-fit max-w-[90%] rounded-xl p-3 " +
              (m.sender === "staff"
                ? "ml-auto bg-violet-600/30"
                : m.sender === "system"
                  ? "bg-amber-500/15"
                  : "bg-white/10")
            }
          >
            <p className="whitespace-pre-wrap break-words">{m.body}</p>
            <small
              className={
                m.delivery === "dead" ? "text-red-300" : "text-white/65"
              }
            >
              {m.sender === "system"
                ? "Внутренняя заметка"
                : m.sender === "staff"
                  ? "Поддержка"
                  : "Входящее"}{" "}
              · {date(m.at)} {delivery[m.delivery]}
            </small>
          </div>
        ))}
      </div>
      {error && (
        <p role="alert" className="text-red-300">
          {error}
        </p>
      )}
      {!t.deleted_at && (t.reply || t.manage) && (
        <>
          <textarea
            disabled={busy}
            maxLength={4000}
            className={field + " w-full"}
            placeholder="Текст сообщения"
            value={body}
            onChange={(e) => {
              B(e.target.value);
              key.current = "";
            }}
          />
          <fieldset
            className="mt-2 flex flex-wrap items-start gap-3"
            disabled={busy || !body.trim()}
          >
            {t.reply && (
              <button
                disabled={["resolved", "closed"].includes(t.status)}
                className="rounded-xl bg-violet-600 px-4 py-2 disabled:opacity-40"
                onClick={() => act("reply", body.trim())}
              >
                Ответить в {t.source === "max" ? "MAX" : "Telegram"}
              </button>
            )}
            {t.manage && (
              <div className="flex flex-col gap-1">
                <button
                  type="button"
                  className={field + " border-amber-300/40 text-amber-100"}
                  aria-describedby="note-privacy"
                  onClick={() => act("note", body.trim())}
                >
                  <span aria-hidden="true">🔒</span> Добавить внутреннюю заметку
                </button>
                <span
                  id="note-privacy"
                  className="text-center text-xs text-amber-100/80"
                >
                  Клиент не увидит эту запись
                </span>
              </div>
            )}
          </fieldset>
        </>
      )}
      {t.can_remove && (
        <div className="mt-5 border-t border-white/10 pt-3 text-right">
          {t.deleted_at ? (
            <div className="flex flex-wrap justify-end gap-3">
              {data.boss && t.expires_at && (
                <button
                  className="rounded-lg px-3 py-2 text-sm text-rose-300"
                  disabled={busy}
                  onClick={() => {
                    if (
                      window.prompt(
                        "Безвозвратно удалить обращение №" +
                          t.ticket_number +
                          " со всей перепиской и заметками? Для подтверждения введите номер обращения.",
                      ) === String(t.ticket_number)
                    )
                      void act("purge", t.revision);
                  }}
                >
                  Удалить навсегда
                </button>
              )}
              <button
                className={field}
                disabled={busy || (t.days_left ?? 1) <= 0}
                onClick={() => act("restore", t.revision)}
              >
                Восстановить как закрытое
              </button>
            </div>
          ) : (
            <button
              className="rounded-lg px-3 py-2 text-sm text-rose-300 hover:bg-rose-400/10"
              disabled={busy}
              onClick={() => {
                if (
                  window.confirm(
                    "Переместить обращение №" +
                      t.ticket_number +
                      " в корзину? Сотрудники потеряют доступ. История сохранится. Уже поставленные в очередь ответы будут отправлены.",
                  )
                )
                  void act("remove", t.revision);
              }}
            >
              Удалить обращение
            </button>
          )}
        </div>
      )}
    </section>
  );
}
