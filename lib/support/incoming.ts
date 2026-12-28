export type IncomingText = {
  channel: "telegram" | "max";
  userId: number;
  chatId: number;
  display?: string;
  messageId: string;
  text: string;
};

const record = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === "object" && !Array.isArray(v);
const positiveId = (v: unknown): v is number =>
  typeof v === "number" && Number.isSafeInteger(v) && v > 0;
const textValue = (v: unknown): v is string =>
  typeof v === "string" &&
  v.trim().length > 0 &&
  Array.from(v.trim()).length <= 4000;

/** Parse only after the webhook secret has been verified. */
export function parseTelegramText(update: unknown): IncomingText | null {
  if (!record(update) || !record(update.message)) return null;
  const m = update.message;
  if (
    !record(m.from) ||
    !record(m.chat) ||
    m.chat.type !== "private" ||
    m.from.is_bot !== false ||
    !positiveId(m.from.id) ||
    !positiveId(m.chat.id) ||
    !positiveId(m.message_id) ||
    !textValue(m.text) ||
    m.text.trimStart().startsWith("/")
  )
    return null;
  return {
    channel: "telegram",
    userId: m.from.id,
    chatId: m.chat.id,
    ...nameOf(m.from),
    messageId: String(m.message_id),
    text: m.text.trim(),
  };
}

/** Parse dialog messages only; do not treat group or bot messages as support requests. */
export function parseMaxText(update: unknown): IncomingText | null {
  if (
    !record(update) ||
    update.update_type !== "message_created" ||
    !record(update.message)
  )
    return null;
  const m = update.message;
  if (
    !record(m.sender) ||
    !record(m.recipient) ||
    !record(m.body) ||
    m.recipient.chat_type !== "dialog" ||
    m.sender.is_bot !== false ||
    !positiveId(m.sender.user_id) ||
    !positiveId(m.recipient.chat_id) ||
    typeof m.body.mid !== "string" ||
    !m.body.mid ||
    m.body.mid.length > 256 ||
    !textValue(m.body.text) ||
    m.body.text.trimStart().startsWith("/")
  )
    return null;
  return {
    channel: "max",
    userId: m.sender.user_id,
    chatId: m.recipient.chat_id,
    ...nameOf(m.sender),
    messageId: m.body.mid,
    text: m.body.text.trim(),
  };
}

function nameOf(u: Record<string, unknown>) {
  const display = [u.first_name, u.last_name]
    .filter((x) => typeof x === "string")
    .join(" ")
    .trim()
    .slice(0, 200);
  return display ? { display } : {};
}
export async function receive(
  channel: "telegram" | "max",
  update: unknown,
  config: { url: string; key: string },
) {
  const m =
    channel === "telegram" ? parseTelegramText(update) : parseMaxText(update);
  if (!m) return false;
  const group = process.env.SUPPORT_TELEGRAM_GROUP_ID?.trim() || "";
  const r = await fetch(config.url + "/rest/v1/rpc/support_receive_text", {
    method: "POST",
    headers: {
      apikey: config.key,
      Authorization: "Bearer " + config.key,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      p_source: channel,
      p_user_id: m.userId,
      p_chat_id: m.chatId,
      p_external_message_id: m.messageId,
      p_content: m.text,
      p_display_name: m.display ?? null,
      p_group:
        /^-[1-9]\d{0,15}$/.test(group) && Number.isSafeInteger(Number(group))
          ? group
          : null,
    }),
    signal: AbortSignal.timeout(9000),
  });
  if (!r.ok) throw Error("support receive " + r.status);
  return true;
}
