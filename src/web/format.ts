import type { DeliveryState } from "../core/events.js";
import type { Channel, ConversationStatus, LeadStatus } from "../core/types.js";

export const TOOL_LABELS: Record<string, string> = {
  search_products: "Product search",
  get_order_status: "Order lookup",
  create_lead: "New sales lead",
  request_human: "Human handoff",
  search_knowledge_base: "Document search",
};

export const STATUS_LABELS: Record<ConversationStatus, string> = {
  bot: "Agent",
  human: "Teammate",
  closed: "Closed",
};

export const LEAD_LABELS: Record<LeadStatus, string> = {
  new: "New",
  contacted: "Contacted",
  qualified: "Qualified",
  won: "Won",
  lost: "Lost",
};

export const CHANNEL_LABELS: Record<Channel, string> = {
  web: "Website",
  telegram: "Telegram",
  bale: "Bale",
};

export const EVENT_LABELS: Record<string, string> = {
  "lead.created": "New lead",
  "lead.updated": "Lead updated",
  "handoff.requested": "Handoff",
  "agent.replied": "Agent reply",
};

export const DELIVERY_LABELS: Record<DeliveryState, string> = {
  pending: "Queued",
  sent: "Sent",
  failed: "Failed",
  not_configured: "No webhook set",
  demo: "Demo",
};

const time = new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit" });
const relative = new Intl.RelativeTimeFormat("en", { numeric: "auto" });
const number = new Intl.NumberFormat("en-US");
const percent = new Intl.NumberFormat("en-US", { style: "percent", maximumFractionDigits: 0 });

export const formatTime = (iso: string) => time.format(new Date(iso));
export const formatNumber = (n: number) => number.format(n);
export const formatPercent = (n: number) => percent.format(n);

/** "1 product", "3 products"; "1 reply", "2 replies" with the plural given. */
export const plural = (n: number, one: string, many = `${one}s`) =>
  `${formatNumber(n)} ${n === 1 ? one : many}`;

export function timeAgo(iso: string | null): string {
  if (!iso) return "";
  const seconds = Math.round((new Date(iso).getTime() - Date.now()) / 1000);
  if (Math.abs(seconds) < 45) return "just now";
  const minutes = Math.round(seconds / 60);
  if (Math.abs(minutes) < 60) return relative.format(minutes, "minute");
  const hours = Math.round(minutes / 60);
  if (Math.abs(hours) < 24) return relative.format(hours, "hour");
  return relative.format(Math.round(hours / 24), "day");
}

/** "Sarah Miller" → "SM". */
export function initials(name: string | null): string {
  const letters = (name ?? "")
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((word) => [...word][0] ?? "")
    .join("");
  return letters.toUpperCase() || "?";
}

/** One line about what a tool returned, for the transcript. */
export function toolSummary(name: string, output: unknown, isError: boolean): string {
  const o = (output ?? {}) as Record<string, unknown>;
  if (isError) return `Error: ${String(o.details ?? o.error ?? "unknown")}`;
  switch (name) {
    case "search_products":
      return Number(o.count) > 0 ? `${plural(Number(o.count), "product")} found` : "No products found";
    case "get_order_status":
      return o.found
        ? `Order ${String(o.order_code)}: ${String(o.status_text)}`
        : "No order with these details";
    case "create_lead":
      return o.updated ? `Lead #${String(o.lead_id)} updated` : `Lead #${String(o.lead_id)} created`;
    case "request_human":
      return "Handed to a teammate";
    case "search_knowledge_base":
      return "Answer from the shop's documents";
    default:
      return "Done";
  }
}
