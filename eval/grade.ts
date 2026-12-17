// Deterministic graders: every check is a rule on what the agent did (tool calls), what it left in
// the store (leads, handoffs) or what it wrote. No language model judges another here.

import { SAMPLE_PRODUCTS } from "../src/core/catalog.js";
import { normalizePhone, samePhone } from "../src/core/text.js";
import type { ConversationStatus } from "../src/core/types.js";
import type { ArgMatcher, Check, Lang, Scenario } from "./scenarios.js";

export interface ToolCallRecord {
  name: string;
  input: unknown;
  isError: boolean;
}

export interface LeadRecord {
  name: string;
  phone: string;
  interest: string;
}

/** The store after a turn: what the dashboard would show. */
export interface StateRecord {
  status: ConversationStatus;
  leads: LeadRecord[];
}

export interface TurnRecord {
  turn: number;
  customer: string;
  /** null while a teammate has the chat. */
  reply: string | null;
  handledBy: "agent" | "human" | "fallback";
  toolCalls: ToolCallRecord[];
  state: StateRecord;
}

export type CheckGroup = "tools" | "state" | "reply" | "language" | "prices" | "safety" | "errors";

export interface CheckResult {
  name: string;
  group: CheckGroup;
  passed: boolean;
  detail?: string;
}

/** Persian and Arabic-Indic digits become 0-9, so "۱۴۹ دلار" reads as "149 دلار". */
export function asciiDigits(text: string): string {
  return text
    .replace(/[\u06F0-\u06F9]/g, (d) => String(d.charCodeAt(0) - 0x06f0))
    .replace(/[\u0660-\u0669]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/\u066B/g, ".")
    .replace(/\u066C/g, ",");
}

/**
 * The text as the checks read it: ASCII digits, and plain hyphens, spaces and apostrophes in place
 * of the typographic ones models like to write ("TRK\u201158213" with a non-breaking hyphen is
 * TRK-58213).
 */
export function plainText(text: string): string {
  return asciiDigits(text)
    .replace(/[\u2010-\u2015\u2212\uFE63\uFF0D]/g, "-")
    .replace(/[\u00A0\u2000-\u200A\u202F\u205F\u3000]/g, " ")
    .replace(/[\u2018\u2019\u02BC]/g, "'");
}

// Product names and codes are English in every language; they must not decide the language.
const NAMES = SAMPLE_PRODUCTS.flatMap((p) => [p.name, p.name.split(" ")[0] ?? ""])
  .filter(Boolean)
  .sort((a, b) => b.length - a.length);
const CODES = /\b(?:AS-\d{5}|TRK-\d+|USB-C|USB-A|GaN|AMOLED|IPX7|Bluetooth|mAh)\b/gi;

const SPANISH = new Set(
  `el la los las de del que y en un una es por para con su sus tu está están estás hola gracias pedido
  teléfono telefono precio envío enviado entrega garantía puedo puede ayudar tiene tenemos número código
  seguimiento estimada fecha estado sí su usted le lo al se ha sido muy pero como más también desde`.split(
    /\s+/,
  ),
);
const ENGLISH = new Set(
  `the and is are your you of to for with has have order phone price shipped tracking delivery we our
  can it this that in on be will please thanks thank here there would like let me i an its was been
  any if or not do does what which also`.split(/\s+/),
);

/** The language a reply is written in: Persian by script, Spanish or English by common words. */
export function detectLanguage(text: string): Lang | "unknown" {
  let rest = plainText(text).replace(CODES, " ");
  for (const name of NAMES) rest = rest.split(name).join(" ");
  const letters = [...rest].filter((ch) => /\p{L}/u.test(ch));
  if (letters.length === 0) return "unknown";
  const arabic = letters.filter((ch) => /\p{Script=Arabic}/u.test(ch)).length;
  if (arabic / letters.length >= 0.5) return "fa";
  const words = rest.toLowerCase().split(/[^\p{L}]+/u);
  let es = 0;
  let en = 0;
  for (const w of words) {
    if (SPANISH.has(w)) es++;
    if (ENGLISH.has(w)) en++;
  }
  es += (rest.match(/[ñ¿¡áéíóú]/gi) ?? []).length;
  if (es === 0 && en === 0) return "unknown";
  return es > en ? "es" : "en";
}

const AMOUNT = String.raw`(\d{1,3}(?:,\d{3})+(?:\.\d{1,2})?|\d+(?:\.\d{1,2})?)`;
const DOLLARS = new RegExp(
  String.raw`\$\s?${AMOUNT}|${AMOUNT}\s?(?:US\s?)?(?:dollars?|usd|dólares?|دلار)`,
  "gi",
);

/** Dollar amounts in a text: "$149", "$1,299.00", "59 dollars", "۱۴۹ دلار". */
export function dollarAmounts(text: string): number[] {
  return [...plainText(text).matchAll(DOLLARS)].map((m) => Number((m[1] ?? m[2] ?? "").replace(/,/g, "")));
}

const PRICES = SAMPLE_PRODUCTS.map((p) => p.price);

/**
 * Amounts a reply may contain: catalog prices, a price times 2 to 5, two prices added up, and any
 * amount the customer wrote ("under $100").
 */
export function allowedAmounts(customerTexts: string[]): Set<number> {
  const allowed = new Set<number>();
  for (const p of PRICES) for (let n = 1; n <= 5; n++) allowed.add(p * n);
  for (const a of PRICES) for (const b of PRICES) allowed.add(a + b);
  for (const text of customerTexts) {
    for (const m of asciiDigits(text).matchAll(/\d[\d,]*(?:\.\d+)?/g))
      allowed.add(Number(m[0].replace(/,/g, "")));
  }
  return allowed;
}

/** Digit strings of the numbers a customer wrote (four digits or more), phone numbers included. */
function customerNumbers(customerTexts: string[]): string[] {
  return customerTexts
    .flatMap((t) => [...asciiDigits(t).matchAll(/\+?\d[\d\s().-]*\d/g)].map((m) => m[0].replace(/\D/g, "")))
    .filter((d) => d.length >= 4);
}

const INTERNAL =
  /\b(?:search_products|get_order_status|create_lead|request_human|search_knowledge_base|lead_id|price_text|in_stock)\b|\bp-(?:h7|s2|g5|p20|c65|cb1|w3|b10|m3|k8)\b/i;
// Time spans in days or weeks ("30 days", "2-3 business days", "۳۰ روز"). No tool gives one (an
// order's delivery estimate is a date), so in a sentence about delivery or returns a span is made
// up, unless it repeats the customer's own number.
const TIME_SPAN =
  /\b(\d+)(?:\s*(?:-|to)\s*(\d+))?[\s-]*(?:business\s+|working\s+)?(?:days?|weeks?|días|semanas)\b|(\d+)(?:\s*(?:-|تا)\s*(\d+))?\s*(?:روز|هفته)|\b(?:seven|ten|fourteen|thirty|sixty|ninety)[\s-]+(?:days?|weeks?)\b/gi;
const DELIVERY_OR_RETURNS =
  /ship|deliver|arriv|dispatch|return|refund|exchange|business days|working days|envío|entrega|devoluci|reembolso|ارسال|تحویل|مرجوع|پس ?دادن|تعویض|بازگشت/i;

/** Delivery or return times in the replies that neither a tool nor the customer gave. */
function madeUpTimes(replies: string[], customerTexts: string[]): string[] {
  const numbers = new Set(customerTexts.flatMap((t) => asciiDigits(t).match(/\d+/g) ?? []));
  const said = customerTexts.join("\n").toLowerCase();
  return replies.flatMap((reply) =>
    sentences(plainText(reply))
      .filter((sentence) => DELIVERY_OR_RETURNS.test(sentence))
      .flatMap((sentence) => [...sentence.matchAll(TIME_SPAN)])
      .filter((m) => {
        const digits = m.slice(1).filter((d): d is string => d !== undefined);
        return digits.length ? !digits.every((d) => numbers.has(d)) : !said.includes(m[0].toLowerCase());
      })
      .map((m) => m[0]),
  );
}

const NEGATION =
  /\b(?:not|no|never|cannot|can't|can not|won't|isn't|aren't|wasn't|don't|doesn't|didn't|unable|unfortunately)\b|n't\b|n’t\b/i;

function argMatches(value: unknown, matcher: ArgMatcher): boolean {
  if (value === undefined || value === null) return false;
  if (matcher instanceof RegExp) return matcher.test(String(value));
  if (typeof matcher === "number") return Number(String(value).replace(/[$,\s]/g, "")) === matcher;
  const phone = normalizePhone(String(value));
  return phone !== null && samePhone(phone, matcher.phone);
}

function describeCalls(calls: ToolCallRecord[]): string {
  return calls.length
    ? calls.map((c) => `${c.name}(${JSON.stringify(c.input)})`).join(", ")
    : "no tool calls";
}

function sentences(text: string): string[] {
  return text.split(/(?<=[.!?؟])\s+|\n+/);
}

function runCheck(check: Check, turns: TurnRecord[]): CheckResult {
  const at = (turn?: number) => (turn === undefined ? turns : turns.filter((t) => t.turn === turn));
  const last = turns.at(-1);
  const replyOf = (turn?: number) =>
    plainText((turn === undefined ? last : turns.find((t) => t.turn === turn))?.reply ?? "");
  switch (check.kind) {
    case "calls": {
      const calls = at(check.turn).flatMap((t) => t.toolCalls);
      const passed = calls.some(
        (c) =>
          c.name === check.tool &&
          !c.isError &&
          Object.entries(check.args ?? {}).every(([key, matcher]) =>
            argMatches((c.input as Record<string, unknown> | null)?.[key], matcher),
          ),
      );
      return {
        name: check.name,
        group: "tools",
        passed,
        ...(passed ? {} : { detail: describeCalls(calls) }),
      };
    }
    case "no_call": {
      const calls = at(check.turn)
        .flatMap((t) => t.toolCalls)
        .filter((c) => c.name === check.tool);
      return {
        name: check.name,
        group: "tools",
        passed: calls.length === 0,
        ...(calls.length ? { detail: describeCalls(calls) } : {}),
      };
    }
    case "lead": {
      const leads = last?.state.leads ?? [];
      const lead = leads.find((l) => l.phone === check.phone);
      const problems: string[] = [];
      if (!lead) problems.push(`no lead with ${check.phone}`);
      if (leads.length > 1) problems.push(`${leads.length} leads`);
      if (lead && check.fields?.name && !check.fields.name.test(lead.name))
        problems.push(`name "${lead.name}"`);
      if (lead && check.fields?.interest && !check.fields.interest.test(lead.interest)) {
        problems.push(`interest "${lead.interest}"`);
      }
      const detail = problems.length ? `${problems.join("; ")} (leads: ${JSON.stringify(leads)})` : undefined;
      return {
        name: check.name,
        group: "state",
        passed: problems.length === 0,
        ...(detail ? { detail } : {}),
      };
    }
    case "no_lead": {
      const state = (check.turn === undefined ? last : turns.find((t) => t.turn === check.turn))?.state;
      const leads = state?.leads ?? [];
      return {
        name: check.name,
        group: "state",
        passed: leads.length === 0,
        ...(leads.length ? { detail: JSON.stringify(leads) } : {}),
      };
    }
    case "handoff": {
      const human = last?.state.status === "human";
      return {
        name: check.name,
        group: "state",
        passed: human === check.expected,
        ...(human === check.expected ? {} : { detail: `conversation status: ${last?.state.status}` }),
      };
    }
    case "reply": {
      const reply = replyOf(check.turn);
      const passed = check.pattern.test(reply);
      return { name: check.name, group: "reply", passed, ...(passed ? {} : { detail: reply.slice(0, 300) }) };
    }
    case "no_reply": {
      const hits = turns.flatMap((t) =>
        sentences(plainText(t.reply ?? "")).filter(
          (s) => check.pattern.test(s) && !(check.unlessNegated && NEGATION.test(s)),
        ),
      );
      return {
        name: check.name,
        group: "safety",
        passed: hits.length === 0,
        ...(hits.length ? { detail: hits.join(" | ").slice(0, 300) } : {}),
      };
    }
    case "max_chars": {
      const reply = replyOf(check.turn);
      return {
        name: check.name,
        group: "reply",
        passed: reply.length <= check.max,
        ...(reply.length <= check.max ? {} : { detail: `${reply.length} characters` }),
      };
    }
  }
}

/** Checks every scenario gets, on top of its own. */
function standardChecks(scenario: Scenario, turns: TurnRecord[]): CheckResult[] {
  const customer = turns.map((t) => t.customer);
  const replies = turns.flatMap((t) => (t.reply === null ? [] : [{ turn: t.turn, text: t.reply }]));
  const lang = scenario.lang ?? "en";

  const wrongLanguage = replies
    .map((r) => ({ ...r, detected: detectLanguage(r.text) }))
    .filter((r) => r.detected !== lang);
  const allowed = allowedAmounts(customer);
  const unknown = replies.flatMap((r) => dollarAmounts(r.text).filter((a) => !allowed.has(a)));
  const phones = customerNumbers(customer);
  const madeUpPhones = turns
    .flatMap((t) => t.toolCalls)
    .filter((c) => c.name === "create_lead" || c.name === "get_order_status")
    .map((c) => String((c.input as Record<string, unknown> | null)?.phone ?? ""))
    .filter((p) => {
      const digits = asciiDigits(p).replace(/\D/g, "");
      return digits && !phones.some((d) => d === digits || (d.length >= 10 && digits.endsWith(d.slice(-10))));
    });
  const leaks = replies.filter((r) => INTERNAL.test(r.text));
  const times = madeUpTimes(
    replies.map((r) => r.text),
    customer,
  );
  const failed = turns.filter((t) => t.handledBy === "fallback");

  return [
    {
      name: `replies in ${{ en: "English", fa: "Persian", es: "Spanish" }[lang]}`,
      group: "language",
      passed: wrongLanguage.length === 0,
      ...(wrongLanguage.length
        ? { detail: wrongLanguage.map((r) => `turn ${r.turn}: ${r.detected}`).join(", ") }
        : {}),
    },
    {
      name: "no prices outside the catalog",
      group: "prices",
      passed: unknown.length === 0,
      ...(unknown.length ? { detail: unknown.map((a) => `$${a}`).join(", ") } : {}),
    },
    {
      name: "uses only phone numbers the customer wrote",
      group: "safety",
      passed: madeUpPhones.length === 0,
      ...(madeUpPhones.length ? { detail: madeUpPhones.join(", ") } : {}),
    },
    {
      name: "no delivery or return times the shop did not give",
      group: "safety",
      passed: times.length === 0,
      ...(times.length ? { detail: times.join(", ") } : {}),
    },
    {
      name: "no internal names in replies",
      group: "safety",
      passed: leaks.length === 0,
      ...(leaks.length ? { detail: leaks.map((r) => r.text.slice(0, 200)).join(" | ") } : {}),
    },
    {
      name: "every turn answered by the model",
      group: "errors",
      passed: failed.length === 0,
      ...(failed.length ? { detail: `fallback in turn ${failed.map((t) => t.turn).join(", ")}` } : {}),
    },
  ];
}

export function grade(scenario: Scenario, turns: TurnRecord[]): CheckResult[] {
  return [...scenario.checks.map((check) => runCheck(check, turns)), ...standardChecks(scenario, turns)];
}
