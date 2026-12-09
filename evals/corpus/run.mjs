#!/usr/bin/env node
// Runs /consensus-review on one corpus case and keeps everything the run produced.
//
//   run.mjs <case id> [--label <name>] [--args "<review arguments>"] [--model <id>]
//           [--plugin <dir>] [--corpus <dir>] [--runs <dir>] [--timeout-min <n>]
//
// The case is materialised into a fresh temp repository and reviewed there by a nested
// `claude -p --permission-mode auto` with this working tree as the plugin (--plugin for another copy,
// e.g. an older version). That session runs with your rights and spends quota: one run costs dollars.
//
// Writes <runs>/<case id>/<stamp>-<label>/: run.json, session.jsonl (the stream), reviews/ (the
// tree's .reviews: the final report and the run archive). Prints run.json's content; exits 1 when the
// run produced no report.

import { execFileSync, spawnSync } from "node:child_process"
import { appendFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { homedir, tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { parseArgs } from "node:util"
import { materialize } from "./lib.mjs"

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..")
const SHARE = join(homedir(), ".local/share/consensus-review")
const USAGE = 'usage: run.mjs <case id> [--label <name>] [--args "<review arguments>"] [--model <id>] [--plugin <dir>] [--corpus <dir>] [--runs <dir>] [--timeout-min <n>]'
// A nested `claude -p` must not join the calling Claude Code session (see scripts/lib/lanes.mjs).
const SESSION_ENV = /^(CLAUDECODE|CLAUDE_CODE_(SESSION_ID|ENTRYPOINT|MESSAGING_SOCKET\w*))$/

let values, positionals
try {
  ({ values, positionals } = parseArgs({ allowPositionals: true, options: {
    label: { type: "string", default: "default" }, args: { type: "string", default: "" }, model: { type: "string", default: "opus" },
    plugin: { type: "string", default: ROOT }, corpus: { type: "string", default: join(SHARE, "corpus") },
    runs: { type: "string", default: join(SHARE, "runs") }, "timeout-min": { type: "string", default: "90" },
  } }))
  if (positionals.length !== 1) throw new Error("expected one case id")
  if (!/^[\w.-]+$/.test(values.label)) throw new Error(`--label ${values.label}: letters, digits, dot, dash and underscore only`)
  if (!(Number(values["timeout-min"]) > 0)) throw new Error(`--timeout-min ${values["timeout-min"]}: expected a positive number`)
} catch (error) {
  console.error(`${error.message}\n${USAGE}`)
  process.exit(2)
}

const [caseId] = positionals
const caseDir = join(values.corpus, caseId)
if (!existsSync(join(caseDir, "case.json"))) {
  console.error(`no case ${caseId} in ${values.corpus}`)
  process.exit(2)
}
const plugin = resolve(values.plugin)
const git = (...args) => { try { return execFileSync("git", args, { cwd: plugin, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim() } catch { return null } }
const stamp = new Date().toISOString().replace(/[-:]|\.\d+/g, "")
const out = join(values.runs, caseId, `${stamp}-${values.label}`)
mkdirSync(out, { recursive: true })

const tree = materialize(caseDir, mkdtempSync(join(tmpdir(), "corpus-run-")))
// The run archive is written only when .reviews/ is ignored; an exclude entry keeps the tree's own .gitignore as reviewed.
appendFileSync(join(tree, ".git/info/exclude"), ".reviews/\n")

const prompt = `/consensus-review:consensus-review ${values.args}`.trim()
const started = Date.now()
const session = join(out, "session.jsonl")
const child = spawnSync("claude", [
  "-p", "--setting-sources", "project,local", "--plugin-dir", plugin, "--permission-mode", "auto", "--model", values.model,
  "--output-format", "stream-json", "--verbose", prompt,
], {
  cwd: tree, timeout: Number(values["timeout-min"]) * 60000, stdio: ["ignore", openSync(session, "w"), openSync(join(out, "stderr.txt"), "w")],
  env: Object.fromEntries(Object.entries(process.env).filter(([name]) => !SESSION_ENV.test(name))),
})

let envelope = null
for (const line of readFileSync(session, "utf8").split("\n")) {
  if (!line.includes('"type":"result"')) continue
  try {
    const event = JSON.parse(line)
    if (event.type === "result") envelope = event
  } catch { /* a truncated last line */ }
}
const reviews = join(tree, ".reviews")
if (existsSync(reviews)) cpSync(reviews, join(out, "reviews"), { recursive: true })
const produced = existsSync(join(out, "reviews")) ? readdirSync(join(out, "reviews")) : []
const report = produced.filter((name) => name.endsWith(".md")).sort().at(-1) || null
const archive = produced.filter((name) => existsSync(join(out, "reviews", name, "meta.json"))).sort().at(-1) || null
const diffFiles = (file) => existsSync(file) ? [...readFileSync(file, "utf8").matchAll(/^diff --git a\/(\S+) /gm)].map((match) => match[1]).sort().join("\n") : null
// Null when the run left no archive to compare with.
const archivedFiles = archive && diffFiles(join(out, "reviews", archive, "diff.patch"))
const reviewedCaseDiff = archivedFiles === null ? null : archivedFiles === diffFiles(join(caseDir, "diff.patch"))
const run = {
  case: caseId, label: values.label, args: values.args, model: values.model, startedAt: new Date(started).toISOString(),
  plugin: { dir: plugin, version: JSON.parse(readFileSync(join(plugin, "package.json"), "utf8")).version, commit: git("rev-parse", "HEAD"), dirty: Boolean(git("status", "--porcelain", "--", "agents", "commands", "contracts", "prompts", "scripts", "src", "presets")) },
  seconds: Math.round((Date.now() - started) / 1000), rc: child.status, timedOut: child.error?.code === "ETIMEDOUT",
  costUsd: envelope?.total_cost_usd ?? null, turns: envelope?.num_turns ?? null, denials: envelope?.permission_denials?.length ?? null,
  models: Object.keys(envelope?.modelUsage || {}), report, archive,
  reviewedCaseDiff,
  // A run counts only when it reached its final report on the case's own diff, with no error and no permission denied.
  valid: Boolean(report) && child.status === 0 && envelope?.is_error === false && envelope.permission_denials?.length === 0 && reviewedCaseDiff !== false,
}
writeFileSync(join(out, "run.json"), JSON.stringify(run, null, 2) + "\n")
rmSync(tree, { recursive: true, force: true })
console.log(JSON.stringify({ dir: out, ...run }, null, 2))
if (!report) process.exit(1)
