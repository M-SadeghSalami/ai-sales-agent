// Runs the sample chats through the configured agent and database (the rule-based model when
// no API key is set), so the dashboard has something to show.
import { pino } from "pino";
import { seedDemoChats } from "../src/core/demo-seed.js";
import { loadConfig } from "../src/server/config.js";
import { createRuntime } from "../src/server/runtime.js";

try {
  process.loadEnvFile();
} catch {}

const config = loadConfig();
const { agent, store, events } = createRuntime(config, pino({ level: "warn" }));
console.log(`Seeding sample chats with: ${agent.modelLabel}`);
await seedDemoChats(agent);
await events.flush();
const stats = await store.stats();
console.log(
  `${stats.conversations} conversations, ${stats.leads} leads, ${stats.waitingForHuman} waiting for a colleague`,
);
store.close();
