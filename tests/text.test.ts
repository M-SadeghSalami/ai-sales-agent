import { describe, expect, it } from "vitest";
import { SampleCatalog } from "../src/core/catalog.js";
import { findName, parseBudget } from "../src/core/rules-model.js";
import {
  findOrderCode,
  findPhone,
  formatDate,
  formatUsd,
  normalize,
  normalizeOrderCode,
  normalizePhone,
  samePhone,
  stem,
  tokens,
} from "../src/core/text.js";

describe("English text", () => {
  it("folds case, curly quotes and USB-C spellings", () => {
    for (const raw of ["USB C", "usb-c", "Type-C", "typec", "USB-C"]) {
      expect(normalize(raw)).toBe("usbc");
    }
    expect(normalize("I\u2019m  Looking")).toBe("i'm looking");
  });

  it("matches singular and plural forms", () => {
    expect(tokens("Headphones")).toEqual(["headphone"]);
    expect(tokens("mice")).toEqual(["mouse"]);
    expect(stem("watches")).toBe("watch");
    expect(stem("batteries")).toBe("battery");
    expect(stem("glass")).toBe("glass");
    expect(stem("status")).toBe("status");
  });

  it("normalizes phone numbers", () => {
    for (const raw of [
      "+1 202-555-0143",
      "(202) 555-0143",
      "2025550143",
      "202.555.0143",
      "1 202 555 0143",
      "+1 (202) 555-0143",
    ]) {
      expect(normalizePhone(raw)).toBe("+1 202-555-0143");
    }
    expect(normalizePhone("+44 20 7946 0958")).toBe("+442079460958");
    expect(normalizePhone("+31 6 1234 567")).toBe("+3161234567"); // ten digits, but not +1
    expect(normalizePhone("555-0143")).toBeNull(); // no area code
    expect(normalizePhone("(012) 555-0143")).toBeNull(); // area codes don't start with 0 or 1
    expect(normalizePhone("call me")).toBeNull();
    expect(findPhone("You can reach me at (202) 555-0143, thanks")).toBe("+1 202-555-0143");
    expect(findPhone("I'm in London: +44 20 7946 0958")).toBe("+442079460958");
    expect(findPhone("order 10234")).toBeNull();
    expect(samePhone("+1 202-555-0143", "202.555.0143")).toBe(true);
    expect(samePhone("+1 202-555-0143", "+1 202-555-0187")).toBe(false);
  });

  it("finds order codes however they are typed", () => {
    expect(findOrderCode("where is as10234?")).toBe("AS-10234");
    expect(findOrderCode("Order AS 10234 please")).toBe("AS-10234");
    expect(findOrderCode("my order number is 10234")).toBe("AS-10234");
    expect(findOrderCode("order #10234")).toBe("AS-10234");
    expect(findOrderCode("do you have headphones?")).toBeNull();
    expect(normalizeOrderCode("10234")).toBe("AS-10234");
  });

  it("formats US dollars and dates", () => {
    expect(formatUsd(149)).toBe("$149");
    expect(formatUsd(1299)).toBe("$1,299");
    expect(formatUsd(12.5)).toBe("$12.50");
    expect(formatDate("2026-12-19T12:00:00-05:00")).toBe("Dec 19, 2026");
  });

  it("reads budgets", () => {
    expect(parseBudget("wireless headphones under $150")).toBe(150);
    expect(parseBudget("something less than 80 dollars")).toBe(80);
    expect(parseBudget("a keyboard up to $1,299")).toBe(1299);
    expect(parseBudget("my budget is $2.5k")).toBe(2500);
    expect(parseBudget("$90 max")).toBe(90);
    expect(parseBudget("a speaker around 4 kg")).toBe(4); // a number, never "4 thousand"
    expect(parseBudget("wireless headphones")).toBeUndefined();
  });

  it("reads names", () => {
    expect(findName("My name is Sarah Miller, my number is (202) 555-0187")).toBe("Sarah Miller");
    expect(findName("name: alex chen")).toBe("Alex Chen");
    expect(findName("Hi, I'm Maria")).toBe("Maria");
    expect(findName("I'd like to buy it. I am Rob Carter, 202-555-0176")).toBe("Rob Carter");
    expect(findName("This is Alex from Boston")).toBe("Alex");
    expect(findName("I'm looking for a speaker")).toBeNull();
    expect(findName("I am interested in the H7")).toBeNull();
    expect(findName("I'm fine, thanks")).toBeNull();
    expect(findName("do you have headphones?")).toBeNull();
  });
});

describe("sample catalog search", () => {
  const catalog = new SampleCatalog();
  const names = async (text: string, maxPrice?: number) =>
    (await catalog.searchProducts({ text, maxPrice })).map((p) => p.id);

  it("ranks the closest products first and respects the budget", async () => {
    const found = await names("wireless headphones", 150);
    expect(found[0]).toBe("p-h7");
    expect(found).toContain("p-s2");
    // G5 is a headphone under budget too, but wired: it must not show up for "wireless".
    expect(found).not.toContain("p-g5");
    expect(found).not.toContain("p-m3"); // a wireless mouse is not a headphone
    expect(await names("wireless headphones", 100)).toEqual(["p-s2"]);
  });

  it("understands plurals, capitals and joined words", async () => {
    expect(await names("Keyboards")).toEqual(["p-k8"]);
    expect(await names("power bank")).toEqual(["p-p20"]);
    expect(await names("powerbank")).toEqual(["p-p20"]);
  });

  it("finds USB-C cables however 'USB-C' is written", async () => {
    expect((await names("USB-C charging cable"))[0]).toBe("p-cb1");
    expect((await names("type c cable"))[0]).toBe("p-cb1");
  });

  it("returns nothing for unrelated text", async () => {
    expect(await names("plane tickets")).toEqual([]);
  });
});
