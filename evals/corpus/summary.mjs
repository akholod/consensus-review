#!/usr/bin/env node
// Compares the scored runs of the corpus: one block per case and label, as Markdown.
//
//   summary.mjs [--case <regex>] [--label <regex>] [--runs <dir>] [--json]
//
// A run without score.json is listed as unscored and left out. Runs scored under different
// scoring-rules.md or key hashes are flagged: their numbers do not compare.

import { existsSync, readdirSync, readFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import { parseArgs } from "node:util"
import { compareRuns } from "./lib.mjs"

let values
try {
  ({ values } = parseArgs({ options: {
    case: { type: "string", default: "" }, label: { type: "string", default: "" }, json: { type: "boolean" },
    runs: { type: "string", default: join(homedir(), ".local/share/consensus-review/runs") },
  } }))
} catch (error) {
  console.error(`${error.message}\nusage: summary.mjs [--case <regex>] [--label <regex>] [--runs <dir>] [--json]`)
  process.exit(2)
}

const read = (file) => JSON.parse(readFileSync(file, "utf8"))
const groups = new Map()
let unscored = 0
for (const caseId of existsSync(values.runs) ? readdirSync(values.runs).sort() : []) {
  if (!new RegExp(values.case).test(caseId)) continue
  for (const dir of readdirSync(join(values.runs, caseId)).sort()) {
    const base = join(values.runs, caseId, dir)
    if (!existsSync(join(base, "run.json"))) continue
    const run = read(join(base, "run.json"))
    if (!new RegExp(values.label).test(run.label)) continue
    if (!existsSync(join(base, "score.json"))) { unscored++; continue }
    const key = `${caseId}\n${run.label}`
    groups.set(key, [...(groups.get(key) || []), { run, score: read(join(base, "score.json")) }])
  }
}
const blocks = [...groups.values()].map(compareRuns).filter(Boolean)
if (values.json) {
  console.log(JSON.stringify(blocks, null, 2))
  process.exit(0)
}

const MARK = { reported: "R", parked: "p", question: "q", absent: "·" }
const pct = (value) => `${Math.round(value * 100)}%`
for (const block of blocks) {
  console.log(`## ${block.case} — ${block.label}\n`)
  console.log(`${block.valid} valid of ${block.runs} runs · $${block.costUsd.toFixed(2)} and ${Math.round(block.seconds / 60)} min per run · ${block.gradedRows.toFixed(1)} P0–P2 rows per run · refuted ${block.refuted} · controls reported ${block.controlsReported}`)
  if (block.rules.length > 1 || block.keys.length > 1) console.log("\n**Scored under different rules or key versions: these runs do not compare. Score them again.**")
  for (const [origin, recall] of Object.entries(block.recall)) {
    console.log(`\n**${origin}**: ${pct(recall.mean)} of ${recall.total} seeds per run · in every run ${recall.stable} · in none ${recall.never}`)
  }
  console.log("\n| Seed | Origin | Severity | Runs (R reported, p parked, q question, · absent) | Reported |\n|---|---|---|---|---|")
  for (const seed of block.seeds) {
    console.log(`| ${seed.id} | ${seed.origin} | ${seed.severity ?? "–"} | ${seed.outcomes.map((outcome) => MARK[outcome]).join(" ")} | ${seed.reported}/${block.valid} |`)
  }
  console.log("")
}
if (unscored) console.log(`${unscored} run(s) not scored yet.`)
