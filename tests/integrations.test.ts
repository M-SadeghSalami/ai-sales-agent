import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { RulesModel } from "../src/core/rules-model.js";
import { RagKnowledgeBase } from "../src/server/knowledge-base.js";
import { BOT_TEXT, BotApi, handleUpdate, splitMessage } from "../src/server/telegram.js";
import { sign, WebhookNotifier } from "../src/server/webhooks.js";
import { recordingFetch, setup } from "./helpers.js";

describe("signed webhooks", () => {
  it("signs the exact body like GitHub does", () => {
    const body = '{"type":"lead.created"}';
    expect(sign("s3cret", body)).toBe(`sha256=${createHmac("sha256", "s3cret").update(body).digest("hex")}`);
  });

  it("delivers events with headers and a verifiable signature", async () => {
    const { fetchImpl, requests } = recordingFetch(() => new Response("ok"));
    const notifier = new WebhookNotifier({ url: "https://n8n.test/webhook/x", secret: "s3cret", fetchImpl });
    notifier.emit("lead.created", { lead: { id: 1, name: "Sarah" } });
    await notifier.flush();
    const sent = requests[0];
    expect(sent?.headers.get("x-event-type")).toBe("lead.created");
    const raw = JSON.stringify(sent?.body);
    expect(sent?.headers.get("x-signature-256")).toBe(sign("s3cret", raw));
    expect(sent?.body).toMatchObject({ type: "lead.created", data: { lead: { name: "Sarah" } } });
    expect(notifier.recent()[0]).toMatchObject({ delivery: "sent", attempts: 1, httpStatus: 200 });
  });

  it("retries server errors but not client errors", async () => {
    let calls = 0;
    const flaky = recordingFetch(() => new Response("", { status: ++calls < 3 ? 503 : 200 }));
    const retrying = new WebhookNotifier({
      url: "https://n8n.test/x",
      fetchImpl: flaky.fetchImpl,
      backoffMs: 1,
    });
    retrying.emit("agent.replied", {});
    await retrying.flush();
    expect(retrying.recent()[0]).toMatchObject({ delivery: "sent", attempts: 3 });

    const rejected = recordingFetch(() => new Response("", { status: 404 }));
    const giveUp = new WebhookNotifier({
      url: "https://n8n.test/x",
      fetchImpl: rejected.fetchImpl,
      backoffMs: 1,
    });
    giveUp.emit("agent.replied", {});
    await giveUp.flush();
    expect(giveUp.recent()[0]).toMatchObject({ delivery: "failed", attempts: 1, error: "HTTP 404" });
  });

  it("only records events when no URL is set", () => {
    const notifier = new WebhookNotifier();
    notifier.emit("handoff.requested", { reason: "x" });
    expect(notifier.recent()[0]?.delivery).toBe("not_configured");
  });
});

describe("Telegram / Bale bot", () => {
  const bot = () => {
    const recorded = recordingFetch(() => ({ ok: true, result: {} }));
    return { recorded, bot: new BotApi("1:t", "https://tapi.bale.test", "bale", recorded.fetchImpl) };
  };
  const update = (text?: string, type = "private") => ({
    update_id: 1,
    message: {
      message_id: 3,
      chat: { id: 42, type },
      from: { first_name: "Maria" },
      ...(text ? { text } : {}),
    },
  });

  it("splits long messages on line breaks", () => {
    const parts = splitMessage(`${"lorem ".repeat(1500)}\n${"ipsum ".repeat(1500)}`);
    expect(parts.length).toBeGreaterThan(1);
    expect(parts.every((p) => p.length <= 4096)).toBe(true);
  });

  it("greets on /start, asks for text, and ignores groups", async () => {
    const { agent, store } = setup(new RulesModel());
    const { recorded, bot: api } = bot();
    await handleUpdate(update("/start"), { agent, bot: api });
    await handleUpdate(update(), { agent, bot: api });
    await handleUpdate(update("Hi", "group"), { agent, bot: api });
    expect(recorded.requests.map((r) => (r.body as { text: string }).text)).toEqual([
      BOT_TEXT.start,
      BOT_TEXT.textOnly,
    ]);
    expect(await store.listConversations()).toEqual([]);
  });

  it("runs the agent for Bale customers on the bale channel", async () => {
    const { agent, store } = setup(new RulesModel());
    const { recorded, bot: api } = bot();
    await handleUpdate(update("Do you have a Bluetooth speaker?"), { agent, bot: api });
    const [conversation] = await store.listConversations();
    expect(conversation).toMatchObject({ channel: "bale", customerName: "Maria" });
    expect(recorded.requests.at(-1)?.url).toBe("https://tapi.bale.test/bot1:t/sendMessage");
    expect(JSON.stringify(recorded.requests.at(-1)?.body)).toContain("B10 Portable Bluetooth Speaker");
  });
});

describe("persian-rag-assistant as knowledge base", () => {
  it("calls /api/ask with the API key and maps the sources", async () => {
    const { fetchImpl, requests } = recordingFetch(() => ({
      answer: "All electronics come with an 18-month warranty [1].",
      sources: [
        { index: 1, doc_id: 2, title: "Customer support guide", text: "18-month warranty", score: 0.9 },
      ],
      mode: "llm",
      model: "claude-opus-5-5",
    }));
    const kb = new RagKnowledgeBase("http://rag:8000/", "rag-key", fetchImpl);
    const result = await kb.ask("How long is the warranty?");
    expect(requests[0]?.url).toBe("http://rag:8000/api/ask");
    expect(requests[0]?.headers.get("x-api-key")).toBe("rag-key");
    expect(requests[0]?.body).toEqual({ question: "How long is the warranty?" });
    expect(result.sources).toEqual([{ title: "Customer support guide", text: "18-month warranty" }]);
  });
});
