#!/usr/bin/env node
// Prints the field metrics from the classified rows, as Markdown.
//
//   report.mjs [--data <dir>] [--type code|plan|recheck|all] [--since <date>] [--until <date>]
//              [--by month|week] [--sample <n>] [--misses] [--json]
//
// --by      one row per period, to see a trend across plugin versions
// --sample  n random triaged rows with their evidence, for checking the classifier by hand
// --misses  the problems that surfaced after a report and that the report did not state
//
// Rates are over triaged rows; the definitions are in lib.mjs (`summarize`). Rows of one report are
// not independent, so the 95% interval understates the real spread.

import { existsSync, readdirSync, readFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import { parseArgs } from "node:util"
import { groupSummaries, parseRows, period, reportDate, reportKey, summarize } from "./lib.mjs"

const USAGE = "usage: report.mjs [--data <dir>] [--type code|plan|recheck|all] [--since <date>] [--until <date>] [--by month|week] [--sample <n>] [--misses] [--json]"
let values
try {
  ({ values } = parseArgs({ options: {
    data: { type: "string", default: join(homedir(), ".local/share/consensus-review/field") },
    type: { type: "string", default: "code" },
    since: { type: "string" }, until: { type: "string" }, by: { type: "string" },
    sample: { type: "string" }, misses: { type: "boolean" }, json: { type: "boolean" },
  } }))
  if (values.by && !["month", "week"].includes(values.by)) throw new Error(`--by ${values.by}: expected month or week`)
} catch (error) {
  console.error(`${error.message}\n${USAGE}`)
  process.exit(2)
}

const rowsDir = join(values.data, "rows")
const all = []
for (const file of existsSync(rowsDir) ? readdirSync(rowsDir).sort() : []) {
  if (!file.endsWith(".jsonl")) continue
  for (const row of parseRows(readFileSync(join(rowsDir, file), "utf8"))) all.push({ ...row, report: reportKey(file) })
}
const dates = new Map(all.filter((row) => row.kind === "report").map((row) => [row.report, reportDate(row.date)]))
const dateOf = (row) => reportDate(row.report) || dates.get(row.report) || null
const inRange = (row) => {
  const date = dateOf(row)
  if ((values.since || values.until) && !date) return false
  return (!values.since || date >= values.since) && (!values.until || date <= values.until)
    && (values.type === "all" || row.review_type === values.type)
}
const findings = all.filter((row) => row.kind === "finding" && inRange(row))
const reports = all.filter((row) => row.kind === "report" && inRange(row))
const graded = findings.filter((row) => ["P0", "P1", "P2"].includes(row.severity))

if (values.json) {
  const table = (rows, keyOf) => Object.fromEntries(groupSummaries(rows, keyOf))
  console.log(JSON.stringify({
    reports: reports.length, total: summarize(findings),
    bySeverity: table(findings, (row) => row.severity), byDimension: table(graded, (row) => row.dimension),
    byDimensionSeverity: table(graded, (row) => `${row.dimension} ${row.severity}`),
    ...(values.by ? { byPeriod: table(graded.filter(dateOf), (row) => period(dateOf(row), values.by)) } : {}),
  }, null, 2))
  process.exit(0)
}

const pct = (value) => value === null ? "–" : `${Math.round(value * 100)}%`
const line = (label, s) => `| ${label} | ${s.n} | ${s.triaged} | ${pct(s.accepted)}${s.acceptedCI ? ` (${pct(s.acceptedCI[0])}–${pct(s.acceptedCI[1])})` : ""} | ${pct(s.wrongRate)} | ${pct(s.noiseRate)} | ${pct(s.unknownContextRate)} | ${pct(s.ignoredRate)} |`
const table = (title, groups) => {
  console.log(`\n## ${title}\n\n| | Rows | Triaged | Accepted (95%) | Wrong | Noise | Unknown decision | Ignored |\n|---|---|---|---|---|---|---|---|`)
  for (const [key, summary] of groups) console.log(line(key, summary))
}
const ORDER = ["P0", "P1", "P2", "unverified", "question", "dropped"]

console.log(`# Field metrics: ${values.type} reviews\n\n${reports.length} reports, ${findings.length} rows${values.since || values.until ? `, ${values.since || "…"} to ${values.until || "…"}` : ""}.`)
table("By severity", groupSummaries(findings, (row) => row.severity).sort((a, b) => ORDER.indexOf(a[0]) - ORDER.indexOf(b[0])))
table("P0–P2 by dimension", groupSummaries(graded, (row) => row.dimension))
table("P0–P2 by dimension and severity", groupSummaries(graded, (row) => `${row.dimension} ${row.severity}`))
table("P0–P2 by source", groupSummaries(graded, (row) => row.source))
if (values.by) table(`P0–P2 by ${values.by}`, groupSummaries(graded.filter(dateOf), (row) => period(dateOf(row), values.by)).sort((a, b) => a[0].localeCompare(b[0])))

const reasons = new Map()
for (const row of findings) {
  if (["rejected", "deferred"].includes(row.outcome)) reasons.set(row.reject_reason, (reasons.get(row.reject_reason) || 0) + 1)
}
console.log("\n## Why rows were rejected or deferred\n\n| Reason | Rows |\n|---|---|")
for (const [reason, count] of [...reasons].sort((a, b) => b[1] - a[1])) console.log(`| ${reason} | ${count} |`)

if (values.misses) {
  console.log("\n## Misses\n")
  for (const report of reports) {
    for (const miss of report.misses || []) console.log(`- **${miss.kind}** (${miss.found_by}) ${report.report}: ${miss.title}`)
    if (!report.misses && report.missed_by_review && !/^(none|no |n\/a|not |nothing)/i.test(report.missed_by_review)) {
      console.log(`- **unsorted** ${report.report}: ${report.missed_by_review}`)
    }
  }
}

if (values.sample) {
  const pool = findings.filter((row) => ["fixed", "partially_fixed", "deferred", "rejected"].includes(row.outcome))
  console.log("\n## Sample to check by hand\n")
  for (let left = Math.min(Number(values.sample), pool.length); left > 0; left--) {
    const [row] = pool.splice(Math.floor(Math.random() * pool.length), 1)
    console.log(`- ${row.report} · ${row.severity} ${row.dimension} · **${row.outcome}**${row.reject_reason === "n/a" ? "" : ` (${row.reject_reason})`}\n  - ${row.title}\n  - reason: ${row.reason_text || "–"}\n  - evidence: ${row.evidence || "–"}`)
  }
}
