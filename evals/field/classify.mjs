#!/usr/bin/env node
// Classifies saved digests into rows: one per finding (what the executor did with it and why) and one
// per report. Calls `claude -p` once per digest, with no tools, so it draws on the usage quota.
//
//   classify.mjs [--data <dir>] [--model <id>] [--limit <n>] [--only <regex>] [--all] [--dry-run]
//
// A digest that already has `rows/<report>.jsonl` is skipped, and so is one without an executor
// session (nothing to classify) unless --all. Delete a rows file to classify its digest again.
// A reply with an invalid or unreadable row is saved as `rows/<report>.rejected.txt` and not counted.
// Prints one JSON line per digest and exits 1 when any digest failed.

import { spawnSync } from "node:child_process"
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { parseArgs } from "node:util"
import { brokenRows, parseRows, reportKey, rowErrors } from "./lib.mjs"

const HERE = dirname(fileURLToPath(import.meta.url))
const USAGE = "usage: classify.mjs [--data <dir>] [--model <id>] [--limit <n>] [--only <regex>] [--all] [--dry-run]"
// A nested `claude -p` must not join the calling Claude Code session (see scripts/lib/lanes.mjs).
const SESSION_ENV = /^(CLAUDECODE|CLAUDE_CODE_(SESSION_ID|ENTRYPOINT|MESSAGING_SOCKET\w*))$/

let values
try {
  ({ values } = parseArgs({ options: {
    data: { type: "string", default: join(homedir(), ".local/share/consensus-review/field") },
    model: { type: "string", default: "sonnet" },
    limit: { type: "string" },
    only: { type: "string" },
    all: { type: "boolean" },
    "dry-run": { type: "boolean" },
  } }))
} catch (error) {
  console.error(`${error.message}\n${USAGE}`)
  process.exit(2)
}

const digests = join(values.data, "digests"), rowsDir = join(values.data, "rows")
mkdirSync(rowsDir, { recursive: true })
const prompt = readFileSync(join(HERE, "classify-prompt.md"), "utf8")
const only = values.only ? new RegExp(values.only) : null
const limit = values.limit ? Number(values.limit) : Infinity
if (Number.isNaN(limit)) {
  console.error(`--limit ${values.limit}: expected a number\n${USAGE}`)
  process.exit(2)
}

let done = 0, failed = 0
for (const file of readdirSync(digests).sort()) {
  if (!file.endsWith(".txt") || (only && !only.test(file)) || done >= limit) continue
  const key = reportKey(file), out = join(rowsDir, `${key}.jsonl`)
  if (existsSync(out)) continue
  const digest = readFileSync(join(digests, file), "utf8")
  if (!values.all && !digest.includes("\n# EXECUTOR SESSION ")) continue
  done++
  if (values["dry-run"]) { console.log(JSON.stringify({ report: key, chars: digest.length })); continue }

  const run = spawnSync("claude", [
    "--safe-mode", "--restricted", "--tools", "", "--no-session-persistence", "--strict-mcp-config",
    "--mcp-config", '{"mcpServers":{}}', "--output-format", "json", "--model", values.model, "-p",
  ], {
    input: prompt.replace("{{REPORT}}", key) + digest, encoding: "utf8", maxBuffer: 64 * 1024 * 1024, timeout: 15 * 60 * 1000,
    env: Object.fromEntries(Object.entries(process.env).filter(([name]) => !SESSION_ENV.test(name))),
  })
  if (run.error?.code === "ENOENT") {
    console.error("classify.mjs: the `claude` CLI is not on PATH")
    process.exit(2)
  }
  let envelope = null
  try { envelope = JSON.parse(run.stdout) } catch { /* reported below */ }
  const reply = envelope && !envelope.is_error && typeof envelope.result === "string" ? envelope.result : null
  const rows = parseRows(reply || "").map((row) => ({ ...row, report: key }))
  const broken = brokenRows(reply || "")
  const errors = rows.flatMap((row) => rowErrors(row).map((error) => `${row.title || row.kind}: ${error}`))
  if (broken) errors.push(`${broken} row(s) are not valid JSON on one line`)
  if (rows.filter((row) => row.kind === "report").length !== 1) errors.push("expected exactly one report row")
  if (run.error) errors.push(String(run.error.message))
  if (!reply || errors.length) {
    failed++
    writeFileSync(join(rowsDir, `${key}.rejected.txt`), `${errors.join("\n")}\n\n${reply ?? `${run.stdout || ""}\n${run.stderr || ""}`}`)
    console.log(JSON.stringify({ report: key, ok: false, errors: errors.slice(0, 5), rc: run.status }))
    continue
  }
  const stamp = { model: Object.keys(envelope.modelUsage || {})[0] || values.model, classifiedAt: new Date().toISOString() }
  writeFileSync(out, rows.map((row) => JSON.stringify(row.kind === "report" ? { ...row, ...stamp } : row)).join("\n") + "\n")
  console.log(JSON.stringify({ report: key, ok: true, findings: rows.length - 1, costUsd: envelope.total_cost_usd ?? null }))
}
if (failed) process.exit(1)
