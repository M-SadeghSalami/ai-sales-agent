import type { Logger, SalesAgent } from "../core/agent.js";

// A small client for the Telegram Bot API. Bale's bot API is the same protocol at another
// address (https://tapi.bale.ai), so one client serves both.

const MAX_MESSAGE = 4096;

export interface TelegramUpdate {
  update_id: number;
  message?: {
    message_id: number;
    chat: { id: number; type: string };
    from?: { first_name?: string; last_name?: string; username?: string };
    text?: string;
  };
}

export class BotApi {
  constructor(
    private readonly token: string,
    private readonly apiBase: string,
    readonly channel: "telegram" | "bale",
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  async call<T>(method: string, params: Record<string, unknown> = {}, timeoutMs = 30_000): Promise<T> {
    // The token is part of the URL: never log the URL.
    const res = await this.fetchImpl(`${this.apiBase}/bot${this.token}/${method}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(params),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const data = (await res.json().catch(() => ({}))) as { ok?: boolean; result?: T; description?: string };
    if (!data.ok)
      throw new Error(`${this.channel} ${method} failed: ${data.description ?? `HTTP ${res.status}`}`);
    return data.result as T;
  }

  /** Sends text, split into the platform's 4096-character messages. */
  async sendMessage(chatId: string | number, text: string, replyTo?: number): Promise<void> {
    for (const [i, part] of splitMessage(text).entries()) {
      await this.call("sendMessage", {
        chat_id: chatId,
        text: part,
        ...(i === 0 && replyTo ? { reply_to_message_id: replyTo } : {}),
      });
    }
  }

  async sendTyping(chatId: string | number): Promise<void> {
    await this.call("sendChatAction", { chat_id: chatId, action: "typing" }).catch(() => undefined);
  }
}

export function splitMessage(text: string, max = MAX_MESSAGE): string[] {
  const parts: string[] = [];
  let rest = text;
  while (rest.length > max) {
    let cut = rest.lastIndexOf("\n", max);
    if (cut < max / 2) cut = rest.lastIndexOf(" ", max);
    if (cut < max / 2) cut = max;
    parts.push(rest.slice(0, cut).trimEnd());
    rest = rest.slice(cut).trimStart();
  }
  if (rest) parts.push(rest);
  return parts;
}

export const BOT_TEXT = {
  start:
    "سلام! من دستیار فروشگاه هستم. می‌توانم محصولات را برایتان پیدا کنم، سفارشتان را پیگیری کنم یا درخواست خریدتان را برای همکاران فروش ثبت کنم.",
  textOnly: "فعلاً فقط پیام متنی را می‌توانم بخوانم.",
} as const;

export async function handleUpdate(
  update: TelegramUpdate,
  deps: { agent: SalesAgent; bot: BotApi; log?: Logger },
): Promise<void> {
  const message = update.message;
  if (message?.chat.type !== "private") return; // groups and channels are not customers
  const chatId = message.chat.id;
  const text = message.text?.trim();
  if (!text) {
    await deps.bot.sendMessage(chatId, BOT_TEXT.textOnly, message.message_id);
    return;
  }
  if (text === "/start" || text === "/help") {
    await deps.bot.sendMessage(chatId, BOT_TEXT.start);
    return;
  }
  await deps.bot.sendTyping(chatId);
  const name = [message.from?.first_name, message.from?.last_name].filter(Boolean).join(" ") || null;
  const result = await deps.agent.handle({
    channel: deps.bot.channel,
    externalId: String(chatId),
    customerName: name,
    text,
  });
  // reply is null while a colleague has the chat; they answer from the dashboard.
  if (result.reply) await deps.bot.sendMessage(chatId, result.reply, message.message_id);
}
