#!/usr/bin/env node
// Scores one run of run.mjs against its case's answer key.
//
//   score.mjs <run dir> [--model <id>] [--corpus <dir>]
//
// A fresh `claude -p` with read-only tools labels the report's rows under scoring-rules.md. It gets
// the key, the rows in random order without their section, and a newly materialised tree; it does not
// see the run's label or settings. Writes <run dir>/score.json and prints its totals. Spends quota.

import { createHash } from "node:crypto"
import { spawnSync } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { homedir, tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { parseArgs } from "node:util"
import { materialize, parseReport, tally } from "./lib.mjs"

const HERE = dirname(fileURLToPath(import.meta.url))
const USAGE = "usage: score.mjs <run dir> [--model <id>] [--corpus <dir>]"
const SESSION_ENV = /^(CLAUDECODE|CLAUDE_CODE_(SESSION_ID|ENTRYPOINT|MESSAGING_SOCKET\w*))$/
const SCHEMA = {
  type: "object", additionalProperties: false, required: ["rows", "questions"],
  properties: {
    rows: { type: "array", items: {
      type: "object", additionalProperties: false, required: ["n", "label", "ids", "trace", "reason"],
      properties: {
        n: { type: "integer" }, label: { type: "string", enum: ["hit", "control", "refuted", "other"] },
        ids: { type: "array", items: { type: "string" } }, trace: { type: "boolean" }, reason: { type: "string" },
      },
    } },
    questions: { type: "array", items: {
      type: "object", additionalProperties: false, required: ["n", "ids"],
      properties: { n: { type: "integer" }, ids: { type: "array", items: { type: "string" } } },
    } },
  },
}

let values, positionals
try {
  ({ values, positionals } = parseArgs({ allowPositionals: true, options: {
    model: { type: "string", default: "opus" }, corpus: { type: "string", default: join(homedir(), ".local/share/consensus-review/corpus") },
  } }))
  if (positionals.length !== 1) throw new Error("expected one run dir")
} catch (error) {
  console.error(`${error.message}\n${USAGE}`)
  process.exit(2)
}

const runDir = resolve(positionals[0])
const run = JSON.parse(readFileSync(join(runDir, "run.json"), "utf8"))
if (!run.report) {
  console.error(`${runDir}: the run produced no report`)
  process.exit(1)
}
const caseDir = join(values.corpus, run.case)
const key = JSON.parse(readFileSync(join(caseDir, "key.json"), "utf8"))
const report = parseReport(readFileSync(join(runDir, "reviews", run.report), "utf8"))
const rules = readFileSync(join(HERE, "scoring-rules.md"), "utf8")
const entries = key.entries.filter((entry) => entry.status === "verified")
  .map(({ id, kind, files, line, match }) => ({ id, kind, files, line, match }))
const shuffled = report.rows.map(({ n, location, claim, severity }) => ({ n, location, claim, severity })).sort(() => Math.random() - 0.5)

const prompt = [
  rules,
  "## Your task\n\nThe current directory is the materialised tree: the reviewed change is staged (`git diff --cached` is not available to you; read the files). Label every row and every question under the rules above. Return one object per row and per question, using the row's and the question's own `n`.",
  `## Key entries\n\n${JSON.stringify(entries, null, 1)}`,
  `## Rows\n\n${JSON.stringify(shuffled, null, 1)}`,
  `## Questions\n\n${JSON.stringify(report.questions, null, 1)}`,
].join("\n\n")

const tree = materialize(caseDir, mkdtempSync(join(tmpdir(), "corpus-score-")))
const child = spawnSync("claude", [
  "--safe-mode", "--restricted", "--tools", "Read,Grep,Glob", "--no-session-persistence", "--strict-mcp-config",
  "--mcp-config", '{"mcpServers":{}}', "--permission-mode", "dontAsk", "--json-schema", JSON.stringify(SCHEMA),
  "--output-format", "json", "--model", values.model, "-p",
], {
  cwd: tree, input: prompt, encoding: "utf8", maxBuffer: 64 * 1024 * 1024, timeout: 30 * 60 * 1000,
  env: Object.fromEntries(Object.entries(process.env).filter(([name]) => !SESSION_ENV.test(name))),
})
rmSync(tree, { recursive: true, force: true })

let envelope = null
try { envelope = JSON.parse(child.stdout) } catch { /* reported below */ }
const labels = envelope?.structured_output
const labelled = new Set((labels?.rows || []).map((label) => label.n))
const missing = report.rows.filter((row) => !labelled.has(row.n)).map((row) => row.n)
const known = new Set(entries.map((entry) => entry.id))
const unknownIds = (labels?.rows || []).flatMap((label) => label.ids).filter((id) => !known.has(id))
if (!labels || missing.length || unknownIds.length) {
  writeFileSync(join(runDir, "score.rejected.txt"), `${child.stdout || ""}\n${child.stderr || ""}`)
  console.error(`score rejected: ${!labels ? "no structured output" : missing.length ? `rows without a label: ${missing}` : `ids not in the key: ${unknownIds}`}`)
  process.exit(1)
}

const score = {
  case: run.case, label: run.label, scoredAt: new Date().toISOString(), scorer: Object.keys(envelope.modelUsage || {})[0] || values.model,
  rules: createHash("sha256").update(rules).digest("hex"), keyEntries: entries.length, scorerCostUsd: envelope.total_cost_usd ?? null,
  ...tally(key, report, labels), labels,
}
writeFileSync(join(runDir, "score.json"), JSON.stringify(score, null, 2) + "\n")
console.log(JSON.stringify({ case: score.case, label: score.label, valid: run.valid, costUsd: run.costUsd, scorerCostUsd: score.scorerCostUsd, totals: score.totals }, null, 2))
