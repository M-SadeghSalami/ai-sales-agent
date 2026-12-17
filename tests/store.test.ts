import { describe, expect, it } from "vitest";
import type { ModelMessage } from "../src/core/llm.js";
import { MemoryStore, NotFoundError, type Store } from "../src/core/store.js";
import { SqliteStore } from "../src/server/sqlite-store.js";

// The same contract for the in-memory store (tests, browser demo) and SQLite (server).
describe.each([
  ["memory", () => new MemoryStore() as Store],
  ["sqlite", () => new SqliteStore(":memory:") as Store],
])("%s store", (_name, makeStore) => {
  it("upserts customers without losing their name", async () => {
    const store = makeStore();
    const a = await store.upsertCustomer({ channel: "telegram", externalId: "42", name: "Alex" });
    const b = await store.upsertCustomer({ channel: "telegram", externalId: "42", name: null });
    expect(b.id).toBe(a.id);
    expect(b.name).toBe("Alex");
    const other = await store.upsertCustomer({ channel: "bale", externalId: "42" });
    expect(other.id).not.toBe(a.id);
    expect((await store.updateCustomer(a.id, { phone: "+1 202-555-0143" })).phone).toBe("+1 202-555-0143");
    expect(await store.findCustomer("telegram", "42")).toMatchObject({ id: a.id, phone: "+1 202-555-0143" });
  });

  it("keeps one open conversation per customer and channel", async () => {
    const store = makeStore();
    const customer = await store.upsertCustomer({ channel: "web", externalId: "s1" });
    const first = await store.activeConversation(customer.id, "web");
    expect((await store.activeConversation(customer.id, "web")).id).toBe(first.id);
    await store.setConversationStatus(first.id, "closed");
    const second = await store.activeConversation(customer.id, "web");
    expect(second.id).not.toBe(first.id);
    expect((await store.latestConversation(customer.id, "web"))?.id).toBe(second.id);
  });

  it("records handoffs once, with the reason", async () => {
    const store = makeStore();
    const customer = await store.upsertCustomer({ channel: "web", externalId: "s1" });
    const c = await store.activeConversation(customer.id, "web");
    const handed = await store.setConversationStatus(c.id, "human", "The customer asked for a person");
    expect(handed).toMatchObject({ status: "human", handoffReason: "The customer asked for a person" });
    const back = await store.setConversationStatus(c.id, "bot");
    expect(back.handedOffAt).toBe(handed.handedOffAt);
    await expect(store.setConversationStatus(999, "bot")).rejects.toBeInstanceOf(NotFoundError);
  });

  it("appends model state and returns it unchanged", async () => {
    const store = makeStore();
    const customer = await store.upsertCustomer({ channel: "web", externalId: "s1" });
    const c = await store.activeConversation(customer.id, "web");
    const turn: ModelMessage[] = [
      { role: "user", text: "Hi" },
      {
        role: "assistant",
        text: "",
        toolCalls: [{ id: "t1", name: "search_products", input: { query: "headphones" } }],
        native: { provider: "anthropic", data: [{ type: "thinking", thinking: "", signature: "sig" }] },
      },
      { role: "tool", results: [{ callId: "t1", name: "search_products", content: "{}", isError: false }] },
    ];
    await store.appendModelState(c.id, turn.slice(0, 2));
    await store.appendModelState(c.id, turn.slice(2));
    expect(await store.loadModelState(c.id)).toEqual(turn);
  });

  it("lists messages in order, after an id, with tool traces", async () => {
    const store = makeStore();
    const customer = await store.upsertCustomer({ channel: "web", externalId: "s1", name: "Sarah" });
    const c = await store.activeConversation(customer.id, "web");
    const m1 = await store.addMessage({ conversationId: c.id, role: "customer", text: "Headphones?" });
    await store.addMessage({
      conversationId: c.id,
      role: "tool",
      text: "search_products",
      tool: {
        name: "search_products",
        input: { query: "headphones" },
        output: { count: 2 },
        isError: false,
        durationMs: 3,
      },
    });
    await store.addMessage({ conversationId: c.id, role: "agent", text: "We have two", model: "rules" });
    const all = await store.listMessages(c.id);
    expect(all.map((m) => m.role)).toEqual(["customer", "tool", "agent"]);
    expect(all[1]?.tool).toMatchObject({ name: "search_products", output: { count: 2 } });
    expect((await store.listMessages(c.id, { afterId: m1.id })).length).toBe(2);
    const summary = await store.getConversation(c.id);
    expect(summary).toMatchObject({
      customerName: "Sarah",
      lastMessage: "We have two",
      lastMessageRole: "agent",
    });
    expect((await store.listConversations()).map((s) => s.id)).toEqual([c.id]);
    expect(await store.listConversations({ status: "human" })).toEqual([]);
  });

  it("creates, updates and lists leads", async () => {
    const store = makeStore();
    const customer = await store.upsertCustomer({ channel: "bale", externalId: "7" });
    const c = await store.activeConversation(customer.id, "bale");
    const lead = await store.createLead({
      customerId: customer.id,
      conversationId: c.id,
      name: "Maria",
      phone: "+1 202-555-0199",
      interest: "Speaker",
    });
    expect(lead.status).toBe("new");
    expect((await store.findOpenLead(customer.id))?.id).toBe(lead.id);
    const won = await store.updateLead(lead.id, { status: "won", notes: "Bought it" });
    expect(won).toMatchObject({ status: "won", notes: "Bought it", interest: "Speaker" });
    expect(await store.findOpenLead(customer.id)).toBeNull();
    expect(await store.getLead(lead.id)).toMatchObject({ channel: "bale" });
    expect((await store.listLeads({ status: "won" })).length).toBe(1);
    expect(await store.listLeads({ status: "new" })).toEqual([]);
    await expect(store.updateLead(999, { status: "lost" })).rejects.toBeInstanceOf(NotFoundError);
  });

  it("computes stats", async () => {
    const store = makeStore();
    expect((await store.stats()).automationRate).toBe(1);
    const customer = await store.upsertCustomer({ channel: "web", externalId: "s1" });
    const c1 = await store.activeConversation(customer.id, "web");
    await store.addMessage({ conversationId: c1.id, role: "agent", text: "Hi" });
    await store.addMessage({
      conversationId: c1.id,
      role: "tool",
      text: "create_lead",
      tool: { name: "create_lead", input: {}, output: {}, isError: true, durationMs: 1 },
    });
    const other = await store.upsertCustomer({ channel: "web", externalId: "s2" });
    const c2 = await store.activeConversation(other.id, "web");
    await store.setConversationStatus(c2.id, "human", "x");
    await store.addMessage({ conversationId: c2.id, role: "human", text: "How can I help?" });
    await store.createLead({
      customerId: other.id,
      conversationId: c2.id,
      name: "x",
      phone: "+1 202-555-0111",
      interest: "y",
    });
    expect(await store.stats()).toMatchObject({
      conversations: 2,
      openConversations: 2,
      waitingForHuman: 1,
      automationRate: 0.5,
      leads: 1,
      leadsByStatus: { new: 1, won: 0 },
      agentReplies: 1,
      humanReplies: 1,
      toolCalls: { create_lead: 1 },
      failedToolCalls: 1,
    });
  });
});
