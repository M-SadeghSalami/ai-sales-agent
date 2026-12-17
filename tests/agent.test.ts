import { describe, expect, it } from "vitest";
import { REPLIES } from "../src/core/agent.js";
import { DEMO_CHATS, seedDemoChats } from "../src/core/demo-seed.js";
import { ModelError, type ModelMessage } from "../src/core/llm.js";
import { RulesModel } from "../src/core/rules-model.js";
import { call, ScriptedModel, setup, web } from "./helpers.js";

const lastToolOutput = async (store: ReturnType<typeof setup>["store"], conversationId: number) =>
  (await store.listMessages(conversationId)).filter((m) => m.tool).at(-1)?.tool;

/** Every assistant turn that asked for tools is followed by their results. */
function noDanglingCalls(state: ModelMessage[]): boolean {
  return state.every(
    (m, i) => m.role !== "assistant" || m.toolCalls.length === 0 || state[i + 1]?.role === "tool",
  );
}

describe("SalesAgent tool loop", () => {
  it("runs a tool, feeds the result back and replies", async () => {
    const model = new ScriptedModel([
      { toolCalls: [call("search_products", { query: "هدفون بی‌سیم", max_price: 4_000_000 })] },
      { text: "هدفون H7 را داریم." },
    ]);
    const { agent, store } = setup(model);
    const result = await agent.handle(web("هدفون بی‌سیم زیر ۴ میلیون دارید؟"));

    expect(result).toMatchObject({ reply: "هدفون H7 را داریم.", handledBy: "agent" });
    expect(result.toolCalls.map((t) => t.name)).toEqual(["search_products"]);
    const output = result.toolCalls[0]?.output as { products: Array<{ id: string; price_text: string }> };
    expect(output.products[0]).toMatchObject({ id: "p-h7", price_text: "۳٬۸۵۰٬۰۰۰ تومان" });

    // The second model call saw the tool result.
    const second = model.requests[1]?.messages.at(-1);
    expect(second?.role).toBe("tool");
    expect(JSON.stringify(second)).toContain("p-h7");

    const messages = await store.listMessages(result.conversation.id);
    expect(messages.map((m) => m.role)).toEqual(["customer", "tool", "agent"]);
    expect(messages[2]?.model).toBe("scripted-1");
  });

  it("keeps the model history across messages, append-only", async () => {
    const model = new ScriptedModel([{ text: "سلام!" }, { text: "بله" }]);
    const { agent, store } = setup(model);
    const first = await agent.handle(web("سلام"));
    await agent.handle(web("هدفون دارید؟"));
    expect(model.requests[1]?.messages.map((m) => m.role)).toEqual(["user", "assistant", "user"]);
    expect(model.requests[1]?.messages[0]).toEqual({ role: "user", text: "سلام" });
    expect((await store.loadModelState(first.conversation.id)).length).toBe(4);
  });

  it("returns invalid tool input to the model as an error it can fix", async () => {
    const model = new ScriptedModel([
      { toolCalls: [call("get_order_status", { order_code: "AS-10234" })] },
      { text: "شماره‌ی موبایل سفارش را بفرستید." },
    ]);
    const { agent } = setup(model);
    const result = await agent.handle(web("سفارش AS-10234"));
    expect(result.toolCalls[0]).toMatchObject({ isError: true, output: { error: "invalid input" } });
    const results = model.requests[1]?.messages.at(-1);
    expect(results).toMatchObject({ role: "tool", results: [{ isError: true }] });
    expect(result.reply).toBe("شماره‌ی موبایل سفارش را بفرستید.");
  });

  it("reveals an order only when code and phone both match", async () => {
    const model = new ScriptedModel([
      { toolCalls: [call("get_order_status", { order_code: "AS-10234", phone: "09121234567" })] },
      { text: "پیدا نشد" },
      { toolCalls: [call("get_order_status", { order_code: "as 10234", phone: "۰۹۳۵۱۲۳۴۵۶۷" })] },
      { text: "ارسال شده" },
    ]);
    const { agent, store } = setup(model);
    const wrong = await agent.handle(web("سفارش AS-10234 با شماره‌ی ۰۹۱۲۱۲۳۴۵۶۷"));
    expect(wrong.toolCalls[0]?.output).toEqual({ found: false, message: expect.any(String) });
    const right = await agent.handle(web("ببخشید، شماره‌ام ۰۹۳۵۱۲۳۴۵۶۷ است"));
    expect(right.toolCalls[0]?.output).toMatchObject({
      found: true,
      status: "shipped",
      tracking_code: "TRK-58213",
      items: [{ name: "پاوربانک ۲۰۰۰۰ میلی‌آمپر P20", quantity: 1 }, expect.anything()],
    });
    expect((await store.getCustomer(right.customer.id))?.phone).toBe("09351234567");
  });

  it("creates a lead once and then updates it, emitting events", async () => {
    const model = new ScriptedModel([
      { toolCalls: [call("create_lead", { name: "سارا", phone: "0912 123 4567", interest: "هدفون H7" })] },
      { text: "ثبت شد" },
      {
        toolCalls: [
          call("create_lead", { name: "سارا رضایی", phone: "09121234567", interest: "هدفون H7 مشکی" }),
        ],
      },
      { text: "به‌روز شد" },
    ]);
    const { agent, store, events } = setup(model);
    await agent.handle(web("می‌خواهم بخرم"));
    await agent.handle(web("فامیلی‌ام رضایی است و مشکی می‌خواهم"));
    const leads = await store.listLeads();
    expect(leads).toHaveLength(1);
    expect(leads[0]).toMatchObject({ name: "سارا رضایی", phone: "09121234567", interest: "هدفون H7 مشکی" });
    const types = events.recent().map((r) => r.event.type);
    expect(types).toContain("lead.created");
    expect(types).toContain("lead.updated");
  });

  it("goes quiet after a handoff until the chat is handed back", async () => {
    const model = new ScriptedModel([
      { toolCalls: [call("request_human", { reason: "مشتری ناراضی است" })] },
      { text: "یکی از همکارانم جواب می‌دهد." },
      { text: "دوباره در خدمتم." },
    ]);
    const { agent, store, events } = setup(model);
    const first = await agent.handle(web("می‌خواهم با یک نفر صحبت کنم"));
    expect(first.conversation).toMatchObject({ status: "human", handoffReason: "مشتری ناراضی است" });
    expect(events.recent().some((r) => r.event.type === "handoff.requested")).toBe(true);

    const waiting = await agent.handle(web("کسی هست؟"));
    expect(waiting).toMatchObject({ reply: null, handledBy: "human" });
    expect(model.requests).toHaveLength(2);

    await agent.recordHumanReply(first.conversation.id, "سلام، من نگار هستم.");
    await store.setConversationStatus(first.conversation.id, "bot");
    const back = await agent.handle(web("ممنون"));
    expect(back.reply).toBe("دوباره در خدمتم.");
    const seen = JSON.stringify(model.requests[2]?.messages);
    expect(seen).toContain("کسی هست؟");
    expect(seen).toContain("سلام، من نگار هستم.");
  });

  it("hands the chat to a person when the model fails", async () => {
    const model = new ScriptedModel([new ModelError("Claude rejected the API key", "auth")]);
    const { agent, events } = setup(model);
    const result = await agent.handle(web("سلام"));
    expect(result).toMatchObject({ reply: REPLIES.unavailable, handledBy: "fallback" });
    expect(result.conversation.status).toBe("human");
    expect(events.recent().map((r) => r.event.type)).toContain("handoff.requested");
  });

  it("stops a model that keeps calling tools, leaving no unanswered calls", async () => {
    const loop = () => ({ toolCalls: [call("search_products", { query: "هدفون" })] });
    const model = new ScriptedModel([loop, loop, loop, loop]);
    const { agent, store } = setup(model, { maxToolRounds: 2 });
    const result = await agent.handle(web("هدفون"));
    expect(result).toMatchObject({ reply: REPLIES.unavailable, handledBy: "fallback" });
    expect(result.conversation.status).toBe("human");
    expect(model.requests).toHaveLength(3);
    expect(noDanglingCalls(await store.loadModelState(result.conversation.id))).toBe(true);
  });

  it("answers a refusal politely", async () => {
    const { agent } = setup(new ScriptedModel([{ stop: "refusal" }]));
    expect((await agent.handle(web("..."))).reply).toBe(REPLIES.refusal);
  });

  it("reports unknown tools to the model instead of crashing", async () => {
    const model = new ScriptedModel([{ toolCalls: [call("delete_everything", {})] }, { text: "باشه" }]);
    const { agent, store } = setup(model);
    const result = await agent.handle(web("سلام"));
    expect(result.reply).toBe("باشه");
    expect(await lastToolOutput(store, result.conversation.id)).toMatchObject({ isError: true });
  });

  it("offers the knowledge-base tool only when one is configured", async () => {
    const without = new ScriptedModel([{ text: "ok" }]);
    await setup(without).agent.handle(web("گارانتی چند ماه است؟"));
    expect(without.requests[0]?.tools.map((t) => t.name)).not.toContain("search_knowledge_base");

    const kb = {
      ask: async (q: string) => ({
        answer: `پاسخ: ${q}`,
        sources: [{ title: "راهنمای پشتیبانی", text: "گارانتی ۱۸ ماهه" }],
      }),
    };
    const withKb = new ScriptedModel([
      { toolCalls: [call("search_knowledge_base", { question: "مدت گارانتی؟" })] },
      { text: "۱۸ ماه" },
    ]);
    const result = await setup(withKb, { knowledgeBase: kb }).agent.handle(web("گارانتی چند ماه است؟"));
    expect(withKb.requests[0]?.tools.map((t) => t.name)).toContain("search_knowledge_base");
    expect(result.toolCalls[0]?.output).toMatchObject({
      sources: [{ title: "راهنمای پشتیبانی", excerpt: "گارانتی ۱۸ ماهه" }],
    });
  });
});

describe("rule-based model (no LLM)", () => {
  it("runs the demo chats end to end", async () => {
    const { agent, store, events } = setup(new RulesModel());
    await seedDemoChats(agent);
    const conversations = await store.listConversations();
    expect(conversations).toHaveLength(DEMO_CHATS.length);

    const byChannel = Object.fromEntries(conversations.map((c) => [c.channel, c]));
    const leads = await store.listLeads();
    expect(leads).toEqual([
      expect.objectContaining({
        name: "سارا رضایی",
        phone: "09121234567",
        interest: "خرید هدفون بی‌سیم نویزگیر H7",
      }),
    ]);
    expect(byChannel.bale?.status).toBe("human");
    const order = (await store.listMessages(byChannel.telegram?.id ?? 0)).find((m) => m.tool)?.tool;
    expect(order).toMatchObject({ name: "get_order_status", output: { found: true, status: "shipped" } });
    expect(byChannel.telegram?.lastMessage).toContain("TRK-58213");
    expect(events.recent().map((r) => r.event.type)).toEqual(
      expect.arrayContaining(["lead.created", "handoff.requested", "agent.replied"]),
    );
  });

  it("greets without calling tools and asks for missing details", async () => {
    const { agent } = setup(new RulesModel());
    const hello = await agent.handle(web("سلام وقت بخیر"));
    expect(hello.toolCalls).toEqual([]);
    expect(hello.reply).toContain("خوش آمدید");
    const buy = await agent.handle(web("می‌خوام بخرم"));
    expect(buy.reply).toContain("نام و شماره‌ی موبایل");
    const lead = await agent.handle(web("اسمم رضا است و شماره‌ام 09121112233"));
    expect(lead.toolCalls.map((t) => t.name)).toEqual(["create_lead"]);
  });

  it("says so when nothing matches", async () => {
    const { agent } = setup(new RulesModel());
    const result = await agent.handle(web("بلیط هواپیما می‌فروشید؟"));
    expect(result.reply).toContain("پیدا نکردم");
  });
});
