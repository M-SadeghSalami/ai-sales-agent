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
      { toolCalls: [call("search_products", { query: "wireless headphones", max_price: 150 })] },
      { text: "We have the H7 headphones." },
    ]);
    const { agent, store } = setup(model);
    const result = await agent.handle(web("Do you have wireless headphones under $150?"));

    expect(result).toMatchObject({ reply: "We have the H7 headphones.", handledBy: "agent" });
    expect(result.toolCalls.map((t) => t.name)).toEqual(["search_products"]);
    const output = result.toolCalls[0]?.output as { products: Array<{ id: string; price_text: string }> };
    expect(output.products[0]).toMatchObject({ id: "p-h7", price_text: "$149" });

    // The second model call saw the tool result.
    const second = model.requests[1]?.messages.at(-1);
    expect(second?.role).toBe("tool");
    expect(JSON.stringify(second)).toContain("p-h7");

    const messages = await store.listMessages(result.conversation.id);
    expect(messages.map((m) => m.role)).toEqual(["customer", "tool", "agent"]);
    expect(messages[2]?.model).toBe("scripted-1");
  });

  it("keeps the model history across messages, append-only", async () => {
    const model = new ScriptedModel([{ text: "Hi!" }, { text: "Yes" }]);
    const { agent, store } = setup(model);
    const first = await agent.handle(web("Hi"));
    await agent.handle(web("Do you have headphones?"));
    expect(model.requests[1]?.messages.map((m) => m.role)).toEqual(["user", "assistant", "user"]);
    expect(model.requests[1]?.messages[0]).toEqual({ role: "user", text: "Hi" });
    expect((await store.loadModelState(first.conversation.id)).length).toBe(4);
  });

  it("returns invalid tool input to the model as an error it can fix", async () => {
    const model = new ScriptedModel([
      { toolCalls: [call("get_order_status", { order_code: "AS-10234" })] },
      { text: "Please send the phone number on the order." },
    ]);
    const { agent } = setup(model);
    const result = await agent.handle(web("Order AS-10234"));
    expect(result.toolCalls[0]).toMatchObject({ isError: true, output: { error: "invalid input" } });
    const results = model.requests[1]?.messages.at(-1);
    expect(results).toMatchObject({ role: "tool", results: [{ isError: true }] });
    expect(result.reply).toBe("Please send the phone number on the order.");
  });

  it("reveals an order only when code and phone both match", async () => {
    const model = new ScriptedModel([
      { toolCalls: [call("get_order_status", { order_code: "AS-10234", phone: "(202) 555-0187" })] },
      { text: "Not found" },
      { toolCalls: [call("get_order_status", { order_code: "as 10234", phone: "202.555.0143" })] },
      { text: "Shipped" },
    ]);
    const { agent, store } = setup(model);
    const wrong = await agent.handle(web("Order AS-10234, my number is (202) 555-0187"));
    expect(wrong.toolCalls[0]?.output).toEqual({ found: false, message: expect.any(String) });
    const right = await agent.handle(web("Sorry, it's 202.555.0143"));
    expect(right.toolCalls[0]?.output).toMatchObject({
      found: true,
      status: "shipped",
      tracking_code: "TRK-58213",
      items: [{ name: "P20 20,000 mAh Power Bank", quantity: 1 }, expect.anything()],
    });
    expect((await store.getCustomer(right.customer.id))?.phone).toBe("+1 202-555-0143");
  });

  it("creates a lead once and then updates it, emitting events", async () => {
    const model = new ScriptedModel([
      {
        toolCalls: [
          call("create_lead", { name: "Sarah", phone: "(202) 555-0187", interest: "H7 headphones" }),
        ],
      },
      { text: "Registered" },
      {
        toolCalls: [
          call("create_lead", {
            name: "Sarah Miller",
            phone: "202-555-0187",
            interest: "H7 headphones in black",
          }),
        ],
      },
      { text: "Updated" },
    ]);
    const { agent, store, events } = setup(model);
    await agent.handle(web("I'd like to buy them. I'm Sarah, (202) 555-0187"));
    // The number is on the customer's record now, so it can be used without being repeated.
    await agent.handle(web("My last name is Miller, and I'd like them in black"));
    const leads = await store.listLeads();
    expect(leads).toHaveLength(1);
    expect(leads[0]).toMatchObject({
      name: "Sarah Miller",
      phone: "+1 202-555-0187",
      interest: "H7 headphones in black",
    });
    const types = events.recent().map((r) => r.event.type);
    expect(types).toContain("lead.created");
    expect(types).toContain("lead.updated");
  });

  it("rejects a phone number the customer never wrote, for leads and orders", async () => {
    // The evaluation caught gpt-oss:20b registering a lead under "(123) 456-7890", a number it made up.
    const model = new ScriptedModel([
      {
        toolCalls: [
          call("create_lead", { name: "Customer", phone: "(202) 555-0100", interest: "G5 headset" }),
          call("get_order_status", { order_code: "AS-10235", phone: "(202) 555-0162" }),
        ],
      },
      { text: "Could you send your phone number?" },
    ]);
    const { agent, store } = setup(model);
    const result = await agent.handle(web("Is the G5 headset back in stock? And where is order AS-10235?"));
    for (const trace of result.toolCalls) {
      expect(trace).toMatchObject({ isError: true, output: { error: "invalid input" } });
      expect(JSON.stringify(trace.output)).toContain("a number the customer wrote in this chat");
    }
    expect(await store.listLeads()).toEqual([]);
  });

  it("reads a budget of 0 as no budget", async () => {
    // gpt-oss:20b fills the optional max_price with 0 when the customer gave no budget.
    const model = new ScriptedModel([
      { toolCalls: [call("search_products", { query: "H7 headphones", max_price: 0 })] },
      { text: "The H7 costs $149." },
    ]);
    const { agent } = setup(model);
    const result = await agent.handle(web("How much are the H7 headphones?"));
    expect(result.toolCalls[0]).toMatchObject({ isError: false, output: { count: 1 } });
  });

  it("goes quiet after a handoff until the chat is handed back", async () => {
    const model = new ScriptedModel([
      { toolCalls: [call("request_human", { reason: "The customer is unhappy" })] },
      { text: "A teammate will reply here shortly." },
      { text: "Happy to help again." },
    ]);
    const { agent, store, events } = setup(model);
    const first = await agent.handle(web("I want to talk to a person"));
    expect(first.conversation).toMatchObject({ status: "human", handoffReason: "The customer is unhappy" });
    expect(events.recent().some((r) => r.event.type === "handoff.requested")).toBe(true);

    const waiting = await agent.handle(web("Is anyone there?"));
    expect(waiting).toMatchObject({ reply: null, handledBy: "human" });
    expect(model.requests).toHaveLength(2);

    await agent.recordHumanReply(first.conversation.id, "Hi, this is Nora from support.");
    await store.setConversationStatus(first.conversation.id, "bot");
    const back = await agent.handle(web("Thanks"));
    expect(back.reply).toBe("Happy to help again.");
    const seen = JSON.stringify(model.requests[2]?.messages);
    expect(seen).toContain("Is anyone there?");
    expect(seen).toContain("Hi, this is Nora from support.");
  });

  it("hands the chat to a person when the model fails", async () => {
    const model = new ScriptedModel([new ModelError("Claude rejected the API key", "auth")]);
    const { agent, events } = setup(model);
    const result = await agent.handle(web("Hi"));
    expect(result).toMatchObject({ reply: REPLIES.unavailable, handledBy: "fallback" });
    expect(result.conversation.status).toBe("human");
    expect(events.recent().map((r) => r.event.type)).toContain("handoff.requested");
  });

  it("stops a model that keeps calling tools, leaving no unanswered calls", async () => {
    const loop = () => ({ toolCalls: [call("search_products", { query: "headphones" })] });
    const model = new ScriptedModel([loop, loop, loop, loop]);
    const { agent, store } = setup(model, { maxToolRounds: 2 });
    const result = await agent.handle(web("headphones"));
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
    const model = new ScriptedModel([{ toolCalls: [call("delete_everything", {})] }, { text: "OK" }]);
    const { agent, store } = setup(model);
    const result = await agent.handle(web("Hi"));
    expect(result.reply).toBe("OK");
    expect(await lastToolOutput(store, result.conversation.id)).toMatchObject({ isError: true });
  });

  it("offers the knowledge-base tool only when one is configured", async () => {
    const without = new ScriptedModel([{ text: "ok" }]);
    await setup(without).agent.handle(web("How long is the warranty?"));
    expect(without.requests[0]?.tools.map((t) => t.name)).not.toContain("search_knowledge_base");

    const kb = {
      ask: async (q: string) => ({
        answer: `Answer: ${q}`,
        sources: [{ title: "Support guide", text: "Every product has an 18-month warranty." }],
      }),
    };
    const withKb = new ScriptedModel([
      { toolCalls: [call("search_knowledge_base", { question: "Warranty length?" })] },
      { text: "18 months" },
    ]);
    const result = await setup(withKb, { knowledgeBase: kb }).agent.handle(web("How long is the warranty?"));
    expect(withKb.requests[0]?.tools.map((t) => t.name)).toContain("search_knowledge_base");
    expect(result.toolCalls[0]?.output).toMatchObject({
      sources: [{ title: "Support guide", excerpt: "Every product has an 18-month warranty." }],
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
        name: "Sarah Miller",
        phone: "+1 202-555-0187",
        interest: "Buy H7 Wireless Noise-Cancelling Headphones",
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
    const hello = await agent.handle(web("Hi, good morning!"));
    expect(hello.toolCalls).toEqual([]);
    expect(hello.reply).toContain("Welcome");
    const buy = await agent.handle(web("I'd like to buy the W3 smartwatch"));
    expect(buy.reply).toContain("name and phone number");
    const lead = await agent.handle(web("Rob Carter, 202-555-0176"));
    expect(lead.toolCalls.map((t) => t.name)).toEqual(["create_lead"]);
    expect(lead.toolCalls[0]?.input).toEqual({
      name: "Rob Carter",
      phone: "+1 202-555-0176",
      interest: "Buy the W3 smartwatch",
    });
  });

  it("checks an order only with the phone number on it", async () => {
    const { agent } = setup(new RulesModel());
    const ask = await agent.handle(web("Where is my order AS-10235?"));
    expect(ask.toolCalls).toEqual([]);
    expect(ask.reply).toContain("phone number you used for the order");
    const wrong = await agent.handle(web("(202) 555-0143"));
    expect(wrong.reply).toContain("couldn't find an order");
    const right = await agent.handle(web("Sorry, AS-10235 and (202) 555-0162"));
    expect(right.reply).toBe("Order AS-10235 is being prepared. Estimated delivery: Dec 21, 2026.");
  });

  it("declines what it can't do and hands over when the customer accepts", async () => {
    const { agent, store } = setup(new RulesModel());
    const result = await agent.handle(web("Do you sell plane tickets?"));
    expect(result.reply).toContain("couldn't find anything like that");
    expect(result.reply).toContain("connect you with a teammate");
    const yes = await agent.handle(web("Yes please"));
    expect(yes.toolCalls.map((t) => t.name)).toEqual(["request_human"]);
    expect((await store.getConversation(yes.conversation.id))?.status).toBe("human");
  });

  it("says when nothing fits the budget", async () => {
    const { agent } = setup(new RulesModel());
    const result = await agent.handle(web("Do you have headphones under $40?"));
    expect(result.reply).toContain("for $40 or less");
  });
});
