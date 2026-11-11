/**
 * Telegram Bot API: read an inbound update, send a reply.
 *
 * The bot token is a Worker secret (`TELEGRAM_BOT_TOKEN`) — one bot serves the
 * whole deployment. Which org an incoming chat belongs to is decided by the
 * channel row the webhook URL's secret resolves to, so many orgs share a bot.
 *
 * Telegram cannot sign a payload, so it authenticates its webhook with a secret
 * path segment instead (see `findChannelByWebhookSecret`).
 */
export interface InboundTelegramMessage {
  /** Telegram's monotonic update id, used as the idempotency key. */
  updateId: number;
  chatId: string;
  text: string;
}

/**
 * Read the text out of an update, or null for anything that is not a text
 * message (edits, joins, stickers). Non-text updates are acknowledged and
 * ignored, so the webhook never 500s on them.
 */
export function parseTelegramUpdate(update: unknown): InboundTelegramMessage | null {
  const u = update as { update_id?: unknown; message?: { chat?: { id?: unknown }; text?: unknown } } | null;
  if (!u || typeof u.update_id !== 'number') return null;
  const chatId = u.message?.chat?.id;
  const text = typeof u.message?.text === 'string' ? u.message.text.trim() : '';
  if ((typeof chatId !== 'number' && typeof chatId !== 'string') || !text) return null;
  return { updateId: u.update_id, chatId: String(chatId), text };
}

/** Send a message to a Telegram chat. Throws on a non-ok response. */
export async function sendTelegramMessage(
  botToken: string,
  chatId: string,
  text: string,
  fetchImpl: typeof fetch = fetch,
): Promise<void> {
  const res = await fetchImpl(`https://api.telegram.org/bot${botToken}/sendMessage`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ chat_id: chatId, text, disable_web_page_preview: true }),
  });
  if (!res.ok) throw new Error(`telegram send failed: ${res.status}`);
}
