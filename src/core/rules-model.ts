import type { ChatModel, ModelMessage, ModelReply, ModelRequest, ToolResult } from "./llm.js";
import { findOrderCode, findPhone, normalizeFa, tokens, toPersianDigits } from "./text.js";

// A deterministic stand-in for a language model. It picks tools with simple Persian keyword
// rules and writes replies from templates, so the whole system (tools, CRM, handoff, webhooks,
// dashboard) runs and can be demonstrated and tested without an API key. It is not meant to be
// smart: anything it doesn't recognise becomes a product search.

const squash = (s: string) => normalizeFa(s, { joinZwnj: true }).replace(/\s+/g, "");
const phrases = (...list: string[]) => list.map(squash);

const HUMAN = phrases(
  "اپراتور",
  "کارشناس",
  "با یک نفر",
  "با یه نفر",
  "آدم واقعی",
  "انسان",
  "شکایت",
  "مرجوع",
  "پس بدم",
  "پس بگیرید",
  "لغو سفارش",
  "کنسل",
);
const TRACK = phrases("پیگیری", "رهگیری", "کجاست", "وضعیت سفارش", "سفارشم", "مرسوله", "بسته ام");
const BUY = phrases(
  "بخرم",
  "بخریم",
  "خریدش",
  "سفارش بدم",
  "سفارش بدهم",
  "ثبت سفارش",
  "میخوام بگیرم",
  "پیش فاکتور",
  "تماس بگیرید",
  "زنگ بزنید",
  "میخرم",
);
const POLICY = phrases(
  "گارانتی",
  "ضمانت",
  "هزینه ارسال",
  "زمان ارسال",
  "روش پرداخت",
  "پرداخت در محل",
  "ساعت کاری",
);
const GREETING = phrases("سلام", "درود", "وقت بخیر", "روز بخیر", "hi", "hello");
const THANKS = phrases("ممنون", "مرسی", "سپاس", "تشکر", "دستت درد نکنه");

// Phrases this model writes, so it can tell what it asked for in its previous reply.
const ASKED_FOR_ORDER = ["کد سفارش", "شماره‌ی موبایلی را که با آن سفارش"];
const ASKED_FOR_CONTACT = ["نام و شماره‌ی موبایل", "نامتان را هم", "شماره‌ی موبایلتان را هم"];

const has = (text: string, list: string[]) => {
  const t = squash(text);
  return list.some((p) => t.includes(p));
};

const startsWithAny = (text: string, list: string[]) => {
  const t = squash(text);
  return list.some((p) => t.startsWith(p));
};

/** What is left of the message once the given phrases and punctuation are removed. */
const remainder = (text: string, list: string[]) => {
  let t = squash(text).replace(/[^\p{L}\p{N}]/gu, "");
  for (const p of list) t = t.replaceAll(p, "");
  return t;
};

const NOT_NAMES = new Set(
  "خیلی واقعا ممنون متشکر منتظر خوشحال راضی ناراضی مشتری شما دنبال مطمئن موافق مخالف آماده اینجا الان فقط هم یه یک تون".split(
    " ",
  ),
);

export function findName(text: string): string | null {
  const t = normalizeFa(text);
  const stop = /\s*(?:[،,.!?؟:\n]|\d|$|\sو\s|\sشماره|\sهستم|\sهست|\sاست|\sمیباشد|\sمی باشد)/;
  const marked = t.match(/(?:اسمم|اسم من|نامم|نام من)\s*(?::)?\s*(.+)/);
  let name = marked?.[1]?.split(stop)[0]?.trim();
  if (!name) name = t.match(/(?:^|\s)من\s+([^\s\d،,.]+(?:\s+[^\s\d،,.]+)?)\s+هستم/)?.[1]?.trim();
  // "رضا کریمی هستم": a two-word clause before هستم, unless it reads like "خیلی ممنون هستم".
  if (!name) {
    const clause = t.match(/(?:^|[.!?؟،,]\s*)([^\s\d،,.!?؟]+\s+[^\s\d،,.!?؟]+)\s+هستم/)?.[1];
    if (clause && !clause.split(/\s+/).some((w) => NOT_NAMES.has(w))) name = clause;
  }
  if (!name) return null;
  name = name.split(/\s+/).slice(0, 3).join(" ");
  return name.length >= 2 ? name : null;
}

export function parseBudget(text: string): number | undefined {
  const t = normalizeFa(text).replace(/٫/g, ".");
  const m = t.match(
    /(?:زیر|تا|حداکثر|کمتر از|حدود|بودجه م?|بودجه ام)\s*(\d+(?:\.\d+)?)\s*(میلیون|هزار|تومان|تومن)?(\s*و\s*نیم)?/,
  );
  if (!m?.[1]) return undefined;
  let n = Number.parseFloat(m[1]);
  const unit = m[2];
  if (unit === "میلیون" || (!unit && n < 1000)) n *= 1_000_000;
  else if (unit === "هزار") n *= 1_000;
  if (m[3]) n += unit === "هزار" ? 500 : 500_000;
  return Math.round(n);
}

interface ProductOut {
  name: string;
  price_text: string;
  in_stock: boolean;
  warranty_months: number;
}

function parse(content: string): Record<string, unknown> {
  try {
    return JSON.parse(content) as Record<string, unknown>;
  } catch {
    return {};
  }
}

export class RulesModel implements ChatModel {
  readonly provider = "rules";
  readonly label = "قاعده‌محور (بدون مدل زبانی)";
  private counter = 0;

  async reply(request: ModelRequest): Promise<ModelReply> {
    const last = request.messages.at(-1);
    if (last?.role === "tool") return this.say(this.afterTools(last.results, request.messages));
    if (last?.role !== "user") return this.say("سلام! چطور می‌توانم کمکتان کنم؟");
    return this.route(last.text, request);
  }

  private say(text: string): ModelReply {
    return { text, toolCalls: [], stop: "end", model: "rules" };
  }

  private call(name: string, input: Record<string, unknown>): ModelReply {
    this.counter += 1;
    return {
      text: "",
      toolCalls: [{ id: `rules-${this.counter}`, name, input }],
      stop: "tool_use",
      model: "rules",
    };
  }

  private route(text: string, request: ModelRequest): ModelReply {
    const history = request.messages;
    const previous = lastAssistantText(history);
    const recent = userTexts(history).slice(-4).join("\n");
    const can = (tool: string) => request.tools.some((t) => t.name === tool);

    if (has(text, HUMAN)) {
      return this.call("request_human", { reason: "مشتری خواست با یک همکار صحبت کند" });
    }

    const askedForOrder = ASKED_FOR_ORDER.some((p) => previous.includes(p));
    const code = findOrderCode(text) ?? (askedForOrder ? findOrderCode(recent) : null);
    const phone = findPhone(text);
    if (code || (askedForOrder && phone) || has(text, TRACK)) {
      const orderPhone = phone ?? (askedForOrder ? findPhone(recent) : null);
      if (code && orderPhone) return this.call("get_order_status", { order_code: code, phone: orderPhone });
      if (code) {
        return this.say(`برای پیگیری سفارش ${code}، لطفاً شماره‌ی موبایلی را که با آن سفارش داده‌اید بفرستید.`);
      }
      return this.say("لطفاً کد سفارش (مثل AS-10234) و شماره‌ی موبایلی را که با آن سفارش داده‌اید بفرستید.");
    }

    const askedForContact = ASKED_FOR_CONTACT.some((p) => previous.includes(p));
    const name = findName(text) ?? (askedForContact ? findName(recent) : null);
    if (has(text, BUY) || (askedForContact && (phone || name))) {
      const contactPhone = phone ?? (askedForContact ? findPhone(recent) : null);
      if (name && contactPhone) {
        return this.call("create_lead", {
          name,
          phone: contactPhone,
          interest: guessInterest(text, history),
        });
      }
      if (contactPhone) return this.say("ممنون! برای ثبت درخواست، لطفاً نامتان را هم بنویسید.");
      if (name) return this.say(`ممنون ${name}! برای ثبت درخواست، لطفاً شماره‌ی موبایلتان را هم بفرستید.`);
      return this.say("حتماً! برای ثبت درخواست خرید، لطفاً نام و شماره‌ی موبایلتان را بفرستید.");
    }

    if (has(text, POLICY) && can("search_knowledge_base")) {
      return this.call("search_knowledge_base", { question: text });
    }

    if (startsWithAny(text, GREETING) && remainder(text, GREETING) === "") {
      return this.say(
        "سلام! به فروشگاه خوش آمدید. می‌توانم محصولات را برایتان جست‌وجو کنم، سفارشتان را پیگیری کنم یا درخواست خریدتان را ثبت کنم.",
      );
    }
    if (has(text, THANKS) && remainder(text, [...THANKS, ...GREETING]).length <= 12) {
      return this.say("خواهش می‌کنم! اگر سؤال دیگری داشتید، در خدمتم.");
    }

    const maxPrice = parseBudget(text);
    return this.call("search_products", maxPrice ? { query: text, max_price: maxPrice } : { query: text });
  }

  private afterTools(results: ToolResult[], history: ModelMessage[]): string {
    const text = results.map((r) => describe(r)).join("\n\n");
    const lastUser = userTexts(history).at(-1) ?? "";
    return startsWithAny(lastUser, GREETING) ? `سلام! ${text}` : text;
  }
}

function describe(result: ToolResult): string {
  const data = parse(result.content);
  if (result.isError) {
    if (String(data.details ?? "").includes("phone")) {
      return "شماره‌ی موبایل درست به نظر نمی‌رسد. لطفاً آن را به شکل ۰۹۱۲۱۲۳۴۵۶۷ بفرستید.";
    }
    return "متأسفانه الان این کار انجام نشد. اگر بخواهید، شما را به یکی از همکارانم وصل می‌کنم.";
  }
  switch (result.name) {
    case "search_products": {
      const products = (data.products ?? []) as ProductOut[];
      if (products.length === 0) {
        return "متأسفانه کالایی با این مشخصات پیدا نکردم. می‌توانید آن را طور دیگری توضیح بدهید، یا اگر بخواهید شما را به یکی از همکارانم وصل می‌کنم.";
      }
      const lines = products
        .slice(0, 3)
        .map(
          (p) =>
            `• ${p.name}: ${p.price_text}${p.in_stock ? "" : " (فعلاً ناموجود)"}، گارانتی ${toPersianDigits(p.warranty_months)} ماهه`,
        );
      return `این‌ها را پیدا کردم:\n${lines.join("\n")}\nاگر خواستید یکی را بخرید، نام و شماره‌ی موبایلتان را بفرستید تا همکاران فروش با شما تماس بگیرند.`;
    }
    case "get_order_status": {
      if (!data.found) {
        return "سفارشی با این کد و شماره پیدا نکردم. لطفاً کد سفارش و شماره‌ی موبایلی را که با آن سفارش داده‌اید دوباره بفرستید.";
      }
      const parts = [`سفارش ${data.order_code}: ${data.status_text}.`];
      if (data.carrier) {
        parts.push(
          `روش ارسال: ${data.carrier}${data.tracking_code ? `، کد رهگیری ${data.tracking_code}` : ""}.`,
        );
      }
      if (data.estimated_delivery_text && data.status !== "delivered" && data.status !== "cancelled") {
        parts.push(`زمان تقریبی تحویل: ${data.estimated_delivery_text}.`);
      }
      return parts.join(" ");
    }
    case "create_lead":
      return data.updated
        ? "درخواستتان به‌روز شد؛ همکاران فروش به‌زودی با شما تماس می‌گیرند."
        : "ممنون! درخواستتان ثبت شد و همکاران فروش به‌زودی با شما تماس می‌گیرند.";
    case "request_human":
      return "پیامتان را به یکی از همکارانم دادم؛ به‌زودی همین‌جا جوابتان را می‌دهد.";
    case "search_knowledge_base": {
      const sources = (data.sources ?? []) as Array<{ title: string }>;
      const answer = String(data.answer ?? "");
      return sources[0] ? `${answer}\n(منبع: ${sources[0].title})` : answer;
    }
    default:
      return "انجام شد.";
  }
}

function userTexts(history: ModelMessage[]): string[] {
  return history.flatMap((m) => (m.role === "user" ? [m.text] : []));
}

function lastAssistantText(history: ModelMessage[]): string {
  for (let i = history.length - 1; i >= 0; i--) {
    const m = history[i];
    if (m?.role === "assistant" && m.text) return m.text;
  }
  return "";
}

/** "Buy H7" → the full product name from the last search the customer saw. */
function guessInterest(text: string, history: ModelMessage[]): string {
  const words = new Set(tokens(text));
  for (let i = history.length - 1; i >= 0; i--) {
    const m = history[i];
    if (m?.role !== "tool") continue;
    for (const r of m.results) {
      if (r.name !== "search_products" || r.isError) continue;
      const products = (parse(r.content).products ?? []) as ProductOut[];
      const named = products.find((p) => tokens(p.name).some((w) => w.length >= 2 && words.has(w)));
      if (named) return `خرید ${named.name}`;
      if (products.length === 1 && products[0]) return `خرید ${products[0].name}`;
    }
  }
  const sentence = text.split(/[.!؟?\n]/)[0]?.trim() ?? "";
  return sentence.length >= 2 ? sentence.slice(0, 120) : "درخواست خرید";
}
