import { fileURLToPath } from "node:url";
import { pino } from "pino";
import { buildApp } from "./app.js";
import { loadConfig } from "./config.js";
import { createRuntime } from "./runtime.js";

try {
  process.loadEnvFile(); // .env is optional; real environment variables win
} catch {}

const config = loadConfig();
const log = pino({ level: process.env.LOG_LEVEL ?? "info" });
const { store, events, agent, bot } = createRuntime(config, log);

// dist/server/main.js serves the built dashboard from dist/web; in development Vite serves it.
const staticDir = import.meta.url.includes("/dist/")
  ? fileURLToPath(new URL("../web/", import.meta.url))
  : null;

const app = await buildApp({
  agent,
  store,
  events,
  bot,
  apiKey: config.apiKey,
  telegramWebhookSecret: config.telegramWebhookSecret,
  webhooksConfigured: Boolean(config.webhookUrl),
  chatRateLimit: config.chatRateLimit,
  trustProxy: config.trustProxy,
  staticDir,
  log,
});

await app.listen({ port: config.port, host: config.host });
log.info({ model: agent.modelLabel, provider: config.provider, bot: bot?.channel ?? null }, "agent ready");
if (!config.apiKey)
  log.warn("API_KEY is not set: the dashboard API is open to anyone who can reach this port");

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, async () => {
    await app.close();
    await events.flush();
    store.close();
    process.exit(0);
  });
}
