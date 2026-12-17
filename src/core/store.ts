import type { ModelMessage } from "./llm.js";
import {
  type Channel,
  type Conversation,
  type ConversationStatus,
  type ConversationSummary,
  type Customer,
  LEAD_STATUSES,
  type Lead,
  type LeadStatus,
  type LeadView,
  type Message,
  type MessageRole,
  OPEN_LEAD_STATUSES,
  type Stats,
  type ToolTrace,
} from "./types.js";

export interface NewMessage {
  conversationId: number;
  role: MessageRole;
  text: string;
  model?: string | null;
  tool?: ToolTrace | null;
}

export interface NewLead {
  customerId: number;
  conversationId: number | null;
  name: string;
  phone: string;
  interest: string;
  notes?: string | null;
}

export interface LeadPatch {
  name?: string;
  phone?: string;
  interest?: string;
  notes?: string | null;
  status?: LeadStatus;
}

/**
 * Everything the agent and the dashboard persist. SqliteStore (server) and MemoryStore
 * (tests and the browser demo) implement it and pass the same contract tests.
 */
export interface Store {
  upsertCustomer(input: { channel: Channel; externalId: string; name?: string | null }): Promise<Customer>;
  getCustomer(id: number): Promise<Customer | null>;
  findCustomer(channel: Channel, externalId: string): Promise<Customer | null>;
  updateCustomer(id: number, patch: { name?: string; phone?: string }): Promise<Customer>;

  /** The customer's open conversation on this channel, or a new one. */
  activeConversation(customerId: number, channel: Channel): Promise<Conversation>;
  getConversation(id: number): Promise<ConversationSummary | null>;
  /** The customer's most recent conversation on this channel, open or not. */
  latestConversation(customerId: number, channel: Channel): Promise<ConversationSummary | null>;
  listConversations(options?: {
    status?: ConversationStatus;
    limit?: number;
  }): Promise<ConversationSummary[]>;
  setConversationStatus(
    id: number,
    status: ConversationStatus,
    reason?: string | null,
  ): Promise<Conversation>;

  /** The model-facing history; only ever appended to, so replayed provider blocks stay valid. */
  loadModelState(conversationId: number): Promise<ModelMessage[]>;
  appendModelState(conversationId: number, messages: ModelMessage[]): Promise<void>;

  addMessage(input: NewMessage): Promise<Message>;
  listMessages(conversationId: number, options?: { afterId?: number }): Promise<Message[]>;

  createLead(input: NewLead): Promise<Lead>;
  updateLead(id: number, patch: LeadPatch): Promise<Lead>;
  getLead(id: number): Promise<LeadView | null>;
  findOpenLead(customerId: number): Promise<Lead | null>;
  listLeads(options?: { status?: LeadStatus }): Promise<LeadView[]>;

  stats(): Promise<Stats>;
}

export class NotFoundError extends Error {
  constructor(what: string, id: number) {
    super(`${what} ${id} not found`);
    this.name = "NotFoundError";
  }
}

export function emptyLeadCounts(): Record<LeadStatus, number> {
  return Object.fromEntries(LEAD_STATUSES.map((s) => [s, 0])) as Record<LeadStatus, number>;
}

const now = () => new Date().toISOString();

/** In-memory Store for tests and for the demo that runs entirely in the browser. */
export class MemoryStore implements Store {
  private customers: Customer[] = [];
  private conversations: Conversation[] = [];
  private messages: Message[] = [];
  private leads: Lead[] = [];
  private modelState = new Map<number, ModelMessage[]>();

  async upsertCustomer({
    channel,
    externalId,
    name,
  }: {
    channel: Channel;
    externalId: string;
    name?: string | null;
  }): Promise<Customer> {
    const existing = this.customers.find((c) => c.channel === channel && c.externalId === externalId);
    if (existing) {
      if (name && !existing.name) existing.name = name;
      return { ...existing };
    }
    const customer: Customer = {
      id: this.customers.length + 1,
      channel,
      externalId,
      name: name ?? null,
      phone: null,
      createdAt: now(),
    };
    this.customers.push(customer);
    return { ...customer };
  }

  async getCustomer(id: number): Promise<Customer | null> {
    const c = this.customers.find((c) => c.id === id);
    return c ? { ...c } : null;
  }

  async findCustomer(channel: Channel, externalId: string): Promise<Customer | null> {
    const c = this.customers.find((c) => c.channel === channel && c.externalId === externalId);
    return c ? { ...c } : null;
  }

  async updateCustomer(id: number, patch: { name?: string; phone?: string }): Promise<Customer> {
    const c = this.customers.find((c) => c.id === id);
    if (!c) throw new NotFoundError("customer", id);
    if (patch.name !== undefined) c.name = patch.name;
    if (patch.phone !== undefined) c.phone = patch.phone;
    return { ...c };
  }

  async activeConversation(customerId: number, channel: Channel): Promise<Conversation> {
    const open = this.conversations
      .filter((c) => c.customerId === customerId && c.channel === channel && c.status !== "closed")
      .at(-1);
    if (open) return { ...open };
    const t = now();
    const conversation: Conversation = {
      id: this.conversations.length + 1,
      customerId,
      channel,
      status: "bot",
      handoffReason: null,
      handedOffAt: null,
      createdAt: t,
      updatedAt: t,
    };
    this.conversations.push(conversation);
    return { ...conversation };
  }

  private summarize(c: Conversation): ConversationSummary {
    const customer = this.customers.find((x) => x.id === c.customerId);
    const last = this.messages.filter((m) => m.conversationId === c.id && m.role !== "tool").at(-1);
    return {
      ...c,
      customerName: customer?.name ?? null,
      customerPhone: customer?.phone ?? null,
      lastMessage: last?.text ?? null,
      lastMessageRole: last?.role ?? null,
      lastMessageAt: last?.createdAt ?? null,
    };
  }

  async getConversation(id: number): Promise<ConversationSummary | null> {
    const c = this.conversations.find((c) => c.id === id);
    return c ? this.summarize(c) : null;
  }

  async latestConversation(customerId: number, channel: Channel): Promise<ConversationSummary | null> {
    const c = this.conversations.filter((c) => c.customerId === customerId && c.channel === channel).at(-1);
    return c ? this.summarize(c) : null;
  }

  async listConversations(
    options: { status?: ConversationStatus; limit?: number } = {},
  ): Promise<ConversationSummary[]> {
    return this.conversations
      .filter((c) => !options.status || c.status === options.status)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || b.id - a.id)
      .slice(0, options.limit ?? 100)
      .map((c) => this.summarize(c));
  }

  async setConversationStatus(
    id: number,
    status: ConversationStatus,
    reason?: string | null,
  ): Promise<Conversation> {
    const c = this.conversations.find((c) => c.id === id);
    if (!c) throw new NotFoundError("conversation", id);
    c.status = status;
    if (status === "human") {
      c.handoffReason = reason ?? c.handoffReason;
      c.handedOffAt ??= now();
    }
    c.updatedAt = now();
    return { ...c };
  }

  async loadModelState(conversationId: number): Promise<ModelMessage[]> {
    return structuredClone(this.modelState.get(conversationId) ?? []);
  }

  async appendModelState(conversationId: number, messages: ModelMessage[]): Promise<void> {
    const state = this.modelState.get(conversationId) ?? [];
    state.push(...structuredClone(messages));
    this.modelState.set(conversationId, state);
  }

  async addMessage(input: NewMessage): Promise<Message> {
    const message: Message = {
      id: this.messages.length + 1,
      conversationId: input.conversationId,
      role: input.role,
      text: input.text,
      model: input.model ?? null,
      tool: input.tool ?? null,
      createdAt: now(),
    };
    this.messages.push(message);
    const c = this.conversations.find((c) => c.id === input.conversationId);
    if (c) c.updatedAt = message.createdAt;
    return structuredClone(message);
  }

  async listMessages(conversationId: number, options: { afterId?: number } = {}): Promise<Message[]> {
    return structuredClone(
      this.messages.filter((m) => m.conversationId === conversationId && m.id > (options.afterId ?? 0)),
    );
  }

  async createLead(input: NewLead): Promise<Lead> {
    const t = now();
    const lead: Lead = {
      id: this.leads.length + 1,
      customerId: input.customerId,
      conversationId: input.conversationId,
      name: input.name,
      phone: input.phone,
      interest: input.interest,
      notes: input.notes ?? null,
      status: "new",
      createdAt: t,
      updatedAt: t,
    };
    this.leads.push(lead);
    return { ...lead };
  }

  async updateLead(id: number, patch: LeadPatch): Promise<Lead> {
    const lead = this.leads.find((l) => l.id === id);
    if (!lead) throw new NotFoundError("lead", id);
    Object.assign(lead, Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined)), {
      updatedAt: now(),
    });
    return { ...lead };
  }

  private view(lead: Lead): LeadView {
    const customer = this.customers.find((c) => c.id === lead.customerId);
    return { ...lead, channel: customer?.channel ?? "web" };
  }

  async getLead(id: number): Promise<LeadView | null> {
    const lead = this.leads.find((l) => l.id === id);
    return lead ? this.view(lead) : null;
  }

  async findOpenLead(customerId: number): Promise<Lead | null> {
    const lead = this.leads
      .filter((l) => l.customerId === customerId && OPEN_LEAD_STATUSES.includes(l.status))
      .at(-1);
    return lead ? { ...lead } : null;
  }

  async listLeads(options: { status?: LeadStatus } = {}): Promise<LeadView[]> {
    return this.leads
      .filter((l) => !options.status || l.status === options.status)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || b.id - a.id)
      .map((l) => this.view(l));
  }

  async stats(): Promise<Stats> {
    const leadsByStatus = emptyLeadCounts();
    for (const l of this.leads) leadsByStatus[l.status] += 1;
    const toolCalls: Record<string, number> = {};
    let failedToolCalls = 0;
    for (const m of this.messages) {
      if (!m.tool) continue;
      toolCalls[m.tool.name] = (toolCalls[m.tool.name] ?? 0) + 1;
      if (m.tool.isError) failedToolCalls += 1;
    }
    const total = this.conversations.length;
    const handedOff = this.conversations.filter((c) => c.handedOffAt).length;
    return {
      conversations: total,
      openConversations: this.conversations.filter((c) => c.status !== "closed").length,
      waitingForHuman: this.conversations.filter((c) => c.status === "human").length,
      automationRate: total === 0 ? 1 : (total - handedOff) / total,
      leads: this.leads.length,
      leadsByStatus,
      agentReplies: this.messages.filter((m) => m.role === "agent").length,
      humanReplies: this.messages.filter((m) => m.role === "human").length,
      toolCalls,
      failedToolCalls,
    };
  }
}
