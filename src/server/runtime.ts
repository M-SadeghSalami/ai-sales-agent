import { type Logger, SalesAgent } from "../core/agent.js";
import { SampleCatalog } from "../core/catalog.js";
import type { ChatModel } from "../core/llm.js";
import { RulesModel } from "../core/rules-model.js";
import type { Config } from "./config.js";
import { RagKnowledgeBase } from "./knowledge-base.js";
import { AnthropicModel, DEFAULT_CLAUDE_MODEL } from "./providers/anthropic.js";
import { OpenAICompatibleModel } from "./providers/openai.js";
import { SqliteStore } from "./sqlite-store.js";
import { BotApi } from "./telegram.js";
import { WebhookNotifier } from "./webhooks.js";

export function buildModel(config: Config): ChatModel {
  switch (config.provider) {
    case "anthropic":
      return new AnthropicModel({
        model: config.llmModel ?? DEFAULT_CLAUDE_MODEL,
        effort: config.llmEffort,
        maxTokens: config.llmMaxTokens,
        fallbacks: config.anthropicFallbacks,
      });
    case "openai":
      return new OpenAICompatibleModel({ model: config.llmModel ?? "" });
    default:
      return new RulesModel();
  }
}

/** Everything the web server and the polling bot share. */
export function createRuntime(config: Config, log: Logger) {
  const store = new SqliteStore(config.dbPath);
  const events = new WebhookNotifier({ url: config.webhookUrl, secret: config.webhookSecret, log });
  const knowledgeBase = config.ragApiUrl
    ? new RagKnowledgeBase(config.ragApiUrl, config.ragApiKey)
    : undefined;
  const agent = new SalesAgent({
    store,
    catalog: new SampleCatalog(),
    model: buildModel(config),
    events,
    shopName: config.shopName,
    knowledgeBase,
    log,
  });
  const bot = config.telegramBotToken
    ? new BotApi(config.telegramBotToken, config.telegramApiBase, config.botChannel)
    : null;
  return { store, events, agent, bot };
}
