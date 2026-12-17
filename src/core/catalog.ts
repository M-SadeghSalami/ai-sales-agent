import { normalize, stem, tokens } from "./text.js";

// The agent reads products and orders through this interface. SampleCatalog below is a small,
// fictional shop for demos and tests; a real deployment would implement Catalog on top of the
// shop's own API (Shopify, WooCommerce, a custom backend, a spreadsheet...).

export interface Product {
  id: string;
  name: string;
  category: string;
  price: number; // US dollars
  stock: number;
  warrantyMonths: number;
  description: string;
  keywords: string[];
}

export type OrderStatus = "processing" | "shipped" | "delivered" | "cancelled";

export const ORDER_STATUS_TEXT: Record<OrderStatus, string> = {
  processing: "Being prepared",
  shipped: "Shipped",
  delivered: "Delivered",
  cancelled: "Cancelled",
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

// Words that say nothing about which product is wanted. Contractions are split before this
// check, so "i'm" arrives as "i" and "m".
const STOPWORDS = new Set(
  `a an the i m d s t ll re ve me my we our us you your it its is are am was were be been do does
  did don doesn have has had got get any some anything something there here this that these those
  one ones for of to in on at by with from and or but not no please pls thanks thank hi hello hey
  looking look need want wanted wanna would like could can will should may might buy buying show
  find sell sells selling stock available price prices cost costs how much many what which who
  where when best good great nice cheap cheaper cheapest affordable under below less than max
  maximum budget around about up within dollar dollars usd bucks k thousand also just really very
  so too new recommend suggest option options else other`.split(/\s+/),
);

function queryWords(text: string): string[] {
  return [
    ...new Set(
      normalize(text)
        .split(/[^\p{L}\p{N}]+/u)
        .filter((w) => w && !STOPWORDS.has(w) && !/^\d+$/.test(w))
        .map(stem),
    ),
  ];
}

function matches(word: string, productWords: Set<string>): boolean {
  if (productWords.has(word)) return true;
  // A longer form of a product word still counts: "speakerphone" → "speaker".
  for (const w of productWords) {
    if (w.length >= 4 && word.length > w.length && word.startsWith(w)) return true;
  }
  return false;
}

/** Score: 4 for the category, 2 for a name or keyword, 1 for the description; plus how many words matched. */
function rate(product: Product, words: string[]): { score: number; matched: number } {
  const strong = new Set(tokens([product.name, product.category, ...product.keywords].join(" ")));
  const weak = new Set(tokens(product.description));
  const category = tokens(product.category).join(" ");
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
    // Keep only products that match as many of the words as the best one does, so "wireless
    // headphones" does not list a wired headset just because it is a headphone too.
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

// Fictional products and orders for the sample shop. The phone numbers are in the 555-01XX
// range, which is reserved for fiction.
export const SAMPLE_PRODUCTS: Product[] = [
  {
    id: "p-h7",
    name: "H7 Wireless Noise-Cancelling Headphones",
    category: "Headphones",
    price: 149,
    stock: 12,
    warrantyMonths: 18,
    description:
      "Over-ear Bluetooth 5.3 headphones with active noise cancellation and 30 hours of battery life",
    keywords: ["bluetooth", "noise canceling", "anc", "over-ear", "wireless"],
  },
  {
    id: "p-s2",
    name: "S2 Wireless Sport Earbuds",
    category: "Earbuds",
    price: 59,
    stock: 30,
    warrantyMonths: 18,
    description: "Sweat-resistant in-ear earbuds with a charging case and 24 hours of battery life",
    keywords: ["headphones", "earphones", "in-ear", "bluetooth", "sport", "wireless"],
  },
  {
    id: "p-g5",
    name: "G5 Wired Gaming Headset",
    category: "Headphones",
    price: 79,
    stock: 0,
    warrantyMonths: 18,
    description: "Gaming headset with a detachable microphone, a 3.5 mm jack and USB",
    keywords: ["gaming", "microphone", "headset", "wired"],
  },
  {
    id: "p-p20",
    name: "P20 20,000 mAh Power Bank",
    category: "Power banks",
    price: 45,
    stock: 25,
    warrantyMonths: 12,
    description: "22.5 W fast charging with two USB-A ports and one USB-C port",
    keywords: ["portable charger", "battery", "powerbank"],
  },
  {
    id: "p-c65",
    name: "C65 65 W Fast Wall Charger",
    category: "Chargers",
    price: 39,
    stock: 40,
    warrantyMonths: 12,
    description: "GaN charger with two USB-C ports and one USB-A port, for phones and laptops",
    keywords: ["adapter", "USB-C", "GaN", "laptop charger"],
  },
  {
    id: "p-cb1",
    name: "USB-C to USB-C Cable, 1 m",
    category: "Cables",
    price: 12,
    stock: 100,
    warrantyMonths: 6,
    description: "Braided cable that supports 60 W charging",
    keywords: ["charging cable", "type-c", "usb-c", "cord"],
  },
  {
    id: "p-w3",
    name: "W3 Smartwatch",
    category: "Smartwatches",
    price: 199,
    stock: 8,
    warrantyMonths: 18,
    description: "1.43-inch AMOLED display, heart-rate monitor, sleep tracking and 10 days of battery life",
    keywords: ["watch", "smart watch", "fitness tracker"],
  },
  {
    id: "p-b10",
    name: "B10 Portable Bluetooth Speaker",
    category: "Speakers",
    price: 69,
    stock: 15,
    warrantyMonths: 18,
    description: "IPX7 waterproof speaker with 12 hours of playback",
    keywords: ["speaker", "bluetooth", "waterproof", "wireless"],
  },
  {
    id: "p-m3",
    name: "M3 Wireless Mouse",
    category: "Mice",
    price: 25,
    stock: 50,
    warrantyMonths: 12,
    description: "Silent mouse with a USB receiver and Bluetooth",
    keywords: ["mouse", "wireless"],
  },
  {
    id: "p-k8",
    name: "K8 Mechanical Keyboard",
    category: "Keyboards",
    price: 89,
    stock: 6,
    warrantyMonths: 18,
    description: "87 keys with brown switches and backlighting",
    keywords: ["keyboard", "gaming", "tenkeyless"],
  },
];

export const SAMPLE_ORDERS: Order[] = [
  {
    code: "AS-10234",
    phone: "+1 202-555-0143",
    status: "shipped",
    items: [
      { productId: "p-p20", quantity: 1 },
      { productId: "p-cb1", quantity: 2 },
    ],
    placedAt: "2026-12-12T09:30:00-05:00",
    carrier: "Express Post",
    trackingCode: "TRK-58213",
    estimatedDelivery: "2026-12-19T12:00:00-05:00",
  },
  {
    code: "AS-10235",
    phone: "+1 202-555-0162",
    status: "processing",
    items: [{ productId: "p-w3", quantity: 1 }],
    placedAt: "2026-12-16T18:10:00-05:00",
    estimatedDelivery: "2026-12-21T12:00:00-05:00",
  },
  {
    code: "AS-10236",
    phone: "+1 202-555-0162",
    status: "delivered",
    items: [{ productId: "p-m3", quantity: 1 }],
    placedAt: "2026-12-02T11:00:00-05:00",
    carrier: "Shop courier",
  },
  {
    code: "AS-10237",
    phone: "+1 202-555-0199",
    status: "cancelled",
    items: [{ productId: "p-k8", quantity: 1 }],
    placedAt: "2026-12-09T15:45:00-05:00",
  },
];
