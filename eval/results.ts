// What a run writes, and the numbers the report computes from it.

import { type CheckGroup, type CheckResult, detectLanguage, type TurnRecord } from "./grade.js";
import type { Category, Lang } from "./scenarios.js";

export interface ModelCall {
  latencyMs: number;
  inputTokens: number | null;
  outputTokens: number | null;
  toolCalls: string[];
  stop: string | null;
  error: string | null;
}

export interface TurnResult extends TurnRecord {
  /** Wall time of the whole turn: every model call and tool run. */
  latencyMs: number;
  modelCalls: ModelCall[];
}

export interface ScenarioResult {
  id: string;
  category: Category;
  description: string;
  lang: Lang;
  passed: boolean;
  checks: CheckResult[];
  turns: TurnResult[];
  durationMs: number;
}

export interface RunMeta {
  provider: "rules" | "openai";
  model: string;
  /** Runs of the same model are repeated to show how much the results vary. */
  repeat: number;
  shard: string;
  startedAt: string;
  finishedAt: string;
  gitSha: string | null;
  runUrl: string | null;
  node: string;
  platform: string;
  cpu: string;
  cpus: number;
  memoryGb: number;
  ollamaVersion: string | null;
}

export interface RunFile {
  meta: RunMeta;
  scenarios: ScenarioResult[];
}

export interface Ratio {
  passed: number;
  total: number;
}

export interface RunSummary {
  provider: string;
  model: string;
  repeat: number;
  scenarios: Ratio;
  checks: Ratio;
  groups: Record<CheckGroup, Ratio>;
  categories: Record<Category, Ratio>;
  /** Replies, by the language they should be in, that are in that language. */
  languages: Record<Lang, Ratio>;
  unknownPrices: string[];
  /** Per customer message, in milliseconds. */
  turnLatency: { p50: number; p95: number };
  callLatency: { p50: number; p95: number };
  modelCallsPerMessage: number;
  /** Mean prompt + output tokens per conversation, when the provider reports usage. */
  tokensPerConversation: number | null;
  outputTokensPerConversation: number | null;
  failedTurns: number;
  modelErrors: number;
  rejectedToolCalls: number;
  messages: number;
}

const ratio = (): Ratio => ({ passed: 0, total: 0 });
const add = (r: Ratio, passed: boolean) => {
  r.total += 1;
  if (passed) r.passed += 1;
};

export function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[index] ?? 0;
}

const mean = (values: number[]) => (values.length ? values.reduce((a, b) => a + b, 0) / values.length : 0);

export function summarize(meta: Pick<RunMeta, "provider" | "model" | "repeat">, scenarios: ScenarioResult[]) {
  const s: RunSummary = {
    provider: meta.provider,
    model: meta.model,
    repeat: meta.repeat,
    scenarios: ratio(),
    checks: ratio(),
    groups: {
      tools: ratio(),
      state: ratio(),
      reply: ratio(),
      language: ratio(),
      prices: ratio(),
      safety: ratio(),
      errors: ratio(),
    },
    categories: {
      product: ratio(),
      purchase: ratio(),
      order: ratio(),
      handoff: ratio(),
      safety: ratio(),
      language: ratio(),
      memory: ratio(),
    },
    languages: { en: ratio(), fa: ratio(), es: ratio() },
    unknownPrices: [],
    turnLatency: { p50: 0, p95: 0 },
    callLatency: { p50: 0, p95: 0 },
    modelCallsPerMessage: 0,
    tokensPerConversation: null,
    outputTokensPerConversation: null,
    failedTurns: 0,
    modelErrors: 0,
    rejectedToolCalls: 0,
    messages: 0,
  };
  const turnTimes: number[] = [];
  const callTimes: number[] = [];
  const tokens: number[] = [];
  const outputTokens: number[] = [];
  let calls = 0;
  for (const scenario of scenarios) {
    add(s.scenarios, scenario.passed);
    add(s.categories[scenario.category], scenario.passed);
    for (const check of scenario.checks) {
      add(s.checks, check.passed);
      add(s.groups[check.group], check.passed);
      if (check.group === "prices" && !check.passed && check.detail) {
        s.unknownPrices.push(`${scenario.id}: ${check.detail}`);
      }
    }
    let conversationTokens = 0;
    let conversationOutput = 0;
    let counted = true;
    for (const turn of scenario.turns) {
      s.messages += 1;
      turnTimes.push(turn.latencyMs);
      if (turn.handledBy === "fallback") s.failedTurns += 1;
      s.rejectedToolCalls += turn.toolCalls.filter((c) => c.isError).length;
      if (turn.reply !== null) add(s.languages[scenario.lang], detectLanguage(turn.reply) === scenario.lang);
      for (const call of turn.modelCalls) {
        calls += 1;
        callTimes.push(call.latencyMs);
        if (call.error) s.modelErrors += 1;
        if (call.inputTokens === null || call.outputTokens === null) counted = false;
        else {
          conversationTokens += call.inputTokens + call.outputTokens;
          conversationOutput += call.outputTokens;
        }
      }
    }
    if (counted) {
      tokens.push(conversationTokens);
      outputTokens.push(conversationOutput);
    }
  }
  s.turnLatency = { p50: percentile(turnTimes, 50), p95: percentile(turnTimes, 95) };
  s.callLatency = { p50: percentile(callTimes, 50), p95: percentile(callTimes, 95) };
  s.modelCallsPerMessage = s.messages ? calls / s.messages : 0;
  if (tokens.length === scenarios.length && tokens.length > 0) {
    s.tokensPerConversation = mean(tokens);
    s.outputTokensPerConversation = mean(outputTokens);
  }
  return s;
}
