// Business events the agent and the dashboard raise. The server sends them to n8n or a CRM
// as signed webhooks; the browser demo only lists them.

export type AgentEventType = "lead.created" | "lead.updated" | "handoff.requested" | "agent.replied";

export interface AgentEvent {
  id: string;
  type: AgentEventType;
  createdAt: string;
  data: Record<string, unknown>;
}

export type DeliveryState = "pending" | "sent" | "failed" | "not_configured" | "demo";

export interface EventRecord {
  event: AgentEvent;
  delivery: DeliveryState;
  attempts: number;
  httpStatus?: number | undefined;
  error?: string | undefined;
}

export interface EventSink {
  emit(type: AgentEventType, data: Record<string, unknown>): void;
  recent(): EventRecord[];
}

export function newEvent(type: AgentEventType, data: Record<string, unknown>): AgentEvent {
  return { id: globalThis.crypto.randomUUID(), type, createdAt: new Date().toISOString(), data };
}

/** Keeps the last events in memory without sending them anywhere. */
export class EventLog implements EventSink {
  private readonly records: EventRecord[] = [];

  constructor(
    private readonly delivery: DeliveryState = "not_configured",
    private readonly max = 100,
  ) {}

  emit(type: AgentEventType, data: Record<string, unknown>): void {
    this.push({ event: newEvent(type, data), delivery: this.delivery, attempts: 0 });
  }

  push(record: EventRecord): void {
    this.records.push(record);
    if (this.records.length > this.max) this.records.shift();
  }

  recent(): EventRecord[] {
    return [...this.records].reverse();
  }
}
