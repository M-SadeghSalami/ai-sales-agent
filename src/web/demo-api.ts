import { SalesAgent } from "../core/agent.js";
import { SampleCatalog } from "../core/catalog.js";
import { seedDemoChats } from "../core/demo-seed.js";
import { EventLog } from "../core/events.js";
import { RulesModel } from "../core/rules-model.js";
import { MemoryStore } from "../core/store.js";
import type { Api, ChatPoll } from "./api.js";

// The browser demo: the same agent, tools and CRM logic as the server, with the rule-based
// model and an in-memory store. Nothing leaves the browser; reloading the page starts over.

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function createDemoApi(): Promise<Api> {
  let store = new MemoryStore();
  let events = new EventLog("demo");
  let agent = makeAgent();

  function makeAgent() {
    return new SalesAgent({
      store,
      catalog: new SampleCatalog(),
      model: new RulesModel(),
      events,
      shopName: "Sample Shop",
    });
  }

  async function reset() {
    store = new MemoryStore();
    events = new EventLog("demo");
    agent = makeAgent();
    await seedDemoChats(agent);
  }

  await reset();

  return {
    demo: true,
    reset,
    health: async () => ({
      status: "ok",
      model: agent.modelLabel,
      channels: { web: true, telegram: false, bale: false },
      webhooks: false,
      knowledgeBase: false,
      authRequired: false,
    }),
    stats: () => store.stats(),
    events: async () => events.recent(),
    conversations: (status) => store.listConversations(status ? { status } : {}),
    conversation: async (id) => {
      const conversation = await store.getConversation(id);
      if (!conversation) throw new Error("Conversation not found");
      return {
        conversation,
        customer: await store.getCustomer(conversation.customerId),
        messages: await store.listMessages(id),
        lead: await store.findOpenLead(conversation.customerId),
      };
    },
    reply: async (id, text) => {
      const conversation = await store.getConversation(id);
      if (!conversation) throw new Error("Conversation not found");
      if (conversation.status !== "human")
        await store.setConversationStatus(id, "human", "A teammate is replying");
      await store.addMessage({ conversationId: id, role: "human", text });
      await agent.recordHumanReply(id, text);
      return conversation.channel === "web"
        ? { delivered: true, deliveryError: null }
        : { delivered: false, deliveryError: "The demo doesn't send messages to Telegram or Bale." };
    },
    setStatus: async (id, status) => {
      await store.setConversationStatus(
        id,
        status,
        status === "human" ? "Handed over from the dashboard" : null,
      );
    },
    leads: () => store.listLeads(),
    updateLead: async (id, patch) => {
      const before = await store.getLead(id);
      const lead = await store.updateLead(id, patch);
      events.emit("lead.updated", { lead, previous_status: before?.status, changed_by: "dashboard" });
    },
    chat: async (sessionId, text) => {
      await pause(350); // a moment of "typing", as a real model would take
      const result = await agent.handle({ channel: "web", externalId: sessionId, text });
      return {
        conversationId: result.conversation.id,
        status: result.conversation.status,
        reply: result.reply,
        handledBy: result.handledBy,
        toolsUsed: result.toolCalls.map((t) => t.name),
      };
    },
    chatMessages: async (sessionId, after): Promise<ChatPoll> => {
      const customer = await store.findCustomer("web", sessionId);
      const conversation = customer ? await store.latestConversation(customer.id, "web") : null;
      if (!conversation) return { conversationId: null, status: "bot", messages: [] };
      const messages = (await store.listMessages(conversation.id, { afterId: after }))
        .filter((m) => m.role !== "tool")
        .map(({ id, role, text, createdAt }) => ({ id, role, text, createdAt }));
      return { conversationId: conversation.id, status: conversation.status, messages };
    },
  };
}
