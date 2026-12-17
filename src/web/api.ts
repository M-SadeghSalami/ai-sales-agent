import type { EventRecord } from "../core/events.js";
import type {
  ConversationStatus,
  ConversationSummary,
  Customer,
  Lead,
  LeadStatus,
  LeadView,
  Message,
  MessageRole,
  Stats,
} from "../core/types.js";

export interface Health {
  status: string;
  model: string;
  channels: { web: boolean; telegram: boolean; bale: boolean };
  webhooks: boolean;
  knowledgeBase: boolean;
  authRequired: boolean;
}

export interface ConversationDetail {
  conversation: ConversationSummary;
  customer: Customer | null;
  messages: Message[];
  lead: Lead | null;
}

export interface ChatResult {
  conversationId: number;
  status: ConversationStatus;
  reply: string | null;
  handledBy: string;
  toolsUsed: string[];
}

export interface ChatPoll {
  conversationId: number | null;
  status: ConversationStatus;
  messages: Array<{ id: number; role: MessageRole; text: string; createdAt: string }>;
}

export interface Api {
  readonly demo: boolean;
  onAuthRequired?: () => void;
  health(): Promise<Health>;
  stats(): Promise<Stats>;
  events(): Promise<EventRecord[]>;
  conversations(status?: ConversationStatus): Promise<ConversationSummary[]>;
  conversation(id: number): Promise<ConversationDetail>;
  reply(id: number, text: string): Promise<{ delivered: boolean; deliveryError: string | null }>;
  setStatus(id: number, status: ConversationStatus): Promise<void>;
  leads(): Promise<LeadView[]>;
  updateLead(id: number, patch: { status?: LeadStatus; notes?: string | null }): Promise<void>;
  chat(sessionId: string, text: string): Promise<ChatResult>;
  chatMessages(sessionId: string, after: number): Promise<ChatPoll>;
  reset?(): Promise<void>;
}

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

const KEY_STORAGE = "ai-sales-agent:api-key";

export function saveApiKey(key: string): void {
  localStorage.setItem(KEY_STORAGE, key);
}

/** Talks to the Fastify server. Sends the dashboard API key when one is saved. */
export class HttpApi implements Api {
  readonly demo = false;
  onAuthRequired?: () => void;

  private async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    const headers: Record<string, string> = {};
    const key = localStorage.getItem(KEY_STORAGE);
    if (key) headers["x-api-key"] = key;
    if (body !== undefined) headers["content-type"] = "application/json";
    const res = await fetch(path, {
      method,
      headers,
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    if (res.status === 401) this.onAuthRequired?.();
    if (!res.ok) {
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      throw new ApiError(data.error ?? `HTTP ${res.status}`, res.status);
    }
    return (await res.json()) as T;
  }

  health = () => this.request<Health>("GET", "/api/health");
  stats = () => this.request<Stats>("GET", "/api/stats");
  events = () => this.request<EventRecord[]>("GET", "/api/events");
  conversations = (status?: ConversationStatus) =>
    this.request<ConversationSummary[]>("GET", `/api/conversations${status ? `?status=${status}` : ""}`);
  conversation = (id: number) => this.request<ConversationDetail>("GET", `/api/conversations/${id}`);
  reply = (id: number, text: string) =>
    this.request<{ delivered: boolean; deliveryError: string | null }>(
      "POST",
      `/api/conversations/${id}/messages`,
      { text },
    );
  setStatus = async (id: number, status: ConversationStatus) => {
    await this.request("POST", `/api/conversations/${id}/status`, { status });
  };
  leads = () => this.request<LeadView[]>("GET", "/api/leads");
  updateLead = async (id: number, patch: { status?: LeadStatus; notes?: string | null }) => {
    await this.request("PATCH", `/api/leads/${id}`, patch);
  };
  chat = (sessionId: string, text: string) =>
    this.request<ChatResult>("POST", "/api/chat", { sessionId, text });
  chatMessages = (sessionId: string, after: number) =>
    this.request<ChatPoll>("GET", `/api/chat/${sessionId}/messages?after=${after}`);
}

/** The GitHub Pages build (vite --mode demo) runs the agent in the browser instead of calling a server. */
export async function createApi(): Promise<Api> {
  if (import.meta.env.MODE === "demo") {
    const { createDemoApi } = await import("./demo-api.js");
    return createDemoApi();
  }
  return new HttpApi();
}
