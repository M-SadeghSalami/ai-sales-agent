import { z } from "zod";
import { type Catalog, ORDER_STATUS_TEXT } from "./catalog.js";
import type { EventSink } from "./events.js";
import type { ToolSpec } from "./llm.js";
import type { Store } from "./store.js";
import { formatDate, formatUsd, normalizeOrderCode, normalizePhone, samePhone } from "./text.js";
import type { Conversation, Customer } from "./types.js";

/** Answers policy questions (returns, warranty, shipping) from the shop's documents. */
export interface KnowledgeBase {
  ask(question: string): Promise<{ answer: string; sources: Array<{ title: string; text: string }> }>;
}

export interface ToolContext {
  store: Store;
  catalog: Catalog;
  events: EventSink;
  conversation: Conversation;
  customer: Customer;
  knowledgeBase?: KnowledgeBase | undefined;
}

/** A problem the model can fix by calling the tool again with better input. */
export class ToolInputError extends Error {}

export interface AgentTool {
  spec: ToolSpec;
  run(input: unknown, ctx: ToolContext): Promise<unknown>;
}

function defineTool<S extends z.ZodType>(
  spec: ToolSpec,
  schema: S,
  run: (input: z.infer<S>, ctx: ToolContext) => Promise<unknown>,
): AgentTool {
  return {
    spec,
    async run(input, ctx) {
      const parsed = schema.safeParse(input);
      if (!parsed.success) throw new ToolInputError(z.prettifyError(parsed.error));
      return run(parsed.data, ctx);
    },
  };
}

// Models behind some OpenAI-compatible gateways send numbers as strings ("$1,299") or null.
const dollars = z.preprocess(
  (v) => (typeof v === "string" ? Number(v.replace(/[$,\s]/g, "")) : v),
  z.number().positive(),
);

// Some models fill an optional budget with 0 (or less) when the customer gave none.
const budget = z.preprocess(
  (v) => ((typeof v === "number" && v <= 0) || v === "0" || v === "" ? null : v),
  dollars.nullish(),
);

const PHONE_HINT =
  "phone must be a phone number like (202) 555-0143, or +44 20 7946 0958 outside North America";
const UNKNOWN_PHONE_HINT =
  "phone must be a number the customer wrote in this chat; ask the customer for their phone number";

/**
 * True when the customer wrote this number in the conversation, or it is already on their
 * record. The system prompt asks for this too, but models do invent numbers.
 */
async function customerGave(phone: string, ctx: ToolContext): Promise<boolean> {
  if (ctx.customer.phone && samePhone(ctx.customer.phone, phone)) return true;
  const messages = await ctx.store.listMessages(ctx.conversation.id);
  return messages.some(
    (m) =>
      m.role === "customer" &&
      [...m.text.matchAll(/\+?\d[\d\s().-]*\d/g)].some((match) => samePhone(match[0], phone)),
  );
}

export const searchProducts = defineTool(
  {
    name: "search_products",
    description:
      "Search the shop's products by what the customer is looking for. Returns name, price, stock and warranty for up to 5 matches. Prices and stock come only from here.",
    parameters: {
      type: "object",
      properties: {
        query: {
          type: "string",
          description:
            "What the customer wants, in their words, e.g. 'wireless noise-cancelling headphones'.",
        },
        max_price: {
          type: "integer",
          description:
            "Budget ceiling in US dollars, only when the customer gave one (e.g. 150). Leave it out otherwise.",
        },
      },
      required: ["query"],
      additionalProperties: false,
    },
  },
  z.object({ query: z.string().trim().min(1).max(200), max_price: budget }),
  async ({ query, max_price }, ctx) => {
    const products = await ctx.catalog.searchProducts({ text: query, maxPrice: max_price ?? undefined });
    return {
      count: products.length,
      products: products.map((p) => ({
        id: p.id,
        name: p.name,
        price_usd: p.price,
        price_text: formatUsd(p.price),
        in_stock: p.stock > 0,
        stock: p.stock,
        warranty_months: p.warrantyMonths,
        description: p.description,
      })),
    };
  },
);

export const getOrderStatus = defineTool(
  {
    name: "get_order_status",
    description:
      "Look up an order. Needs both the order code (like AS-10234) and the phone number the order was placed with; for privacy, nothing is returned unless both match.",
    parameters: {
      type: "object",
      properties: {
        order_code: { type: "string", description: "Order code, e.g. AS-10234." },
        phone: { type: "string", description: "Phone number on the order, e.g. (202) 555-0143." },
      },
      required: ["order_code", "phone"],
      additionalProperties: false,
    },
  },
  z.object({ order_code: z.string().trim().min(3).max(30), phone: z.string().trim().min(10).max(20) }),
  async ({ order_code, phone }, ctx) => {
    const code = normalizeOrderCode(order_code);
    const number = normalizePhone(phone);
    if (!number) throw new ToolInputError(PHONE_HINT);
    if (!(await customerGave(number, ctx))) throw new ToolInputError(UNKNOWN_PHONE_HINT);
    const order = code ? await ctx.catalog.findOrder(code) : null;
    // The same answer for "no such order" and "wrong phone", so codes can't be probed.
    if (!order || !samePhone(order.phone, number)) {
      return { found: false, message: "No order matches this code and phone number." };
    }
    if (!ctx.customer.phone) await ctx.store.updateCustomer(ctx.customer.id, { phone: number });
    const items = await Promise.all(
      order.items.map(async (item) => ({
        name: (await ctx.catalog.getProduct(item.productId))?.name ?? item.productId,
        quantity: item.quantity,
      })),
    );
    return {
      found: true,
      order_code: order.code,
      status: order.status,
      status_text: ORDER_STATUS_TEXT[order.status],
      placed_at_text: formatDate(order.placedAt),
      items,
      carrier: order.carrier ?? null,
      tracking_code: order.trackingCode ?? null,
      estimated_delivery_text: order.estimatedDelivery ? formatDate(order.estimatedDelivery) : null,
    };
  },
);

export const createLead = defineTool(
  {
    name: "create_lead",
    description:
      "Register a sales lead in the CRM so a salesperson calls the customer back. Only with a name and a phone number the customer gave in this chat. Calling it again for the same customer updates their open lead.",
    parameters: {
      type: "object",
      properties: {
        name: { type: "string", description: "Customer's name as they wrote it." },
        phone: { type: "string", description: "Customer's phone number, e.g. (202) 555-0143." },
        interest: {
          type: "string",
          description: "What they want to buy or ask about, in one short line in English.",
        },
        notes: { type: "string", description: "Anything else useful for the salesperson." },
      },
      required: ["name", "phone", "interest"],
      additionalProperties: false,
    },
  },
  z.object({
    name: z.string().trim().min(2).max(80),
    phone: z.string().trim().min(10).max(20),
    interest: z.string().trim().min(2).max(300),
    notes: z.string().trim().max(1000).nullish(),
  }),
  async ({ name, phone, interest, notes }, ctx) => {
    const number = normalizePhone(phone);
    if (!number) throw new ToolInputError(PHONE_HINT);
    if (!(await customerGave(number, ctx))) throw new ToolInputError(UNKNOWN_PHONE_HINT);
    const customer = await ctx.store.updateCustomer(ctx.customer.id, { name, phone: number });
    const existing = await ctx.store.findOpenLead(customer.id);
    if (existing) {
      const lead = await ctx.store.updateLead(existing.id, {
        name,
        phone: number,
        interest,
        notes: [existing.notes, notes].filter(Boolean).join("\n") || null,
      });
      ctx.events.emit("lead.updated", {
        lead,
        customer,
        conversation_id: ctx.conversation.id,
        changed_by: "agent",
      });
      return { lead_id: lead.id, status: lead.status, updated: true };
    }
    const lead = await ctx.store.createLead({
      customerId: customer.id,
      conversationId: ctx.conversation.id,
      name,
      phone: number,
      interest,
      notes: notes ?? null,
    });
    ctx.events.emit("lead.created", { lead, customer, conversation_id: ctx.conversation.id });
    return { lead_id: lead.id, status: lead.status, created: true };
  },
);

export const requestHuman = defineTool(
  {
    name: "request_human",
    description:
      "Hand the conversation to a human teammate: when the customer asks for a person, is upset, or needs something the tools can't do (refunds, complaints, changing an order). The agent stops answering this chat until a teammate hands it back.",
    parameters: {
      type: "object",
      properties: {
        reason: { type: "string", description: "One short line for the teammate, in English." },
      },
      required: ["reason"],
      additionalProperties: false,
    },
  },
  z.object({ reason: z.string().trim().min(2).max(300) }),
  async ({ reason }, ctx) => {
    const conversation = await ctx.store.setConversationStatus(ctx.conversation.id, "human", reason);
    ctx.events.emit("handoff.requested", {
      conversation_id: conversation.id,
      channel: conversation.channel,
      customer: await ctx.store.getCustomer(ctx.customer.id),
      reason,
    });
    return { ok: true, note: "A teammate will reply in this chat. Tell the customer so." };
  },
);

export const searchKnowledgeBase = defineTool(
  {
    name: "search_knowledge_base",
    description:
      "Answer a policy question (returns, warranty terms, shipping, payment, opening hours) from the shop's documents, with sources. Not for products or orders.",
    parameters: {
      type: "object",
      properties: { question: { type: "string", description: "The customer's question." } },
      required: ["question"],
      additionalProperties: false,
    },
  },
  z.object({ question: z.string().trim().min(2).max(500) }),
  async ({ question }, ctx) => {
    if (!ctx.knowledgeBase) throw new Error("knowledge base is not configured");
    const result = await ctx.knowledgeBase.ask(question);
    return {
      answer: result.answer.slice(0, 1500),
      sources: result.sources.slice(0, 3).map((s) => ({ title: s.title, excerpt: s.text.slice(0, 500) })),
    };
  },
);

export function toolsFor(ctx: { knowledgeBase?: KnowledgeBase | undefined }): AgentTool[] {
  const tools = [searchProducts, getOrderStatus, createLead, requestHuman];
  if (ctx.knowledgeBase) tools.push(searchKnowledgeBase);
  return tools;
}
