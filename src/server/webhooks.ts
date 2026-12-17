import { createHmac } from "node:crypto";
import type { Logger } from "../core/agent.js";
import { type AgentEventType, type EventRecord, type EventSink, newEvent } from "../core/events.js";

/** GitHub-style signature: `sha256=` + hex HMAC of the exact request body. */
export function sign(secret: string, body: string): string {
  return `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`;
}

export interface WebhookOptions {
  url?: string | undefined;
  secret?: string | undefined;
  fetchImpl?: typeof fetch;
  attempts?: number;
  backoffMs?: number;
  timeoutMs?: number;
  log?: Logger;
}

/**
 * Sends each event to one URL (an n8n Webhook node, a CRM, Zapier...) as JSON, signed with
 * HMAC-SHA256 when a secret is set. Delivery never blocks or breaks a customer's chat: it runs
 * in the background with retries, and the last 100 deliveries are kept for the dashboard.
 */
export class WebhookNotifier implements EventSink {
  private readonly records: EventRecord[] = [];
  private readonly inFlight = new Set<Promise<void>>();
  private readonly fetchImpl: typeof fetch;

  constructor(private readonly options: WebhookOptions = {}) {
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  emit(type: AgentEventType, data: Record<string, unknown>): void {
    const record: EventRecord = {
      event: newEvent(type, data),
      delivery: this.options.url ? "pending" : "not_configured",
      attempts: 0,
    };
    this.records.push(record);
    if (this.records.length > 100) this.records.shift();
    if (!this.options.url) return;
    const delivery = this.deliver(record, this.options.url).finally(() => this.inFlight.delete(delivery));
    this.inFlight.add(delivery);
  }

  recent(): EventRecord[] {
    return [...this.records].reverse();
  }

  /** Waits for deliveries in progress (tests, graceful shutdown). */
  async flush(): Promise<void> {
    await Promise.allSettled([...this.inFlight]);
  }

  private async deliver(record: EventRecord, url: string): Promise<void> {
    const { secret, attempts = 3, backoffMs = 1000, timeoutMs = 10_000, log } = this.options;
    const body = JSON.stringify(record.event);
    const headers: Record<string, string> = {
      "content-type": "application/json",
      "user-agent": "ai-sales-agent",
      "x-event-id": record.event.id,
      "x-event-type": record.event.type,
    };
    if (secret) headers["x-signature-256"] = sign(secret, body);

    for (let attempt = 1; attempt <= attempts; attempt++) {
      record.attempts = attempt;
      try {
        const res = await this.fetchImpl(url, {
          method: "POST",
          headers,
          body,
          signal: AbortSignal.timeout(timeoutMs),
        });
        record.httpStatus = res.status;
        if (res.ok) {
          record.delivery = "sent";
          record.error = undefined;
          return;
        }
        record.error = `HTTP ${res.status}`;
        // A 4xx other than 408/429 will not get better by retrying.
        if (res.status < 500 && res.status !== 408 && res.status !== 429) break;
      } catch (error) {
        record.error = error instanceof Error ? error.message : String(error);
      }
      if (attempt < attempts) await new Promise((r) => setTimeout(r, backoffMs * 4 ** (attempt - 1)));
    }
    record.delivery = "failed";
    log?.warn(
      { eventId: record.event.id, type: record.event.type, error: record.error },
      "webhook delivery failed",
    );
  }
}
