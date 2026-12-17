import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import type { ModelMessage } from "../core/llm.js";
import {
  emptyLeadCounts,
  type LeadPatch,
  type NewLead,
  type NewMessage,
  NotFoundError,
  type Store,
} from "../core/store.js";
import type {
  Channel,
  Conversation,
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

const SCHEMA = `
PRAGMA journal_mode = WAL;
PRAGMA busy_timeout = 5000;
PRAGMA foreign_keys = ON;
CREATE TABLE IF NOT EXISTS customers (
  id INTEGER PRIMARY KEY,
  channel TEXT NOT NULL,
  external_id TEXT NOT NULL,
  name TEXT,
  phone TEXT,
  created_at TEXT NOT NULL,
  UNIQUE (channel, external_id)
);
CREATE TABLE IF NOT EXISTS conversations (
  id INTEGER PRIMARY KEY,
  customer_id INTEGER NOT NULL REFERENCES customers (id),
  channel TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('bot', 'human', 'closed')),
  handoff_reason TEXT,
  handed_off_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS conversations_by_customer ON conversations (customer_id, channel, id);
CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY,
  conversation_id INTEGER NOT NULL REFERENCES conversations (id),
  role TEXT NOT NULL CHECK (role IN ('customer', 'agent', 'human', 'tool')),
  text TEXT NOT NULL,
  model TEXT,
  tool TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS messages_by_conversation ON messages (conversation_id, id);
-- The model-facing history, one row per message, only ever appended to.
CREATE TABLE IF NOT EXISTS model_messages (
  id INTEGER PRIMARY KEY,
  conversation_id INTEGER NOT NULL REFERENCES conversations (id),
  body TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS model_messages_by_conversation ON model_messages (conversation_id, id);
CREATE TABLE IF NOT EXISTS leads (
  id INTEGER PRIMARY KEY,
  customer_id INTEGER NOT NULL REFERENCES customers (id),
  conversation_id INTEGER REFERENCES conversations (id),
  name TEXT NOT NULL,
  phone TEXT NOT NULL,
  interest TEXT NOT NULL,
  notes TEXT,
  status TEXT NOT NULL CHECK (status IN ('new', 'contacted', 'qualified', 'won', 'lost')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS leads_by_customer ON leads (customer_id, status);
`;

type Row = Record<string, SQLInputValue>;

const now = () => new Date().toISOString();
const str = (v: SQLInputValue | undefined) => (v === null || v === undefined ? null : String(v));

function toCustomer(r: Row): Customer {
  return {
    id: Number(r.id),
    channel: r.channel as Channel,
    externalId: String(r.external_id),
    name: str(r.name),
    phone: str(r.phone),
    createdAt: String(r.created_at),
  };
}

function toConversation(r: Row): Conversation {
  return {
    id: Number(r.id),
    customerId: Number(r.customer_id),
    channel: r.channel as Channel,
    status: r.status as ConversationStatus,
    handoffReason: str(r.handoff_reason),
    handedOffAt: str(r.handed_off_at),
    createdAt: String(r.created_at),
    updatedAt: String(r.updated_at),
  };
}

function toSummary(r: Row): ConversationSummary {
  return {
    ...toConversation(r),
    customerName: str(r.customer_name),
    customerPhone: str(r.customer_phone),
    lastMessage: str(r.last_message),
    lastMessageRole: (str(r.last_message_role) as MessageRole | null) ?? null,
    lastMessageAt: str(r.last_message_at),
  };
}

function toMessage(r: Row): Message {
  return {
    id: Number(r.id),
    conversationId: Number(r.conversation_id),
    role: r.role as MessageRole,
    text: String(r.text),
    model: str(r.model),
    tool: r.tool ? JSON.parse(String(r.tool)) : null,
    createdAt: String(r.created_at),
  };
}

function toLead(r: Row): Lead {
  return {
    id: Number(r.id),
    customerId: Number(r.customer_id),
    conversationId: r.conversation_id === null ? null : Number(r.conversation_id),
    name: String(r.name),
    phone: String(r.phone),
    interest: String(r.interest),
    notes: str(r.notes),
    status: r.status as LeadStatus,
    createdAt: String(r.created_at),
    updatedAt: String(r.updated_at),
  };
}

const SUMMARY_SELECT = `
SELECT c.*, cu.name AS customer_name, cu.phone AS customer_phone,
  m.text AS last_message, m.role AS last_message_role, m.created_at AS last_message_at
FROM conversations c
JOIN customers cu ON cu.id = c.customer_id
LEFT JOIN messages m ON m.id = (
  SELECT id FROM messages WHERE conversation_id = c.id AND role != 'tool' ORDER BY id DESC LIMIT 1
)`;

/** SQLite through Node's built-in node:sqlite: no native build step, one file, WAL mode. */
export class SqliteStore implements Store {
  private readonly db: DatabaseSync;

  constructor(path: string) {
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    this.db.exec(SCHEMA);
  }

  close(): void {
    this.db.close();
  }

  private get(sql: string, ...params: SQLInputValue[]): Row | undefined {
    return this.db.prepare(sql).get(...params) as Row | undefined;
  }

  private all(sql: string, ...params: SQLInputValue[]): Row[] {
    return this.db.prepare(sql).all(...params) as Row[];
  }

  async upsertCustomer(input: {
    channel: Channel;
    externalId: string;
    name?: string | null;
  }): Promise<Customer> {
    const row = this.get(
      `INSERT INTO customers (channel, external_id, name, created_at) VALUES (?, ?, ?, ?)
       ON CONFLICT (channel, external_id) DO UPDATE SET name = COALESCE(customers.name, excluded.name)
       RETURNING *`,
      input.channel,
      input.externalId,
      input.name ?? null,
      now(),
    );
    return toCustomer(row as Row);
  }

  async getCustomer(id: number): Promise<Customer | null> {
    const row = this.get("SELECT * FROM customers WHERE id = ?", id);
    return row ? toCustomer(row) : null;
  }

  async findCustomer(channel: Channel, externalId: string): Promise<Customer | null> {
    const row = this.get(
      "SELECT * FROM customers WHERE channel = ? AND external_id = ?",
      channel,
      externalId,
    );
    return row ? toCustomer(row) : null;
  }

  async updateCustomer(id: number, patch: { name?: string; phone?: string }): Promise<Customer> {
    const row = this.get(
      "UPDATE customers SET name = COALESCE(?, name), phone = COALESCE(?, phone) WHERE id = ? RETURNING *",
      patch.name ?? null,
      patch.phone ?? null,
      id,
    );
    if (!row) throw new NotFoundError("customer", id);
    return toCustomer(row);
  }

  async activeConversation(customerId: number, channel: Channel): Promise<Conversation> {
    const open = this.get(
      "SELECT * FROM conversations WHERE customer_id = ? AND channel = ? AND status != 'closed' ORDER BY id DESC LIMIT 1",
      customerId,
      channel,
    );
    if (open) return toConversation(open);
    const t = now();
    const row = this.get(
      `INSERT INTO conversations (customer_id, channel, status, created_at, updated_at)
       VALUES (?, ?, 'bot', ?, ?) RETURNING *`,
      customerId,
      channel,
      t,
      t,
    );
    return toConversation(row as Row);
  }

  async getConversation(id: number): Promise<ConversationSummary | null> {
    const row = this.get(`${SUMMARY_SELECT} WHERE c.id = ?`, id);
    return row ? toSummary(row) : null;
  }

  async latestConversation(customerId: number, channel: Channel): Promise<ConversationSummary | null> {
    const row = this.get(
      `${SUMMARY_SELECT} WHERE c.customer_id = ? AND c.channel = ? ORDER BY c.id DESC LIMIT 1`,
      customerId,
      channel,
    );
    return row ? toSummary(row) : null;
  }

  async listConversations(
    options: { status?: ConversationStatus; limit?: number } = {},
  ): Promise<ConversationSummary[]> {
    return this.all(
      `${SUMMARY_SELECT} WHERE (? IS NULL OR c.status = ?) ORDER BY c.updated_at DESC, c.id DESC LIMIT ?`,
      options.status ?? null,
      options.status ?? null,
      options.limit ?? 100,
    ).map(toSummary);
  }

  async setConversationStatus(
    id: number,
    status: ConversationStatus,
    reason?: string | null,
  ): Promise<Conversation> {
    const t = now();
    const human = status === "human" ? 1 : 0;
    const row = this.get(
      `UPDATE conversations SET
         status = ?,
         handoff_reason = CASE WHEN ? THEN COALESCE(?, handoff_reason) ELSE handoff_reason END,
         handed_off_at = CASE WHEN ? THEN COALESCE(handed_off_at, ?) ELSE handed_off_at END,
         updated_at = ?
       WHERE id = ? RETURNING *`,
      status,
      human,
      reason ?? null,
      human,
      t,
      t,
      id,
    );
    if (!row) throw new NotFoundError("conversation", id);
    return toConversation(row);
  }

  async loadModelState(conversationId: number): Promise<ModelMessage[]> {
    return this.all(
      "SELECT body FROM model_messages WHERE conversation_id = ? ORDER BY id",
      conversationId,
    ).map((r) => JSON.parse(String(r.body)) as ModelMessage);
  }

  async appendModelState(conversationId: number, messages: ModelMessage[]): Promise<void> {
    const insert = this.db.prepare("INSERT INTO model_messages (conversation_id, body) VALUES (?, ?)");
    this.db.exec("BEGIN");
    try {
      for (const m of messages) insert.run(conversationId, JSON.stringify(m));
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  async addMessage(input: NewMessage): Promise<Message> {
    const t = now();
    const row = this.get(
      `INSERT INTO messages (conversation_id, role, text, model, tool, created_at)
       VALUES (?, ?, ?, ?, ?, ?) RETURNING *`,
      input.conversationId,
      input.role,
      input.text,
      input.model ?? null,
      input.tool ? JSON.stringify(input.tool) : null,
      t,
    );
    this.db.prepare("UPDATE conversations SET updated_at = ? WHERE id = ?").run(t, input.conversationId);
    return toMessage(row as Row);
  }

  async listMessages(conversationId: number, options: { afterId?: number } = {}): Promise<Message[]> {
    return this.all(
      "SELECT * FROM messages WHERE conversation_id = ? AND id > ? ORDER BY id",
      conversationId,
      options.afterId ?? 0,
    ).map(toMessage);
  }

  async createLead(input: NewLead): Promise<Lead> {
    const t = now();
    const row = this.get(
      `INSERT INTO leads (customer_id, conversation_id, name, phone, interest, notes, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 'new', ?, ?) RETURNING *`,
      input.customerId,
      input.conversationId,
      input.name,
      input.phone,
      input.interest,
      input.notes ?? null,
      t,
      t,
    );
    return toLead(row as Row);
  }

  async updateLead(id: number, patch: LeadPatch): Promise<Lead> {
    const current = this.get("SELECT * FROM leads WHERE id = ?", id);
    if (!current) throw new NotFoundError("lead", id);
    const lead = {
      ...toLead(current),
      ...Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined)),
    };
    const row = this.get(
      `UPDATE leads SET name = ?, phone = ?, interest = ?, notes = ?, status = ?, updated_at = ?
       WHERE id = ? RETURNING *`,
      lead.name,
      lead.phone,
      lead.interest,
      lead.notes,
      lead.status,
      now(),
      id,
    );
    return toLead(row as Row);
  }

  async getLead(id: number): Promise<LeadView | null> {
    const row = this.get(
      "SELECT l.*, cu.channel AS channel FROM leads l JOIN customers cu ON cu.id = l.customer_id WHERE l.id = ?",
      id,
    );
    return row ? { ...toLead(row), channel: row.channel as Channel } : null;
  }

  async findOpenLead(customerId: number): Promise<Lead | null> {
    const row = this.get(
      `SELECT * FROM leads WHERE customer_id = ? AND status IN ('new', 'contacted', 'qualified')
       ORDER BY id DESC LIMIT 1`,
      customerId,
    );
    return row ? toLead(row) : null;
  }

  async listLeads(options: { status?: LeadStatus } = {}): Promise<LeadView[]> {
    return this.all(
      `SELECT l.*, cu.channel AS channel FROM leads l JOIN customers cu ON cu.id = l.customer_id
       WHERE (? IS NULL OR l.status = ?) ORDER BY l.updated_at DESC, l.id DESC`,
      options.status ?? null,
      options.status ?? null,
    ).map((r) => ({ ...toLead(r), channel: r.channel as Channel }));
  }

  async stats(): Promise<Stats> {
    const c = this.get(
      `SELECT COUNT(*) AS total,
         SUM(status != 'closed') AS open,
         SUM(status = 'human') AS waiting,
         SUM(handed_off_at IS NOT NULL) AS handed_off
       FROM conversations`,
    ) as Row;
    const m = this.get(
      `SELECT SUM(role = 'agent') AS agent, SUM(role = 'human') AS human FROM messages`,
    ) as Row;
    const leadsByStatus = emptyLeadCounts();
    let leads = 0;
    for (const r of this.all("SELECT status, COUNT(*) AS n FROM leads GROUP BY status")) {
      leadsByStatus[r.status as LeadStatus] = Number(r.n);
      leads += Number(r.n);
    }
    const toolCalls: Record<string, number> = {};
    let failedToolCalls = 0;
    for (const r of this.all(
      `SELECT json_extract(tool, '$.name') AS name, COUNT(*) AS n,
         SUM(json_extract(tool, '$.isError') = 1) AS failed
       FROM messages WHERE role = 'tool' GROUP BY name`,
    )) {
      toolCalls[String(r.name)] = Number(r.n);
      failedToolCalls += Number(r.failed ?? 0);
    }
    const total = Number(c.total ?? 0);
    return {
      conversations: total,
      openConversations: Number(c.open ?? 0),
      waitingForHuman: Number(c.waiting ?? 0),
      automationRate: total === 0 ? 1 : (total - Number(c.handed_off ?? 0)) / total,
      leads,
      leadsByStatus,
      agentReplies: Number(m.agent ?? 0),
      humanReplies: Number(m.human ?? 0),
      toolCalls,
      failedToolCalls,
    };
  }
}
