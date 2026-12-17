export type Channel = "web" | "telegram" | "bale";

/** bot: the agent answers. human: an operator has taken over. closed: finished; the next message opens a new one. */
export type ConversationStatus = "bot" | "human" | "closed";

export type LeadStatus = "new" | "contacted" | "qualified" | "won" | "lost";
export const LEAD_STATUSES: readonly LeadStatus[] = ["new", "contacted", "qualified", "won", "lost"];
export const OPEN_LEAD_STATUSES: readonly LeadStatus[] = ["new", "contacted", "qualified"];

/** customer, agent and human (operator) messages are what the customer sees; tool rows are the agent's work. */
export type MessageRole = "customer" | "agent" | "human" | "tool";

export interface Customer {
  id: number;
  channel: Channel;
  externalId: string;
  name: string | null;
  phone: string | null;
  createdAt: string;
}

export interface Conversation {
  id: number;
  customerId: number;
  channel: Channel;
  status: ConversationStatus;
  handoffReason: string | null;
  handedOffAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ConversationSummary extends Conversation {
  customerName: string | null;
  customerPhone: string | null;
  lastMessage: string | null;
  lastMessageRole: MessageRole | null;
  lastMessageAt: string | null;
}

export interface ToolTrace {
  name: string;
  input: unknown;
  output: unknown;
  isError: boolean;
  durationMs: number;
}

export interface Message {
  id: number;
  conversationId: number;
  role: MessageRole;
  text: string;
  model: string | null;
  tool: ToolTrace | null;
  createdAt: string;
}

export interface Lead {
  id: number;
  customerId: number;
  conversationId: number | null;
  name: string;
  phone: string;
  interest: string;
  notes: string | null;
  status: LeadStatus;
  createdAt: string;
  updatedAt: string;
}

export interface LeadView extends Lead {
  channel: Channel;
}

export interface Stats {
  conversations: number;
  openConversations: number;
  waitingForHuman: number;
  /** Share of conversations that never needed a person, 0..1 (1 when there are none yet). */
  automationRate: number;
  leads: number;
  leadsByStatus: Record<LeadStatus, number>;
  agentReplies: number;
  humanReplies: number;
  toolCalls: Record<string, number>;
  failedToolCalls: number;
}
