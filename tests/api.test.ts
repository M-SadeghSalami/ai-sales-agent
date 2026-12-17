import { describe, expect, it } from "vitest";
import { RulesModel } from "../src/core/rules-model.js";
import { buildApp } from "../src/server/app.js";
import { BotApi } from "../src/server/telegram.js";
import { recordingFetch, setup } from "./helpers.js";

async function makeApp(options: { apiKey?: string; chatRateLimit?: number; withBot?: boolean } = {}) {
  const { agent, store, events } = setup(new RulesModel());
  const telegram = recordingFetch(() => ({ ok: true, result: {} }));
  const bot = options.withBot
    ? new BotApi("123:token", "https://api.telegram.test", "telegram", telegram.fetchImpl)
    : null;
  const tasks: Promise<void>[] = [];
  const app = await buildApp({
    agent,
    store,
    events,
    bot,
    apiKey: options.apiKey,
    telegramWebhookSecret: "hook-secret",
    chatRateLimit: options.chatRateLimit ?? 100,
    onBackgroundTask: (t) => tasks.push(t),
  });
  return { app, store, events, telegram, tasks };
}

const chat = (text: string, sessionId = "web-session-1") => ({
  method: "POST" as const,
  url: "/api/chat",
  payload: { sessionId, text },
});

describe("HTTP API", () => {
  it("reports health", async () => {
    const { app } = await makeApp({ apiKey: "k" });
    const res = await app.inject({ method: "GET", url: "/api/health" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      status: "ok",
      model: "Rule-based (no language model)",
      channels: { web: true, telegram: false },
      authRequired: true,
    });
  });

  it("answers the website chat with tools", async () => {
    const { app } = await makeApp();
    const res = await app.inject(chat("Do you have wireless headphones under $150?"));
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body).toMatchObject({ status: "bot", handledBy: "agent", toolsUsed: ["search_products"] });
    expect(body.reply).toContain("H7 Wireless Noise-Cancelling Headphones: $149");
  });

  it("rejects bad chat input", async () => {
    const { app } = await makeApp();
    expect(
      (await app.inject({ method: "POST", url: "/api/chat", payload: { sessionId: "x", text: "" } }))
        .statusCode,
    ).toBe(400);
    expect(
      (await app.inject({ method: "POST", url: "/api/chat", payload: "not json" })).statusCode,
    ).toBeGreaterThanOrEqual(400);
  });

  it("rate-limits the public chat per IP", async () => {
    const { app } = await makeApp({ chatRateLimit: 2 });
    await app.inject(chat("Hi"));
    await app.inject(chat("Hi"));
    expect((await app.inject(chat("Hi"))).statusCode).toBe(429);
  });

  it("protects the dashboard API with the API key", async () => {
    const { app } = await makeApp({ apiKey: "secret-key" });
    expect((await app.inject({ method: "GET", url: "/api/conversations" })).statusCode).toBe(401);
    expect(
      (await app.inject({ method: "GET", url: "/api/conversations", headers: { "x-api-key": "wrong" } }))
        .statusCode,
    ).toBe(401);
    const ok = await app.inject({ method: "GET", url: "/api/stats", headers: { "x-api-key": "secret-key" } });
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toMatchObject({ conversations: 0 });
  });

  it("shows a conversation with its tool calls and lead", async () => {
    const { app } = await makeApp();
    await app.inject(chat("Do you have wireless headphones?"));
    const { conversationId } = (
      await app.inject(chat("I'd like to buy the H7. My name is Sarah, (202) 555-0187"))
    ).json();
    const res = await app.inject({ method: "GET", url: `/api/conversations/${conversationId}` });
    const detail = res.json();
    expect(detail.messages.map((m: { role: string }) => m.role)).toEqual([
      "customer",
      "tool",
      "agent",
      "customer",
      "tool",
      "agent",
    ]);
    expect(detail.lead).toMatchObject({
      name: "Sarah",
      phone: "+1 202-555-0187",
      interest: "Buy H7 Wireless Noise-Cancelling Headphones",
      status: "new",
    });
    expect((await app.inject({ method: "GET", url: "/api/conversations/999" })).statusCode).toBe(404);
  });

  it("lets a teammate take over a web chat; the widget sees the reply and the agent stays quiet", async () => {
    const { app } = await makeApp();
    const { conversationId } = (await app.inject(chat("Hi"))).json();
    const reply = await app.inject({
      method: "POST",
      url: `/api/conversations/${conversationId}/messages`,
      payload: { text: "Hi, this is Nora from support." },
    });
    expect(reply.json()).toMatchObject({ delivered: true, deliveryError: null });

    const polled = await app.inject({ method: "GET", url: "/api/chat/web-session-1/messages?after=0" });
    expect(polled.json().status).toBe("human");
    expect(polled.json().messages.at(-1)).toMatchObject({
      role: "human",
      text: "Hi, this is Nora from support.",
    });
    expect(polled.json().messages.some((m: { role: string }) => m.role === "tool")).toBe(false);

    const quiet = await app.inject(chat("Thanks"));
    expect(quiet.json()).toMatchObject({ reply: null, handledBy: "human", status: "human" });

    await app.inject({
      method: "POST",
      url: `/api/conversations/${conversationId}/status`,
      payload: { status: "bot" },
    });
    expect((await app.inject(chat("Do you have headphones?"))).json().handledBy).toBe("agent");
  });

  it("delivers a teammate's reply to a Telegram customer through the bot", async () => {
    const { app, telegram, tasks } = await makeApp({ withBot: true });
    await app.inject({
      method: "POST",
      url: "/api/telegram/webhook/hook-secret",
      payload: {
        update_id: 1,
        message: {
          message_id: 5,
          chat: { id: 777, type: "private" },
          from: { first_name: "Alex" },
          text: "Hi",
        },
      },
    });
    await Promise.all(tasks);
    const [conversation] = (await app.inject({ method: "GET", url: "/api/conversations" })).json();
    expect(conversation).toMatchObject({ channel: "telegram", customerName: "Alex" });

    const res = await app.inject({
      method: "POST",
      url: `/api/conversations/${conversation.id}/messages`,
      payload: { text: "Hi Alex, how can I help?" },
    });
    expect(res.json()).toMatchObject({ delivered: true });
    const last = telegram.requests.at(-1);
    expect(last?.url).toBe("https://api.telegram.test/bot123:token/sendMessage");
    expect(last?.body).toMatchObject({ chat_id: "777", text: "Hi Alex, how can I help?" });
  });

  it("answers Telegram updates in the background and hides the webhook behind its secret", async () => {
    const { app, telegram, tasks } = await makeApp({ withBot: true });
    const update = {
      update_id: 2,
      message: { message_id: 9, chat: { id: 555, type: "private" }, text: "Do you have a power bank?" },
    };
    expect(
      (await app.inject({ method: "POST", url: "/api/telegram/webhook/wrong", payload: update })).statusCode,
    ).toBe(404);
    const res = await app.inject({
      method: "POST",
      url: "/api/telegram/webhook/hook-secret",
      payload: update,
    });
    expect(res.json()).toEqual({ ok: true });
    await Promise.all(tasks);
    const methods = telegram.requests.map((r) => r.url.split("/").at(-1));
    expect(methods).toEqual(["sendChatAction", "sendMessage"]);
    expect(telegram.requests[1]?.body).toMatchObject({ chat_id: 555, reply_to_message_id: 9 });
    expect(JSON.stringify(telegram.requests[1]?.body)).toContain("P20 20,000 mAh Power Bank");
  });

  it("moves leads through the pipeline and emits an event", async () => {
    const { app, events } = await makeApp();
    await app.inject(chat("I'd like to buy one. My name is Rob, 202-555-0176"));
    const [lead] = (await app.inject({ method: "GET", url: "/api/leads" })).json();
    const res = await app.inject({
      method: "PATCH",
      url: `/api/leads/${lead.id}`,
      payload: { status: "contacted" },
    });
    expect(res.json()).toMatchObject({ status: "contacted" });
    const updated = events.recent().find((r) => r.event.type === "lead.updated");
    expect(updated?.event.data).toMatchObject({ previous_status: "new", changed_by: "dashboard" });
    expect(
      (await app.inject({ method: "PATCH", url: `/api/leads/${lead.id}`, payload: {} })).statusCode,
    ).toBe(400);
    expect((await app.inject({ method: "GET", url: "/api/leads?status=contacted" })).json()).toHaveLength(1);
    const recent = (await app.inject({ method: "GET", url: "/api/events" })).json();
    expect(recent[0].event.type).toBe("lead.updated");
  });
});
