import type { ChatModel, ModelMessage, ModelReply, ModelRequest, ToolResult } from "./llm.js";
import { findOrderCode, findPhone, formatUsd, normalize, tokens } from "./text.js";

// A deterministic stand-in for a language model. It picks tools with simple English keyword
// rules and writes replies from templates, so the whole system (tools, CRM, handoff, webhooks,
// dashboard) runs and can be demonstrated and tested without an API key. It is not meant to be
// smart: anything it doesn't recognise becomes a product search.

/** The message as space-separated lower-case words, padded so phrases match whole words only. */
const plain = (text: string) =>
  ` ${normalize(text)
    .replace(/[^\p{L}\p{N}']+/gu, " ")
    .trim()} `;
const phrases = (...list: string[]) => list.map((p) => plain(p).trim());

const HUMAN = phrases(
  "human",
  "real person",
  "a person",
  "live person",
  "someone",
  "somebody",
  "representative",
  "operator",
  "live agent",
  "real agent",
  "human agent",
  "customer service",
  "customer support",
  "complaint",
  "complain",
  "refund",
  "cancel my order",
  "cancel the order",
  "cancel order",
  "return my",
  "return it",
  "return this",
  "send it back",
);
const TRACK = phrases(
  "track my",
  "track an order",
  "track order",
  "track the order",
  "tracking number",
  "tracking code",
  "where is my order",
  "where's my order",
  "wheres my order",
  "order status",
  "status of my order",
  "my package",
  "my parcel",
  "my shipment",
  "my delivery",
  "check my order",
  "check on my order",
);
const BUY = phrases(
  "buy",
  "purchase",
  "place an order",
  "place my order",
  "want to order",
  "like to order",
  "i'll take",
  "i will take",
  "get a quote",
  "quote",
  "call me",
  "call me back",
  "contact me",
);
const POLICY = phrases(
  "warranty",
  "guarantee",
  "shipping cost",
  "shipping fee",
  "delivery fee",
  "shipping time",
  "delivery time",
  "how long does shipping",
  "how long does delivery",
  "payment method",
  "payment methods",
  "payment options",
  "cash on delivery",
  "pay on delivery",
  "opening hours",
  "business hours",
  "return policy",
  "returns policy",
);
const GREETING = phrases(
  "hi there",
  "hello there",
  "good morning",
  "good afternoon",
  "good evening",
  "greetings",
  "hello",
  "hey",
  "hi",
);
// Small talk that may follow a greeting without asking for anything.
const PLEASANTRIES = phrases(
  "how are you doing",
  "how are you",
  "how's it going",
  "how is it going",
  "today",
);
const THANKS = phrases(
  "thank you",
  "many thanks",
  "much appreciated",
  "appreciate it",
  "thanks",
  "thx",
  "ty",
  "cheers",
);
const FILLER = phrases(
  "so much",
  "a lot",
  "for your help",
  "for the help",
  "that's all",
  "very much",
  "great",
  "perfect",
  "awesome",
  "ok",
  "okay",
  "again",
  "bye",
  "goodbye",
  "see you",
  "have a nice day",
  "have a good day",
  "have a great day",
);
const GOODBYE = phrases(
  "bye",
  "goodbye",
  "see you",
  "have a nice day",
  "have a good day",
  "have a great day",
);

// "Yes" to an offer to bring in a teammate.
const AFFIRM = phrases(
  "yes",
  "yeah",
  "yep",
  "yup",
  "sure",
  "please",
  "please do",
  "yes please",
  "go ahead",
  "that would be great",
  "that'd be great",
);

// Phrases this model writes, so it can tell what it asked for in its previous reply.
const ASKED_FOR_ORDER = ["order code", "phone number you used for the order"];
const ASKED_FOR_CONTACT = [
  "your name and phone number",
  "send your name as well",
  "your phone number as well",
];
const ASKED_FOR_NAME = "please send your name";
const OFFERED_TEAMMATE = "connect you with a teammate";
// "Thank you, Pat Lee! To register your request, please send your phone number as well."
const NAME_IN_REPLY = /^Thank you, (.+)! To register your request/;

const has = (text: string, list: string[]) => {
  const t = plain(text);
  return list.some((p) => t.includes(` ${p} `));
};

const startsWithAny = (text: string, list: string[]) => {
  const t = plain(text);
  return list.some((p) => t.startsWith(` ${p} `));
};

/** The words left once the given phrases are taken out. */
const remainder = (text: string, list: string[]) => {
  let t = plain(text);
  for (const p of [...list].sort((a, b) => b.length - a.length)) t = t.replaceAll(` ${p} `, " ");
  return t.split(" ").filter(Boolean);
};

// Words that can follow "I'm" or "this is" without being a name.
const NOT_NAMES = new Set(
  `a an the not just so very really also still here there back new fine good great ok okay sure
  ready happy glad sorry interested looking trying wondering hoping calling writing asking thinking
  waiting planning buying going curious keen after from in at on with about into done able unable
  available home out over afraid aware certain confused unsure worried excited returning for to of
  by as if when because how why where who no yes too quite pretty rather all both each every some
  any much more most less such your you me my his her their our it its it's that that's this what
  what's which here's there's let's and or but cell call`.split(/\s+/),
);
// Words that end a name: "I'm Sarah and my number is…", "Sarah Miller from Boston".
const NAME_STOP = new Set(
  "and my number phone mobile is from here at by with to the please thanks thank i i'm i'd i'll but or".split(
    " ",
  ),
);

const titleCase = (word: string) =>
  word === word.toLowerCase() ? word.charAt(0).toUpperCase() + word.slice(1) : word;

function takeName(rest: string): string | null {
  const words: string[] = [];
  for (const raw of rest.trim().split(/\s+/)) {
    const word = raw.replace(/[.,!?;:)]+$/, "");
    if (!/^\p{L}[\p{L}'-]*$/u.test(word) || NAME_STOP.has(word.toLowerCase())) break;
    words.push(titleCase(word));
    if (raw !== word || words.length === 3) break; // punctuation ends the name
  }
  const name = words.join(" ");
  return name.length >= 2 ? name : null;
}

export function findName(text: string): string | null {
  const t = text.replace(/[\u2018\u2019]/g, "'");
  const marked = t.match(/\b(?:my name is|my name's|name\s*:)\s*(.+)/i);
  if (marked?.[1]) return takeName(marked[1]);
  // "I'm Sarah", "I am Sarah Miller", "This is Alex": unless it reads like "I'm looking for…".
  for (const m of t.matchAll(/(?:^|[\s.,!?;])(?:i'm|im|i am|this is)\s+(.+)/gi)) {
    const rest = m[1] ?? "";
    const first =
      rest
        .trim()
        .split(/\s+/)[0]
        ?.replace(/[.,!?;:]+$/, "")
        .toLowerCase() ?? "";
    if (NOT_NAMES.has(first) || (first.endsWith("ing") && first.length > 5)) continue;
    const name = takeName(rest);
    if (name) return name;
  }
  return null;
}

/** After "please send your name", a short reply such as "Sam Lee, 202-555-0111" is the name itself. */
function bareName(text: string): string | null {
  // Other numbers than a phone number ("under $40") mean this is not a name.
  if (/\d/.test(text.replace(/\d[\d\s().+-]{6,}\d/g, ""))) return null;
  const words = text
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[^\p{L}'-]+/gu, " ")
    .split(" ")
    .filter((w) => /\p{L}/u.test(w));
  if (words.length === 0 || words.length > 3) return null;
  const real = (w: string) =>
    /^\p{L}[\p{L}'-]*$/u.test(w) && !NOT_NAMES.has(w.toLowerCase()) && !NAME_STOP.has(w.toLowerCase());
  if (!words.every(real) || has(text, [...GREETING, ...THANKS, ...FILLER, ...AFFIRM])) return null;
  return words.map(titleCase).join(" ");
}

/** "under $150", "less than 80 dollars", "up to $1,299", "budget is $2.5k", "$90 max" → dollars. */
export function parseBudget(text: string): number | undefined {
  const t = normalize(text);
  const amount = String.raw`\$?\s*(\d[\d,]*(?:\.\d+)?)\s*(?:(k|thousand)\b)?`;
  const before = t.match(
    new RegExp(
      String.raw`\b(?:under|below|less than|cheaper than|up to|at most|no more than|max(?:imum)?|within|budget(?: is| of)?|around|about)\s*(?:of\s*)?${amount}`,
    ),
  );
  const after = t.match(
    /\$\s*(\d[\d,]*(?:\.\d+)?)\s*(?:(k|thousand)\b)?\s*(?:or less|max|maximum|tops|budget)\b/,
  );
  const m = before ?? after;
  if (!m?.[1]) return undefined;
  let n = Number.parseFloat(m[1].replace(/,/g, ""));
  if (m[2]) n *= 1000;
  return Number.isFinite(n) && n > 0 ? Math.round(n) : undefined;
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
  readonly label = "Rule-based (no language model)";
  private counter = 0;

  async reply(request: ModelRequest): Promise<ModelReply> {
    const last = request.messages.at(-1);
    if (last?.role === "tool") return this.say(this.afterTools(last.results, request.messages));
    if (last?.role !== "user") return this.say("Hi! How can I help you?");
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
      return this.call("request_human", { reason: "The customer asked to talk to a person" });
    }
    if (
      previous.includes(OFFERED_TEAMMATE) &&
      has(text, AFFIRM) &&
      remainder(text, [...AFFIRM, ...THANKS, ...FILLER]).length === 0
    ) {
      return this.call("request_human", { reason: "The customer accepted the offer to talk to a person" });
    }

    const askedForOrder = ASKED_FOR_ORDER.some((p) => previous.includes(p));
    const code = findOrderCode(text) ?? (askedForOrder ? findOrderCode(recent) : null);
    const phone = findPhone(text);
    if (code || (askedForOrder && phone) || has(text, TRACK)) {
      const orderPhone = phone ?? (askedForOrder ? findPhone(recent) : null);
      if (code && orderPhone) return this.call("get_order_status", { order_code: code, phone: orderPhone });
      if (code)
        return this.say(`To look up order ${code}, please send the phone number you used for the order.`);
      return this.say(
        "Please send your order code (like AS-10234) and the phone number you used for the order.",
      );
    }

    const askedForContact = ASKED_FOR_CONTACT.some((p) => previous.includes(p));
    // A bare "Sam Lee" counts as a name only when we asked for one, or next to a phone number.
    const bare = previous.includes(ASKED_FOR_NAME) || phone ? bareName(text) : null;
    const name =
      findName(text) ??
      bare ??
      (askedForContact ? (previous.match(NAME_IN_REPLY)?.[1] ?? findName(recent)) : null);
    // A phone number on its own (outside an order question) is a request to be called back.
    if (has(text, BUY) || phone || (askedForContact && name)) {
      const contactPhone = phone ?? (askedForContact ? findPhone(recent) : null);
      if (name && contactPhone) {
        return this.call("create_lead", {
          name,
          phone: contactPhone,
          interest: guessInterest(history),
        });
      }
      if (contactPhone)
        return this.say("Thank you! To register your request, please send your name as well.");
      if (name) {
        return this.say(
          `Thank you, ${name}! To register your request, please send your phone number as well.`,
        );
      }
      const product = wantedProduct(history);
      return this.say(
        product
          ? `Great choice! To register your request for the ${product}, please send your name and phone number.`
          : "Sure! To register your purchase request, please send your name and phone number.",
      );
    }

    if (has(text, POLICY) && can("search_knowledge_base")) {
      return this.call("search_knowledge_base", { question: text });
    }

    if (startsWithAny(text, GREETING) && remainder(text, [...GREETING, ...PLEASANTRIES]).length === 0) {
      const howAreYou = has(text, PLEASANTRIES) ? " I'm doing well, thank you." : "";
      return this.say(
        `Hi!${howAreYou} Welcome to our shop. I can search our products for you, check on an order or register a purchase request.`,
      );
    }
    const smallTalk = remainder(text, [...THANKS, ...GREETING, ...FILLER]);
    if (smallTalk.length === 0 && has(text, GOODBYE)) {
      return this.say(
        has(text, THANKS) ? "You're welcome! Have a great day." : "Thanks for stopping by. Have a great day!",
      );
    }
    if (has(text, THANKS) && smallTalk.length <= 1) {
      return this.say("You're welcome! Let me know if there's anything else I can help with.");
    }
    if (smallTalk.length === 0) {
      return plain(text).trim()
        ? this.say("Alright! If there's anything else I can help with, just let me know.")
        : this.say("Sorry, I didn't catch that. Could you tell me a bit more about what you need?");
    }

    const maxPrice = parseBudget(text);
    return this.call("search_products", maxPrice ? { query: text, max_price: maxPrice } : { query: text });
  }

  private afterTools(results: ToolResult[], history: ModelMessage[]): string {
    const asked = history.at(-2);
    const inputs = new Map<string, unknown>();
    if (asked?.role === "assistant") for (const c of asked.toolCalls) inputs.set(c.id, c.input);
    const text = results.map((r) => describe(r, inputs.get(r.callId))).join("\n\n");
    const lastUser = userTexts(history).at(-1) ?? "";
    return startsWithAny(lastUser, GREETING) ? `Hi! ${text}` : text;
  }
}

const ORDER_SENTENCE: Record<string, string> = {
  processing: "is being prepared",
  shipped: "has shipped",
  delivered: "was delivered",
  cancelled: "was cancelled",
};

function describe(result: ToolResult, input: unknown): string {
  const data = parse(result.content);
  if (result.isError) {
    if (String(data.details ?? "").includes("phone")) {
      return "That phone number doesn't look right. Please send it like (202) 555-0143.";
    }
    return "Sorry, that didn't work just now. If you like, I can connect you with a teammate.";
  }
  switch (result.name) {
    case "search_products": {
      const products = (data.products ?? []) as ProductOut[];
      if (products.length === 0) {
        const budget = Number((input as { max_price?: unknown } | undefined)?.max_price);
        return budget > 0
          ? `Sorry, I couldn't find anything like that for ${formatUsd(budget)} or less. You could try a higher budget, or I can connect you with a teammate.`
          : "Sorry, I couldn't find anything like that in our shop. I can help with our products, your orders and purchase requests, or connect you with a teammate.";
      }
      const lines = products
        .slice(0, 3)
        .map(
          (p) =>
            `• ${p.name}: ${p.price_text}${p.in_stock ? "" : " (currently out of stock)"}, ${p.warranty_months}-month warranty`,
        );
      return `Here's what I found:\n${lines.join("\n")}\nIf you'd like to buy one, send your name and phone number and our sales team will call you back.`;
    }
    case "get_order_status": {
      if (!data.found) {
        return "I couldn't find an order with that code and phone number. Please send the order code and the phone number you used for the order again.";
      }
      const status = String(data.status);
      const parts = [
        `Order ${data.order_code} ${ORDER_SENTENCE[status] ?? `is ${String(data.status_text).toLowerCase()}`}.`,
      ];
      if (data.carrier) {
        parts.push(
          `Carrier: ${data.carrier}${data.tracking_code ? `, tracking code ${data.tracking_code}` : ""}.`,
        );
      }
      if (data.estimated_delivery_text && status !== "delivered" && status !== "cancelled") {
        parts.push(`Estimated delivery: ${data.estimated_delivery_text}.`);
      }
      return parts.join(" ");
    }
    case "create_lead":
      return data.updated
        ? "Your request has been updated; our sales team will contact you shortly."
        : "Thank you! Your request is registered, and our sales team will contact you shortly.";
    case "request_human":
      return "I've passed your message to a teammate; they'll reply right here shortly.";
    case "search_knowledge_base": {
      const sources = (data.sources ?? []) as Array<{ title: string }>;
      const answer = String(data.answer ?? "");
      return sources[0] ? `${answer}\n(Source: ${sources[0].title})` : answer;
    }
    default:
      return "Done.";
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

// Words in product names too common to tell products apart ("USB-C to USB-C Cable").
const COMMON = new Set(["to", "of", "and", "the", "for", "with", "in", "on"]);
const telling = (word: string) => word.length >= 2 && /\p{L}/u.test(word) && !COMMON.has(word);

/** What the customer wrote since the last product search, and that search's products. */
function sinceLastSearch(history: ModelMessage[]): { said: string[]; products: ProductOut[]; asked: string } {
  const said: string[] = [];
  for (let i = history.length - 1; i >= 0; i--) {
    const m = history[i];
    if (m?.role === "user") said.unshift(m.text);
    if (m?.role !== "tool") continue;
    const search = m.results.find((r) => r.name === "search_products" && !r.isError);
    if (!search) continue;
    // The message that led to the search: "Do you have wireless headphones under $150?"
    const asked = userTexts(history.slice(0, i)).at(-1) ?? "";
    return { said, products: (parse(search.content).products ?? []) as ProductOut[], asked };
  }
  return { said, products: [], asked: "" };
}

/** "I'll take the H7" after a search → "H7 Wireless Noise-Cancelling Headphones". */
function wantedProduct(history: ModelMessage[]): string | null {
  const { said, products } = sinceLastSearch(history);
  const words = new Set(said.flatMap((t) => tokens(t)));
  const named = products.find((p) => tokens(p.name).some((w) => telling(w) && words.has(w)));
  if (named) return named.name;
  // "I'll take it" after a search with one result; not "I want the W3" after a search for speakers.
  const otherModel = [...words].some((w) => /\p{L}/u.test(w) && /\d/.test(w));
  return products.length === 1 && products[0] && !otherModel ? products[0].name : null;
}

/**
 * What the customer wants, for the lead: a product they picked from the last search, or their own
 * words, trimmed ("I'd like to buy a W3" → "Buy a W3"), or the question that led to the last search.
 */
function guessInterest(history: ModelMessage[]): string {
  const product = wantedProduct(history);
  if (product) return `Buy ${product}`;
  const wish =
    userTexts(history)
      .filter((t) => has(t, BUY))
      .at(-1) ?? sinceLastSearch(history).asked;
  const sentence = (wish.split(/[.!?\n]/)[0] ?? "")
    .replace(/^\s*(?:hi|hello|hey)\b[\s,!]*/i, "")
    .replace(/^(?:actually|ok|okay|so|well|then)\b[\s,]*/i, "")
    .replace(
      /^(?:i[\u2019']?d like to|i would like to|i want to|i wanna|i[\u2019']?m looking to|can i|could i|please)\s+/i,
      "",
    )
    .trim();
  return sentence.length >= 2
    ? (sentence.charAt(0).toUpperCase() + sentence.slice(1)).slice(0, 120)
    : "Call back request";
}
