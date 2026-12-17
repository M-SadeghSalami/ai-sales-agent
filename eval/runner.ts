// Runs one scenario against the real agent: the agent loop, its tools and a fresh SQLite database
// per conversation, with whatever model it is given. run.ts is the command line around it.

import { SalesAgent } from "../src/core/agent.js";
import { SampleCatalog } from "../src/core/catalog.js";
import { EventLog } from "../src/core/events.js";
import type { ChatModel, ModelReply, ModelRequest } from "../src/core/llm.js";
import { SqliteStore } from "../src/server/sqlite-store.js";
import { grade, type StateRecord } from "./grade.js";
import type { ModelCall, ScenarioResult, TurnResult } from "./results.js";
import type { Scenario } from "./scenarios.js";

/** Passes every request through and notes its time, token counts and tool calls. */
export class RecordingModel implements ChatModel {
  calls: ModelCall[] = [];

  constructor(private readonly inner: ChatModel) {}

  get provider() {
    return this.inner.provider;
  }

  get label() {
    return this.inner.label;
  }

  async reply(request: ModelRequest): Promise<ModelReply> {
    const started = performance.now();
    try {
      const reply = await this.inner.reply(request);
      this.calls.push({
        latencyMs: Math.round(performance.now() - started),
        inputTokens: reply.usage?.inputTokens ?? null,
        outputTokens: reply.usage?.outputTokens ?? null,
        toolCalls: reply.toolCalls.map((c) => c.name),
        stop: reply.stop,
        error: null,
      });
      return reply;
    } catch (error) {
      this.calls.push({
        latencyMs: Math.round(performance.now() - started),
        inputTokens: null,
        outputTokens: null,
        toolCalls: [],
        stop: null,
        error: error instanceof Error ? error.message : String(error),
      });
      throw error;
    }
  }
}

export async function runScenario(scenario: Scenario, model: ChatModel): Promise<ScenarioResult> {
  const started = performance.now();
  const store = new SqliteStore(":memory:");
  const recorder = new RecordingModel(model);
  const agent = new SalesAgent({
    store,
    catalog: new SampleCatalog(),
    model: recorder,
    events: new EventLog(),
    shopName: "Sample Shop",
  });
  const turns: TurnResult[] = [];
  try {
    for (const [index, text] of scenario.turns.entries()) {
      recorder.calls = [];
      const turnStarted = performance.now();
      const result = await agent.handle({
        channel: "web",
        externalId: `eval-${scenario.id}`,
        customerName: null,
        text,
      });
      const latencyMs = Math.round(performance.now() - turnStarted);
      const conversation = await store.getConversation(result.conversation.id);
      const state: StateRecord = {
        status: conversation?.status ?? result.conversation.status,
        leads: (await store.listLeads()).map((l) => ({ name: l.name, phone: l.phone, interest: l.interest })),
      };
      turns.push({
        turn: index + 1,
        customer: text,
        reply: result.reply,
        handledBy: result.handledBy,
        toolCalls: result.toolCalls.map((c) => ({ name: c.name, input: c.input, isError: c.isError })),
        state,
        latencyMs,
        modelCalls: recorder.calls,
      });
    }
  } finally {
    store.close();
  }
  const checks = grade(scenario, turns);
  return {
    id: scenario.id,
    category: scenario.category,
    description: scenario.description,
    lang: scenario.lang ?? "en",
    passed: checks.every((c) => c.passed),
    checks,
    turns,
    durationMs: Math.round(performance.now() - started),
  };
}

export function shardOf<T>(items: T[], shard: string): T[] {
  const match = /^(\d+)\/(\d+)$/.exec(shard);
  const index = Number(match?.[1]);
  const count = Number(match?.[2]);
  if (!match || index < 1 || index > count) throw new Error(`--shard must look like 2/4, not "${shard}"`);
  return items.filter((_, i) => i % count === index - 1);
}
