import { describe, expect, it } from "vitest";
import { SampleCatalog } from "../src/core/catalog.js";
import { findName, parseBudget } from "../src/core/rules-model.js";
import {
  findOrderCode,
  findPhone,
  formatToman,
  normalizeFa,
  normalizeOrderCode,
  normalizePhone,
  tokens,
} from "../src/core/text.js";

describe("Persian text", () => {
  it("folds Arabic keyboard letters, digits and diacritics", () => {
    expect(normalizeFa("كيبورد مكانيكي ۸۷ كليد")).toBe(normalizeFa("کیبورد مکانیکی 87 کلید"));
    expect(normalizeFa("هَدفون")).toBe("هدفون");
    expect(normalizeFa("٣٤٥")).toBe("345");
  });

  it("matches half-space, space and joined spellings", () => {
    expect(tokens("بی‌سیم")).toEqual(expect.arrayContaining(["بی", "سیم", "بیسیم"]));
    expect(tokens("بی سیم")).toEqual(expect.arrayContaining(["بی", "سیم"]));
  });

  it("normalizes Iranian mobile numbers", () => {
    for (const raw of [
      "09121234567",
      "۰۹۱۲۱۲۳۴۵۶۷",
      "+989121234567",
      "0098 912 123 4567",
      "9121234567",
      "0912-123-4567",
    ]) {
      expect(normalizePhone(raw)).toBe("09121234567");
    }
    expect(normalizePhone("0212345678")).toBeNull();
    expect(findPhone("شماره‌ام ۰۹۱۲ ۱۲۳ ۴۵۶۷ است")).toBe("09121234567");
    expect(findPhone("کد ۱۲۳۴۵")).toBeNull();
  });

  it("finds order codes however they are typed", () => {
    expect(findOrderCode("سفارش as10234 کجاست")).toBe("AS-10234");
    expect(findOrderCode("سفارش AS-۱۰۲۳۴")).toBe("AS-10234");
    expect(findOrderCode("سفارش شماره ۱۰۲۳۴")).toBe("AS-10234");
    expect(findOrderCode("هدفون دارید؟")).toBeNull();
    expect(normalizeOrderCode("10234")).toBe("AS-10234");
  });

  it("formats Toman in Persian digits", () => {
    expect(formatToman(3_850_000)).toBe("۳٬۸۵۰٬۰۰۰ تومان");
  });

  it("reads budgets", () => {
    expect(parseBudget("هدفون زیر ۴ میلیون")).toBe(4_000_000);
    expect(parseBudget("تا ۲ و نیم میلیون")).toBe(2_500_000);
    expect(parseBudget("حداکثر ۸۰۰ هزار تومان")).toBe(800_000);
    expect(parseBudget("زیر ۲٫۵ میلیون")).toBe(2_500_000);
    expect(parseBudget("هدفون بی‌سیم")).toBeUndefined();
  });

  it("reads names", () => {
    expect(findName("اسمم سارا رضایی است، شماره‌ام ۰۹۱۲۱۲۳۴۵۶۷")).toBe("سارا رضایی");
    expect(findName("نام من: علی محمدی")).toBe("علی محمدی");
    expect(findName("من مریم هستم")).toBe("مریم");
    expect(findName("می‌خوام بخرمش. رضا کریمی هستم، ۰۹۱۳۴۵۶۷۸۹۰")).toBe("رضا کریمی");
    expect(findName("خیلی ممنون هستم")).toBeNull();
    expect(findName("هدفون دارید؟")).toBeNull();
  });
});

describe("sample catalog search", () => {
  const catalog = new SampleCatalog();
  const names = async (text: string, maxPrice?: number) =>
    (await catalog.searchProducts({ text, maxPrice })).map((p) => p.id);

  it("ranks the closest products first and respects the budget", async () => {
    const found = await names("هدفون بی‌سیم", 4_000_000);
    expect(found[0]).toBe("p-h7");
    expect(found).toContain("p-s2");
    // G5 is a هدفون under budget too, but wired: it must not show up for "بی‌سیم".
    expect(found).not.toContain("p-g5");
    expect(found).not.toContain("p-m3"); // a wireless mouse is not a headphone
  });

  it("understands Arabic-keyboard and English queries", async () => {
    expect(await names("كيبورد")).toEqual(["p-k8"]);
    expect(await names("powerbank")).toEqual(["p-p20"]);
  });

  it("finds type-c cables however 'type-c' is written", async () => {
    expect((await names("کابل شارژ تایپ‌سی"))[0]).toBe("p-cb1");
    expect((await names("کابل تایپ سی"))[0]).toBe("p-cb1");
  });

  it("returns nothing for unrelated text", async () => {
    expect(await names("بلیط هواپیما")).toEqual([]);
  });
});
