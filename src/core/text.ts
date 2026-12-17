// Persian text helpers: customers type with Persian, Arabic or English digits and with
// Arabic or Persian keyboards, so everything that compares text goes through normalizeFa.

const PERSIAN_DIGITS = "۰۱۲۳۴۵۶۷۸۹";
const ARABIC_DIGITS = "٠١٢٣٤٥٦٧٨٩";

export function toEnglishDigits(text: string): string {
  return text.replace(/[۰-۹٠-٩]/g, (d) => {
    const persian = PERSIAN_DIGITS.indexOf(d);
    return String(persian >= 0 ? persian : ARABIC_DIGITS.indexOf(d));
  });
}

export function toPersianDigits(text: string | number): string {
  return String(text).replace(/[0-9]/g, (d) => PERSIAN_DIGITS[Number(d)] ?? d);
}

/** Folds keyboard variants, diacritics and digits so two spellings of a word compare equal. */
export function normalizeFa(text: string, { joinZwnj = false } = {}): string {
  return toEnglishDigits(text.normalize("NFKC"))
    .replace(/[يى]/g, "ی")
    .replace(/ك/g, "ک")
    .replace(/[ۀة]/g, "ه")
    .replace(/[أإآ]/g, "ا")
    .replace(/[\u064B-\u065F\u0670\u0640]/g, "")
    .replace(/[\u200C\u200D]/g, joinZwnj ? "" : " ")
    .replace(/[\u200E\u200F]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Words for matching. A word written with a half-space (بی‌سیم) is kept both split and joined,
 * so "بی‌سیم", "بی سیم" and "بیسیم" all meet.
 */
export function tokens(text: string): string[] {
  const split = normalizeFa(text).split(/[^\p{L}\p{N}]+/u);
  const joined = normalizeFa(text, { joinZwnj: true }).split(/[^\p{L}\p{N}]+/u);
  return [...new Set([...split, ...joined])].filter(Boolean);
}

/** Returns an Iranian mobile number as 09xxxxxxxxx, or null. Accepts +98, 0098, spaces and dashes. */
export function normalizePhone(raw: string): string | null {
  let d = toEnglishDigits(raw).replace(/[\s\-().]/g, "");
  if (d.startsWith("+98")) d = `0${d.slice(3)}`;
  else if (d.startsWith("0098")) d = `0${d.slice(4)}`;
  else if (d.startsWith("98") && d.length === 12) d = `0${d.slice(2)}`;
  else if (d.startsWith("9") && d.length === 10) d = `0${d}`;
  return /^09\d{9}$/.test(d) ? d : null;
}

export function findPhone(text: string): string | null {
  const compact = toEnglishDigits(text).replace(/(?<=\d)[\s-](?=\d)/g, "");
  const match = compact.match(/(?:\+98|0098|0)?9\d{9}(?!\d)/);
  return match ? normalizePhone(match[0]) : null;
}

/** Order codes look like AS-10234; customers also write "as10234", "AS 10234" or Persian digits. */
export function normalizeOrderCode(raw: string): string | null {
  const match = toEnglishDigits(raw)
    .toUpperCase()
    .match(/(?:AS)?[\s-]*(\d{5})(?!\d)/);
  return match ? `AS-${match[1]}` : null;
}

export function findOrderCode(text: string): string | null {
  const t = toEnglishDigits(text).toUpperCase();
  const withPrefix = t.match(/AS[\s-]*\d{5}(?!\d)/);
  if (withPrefix) return normalizeOrderCode(withPrefix[0]);
  const afterWord = normalizeFa(text).match(/سفارش\s*(?:شماره|کد)?\s*:?\s*(\d{5})(?!\d)/);
  return afterWord?.[1] ? `AS-${afterWord[1]}` : null;
}

const numberFormat = new Intl.NumberFormat("fa-IR");
const dateFormat = new Intl.DateTimeFormat("fa-IR", { dateStyle: "medium", timeZone: "Asia/Tehran" });

export function formatNumber(n: number): string {
  return numberFormat.format(n);
}

export function formatToman(n: number): string {
  return `${formatNumber(n)} تومان`;
}

/** A date in the Persian (Jalali) calendar, e.g. ۲۶ آذر ۱۴۰۵. */
export function formatDate(iso: string): string {
  return dateFormat.format(new Date(iso));
}
