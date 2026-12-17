import { z } from "zod";

const flag = z
  .enum(["true", "false", "1", "0", "yes", "no"])
  .transform((v) => v === "true" || v === "1" || v === "yes");

const schema = z.object({
  PORT: z.coerce.number().int().positive().default(3000),
  HOST: z.string().default("0.0.0.0"),
  DB_PATH: z.string().default("data/agent.db"),
  API_KEY: z.string().optional(),
  SHOP_NAME: z.string().default("فروشگاه نمونه"),
  TRUST_PROXY: flag.default(false),
  CHAT_RATE_LIMIT: z.coerce.number().int().positive().default(20),

  LLM_PROVIDER: z.enum(["auto", "anthropic", "openai", "rules"]).default("auto"),
  LLM_MODEL: z.string().optional(),
  LLM_EFFORT: z.enum(["low", "medium", "high", "xhigh", "max"]).default("medium"),
  LLM_MAX_TOKENS: z.coerce.number().int().positive().default(16000),
  ANTHROPIC_FALLBACKS: flag.default(true),
  // Read by the SDKs themselves; listed here only so "auto" can pick a provider.
  ANTHROPIC_API_KEY: z.string().optional(),
  ANTHROPIC_AUTH_TOKEN: z.string().optional(),
  OPENAI_API_KEY: z.string().optional(),
  OPENAI_BASE_URL: z.string().url().optional(),

  BOT_CHANNEL: z.enum(["telegram", "bale"]).default("telegram"),
  TELEGRAM_BOT_TOKEN: z.string().optional(),
  TELEGRAM_API_BASE: z.string().url().optional(),
  TELEGRAM_WEBHOOK_SECRET: z.string().optional(),

  WEBHOOK_URL: z.string().url().optional(),
  WEBHOOK_SECRET: z.string().optional(),

  RAG_API_URL: z.string().url().optional(),
  RAG_API_KEY: z.string().optional(),
});

export type Provider = "anthropic" | "openai" | "rules";

export interface Config {
  port: number;
  host: string;
  dbPath: string;
  apiKey: string | undefined;
  shopName: string;
  trustProxy: boolean;
  chatRateLimit: number;
  provider: Provider;
  llmModel: string | undefined;
  llmEffort: "low" | "medium" | "high" | "xhigh" | "max";
  llmMaxTokens: number;
  anthropicFallbacks: boolean;
  botChannel: "telegram" | "bale";
  telegramBotToken: string | undefined;
  telegramApiBase: string;
  telegramWebhookSecret: string | undefined;
  webhookUrl: string | undefined;
  webhookSecret: string | undefined;
  ragApiUrl: string | undefined;
  ragApiKey: string | undefined;
}

const BOT_API_BASE = { telegram: "https://api.telegram.org", bale: "https://tapi.bale.ai" } as const;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  // `KEY=` in a .env file means "not set".
  const present = Object.fromEntries(
    Object.entries(env).filter(([, v]) => v !== undefined && v.trim() !== ""),
  );
  const e = schema.parse(present);
  let provider: Provider;
  if (e.LLM_PROVIDER !== "auto") provider = e.LLM_PROVIDER;
  else if (e.ANTHROPIC_API_KEY || e.ANTHROPIC_AUTH_TOKEN) provider = "anthropic";
  else if (e.OPENAI_BASE_URL || e.OPENAI_API_KEY) provider = "openai";
  else provider = "rules";
  if (provider === "openai" && !e.LLM_MODEL) {
    throw new Error(
      "LLM_MODEL is required with an OpenAI-compatible endpoint (e.g. LLM_MODEL=gpt-4.1 or qwen3)",
    );
  }
  return {
    port: e.PORT,
    host: e.HOST,
    dbPath: e.DB_PATH,
    apiKey: e.API_KEY,
    shopName: e.SHOP_NAME,
    trustProxy: e.TRUST_PROXY,
    chatRateLimit: e.CHAT_RATE_LIMIT,
    provider,
    llmModel: e.LLM_MODEL,
    llmEffort: e.LLM_EFFORT,
    llmMaxTokens: e.LLM_MAX_TOKENS,
    anthropicFallbacks: e.ANTHROPIC_FALLBACKS,
    botChannel: e.BOT_CHANNEL,
    telegramBotToken: e.TELEGRAM_BOT_TOKEN,
    telegramApiBase: (e.TELEGRAM_API_BASE ?? BOT_API_BASE[e.BOT_CHANNEL]).replace(/\/+$/, ""),
    telegramWebhookSecret: e.TELEGRAM_WEBHOOK_SECRET,
    webhookUrl: e.WEBHOOK_URL,
    webhookSecret: e.WEBHOOK_SECRET,
    ragApiUrl: e.RAG_API_URL,
    ragApiKey: e.RAG_API_KEY,
  };
}
