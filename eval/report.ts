// Merges the files run.ts wrote (one per shard) into whole runs and writes a Markdown report and,
// optionally, one JSON file with everything. Runs of the same model on the same code are one
// "variant", shown as one column; files from different commits (before and after a change) can be
// merged into one report.
//
//   npm run eval:report -- --md report.md --json combined.json results/*.json
//   npm run eval:report -- --name f4f4a2c="Before the fixes" --name 71c9d87="After" before/*.json after/*.json
//
// --regrade grades the saved transcripts again with the graders of the code you run it from, so
// runs from different commits are measured the same way.

import { readFileSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { type CheckGroup, grade } from "./grade.js";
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

/** One model on one version of the code, over all its runs. */
export interface Variant {
  title: string;
  runs: Run[];
  summary: RunSummary;
}

const variantKey = (meta: RunMeta) => `${meta.provider}\u0000${meta.model}\u0000${meta.gitSha ?? ""}`;

/**
 * Grades a run file's transcripts again with the current scenarios and graders. Throws if a
 * transcript does not match its scenario's messages any more.
 */
export function regrade(file: RunFile): RunFile {
  return {
    ...file,
    scenarios: file.scenarios.map((result) => {
      const scenario = SCENARIOS.find((s) => s.id === result.id);
      const sent = result.turns.map((t) => t.customer);
      if (!scenario || JSON.stringify(sent) !== JSON.stringify(scenario.turns))
        throw new Error(`the transcript of ${result.id} does not match the current scenario`);
      const checks = grade(scenario, result.turns);
      return { ...result, checks, passed: checks.every((c) => c.passed) };
    }),
  };
}

/** Shards of the same provider, model, commit and repeat make one run. */
export function mergeRuns(files: RunFile[]): Run[] {
  const groups = new Map<string, RunFile[]>();
  for (const file of files) {
    const key = `${variantKey(file.meta)}\u0000${file.meta.repeat}`;
    groups.set(key, [...(groups.get(key) ?? []), file]);
  }
  const order = new Map(SCENARIOS.map((s, i) => [s.id, i]));
  return [...groups.values()]
    .map((group) => {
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
    })
    .sort((a, b) => a.meta.repeat - b.meta.repeat);
}

/**
 * Groups runs into variants: the rule-based baseline first, then each model, oldest code first.
 * `names` maps a commit (or its first characters) to a title for that version of the code, used
 * when one model was run on several versions. Commits given the same title are one variant: use it
 * for commits that differ only outside the product code.
 */
export function variantsOf(runs: Run[], names: Record<string, string> = {}): Variant[] {
  const nameOf = (sha: string | null) =>
    Object.entries(names).find(([prefix]) => sha?.startsWith(prefix))?.[1] ?? null;
  const keyOf = (meta: RunMeta) =>
    `${meta.provider}\u0000${meta.model}\u0000${nameOf(meta.gitSha) ?? meta.gitSha ?? ""}`;
  const startOf = (run: Run) => Math.min(...run.shards.map((s) => Date.parse(s.startedAt) || 0));
  // Runs keep the order of the CI runs (or commits) they came from, then their repeat number.
  const sourceOf = (run: Run) => run.meta.runUrl ?? run.meta.gitSha ?? "";
  const sourceStart = new Map<string, number>();
  for (const run of runs)
    sourceStart.set(sourceOf(run), Math.min(sourceStart.get(sourceOf(run)) ?? Infinity, startOf(run)));
  const order = (a: Run, b: Run) =>
    (sourceStart.get(sourceOf(a)) ?? 0) - (sourceStart.get(sourceOf(b)) ?? 0) ||
    sourceOf(a).localeCompare(sourceOf(b)) ||
    a.meta.repeat - b.meta.repeat;
  const groups = new Map<string, Run[]>();
  for (const run of runs) groups.set(keyOf(run.meta), [...(groups.get(keyOf(run.meta)) ?? []), run]);
  const variantsPerModel = new Map<string, number>();
  for (const own of groups.values()) {
    const model = own[0]?.meta.model ?? "";
    variantsPerModel.set(model, (variantsPerModel.get(model) ?? 0) + 1);
  }
  const variants = [...groups.values()].map((group) => {
    const own = [...group].sort(order);
    const meta = own[0]?.meta as RunMeta;
    const base = meta.provider === "rules" ? "Rule-based baseline" : meta.model;
    const name = nameOf(meta.gitSha);
    // A model run on one version of the code needs no name for it.
    const several = (variantsPerModel.get(meta.model) ?? 0) > 1;
    const title = !several ? base : name ? `${base}, ${name}` : `${base} @ ${meta.gitSha?.slice(0, 7)}`;
    return {
      title,
      runs: own,
      summary: summarize(
        meta,
        own.flatMap((r) => r.scenarios),
      ),
      started: Math.min(...own.map(startOf)),
      rules: meta.provider === "rules",
    };
  });
  return variants
    .sort((a, b) => Number(b.rules) - Number(a.rules) || a.started - b.started)
    .map(({ title, runs: own, summary }) => ({ title, runs: own, summary }));
}

const pct = (r: Ratio) => (r.total ? `${Math.round((100 * r.passed) / r.total)}%` : "–");
const frac = (r: Ratio) => (r.total ? `${r.passed}/${r.total} (${pct(r)})` : "–");
const seconds = (ms: number) => `${(ms / 1000).toFixed(ms < 10_000 ? 1 : 0)} s`;
const cell = (text: string) => text.replace(/\|/g, "\\|").replace(/\s+/g, " ").trim();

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

function resultsTable(variants: Variant[]): string[] {
  const row = (name: string, value: (v: Variant) => string) =>
    `| ${name} | ${variants.map(value).join(" | ")} |`;
  const timed = (v: Variant, text: string) => (v.summary.provider === "rules" ? "–" : text);
  const lines = [
    `| | ${variants.map((v) => v.title).join(" | ")} |`,
    `|---|${variants.map(() => "---").join("|")}|`,
    row("Runs", (v) => String(v.runs.length)),
    row("**Scenarios passed**", (v) => `**${frac(v.summary.scenarios)}**`),
    row("Scenarios passed in each run", (v) =>
      v.runs.map((r) => `${r.summary.scenarios.passed}/${r.summary.scenarios.total}`).join(", "),
    ),
    row("Checks passed", (v) => frac(v.summary.checks)),
  ];
  for (const group of Object.keys(GROUP_NAMES) as CheckGroup[]) {
    lines.push(row(GROUP_NAMES[group], (v) => frac(v.summary.groups[group])));
  }
  for (const lang of Object.keys(LANG_NAMES) as Lang[]) {
    lines.push(
      row(`Replies in ${LANG_NAMES[lang]} to a customer writing ${LANG_NAMES[lang]}`, (v) =>
        frac(v.summary.languages[lang]),
      ),
    );
  }
  lines.push(
    row("Prices not in the catalog", (v) => String(v.summary.unknownPrices.length)),
    row("Turns that failed (model error or step limit)", (v) => String(v.summary.failedTurns)),
    row("Tool calls rejected for bad input", (v) => String(v.summary.rejectedToolCalls)),
    row("Model calls per customer message", (v) => v.summary.modelCallsPerMessage.toFixed(2)),
    row("Reply time per customer message, median / p95", (v) =>
      timed(v, `${seconds(v.summary.turnLatency.p50)} / ${seconds(v.summary.turnLatency.p95)}`),
    ),
    row("Time per model call, median / p95", (v) =>
      timed(v, `${seconds(v.summary.callLatency.p50)} / ${seconds(v.summary.callLatency.p95)}`),
    ),
    row("Tokens per conversation, mean (of which output)", (v) =>
      v.summary.tokensPerConversation === null
        ? "–"
        : `${Math.round(v.summary.tokensPerConversation)} (${Math.round(v.summary.outputTokensPerConversation ?? 0)})`,
    ),
  );
  return lines;
}

export function renderMarkdown(runs: Run[], names: Record<string, string> = {}): string {
  const variants = variantsOf(runs, names);
  const out: string[] = [...resultsTable(variants), ""];

  const incomplete = runs.filter((r) => !r.complete);
  if (incomplete.length) {
    out.push(
      `**Incomplete runs:** ${incomplete
        .map(
          (r) =>
            `${r.meta.model} run ${r.meta.repeat} (${r.scenarios.length} of ${SCENARIOS.length} scenarios)`,
        )
        .join(", ")}.`,
      "",
    );
  }

  const categories = [...new Set(SCENARIOS.map((s) => s.category))] as Category[];
  out.push(
    "### By category",
    "",
    `| Category | Scenarios | ${variants.map((v) => v.title).join(" | ")} |`,
    `|---|---|${variants.map(() => "---").join("|")}|`,
  );
  for (const category of categories) {
    const count = SCENARIOS.filter((s) => s.category === category).length;
    out.push(
      `| ${category} | ${count} | ${variants.map((v) => frac(v.summary.categories[category])).join(" | ")} |`,
    );
  }
  out.push("");

  out.push(
    "### Every scenario",
    "",
    "Runs in which the scenario passed.",
    "",
    `| Scenario | ${variants.map((v) => v.title).join(" | ")} |`,
    `|---|${variants.map(() => "---").join("|")}|`,
  );
  for (const scenario of SCENARIOS) {
    const marks = variants.map((v) => {
      const results = v.runs.flatMap((r) => r.scenarios.filter((s) => s.id === scenario.id));
      const passed = results.filter((s) => s.passed).length;
      const text = `${passed}/${results.length}`;
      return passed < results.length ? `**${text}**` : text;
    });
    out.push(`| \`${scenario.id}\` | ${marks.join(" | ")} |`);
  }
  out.push("");

  for (const v of variants) {
    const failures = new Map<string, { scenario: string; check: string; runs: number; example: string }>();
    for (const run of v.runs) {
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
    out.push(`### Failed checks: ${v.title}`, "");
    if (failures.size === 0) {
      out.push("None.", "");
      continue;
    }
    out.push("| Scenario | Check | Runs | Example |", "|---|---|---|---|");
    for (const f of failures.values()) {
      out.push(
        `| \`${f.scenario}\` | ${cell(f.check)} | ${f.runs}/${v.runs.length} | ${cell(f.example).slice(0, 220)} |`,
      );
    }
    out.push("");
  }

  out.push("### Runs", "");
  for (const v of variants) {
    for (const [i, run] of v.runs.entries()) {
      const cpus = [...new Set(run.shards.map((s) => `${s.cpu} (${s.cpus} CPUs, ${s.memoryGb} GB)`))];
      const parts = [
        `**${v.title}, run ${i + 1}**: ${run.shards.length} shard(s)`,
        run.meta.ollamaVersion ? `Ollama ${run.meta.ollamaVersion}` : null,
        `Node ${run.meta.node}`,
        `on ${cpus.join("; ")}`,
        run.meta.gitSha ? `commit ${run.meta.gitSha.slice(0, 7)}` : null,
        run.meta.runUrl ? `[CI run](${run.meta.runUrl})` : null,
      ].filter(Boolean);
      out.push(`- ${parts.join(", ")}.`);
    }
  }
  out.push("");
  return out.join("\n");
}

function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      md: { type: "string" },
      json: { type: "string" },
      name: { type: "string", multiple: true },
      regrade: { type: "boolean", default: false },
    },
  });
  if (positionals.length === 0) throw new Error("give the result files to merge");
  const names = Object.fromEntries(
    (values.name ?? []).map((pair) => {
      const at = pair.indexOf("=");
      return [pair.slice(0, at), pair.slice(at + 1)];
    }),
  );
  const files = positionals
    .map((p) => JSON.parse(readFileSync(p, "utf8")) as RunFile)
    .map((file) => (values.regrade ? regrade(file) : file));
  const runs = mergeRuns(files);
  const note = values.regrade
    ? "Checks recomputed from the saved transcripts with the current graders (`--regrade`).\n\n"
    : "";
  const markdown = note + renderMarkdown(runs, names);
  if (values.md) writeFileSync(values.md, markdown);
  else console.log(markdown);
  if (values.json) {
    const combined = {
      generatedAt: new Date().toISOString(),
      variants: variantsOf(runs, names).map((v) => ({
        title: v.title,
        summary: v.summary,
        runs: v.runs.map(({ meta, shards, complete, summary, scenarios }) => ({
          repeat: meta.repeat,
          shards,
          complete,
          summary,
          scenarios,
        })),
      })),
    };
    writeFileSync(values.json, `${JSON.stringify(combined, null, 2)}\n`);
  }
}

if (process.argv[1] && /report\.ts$/.test(process.argv[1])) main();
