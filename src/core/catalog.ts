import { normalizeFa, tokens } from "./text.js";

// The agent reads products and orders through this interface. SampleCatalog below is a small,
// fictional shop for demos and tests; a real deployment would implement Catalog on top of the
// shop's own API (WooCommerce, a custom backend, a spreadsheet...).

export interface Product {
  id: string;
  name: string;
  category: string;
  price: number; // Toman
  stock: number;
  warrantyMonths: number;
  description: string;
  keywords: string[];
}

export type OrderStatus = "processing" | "shipped" | "delivered" | "cancelled";

export const ORDER_STATUS_FA: Record<OrderStatus, string> = {
  processing: "در حال آماده‌سازی",
  shipped: "تحویل پست شده",
  delivered: "تحویل داده شده",
  cancelled: "لغو شده",
};

export interface Order {
  code: string;
  phone: string;
  status: OrderStatus;
  items: Array<{ productId: string; quantity: number }>;
  placedAt: string;
  carrier?: string;
  trackingCode?: string;
  estimatedDelivery?: string;
}

export interface ProductQuery {
  text: string;
  maxPrice?: number | undefined;
  limit?: number;
}

export interface Catalog {
  searchProducts(query: ProductQuery): Promise<Product[]>;
  getProduct(id: string): Promise<Product | null>;
  findOrder(code: string): Promise<Order | null>;
}

// Words that say nothing about which product is wanted.
const STOPWORDS = new Set(
  [
    "سلام",
    "درود",
    "دارید",
    "دارین",
    "داری",
    "دارد",
    "موجود",
    "هست",
    "است",
    "میخوام",
    "میخواهم",
    "می",
    "خواهم",
    "خوام",
    "یه",
    "یک",
    "با",
    "از",
    "به",
    "برای",
    "که",
    "و",
    "یا",
    "را",
    "رو",
    "چی",
    "چه",
    "چند",
    "چنده",
    "قیمت",
    "زیر",
    "تا",
    "حدود",
    "حداکثر",
    "کمتر",
    "تومان",
    "تومن",
    "میلیون",
    "هزار",
    "لطفا",
    "ممنون",
    "کدوم",
    "کدام",
    "بهترین",
    "خوب",
    "ارزان",
    "ارزون",
    "هم",
    "این",
    "اون",
    "آن",
    "ان",
    "من",
    "شما",
    "ها",
    "های",
    "ی",
    "نیاز",
    "دنبال",
    "میگردم",
    "خرید",
  ].map((w) => normalizeFa(w)),
);

function queryWords(text: string): string[] {
  // A word typed with a half-space is one word here (بی‌سیم → بیسیم); product words are indexed in both forms.
  return [
    ...new Set(
      normalizeFa(text, { joinZwnj: true })
        .split(/[^\p{L}\p{N}]+/u)
        .filter((w) => w && !STOPWORDS.has(w) && !/^\d+$/.test(w)),
    ),
  ];
}

function matches(word: string, productWords: Set<string>): boolean {
  if (productWords.has(word)) return true;
  // Persian suffixes: "هدفونی", "هدفونهای" still mean "هدفون".
  for (const w of productWords) {
    if (w.length >= 3 && word.length > w.length && word.startsWith(w)) return true;
  }
  return false;
}

/** Score: 4 for the category, 2 for a name or keyword, 1 for the description; plus how many words matched. */
function rate(product: Product, words: string[]): { score: number; matched: number } {
  const strong = new Set(tokens([product.name, product.category, ...product.keywords].join(" ")));
  const weak = new Set(tokens(product.description));
  const category = normalizeFa(product.category, { joinZwnj: true });
  let score = 0;
  let matched = 0;
  for (const word of words) {
    if (matches(word, strong)) score += word === category ? 4 : 2;
    else if (matches(word, weak)) score += 1;
    else continue;
    matched++;
  }
  return { score, matched };
}

export function scoreProduct(product: Product, words: string[]): number {
  return rate(product, words).score;
}

export class SampleCatalog implements Catalog {
  constructor(
    private readonly products: Product[] = SAMPLE_PRODUCTS,
    private readonly orders: Order[] = SAMPLE_ORDERS,
  ) {}

  async searchProducts({ text, maxPrice, limit = 5 }: ProductQuery): Promise<Product[]> {
    const words = queryWords(text);
    const affordable = this.products.filter((p) => maxPrice === undefined || p.price <= maxPrice);
    if (words.length === 0) {
      return maxPrice === undefined ? [] : affordable.sort((a, b) => a.price - b.price).slice(0, limit);
    }
    const rated = affordable
      .map((product) => ({ product, ...rate(product, words) }))
      .filter((r) => r.score > 0);
    // Keep only products that match as many of the words as the best one does, so "هدفون بی‌سیم"
    // does not list a wired headset just because it is a هدفون too.
    const most = Math.max(0, ...rated.map((r) => r.matched));
    return rated
      .filter((r) => r.matched === most)
      .sort(
        (a, b) =>
          b.score - a.score ||
          Number(b.product.stock > 0) - Number(a.product.stock > 0) ||
          a.product.price - b.product.price,
      )
      .slice(0, limit)
      .map((s) => s.product);
  }

  async getProduct(id: string): Promise<Product | null> {
    return this.products.find((p) => p.id === id) ?? null;
  }

  async findOrder(code: string): Promise<Order | null> {
    return this.orders.find((o) => o.code === code) ?? null;
  }
}

// Fictional products and orders for the sample shop.
export const SAMPLE_PRODUCTS: Product[] = [
  {
    id: "p-h7",
    name: "هدفون بی‌سیم نویزگیر H7",
    category: "هدفون",
    price: 3_850_000,
    stock: 12,
    warrantyMonths: 18,
    description: "هدفون رو‌گوشی بلوتوث ۵٫۳ با حذف نویز فعال و ۳۰ ساعت شارژدهی",
    keywords: ["بلوتوث", "نویزگیر", "headphone", "wireless", "anc"],
  },
  {
    id: "p-s2",
    name: "هندزفری بلوتوثی ورزشی S2",
    category: "هندزفری",
    price: 1_690_000,
    stock: 30,
    warrantyMonths: 18,
    description: "هدفون داخل‌گوشی ضدعرق با کیس شارژ و ۲۴ ساعت شارژدهی",
    keywords: ["هدفون", "ایرباد", "بی‌سیم", "بلوتوث", "ورزشی", "earbuds", "wireless"],
  },
  {
    id: "p-g5",
    name: "هدفون گیمینگ سیم‌دار G5",
    category: "هدفون",
    price: 2_350_000,
    stock: 0,
    warrantyMonths: 18,
    description: "هدفون گیمینگ با میکروفون جداشدنی، اتصال ۳٫۵ میلی‌متری و USB",
    keywords: ["گیمینگ", "بازی", "میکروفون", "gaming", "headset"],
  },
  {
    id: "p-p20",
    name: "پاوربانک ۲۰۰۰۰ میلی‌آمپر P20",
    category: "پاوربانک",
    price: 2_190_000,
    stock: 25,
    warrantyMonths: 12,
    description: "فست‌شارژ ۲۲٫۵ وات با دو خروجی USB-A و یک USB-C",
    keywords: ["شارژر همراه", "باتری", "powerbank"],
  },
  {
    id: "p-c65",
    name: "شارژر دیواری فست‌شارژ ۶۵ وات C65",
    category: "شارژر",
    price: 1_250_000,
    stock: 40,
    warrantyMonths: 12,
    description: "شارژر GaN با دو درگاه USB-C و یک USB-A، مناسب گوشی و لپ‌تاپ",
    keywords: ["آداپتور", "تایپ‌سی", "type-c", "charger"],
  },
  {
    id: "p-cb1",
    name: "کابل USB-C به USB-C یک متری",
    category: "کابل",
    price: 290_000,
    stock: 100,
    warrantyMonths: 6,
    description: "کابل بافته‌شده با پشتیبانی از شارژ ۶۰ وات",
    keywords: ["کابل شارژ", "تایپ‌سی", "type-c", "usb-c", "cable"],
  },
  {
    id: "p-w3",
    name: "ساعت هوشمند W3",
    category: "ساعت هوشمند",
    price: 5_900_000,
    stock: 8,
    warrantyMonths: 18,
    description: "صفحه‌ی آمولد ۱٫۴۳ اینچ، ضربان‌سنج، ردیاب خواب و ۱۰ روز شارژدهی",
    keywords: ["ساعت", "اسمارت‌واچ", "smartwatch", "watch"],
  },
  {
    id: "p-b10",
    name: "اسپیکر بلوتوثی قابل حمل B10",
    category: "اسپیکر",
    price: 3_150_000,
    stock: 15,
    warrantyMonths: 18,
    description: "اسپیکر ضدآب IPX7 با ۱۲ ساعت پخش",
    keywords: ["بلندگو", "بلوتوث", "speaker"],
  },
  {
    id: "p-m3",
    name: "ماوس بی‌سیم M3",
    category: "ماوس",
    price: 790_000,
    stock: 50,
    warrantyMonths: 12,
    description: "ماوس بی‌صدا با دانگل USB و بلوتوث",
    keywords: ["موس", "mouse", "wireless"],
  },
  {
    id: "p-k8",
    name: "کیبورد مکانیکی K8",
    category: "کیبورد",
    price: 3_900_000,
    stock: 6,
    warrantyMonths: 18,
    description: "۸۷ کلید با سوییچ قهوه‌ای و نور پس‌زمینه",
    keywords: ["صفحه‌کلید", "گیمینگ", "keyboard"],
  },
];

export const SAMPLE_ORDERS: Order[] = [
  {
    code: "AS-10234",
    phone: "09351234567",
    status: "shipped",
    items: [
      { productId: "p-p20", quantity: 1 },
      { productId: "p-cb1", quantity: 2 },
    ],
    placedAt: "2026-12-12T09:30:00+03:30",
    carrier: "پست پیشتاز",
    trackingCode: "TRK-58213",
    estimatedDelivery: "2026-12-19T12:00:00+03:30",
  },
  {
    code: "AS-10235",
    phone: "09121234567",
    status: "processing",
    items: [{ productId: "p-w3", quantity: 1 }],
    placedAt: "2026-12-16T18:10:00+03:30",
    estimatedDelivery: "2026-12-21T12:00:00+03:30",
  },
  {
    code: "AS-10236",
    phone: "09121234567",
    status: "delivered",
    items: [{ productId: "p-m3", quantity: 1 }],
    placedAt: "2026-12-02T11:00:00+03:30",
    carrier: "پیک فروشگاه",
  },
  {
    code: "AS-10237",
    phone: "09191234567",
    status: "cancelled",
    items: [{ productId: "p-k8", quantity: 1 }],
    placedAt: "2026-12-09T15:45:00+03:30",
  },
];
