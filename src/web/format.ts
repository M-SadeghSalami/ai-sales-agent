import type { DeliveryState } from "../core/events.js";
import type { Channel, ConversationStatus, LeadStatus } from "../core/types.js";

export const TOOL_LABELS: Record<string, string> = {
  search_products: "جست‌وجوی محصول",
  get_order_status: "پیگیری سفارش",
  create_lead: "ثبت سرنخ فروش",
  request_human: "ارجاع به همکار",
  search_knowledge_base: "جست‌وجو در اسناد",
};

export const STATUS_LABELS: Record<ConversationStatus, string> = {
  bot: "ایجنت",
  human: "همکار",
  closed: "بسته",
};

export const LEAD_LABELS: Record<LeadStatus, string> = {
  new: "جدید",
  contacted: "تماس گرفته شد",
  qualified: "مشتری جدی",
  won: "خرید کرد",
  lost: "منصرف شد",
};

export const CHANNEL_LABELS: Record<Channel, string> = {
  web: "وب‌سایت",
  telegram: "تلگرام",
  bale: "بله",
};

export const EVENT_LABELS: Record<string, string> = {
  "lead.created": "سرنخ جدید",
  "lead.updated": "به‌روزرسانی سرنخ",
  "handoff.requested": "ارجاع به همکار",
  "agent.replied": "پاسخ ایجنت",
};

export const DELIVERY_LABELS: Record<DeliveryState, string> = {
  pending: "در صف",
  sent: "ارسال شد",
  failed: "ناموفق",
  not_configured: "وبهوک تنظیم نشده",
  demo: "نسخه‌ی نمایشی",
};

const time = new Intl.DateTimeFormat("fa-IR", { hour: "2-digit", minute: "2-digit" });
const relative = new Intl.RelativeTimeFormat("fa", { numeric: "auto" });
const number = new Intl.NumberFormat("fa-IR");
const percent = new Intl.NumberFormat("fa-IR", { style: "percent", maximumFractionDigits: 0 });

export const formatTime = (iso: string) => time.format(new Date(iso));
export const formatNumber = (n: number) => number.format(n);
export const formatPercent = (n: number) => percent.format(n);

export function timeAgo(iso: string | null): string {
  if (!iso) return "";
  const seconds = Math.round((new Date(iso).getTime() - Date.now()) / 1000);
  if (Math.abs(seconds) < 45) return "همین حالا";
  const minutes = Math.round(seconds / 60);
  if (Math.abs(minutes) < 60) return relative.format(minutes, "minute");
  const hours = Math.round(minutes / 60);
  if (Math.abs(hours) < 24) return relative.format(hours, "hour");
  return relative.format(Math.round(hours / 24), "day");
}

export function initials(name: string | null): string {
  return name?.trim()[0] ?? "؟";
}

/** One line about what a tool returned, for the transcript. */
export function toolSummary(name: string, output: unknown, isError: boolean): string {
  const o = (output ?? {}) as Record<string, unknown>;
  if (isError) return `خطا: ${String(o.details ?? o.error ?? "نامشخص")}`;
  switch (name) {
    case "search_products":
      return Number(o.count) > 0 ? `${formatNumber(Number(o.count))} محصول پیدا شد` : "محصولی پیدا نشد";
    case "get_order_status":
      return o.found
        ? `سفارش ${String(o.order_code)}: ${String(o.status_text)}`
        : "سفارشی با این مشخصات نبود";
    case "create_lead":
      return o.updated
        ? `سرنخ #${formatNumber(Number(o.lead_id))} به‌روز شد`
        : `سرنخ #${formatNumber(Number(o.lead_id))} ثبت شد`;
    case "request_human":
      return "گفت‌وگو به همکار سپرده شد";
    case "search_knowledge_base":
      return "پاسخ از اسناد فروشگاه";
    default:
      return "انجام شد";
  }
}
