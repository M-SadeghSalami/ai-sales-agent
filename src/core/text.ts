// Text helpers: everything that compares what a customer typed with products, order codes or
// phone numbers goes through these, so "USB C", "usb-c" and "Type-C" or "headphone" and
// "headphones" meet.

/** Lower-cases, straightens quotes and folds "USB C", "usb-c" and "type-c" into one word. */
export function normalize(text: string): string {
  return text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\u2018\u2019\u02bc]/g, "'")
    .replace(/\b(?:usb|type)[\s-]?c\b/g, "usbc")
    .replace(/\s+/g, " ")
    .trim();
}

const IRREGULAR: Record<string, string> = { mice: "mouse", batteries: "battery", accessories: "accessory" };

/** A rough English stem, enough for product words: "headphones" → "headphone", "watches" → "watch". */
export function stem(word: string): string {
  const irregular = IRREGULAR[word];
  if (irregular) return irregular;
  if (word.length > 4 && word.endsWith("ies")) return `${word.slice(0, -3)}y`;
  if (word.length > 4 && /(?:ch|sh|ss|x|z)es$/.test(word)) return word.slice(0, -2);
  if (word.length > 3 && word.endsWith("s") && !/(?:ss|us|is)$/.test(word)) return word.slice(0, -1);
  return word;
}

/** Words for matching, stemmed. */
export function tokens(text: string): string[] {
  return [
    ...new Set(
      normalize(text)
        .split(/[^\p{L}\p{N}]+/u)
        .filter(Boolean)
        .map(stem),
    ),
  ];
}

const digitsOf = (text: string) => text.replace(/\D/g, "");

/**
 * Returns a phone number in one shape, or null. Ten digits without a "+" (and 11 digits starting
 * with 1) are North American: "(202) 555-0143", "202.555.0143" and "+1 202 555 0143" all become
 * "+1 202-555-0143". Other numbers need their "+" country code: "+44 20 7946 0958" → "+442079460958".
 */
export function normalizePhone(raw: string): string | null {
  const trimmed = raw.trim();
  if (!/^[+\d\s().-]+$/.test(trimmed)) return null;
  const d = digitsOf(trimmed);
  const plus = trimmed.startsWith("+");
  const american = d.length === 11 && d.startsWith("1") ? d.slice(1) : d.length === 10 && !plus ? d : null;
  if (american && /^[2-9]/.test(american)) {
    return `+1 ${american.slice(0, 3)}-${american.slice(3, 6)}-${american.slice(6)}`;
  }
  if (plus && d.length >= 8 && d.length <= 15) return `+${d}`;
  return null;
}

/** Two numbers are the same phone when their last ten digits match. */
export function samePhone(a: string, b: string): boolean {
  const x = digitsOf(a);
  const y = digitsOf(b);
  return x.length >= 8 && y.length >= 8 && x.slice(-10) === y.slice(-10);
}

const AMERICAN_PHONE = /(?<![\d+])(?:\+?1[\s.-]?)?(?:\(\d{3}\)|\d{3})[\s.-]?\d{3}[\s.-]?\d{4}(?!\d)/;
const INTERNATIONAL_PHONE = /(?<![\d+])\+\d{1,3}(?:[\s.-]?\(?\d{1,4}\)?){2,5}(?!\d)/;

export function findPhone(text: string): string | null {
  // A number with a country code other than +1 is read whole, so its last ten digits are not
  // mistaken for a North American number.
  const international = text.match(INTERNATIONAL_PHONE)?.[0];
  if (international && !international.startsWith("+1")) return normalizePhone(international);
  const match = text.match(AMERICAN_PHONE);
  return match ? normalizePhone(match[0]) : null;
}

/**
 * Order codes look like AS-10234; customers also write "as10234", "AS 10234", "order #10234" or
 * "my order number is 10234".
 */
export function normalizeOrderCode(raw: string): string | null {
  const match = raw.toUpperCase().match(/(?:AS)?[\s-]*(\d{5})(?!\d)/);
  return match ? `AS-${match[1]}` : null;
}

export function findOrderCode(text: string): string | null {
  const withPrefix = text.toUpperCase().match(/\bAS[\s-]?\d{5}(?!\d)/);
  if (withPrefix) return normalizeOrderCode(withPrefix[0]);
  const afterWord = normalize(text).match(
    /\border\s*(?:number|no\.?|code|id)?\s*(?:is\s*)?[:#]?\s*#?(\d{5})(?!\d)/,
  );
  return afterWord?.[1] ? `AS-${afterWord[1]}` : null;
}

const numberFormat = new Intl.NumberFormat("en-US");
const dateFormat = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeZone: "America/New_York" });

export function formatNumber(n: number): string {
  return numberFormat.format(n);
}

/** US dollars: "$149", "$1,299", "$12.50". */
export function formatUsd(n: number): string {
  const cents = Number.isInteger(n) ? 0 : 2;
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: cents,
    maximumFractionDigits: cents,
  }).format(n);
}

/** A date like "Dec 19, 2026", in the shop's time zone. */
export function formatDate(iso: string): string {
  return dateFormat.format(new Date(iso));
}
