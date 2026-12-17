# Evaluation results, 2026-12-17

The raw results behind [docs/evaluation.md](../../../docs/evaluation.md): every complete run of the [LLM eval workflow](../../../.github/workflows/llm-eval.yml) with gpt-oss:20b on Ollama 0.40.23, as the workflow wrote them. Each folder is named after the commit the CI run tested.

| Folder | CI run | Product code |
|---|---|---|
| [214277b](214277b) | [50067653582](https://github.com/M-SadeghSalami/ai-sales-agent/actions/runs/50067653582) | before the fixes |
| [f4f4a2c](f4f4a2c) | [50071536278](https://github.com/M-SadeghSalami/ai-sales-agent/actions/runs/50071536278) | before the fixes |
| [e840dd0](e840dd0) | [50075386792](https://github.com/M-SadeghSalami/ai-sales-agent/actions/runs/50075386792) | after the fixes |
| [86f69cc](86f69cc) | [50080736662](https://github.com/M-SadeghSalami/ai-sales-agent/actions/runs/50080736662) | after the fixes |

Between the two commits of each pair, only the evaluation changed, not the product code.

- `model-<run>-<shard>.json` is one shard of one run: for each scenario, every customer message, reply, tool call (with its input and whether the tool rejected it) and the state of the store afterwards, plus the time, token counts and tool calls of each model call, and the checks as graded in CI.
- `rules.json` is the rule-based baseline, run by the same CI run.

[report.md](report.md) grades every transcript again with the graders of version 1.2.0, so that all four runs are measured the same way:

```bash
npm run eval:report -- --regrade --md eval/results/2026-12-17/report.md \
  --name 214277b="before the fixes" --name f4f4a2c="before the fixes" \
  --name e840dd0="after the fixes" --name 86f69cc="after the fixes" \
  eval/results/2026-12-17/*/model-*.json eval/results/2026-12-17/86f69cc/rules.json
```
