// Long-polling bot runner: for servers that can't receive webhooks (no public HTTPS address).
// Runs next to the web server and shares its database.
import { pino } from "pino";
import { loadConfig } from "./config.js";
import { createRuntime } from "./runtime.js";
import { handleUpdate, type TelegramUpdate } from "./telegram.js";

try {
  process.loadEnvFile();
} catch {}

const config = loadConfig();
const log = pino({ level: process.env.LOG_LEVEL ?? "info" });
const { store, events, agent, bot } = createRuntime(config, log);
if (!bot) {
  log.error("TELEGRAM_BOT_TOKEN is not set");
  process.exit(1);
}

let running = true;
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    running = false;
  });
}

await bot.call("deleteWebhook", {}); // updates go to either a webhook or getUpdates, not both
log.info({ channel: bot.channel, model: agent.modelLabel }, "polling for messages");

let offset = 0;
while (running) {
  let updates: TelegramUpdate[];
  try {
    updates = await bot.call<TelegramUpdate[]>(
      "getUpdates",
      { offset, timeout: 40, allowed_updates: ["message"] },
      50_000,
    );
  } catch (error) {
    if (!running) break;
    log.warn({ err: error }, "getUpdates failed; retrying in 5 s");
    await new Promise((r) => setTimeout(r, 5000));
    continue;
  }
  for (const update of updates) {
    offset = update.update_id + 1;
    try {
      await handleUpdate(update, { agent, bot, log });
    } catch (error) {
      log.error({ err: error, updateId: update.update_id }, "update failed");
    }
  }
}

await events.flush();
store.close();
