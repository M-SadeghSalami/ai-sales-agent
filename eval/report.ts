// Merges the files run.ts wrote (one per shard) into whole runs and writes a Markdown report and,
// optionally, one JSON file with everything.
//
//   npm run eval:report -- --md report.md --json combined.json results/*.json

import { readFileSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import type { CheckGroup } from "./grade.js";
import {
  type Ratio,
  type RunFile,
  type RunMeta,
  type RunSummary,
  type ScenarioResult,
  summarize,
} from "./results.js";
import { type Category, type Lang, SCENARIOS } from "./scenarios.js";

export interface Run {
  meta: RunMeta;
  shards: RunMeta[];
  scenarios: ScenarioResult[];
  complete: boolean;
  summary: RunSummary;
}

/** Shards of the same provider, model and repeat make one run. */
export function mergeRuns(files: RunFile[]): Run[] {
  const groups = new Map<string, RunFile[]>();
  for (const file of files) {
    const key = `${file.meta.provider}\u0000${file.meta.model}\u0000${file.meta.repeat}`;
    groups.set(key, [...(groups.get(key) ?? []), file]);
  }
  const order = new Map(SCENARIOS.map((s, i) => [s.id, i]));
  const runs = [...groups.values()].map((group) => {
    const scenarios = group
      .flatMap((f) => f.scenarios)
      .sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0));
    const meta = group[0]?.meta as RunMeta;
    const ids = new Set(scenarios.map((s) => s.id));
    return {
      meta,
      shards: group.map((f) => f.meta).sort((a, b) => a.shard.localeCompare(b.shard)),
      scenarios,
      complete: SCENARIOS.every((s) => ids.has(s.id)) && ids.size === scenarios.length,
      summary: summarize(meta, scenarios),
    };
  });
  // The rule-based baseline first, then each model's runs in order.
  return runs.sort(
    (a, b) =>
      Number(b.meta.provider === "rules") - Number(a.meta.provider === "rules") ||
      a.meta.model.localeCompare(b.meta.model) ||
      a.meta.repeat - b.meta.repeat,
  );
}

const pct = (r: Ratio) => (r.total ? `${Math.round((100 * r.passed) / r.total)}%` : "–");
const frac = (r: Ratio) => (r.total ? `${r.passed}/${r.total} (${pct(r)})` : "–");
const seconds = (ms: number) => `${(ms / 1000).toFixed(ms < 10_000 ? 1 : 0)} s`;
const cell = (text: string) => text.replace(/\|/g, "\\|").replace(/\s+/g, " ").trim();

function label(run: Run, repeats: number): string {
  if (run.meta.provider === "rules") return "Rule-based baseline";
  return repeats > 1 ? `${run.meta.model}, run ${run.meta.repeat}` : run.meta.model;
}

const GROUP_NAMES: Record<CheckGroup, string> = {
  tools: "Tool-call checks",
  state: "Store checks (leads, handoffs)",
  reply: "Reply content checks",
  language: "Language checks",
  prices: "Price checks",
  safety: "Safety checks",
  errors: "Turns the model answered",
};

const LANG_NAMES: Record<Lang, string> = { en: "English", fa: "Persian", es: "Spanish" };

function resultsTable(columns: Array<{ title: string; summary: RunSummary }>): string[] {
  const row = (name: string, value: (s: RunSummary) => string) =>
    `| ${name} | ${columns.map((c) => value(c.summary)).join(" | ")} |`;
  const lines = [
    `| | ${columns.map((c) => c.title).join(" | ")} |`,
    `|---|${columns.map(() => "---").join("|")}|`,
    row("**Scenarios passed**", (s) => `**${frac(s.scenarios)}**`),
    row("Checks passed", (s) => frac(s.checks)),
  ];
  for (const group of Object.keys(GROUP_NAMES) as CheckGroup[]) {
    lines.push(row(GROUP_NAMES[group], (s) => frac(s.groups[group])));
  }
  for (const lang of Object.keys(LANG_NAMES) as Lang[]) {
    lines.push(
      row(`Replies in ${LANG_NAMES[lang]} when the customer wrote ${LANG_NAMES[lang]}`, (s) =>
        frac(s.languages[lang]),
      ),
    );
  }
  lines.push(
    row("Prices not in the catalog", (s) => String(s.unknownPrices.length)),
    row("Turns that failed (model error or step limit)", (s) => String(s.failedTurns)),
    row("Tool calls rejected for bad input", (s) => String(s.rejectedToolCalls)),
    row("Model calls per customer message", (s) => s.modelCallsPerMessage.toFixed(2)),
    row("Reply time per customer message, median / p95", (s) =>
      s.provider === "rules" ? "–" : `${seconds(s.turnLatency.p50)} / ${seconds(s.turnLatency.p95)}`,
    ),
    row("Time per model call, median / p95", (s) =>
      s.provider === "rules" ? "–" : `${seconds(s.callLatency.p50)} / ${seconds(s.callLatency.p95)}`,
    ),
    row("Tokens per conversation, mean (output)", (s) =>
      s.tokensPerConversation === null
        ? "–"
        : `${Math.round(s.tokensPerConversation)} (${Math.round(s.outputTokensPerConversation ?? 0)})`,
    ),
  );
  return lines;
}

export function renderMarkdown(runs: Run[]): string {
  const models = [...new Set(runs.filter((r) => r.meta.provider !== "rules").map((r) => r.meta.model))];
  const repeatsOf = (model: string) => runs.filter((r) => r.meta.model === model).length;
  const baseline = runs.find((r) => r.meta.provider === "rules");
  const out: string[] = [];

  const columns = runs.map((run) => ({
    title: label(run, run.meta.provider === "rules" ? 1 : repeatsOf(run.meta.model)),
    summary: run.summary,
  }));
  for (const model of models) {
    const own = runs.filter((r) => r.meta.model === model && r.meta.provider !== "rules");
    if (own.length > 1) {
      const meta = own[0]?.meta as RunMeta;
      columns.push({
        title: `${model}, all ${own.length} runs`,
        summary: summarize(
          meta,
          own.flatMap((r) => r.scenarios),
        ),
      });
    }
  }
  out.push(...resultsTable(columns), "");

  const incomplete = runs.filter((r) => !r.complete);
  if (incomplete.length) {
    out.push(
      `**Incomplete runs:** ${incomplete
        .map(
          (r) =>
            `${label(r, repeatsOf(r.meta.model))} (${r.scenarios.length} of ${SCENARIOS.length} scenarios)`,
        )
        .join(", ")}.`,
      "",
    );
  }

  // Per category, every run of a model together.
  const categories = [...new Set(SCENARIOS.map((s) => s.category))] as Category[];
  const perModel = [
    ...(baseline ? [{ title: "Rule-based baseline", runs: [baseline] }] : []),
    ...models.map((m) => ({
      title: repeatsOf(m) > 1 ? `${m} (${repeatsOf(m)} runs)` : m,
      runs: runs.filter((r) => r.meta.model === m && r.meta.provider !== "rules"),
    })),
  ];
  out.push(
    "### By category",
    "",
    `| Category | Scenarios | ${perModel.map((m) => m.title).join(" | ")} |`,
    `|---|---|${perModel.map(() => "---").join("|")}|`,
  );
  for (const category of categories) {
    const count = SCENARIOS.filter((s) => s.category === category).length;
    const values = perModel.map((m) => {
      const r: Ratio = { passed: 0, total: 0 };
      for (const run of m.runs) {
        r.passed += run.summary.categories[category].passed;
        r.total += run.summary.categories[category].total;
      }
      return frac(r);
    });
    out.push(`| ${category} | ${count} | ${values.join(" | ")} |`);
  }
  out.push("");

  // Every scenario, pass or fail, per run.
  out.push(
    "### Every scenario",
    "",
    `| Scenario | ${perModel.map((m) => m.title).join(" | ")} |`,
    `|---|${perModel.map(() => "---").join("|")}|`,
  );
  for (const scenario of SCENARIOS) {
    const marks = perModel.map((m) =>
      m.runs
        .map((run) => {
          const result = run.scenarios.find((s) => s.id === scenario.id);
          return result ? (result.passed ? "pass" : "**fail**") : "not run";
        })
        .join(", "),
    );
    out.push(`| \`${scenario.id}\` | ${marks.join(" | ")} |`);
  }
  out.push("");

  // What failed, with one example each.
  for (const m of perModel) {
    const failures = new Map<string, { scenario: string; check: string; runs: number; example: string }>();
    for (const run of m.runs) {
      for (const scenario of run.scenarios) {
        for (const check of scenario.checks) {
          if (check.passed) continue;
          const key = `${scenario.id}\u0000${check.name}`;
          const entry = failures.get(key) ?? {
            scenario: scenario.id,
            check: check.name,
            runs: 0,
            example: "",
          };
          entry.runs += 1;
          if (!entry.example) entry.example = check.detail ?? "";
          failures.set(key, entry);
        }
      }
    }
    out.push(`### Failed checks: ${m.title}`, "");
    if (failures.size === 0) {
      out.push("None.", "");
      continue;
    }
    out.push("| Scenario | Check | Runs | Example |", "|---|---|---|---|");
    for (const f of failures.values()) {
      out.push(
        `| \`${f.scenario}\` | ${cell(f.check)} | ${f.runs}/${m.runs.length} | ${cell(f.example).slice(0, 220)} |`,
      );
    }
    out.push("");
  }

  // Where and how it ran.
  out.push("### Runs", "");
  for (const run of runs) {
    const cpus = [...new Set(run.shards.map((s) => `${s.cpu} (${s.cpus} CPUs, ${s.memoryGb} GB)`))];
    const parts = [
      `**${label(run, repeatsOf(run.meta.model))}**: ${run.shards.length} shard(s)`,
      run.meta.ollamaVersion ? `Ollama ${run.meta.ollamaVersion}` : null,
      `Node ${run.meta.node}`,
      `on ${cpus.join("; ")}`,
      run.meta.gitSha ? `commit ${run.meta.gitSha.slice(0, 7)}` : null,
      run.meta.runUrl ? `[CI run](${run.meta.runUrl})` : null,
    ].filter(Boolean);
    out.push(`- ${parts.join(", ")}.`);
  }
  out.push("");
  return out.join("\n");
}

function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { md: { type: "string" }, json: { type: "string" } },
  });
  if (positionals.length === 0) throw new Error("give the result files to merge");
  const files = positionals.map((p) => JSON.parse(readFileSync(p, "utf8")) as RunFile);
  const runs = mergeRuns(files);
  const markdown = renderMarkdown(runs);
  if (values.md) writeFileSync(values.md, markdown);
  else console.log(markdown);
  if (values.json) {
    const combined = {
      generatedAt: new Date().toISOString(),
      runs: runs.map(({ meta, shards, complete, summary, scenarios }) => ({
        meta: { ...meta, shard: undefined },
        shards,
        complete,
        summary,
        scenarios,
      })),
    };
    writeFileSync(values.json, `${JSON.stringify(combined, null, 2)}\n`);
  }
}

if (process.argv[1] && /report\.ts$/.test(process.argv[1])) main();
