// Plays the scenarios against the real agent with a real model, grades them and writes the
// results as JSON.
//
//   npm run eval -- --provider rules
//   OPENAI_BASE_URL=http://localhost:11434/v1 OPENAI_API_KEY=ollama \
//     npm run eval -- --provider openai --model gpt-oss:20b --shard 1/4 --out results/shard-1.json

import { execSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import os from "node:os";
import { dirname } from "node:path";
import { parseArgs } from "node:util";
import OpenAI from "openai";
import type { ChatModel } from "../src/core/llm.js";
import { RulesModel } from "../src/core/rules-model.js";
import { OpenAICompatibleModel } from "../src/server/providers/openai.js";
import type { RunFile, RunMeta, ScenarioResult } from "./results.js";
import { runScenario, shardOf } from "./runner.js";
import { SCENARIOS } from "./scenarios.js";

async function ollamaVersion(): Promise<string | null> {
  const base = process.env.OPENAI_BASE_URL;
  if (!base) return null;
  try {
    const response = await fetch(`${base.replace(/\/v1\/?$/, "")}/api/version`, {
      signal: AbortSignal.timeout(3000),
    });
    return response.ok ? (((await response.json()) as { version?: string }).version ?? null) : null;
  } catch {
    return null;
  }
}

function gitSha(): string | null {
  if (process.env.GITHUB_SHA) return process.env.GITHUB_SHA;
  try {
    return execSync("git rev-parse HEAD", { stdio: ["ignore", "pipe", "ignore"] })
      .toString()
      .trim();
  } catch {
    return null;
  }
}

async function main() {
  const { values } = parseArgs({
    options: {
      provider: { type: "string", default: "rules" },
      model: { type: "string" },
      shard: { type: "string", default: "1/1" },
      repeat: { type: "string", default: "1" },
      only: { type: "string" },
      out: { type: "string" },
    },
  });
  const provider = values.provider;
  if (provider !== "rules" && provider !== "openai") throw new Error("--provider must be rules or openai");
  if (provider === "openai" && !values.model) throw new Error("--model is required with --provider openai");

  // One shared client: the SDK reads OPENAI_BASE_URL and OPENAI_API_KEY. A CPU-only server can be
  // slow, so a call may take up to five minutes before it counts as failed.
  const client =
    provider === "openai"
      ? new OpenAI({ apiKey: process.env.OPENAI_API_KEY ?? "not-needed", timeout: 300_000 })
      : null;
  const newModel = (): ChatModel =>
    client ? new OpenAICompatibleModel({ model: values.model ?? "", client }) : new RulesModel();

  const only = values.only?.split(",").map((s) => s.trim());
  const scenarios = shardOf(
    SCENARIOS.filter((s) => !only || only.includes(s.id)),
    values.shard,
  );
  const startedAt = new Date().toISOString();
  const results: ScenarioResult[] = [];
  for (const scenario of scenarios) {
    const result = await runScenario(scenario, newModel());
    results.push(result);
    const failed = result.checks.filter((c) => !c.passed).map((c) => c.name);
    console.error(
      `${result.passed ? "pass" : "FAIL"}  ${scenario.id}  ${(result.durationMs / 1000).toFixed(1)}s${
        failed.length ? `  (${failed.join("; ")})` : ""
      }`,
    );
  }

  const cpus = os.cpus();
  const meta: RunMeta = {
    provider,
    model: provider === "rules" ? "rules" : (values.model ?? ""),
    repeat: Number(values.repeat),
    shard: values.shard,
    startedAt,
    finishedAt: new Date().toISOString(),
    gitSha: gitSha(),
    runUrl: process.env.GITHUB_RUN_ID
      ? `${process.env.GITHUB_SERVER_URL}/${process.env.GITHUB_REPOSITORY}/actions/runs/${process.env.GITHUB_RUN_ID}`
      : null,
    node: process.version,
    platform: `${os.platform()} ${os.release()}`,
    cpu: cpus[0]?.model.trim() ?? "unknown",
    cpus: cpus.length,
    memoryGb: Math.round(os.totalmem() / 2 ** 30),
    ollamaVersion: provider === "openai" ? await ollamaVersion() : null,
  };
  const file: RunFile = { meta, scenarios: results };
  const passed = results.filter((r) => r.passed).length;
  console.error(`\n${passed}/${results.length} scenarios passed (${meta.model}, shard ${meta.shard})`);
  if (values.out) {
    mkdirSync(dirname(values.out), { recursive: true });
    writeFileSync(values.out, `${JSON.stringify(file, null, 2)}\n`);
  } else {
    console.log(JSON.stringify(file, null, 2));
  }
}

await main();
