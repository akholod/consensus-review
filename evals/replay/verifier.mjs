#!/usr/bin/env node
// Replays the finding-verifier on the exact inputs of an archived real review (or of a fixture tree
// with a findings file), with a chosen version of its prompt, so votes can be compared old vs new.
// Each non-dry run is a paid Opus session. See evals/replay/README.md.

import { execFileSync, spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs"
import { homedir, tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { parseArgs } from "node:util"
import { SESSION_ENV } from "../../scripts/lib/lanes.mjs"
import { materialize } from "../corpus/lib.mjs"
import {
  allPass, buildUserMessage, checkShare, countsByFile, extractVerdicts, makeIsReal, nextRunNumber, parseAgentFile, fixtureGate, labelledVotes,
  runFiles, scoreable, seedRegressions, stability, votesById,
} from "./lib.mjs"

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..")
const DATA = join(homedir(), ".local/share/consensus-review")
const AGENT = "agents/finding-verifier.md"
// The replay verifier has no Bash at all, unlike production: the reviewed diff is third-party text (see README).
const TOOLS = ["Read", "Grep", "Glob"]
const scrubbedEnv = () => Object.fromEntries(Object.entries(process.env).filter(([key]) => !SESSION_ENV.test(key)))
const json = (file) => JSON.parse(readFileSync(file, "utf8"))

const { positionals, values: opt } = parseArgs({
  allowPositionals: true,
  options: {
    case: { type: "string" }, name: { type: "string" }, archive: { type: "string" }, label: { type: "string" }, runs: { type: "string", default: "1" },
    "prompt-ref": { type: "string" }, corpus: { type: "string", default: join(DATA, "corpus") },
    out: { type: "string", default: join(DATA, "replay/verifier") }, tree: { type: "string" }, findings: { type: "string" },
    key: { type: "string" }, lang: { type: "string" }, "dry-run": { type: "boolean", default: false },
  },
})
const fail = (message) => { console.error(message); process.exit(2) }

function run() {
  const generic = Boolean(opt.name)
  if (!["old", "new"].includes(opt.label)) fail("--label old|new is required")
  if (generic ? !opt.tree || !opt.findings : !opt.case || !opt.archive) fail("run needs --case and --archive, or --name with --tree and --findings")
  const runs = Number(opt.runs)
  if (!Number.isInteger(runs) || runs < 1) fail("--runs must be a positive integer")
  const id = generic ? opt.name : opt.case
  const promptText = opt["prompt-ref"]
    ? execFileSync("git", ["show", `${opt["prompt-ref"]}:${AGENT}`], { cwd: ROOT, encoding: "utf8" })
    : readFileSync(join(ROOT, AGENT), "utf8")
  const { model, effort, body } = parseAgentFile(promptText)
  const promptSha256 = createHash("sha256").update(body).digest("hex")

  let findings, ids, lang = opt.lang ?? null, requirementsPath = null
  const caseDir = generic ? null : join(opt.corpus, opt.case)
  if (generic) {
    const loaded = json(opt.findings)
    findings = Array.isArray(loaded) ? loaded : loaded.findings
    ids = findings.map((f) => f.id)
  } else {
    const archive = resolve(opt.archive)
    findings = json(join(archive, "findings/verification.json")).findings
    ids = json(join(archive, "decisions/ids.json"))
    const settings = join(archive, "decisions/settings.json")
    if (!lang && existsSync(settings)) lang = json(settings).settings?.lang?.value ?? null
    const requirements = join(archive, "spec/requirements.md")
    if (existsSync(requirements)) requirementsPath = requirements
  }
  const schema = json(join(ROOT, "contracts/verdict.schema.json"))
  const files = Object.fromEntries(findings.filter((f) => ids.includes(f.id)).map((f) => [f.id, f.file]))
  const dir = join(opt.out, id)
  if (!opt["dry-run"]) mkdirSync(dir, { recursive: true })
  const first = nextRunNumber(existsSync(dir) ? readdirSync(dir) : [], opt.label)
  if (first > 1 && !opt["dry-run"]) console.log(`${opt.label}-${first - 1} already exists: new runs start at ${opt.label}-${first}`)

  for (let n = 0; n < runs; n++) {
    const k = first + n
    const scratch = mkdtempSync(join(tmpdir(), "replay-verifier-"))
    try {
      const repo = join(scratch, "tree")
      if (generic) cpSync(resolve(opt.tree), repo, { recursive: true })
      else materialize(caseDir, repo)
      const work = join(scratch, "work")
      mkdirSync(work)
      if (requirementsPath) cpSync(requirementsPath, join(work, "requirements.md"))
      if (generic) writeFileSync(join(work, "diff.patch"), execFileSync("git", ["-C", repo, "diff", "--cached"], { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 }))
      else cpSync(join(caseDir, "diff.patch"), join(work, "diff.patch"))
      const message = buildUserMessage({ findings, ids, diffPath: join(work, "diff.patch"), repo, requirementsPath: requirementsPath && join(work, "requirements.md"), lang })
      const args = ["-p", "--model", model, "--effort", effort, "--system-prompt", body, "--permission-mode", "dontAsk",
        "--tools", ...TOOLS, "--allowedTools", ...TOOLS, "--disallowedTools", "Write,Edit,NotebookEdit", "--strict-mcp-config",
        "--setting-sources", "", "--output-format", "json"]
      if (opt["dry-run"]) {
        const shown = args.map((a) => (a === body ? `<system prompt, ${body.length} chars: ${JSON.stringify(body.slice(0, 80))}...>` : a === "" ? '""' : a))
        console.log(`# run ${k}  cwd=${repo}\nclaude ${shown.join(" ")}  < user message\nprompt sha256: ${promptSha256}\nprompt ref: ${opt["prompt-ref"] ?? "working tree"}\n--- user message ---\n${message}\n`)
        continue
      }
      const result = spawnSync("claude", args, { cwd: repo, input: message, env: scrubbedEnv(), encoding: "utf8", maxBuffer: 256 * 1024 * 1024, timeout: 30 * 60 * 1000 })
      let envelope
      try { envelope = JSON.parse(result.stdout) } catch { envelope = { is_error: true, result: `exit ${result.status}: ${String(result.stderr || result.error || result.stdout).slice(0, 500)}` } }
      if (result.status !== 0) envelope.is_error = true
      const raw = String(envelope.result ?? "")
      const extracted = envelope.is_error ? { verdicts: [], invalid: [] } : extractVerdicts(raw, schema)
      const scored = scoreable(envelope, extracted.verdicts, ids)
      const name = `${opt.label}-${k}${scored.ok ? "" : ".failed"}.json`
      writeFileSync(join(dir, name), JSON.stringify({
        case: id, label: opt.label, promptRef: opt["prompt-ref"] ?? null, promptSha256, files, costUsd: envelope.total_cost_usd ?? null,
        ...(scored.ok ? {} : { failure: scored.reason }), verdicts: scored.verdicts, invalid: extracted.invalid, raw,
      }, null, 2) + "\n")
      console.log(`${join(dir, name)}: ${scored.ok ? `${scored.verdicts.length} verdicts, ${extracted.invalid.length} invalid` : `FAILED, not scored: ${scored.reason}`}`)
    } finally {
      rmSync(scratch, { recursive: true, force: true })
    }
  }
}

/** The answer key of a fixture: `{entries: [{id, kind: "seed"|"control", entry?}]}`. */
const readKey = (file) => json(file).entries

function compare() {
  const generic = Boolean(opt.name)
  const id = opt.name ?? opt.case
  if (!id) fail("compare needs --case or --name")
  const dir = join(opt.out, id)
  const names = readdirSync(dir)
  const load = (label) => {
    const { ok, failed } = runFiles(names, label)
    return { runs: ok.map((x) => json(join(dir, x.name))), failed: failed.map((x) => ({ file: x.name, reason: json(join(dir, x.name)).failure })) }
  }
  const old = load("old"), neu = load("new")
  const scratch = mkdtempSync(join(tmpdir(), "replay-compare-"))
  try {
    const tree = opt.tree ?? (generic ? null : materialize(join(opt.corpus, id), join(scratch, "tree")))
    const fs = tree && {
      isFile: (file) => existsSync(file) && statSync(file).isFile(),
      grepWord: (word) => spawnSync("git", ["grep", "-w", "-F", "-q", "--", word], { cwd: tree }).status === 0,
    }
    const files = Object.assign({}, ...[...old.runs, ...neu.runs].map((r) => r.files))
    const votes = (runs) => runs.map((r) => r.verdicts)
    const m2b = stability(votes(old.runs), votes(neu.runs))
    const out = { case: id, runs: { old: old.runs.length, new: neu.runs.length }, failedRuns: { old: old.failed, new: neu.failed } }
    out.M2a = tree ? checkShare(neu.runs.flatMap((r) => r.verdicts), makeIsReal(tree, fs)) : null
    out.M2b = m2b
    if (generic) {
      const entries = opt.key ? readKey(opt.key) : null
      out.votesById = labelledVotes(votes(old.runs), votes(neu.runs), entries)
      out.gate = fixtureGate(votes(old.runs), votes(neu.runs), entries)
      out.pass = allPass(m2b.pass, out.gate.pass)
    } else {
      const key = json(join(opt.corpus, id, "key.json"))
      const seeds = key.entries.filter((e) => e.kind === "seed" && e.origin === "found").map((e) => e.id)
      out.M2c = seedRegressions(votes(old.runs), votes(neu.runs), seeds)
      out.pass = allPass(m2b.pass, out.M2c.pass)
    }
    out.countsByFile = { old: old.runs.map((r) => countsByFile(r.verdicts, files)), new: neu.runs.map((r) => countsByFile(r.verdicts, files)) }
    console.log(JSON.stringify(out, null, 2))
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
}

const command = positionals[0]
if (command === "run") run()
else if (command === "compare") compare()
else fail("usage: verifier.mjs run|compare ...")
