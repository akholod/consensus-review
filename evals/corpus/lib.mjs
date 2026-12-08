// Corpus of real reviewed changes: each case is a base tree, the diff a review actually looked at,
// and an answer key built from what happened afterwards. See evals/README.md.

import { execFileSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { basename, dirname, join } from "node:path"

const run = (cwd, bin, ...args) => execFileSync(bin, args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 256 * 1024 * 1024 })
const FIXED = ["fixed", "partially_fixed"]
// A reviewer that rates a real defect one step off still found it.
const ACCEPTED = { P0: ["P0", "P1"], P1: ["P0", "P1", "P2"], P2: ["P1", "P2"] }

/**
 * A draft answer key from one review's structured findings (`findings/synthesis.json` of a run
 * archive) and the field rows that say what the executor did with them, joined on the finding id, or
 * on `file:line` for a row from a report that prints no ids.
 * - a P0–P2 finding the executor fixed becomes a seed with origin `found`;
 * - a finding rejected because the reviewer's claim was false becomes a control: reporting it again is a false positive;
 * - every other finding is left out: noise or an unknown decision is neither a defect nor a false claim;
 * - a miss recorded for the report (`missed_in_reviewed_change`) becomes a seed with origin `missed` and no files yet.
 * A `found` entry is `verified` by the executor's own decision. A `missed` one starts as `draft`:
 * someone has to locate it in the reviewed code before it is scored.
 */
export function draftKey(findings, rows) {
  const findingRows = rows.filter((row) => row.kind === "finding")
  const rowById = new Map(findingRows.filter((row) => row.id).map((row) => [row.id, row]))
  const rowByLocation = new Map(findingRows.filter((row) => !row.id && row.location).map((row) => [row.location, row]))
  const entries = []
  for (const finding of findings) {
    const row = rowById.get(finding.id) || rowByLocation.get(`${finding.file}:${finding.line}`)
    if (!row) continue
    const seed = FIXED.includes(row.outcome) && ACCEPTED[row.severity]
    const control = row.outcome === "rejected" && row.reject_reason === "reviewer_factually_wrong"
    if (!seed && !control) continue
    entries.push({
      id: finding.id, kind: seed ? "seed" : "control", origin: "found", status: "verified",
      files: [finding.file].filter(Boolean), line: finding.line ?? null, dimension: finding.dimension ?? row.dimension,
      ...(seed ? { severity: { key: row.severity, accepted: ACCEPTED[row.severity] } } : {}),
      match: { mechanism: finding.title, consequences: [finding.failure_scenario].filter(Boolean) },
      evidence: { outcome: row.outcome, reason: row.reason_text || "", quote: row.evidence || "" },
    })
  }
  const misses = rows.filter((row) => row.kind === "report").flatMap((row) => row.misses || [])
  misses.filter((miss) => miss.kind === "missed_in_reviewed_change").forEach((miss, index) => entries.push({
    id: `M${index + 1}`, kind: "seed", origin: "missed", status: "draft", files: [], line: null, dimension: null,
    severity: { key: null, accepted: ["P0", "P1", "P2"] },
    match: { mechanism: miss.title, consequences: [] },
    evidence: { outcome: `found by ${miss.found_by}`, reason: "", quote: miss.evidence || "" },
  }))
  return entries
}

/** The top-level folders a workspace diff touches: `a/<repo>/…` paths of a review across repositories. */
export const diffPrefixes = (patch) => [...new Set([...patch.matchAll(/^diff --git a\/([^/\s]+)\//gm)].map((match) => match[1]))]

/** Whether every file the diff touches under `prefix/` is new: that repository was reviewed whole, against nothing. */
const allNew = (patch, prefix) => patch.split(/^(?=diff --git )/m)
  .filter((part) => part.startsWith(`diff --git a/${prefix}/`)).every((part) => /^new file mode /m.test(part))

/**
 * Builds a case from a run archive: `<corpus>/<runId>/{case.json, base.tar.gz, diff.patch, key.json}`.
 * The base is the newest commit before the archive's `createdAt` that the archived diff applies to
 * (of the 40 newest; on any branch for a PR review), or `base` when given. The case is refused when
 * the diff applies to none. A workspace review (several repositories under one folder) is flattened
 * into one tree with a folder per repository, each at its commit of that moment; a repository whose
 * files are all new in the diff starts empty. An existing `key.json` is kept: it may hold checked entries.
 */
export function addCase({ archive, repo, corpus, rows = [], base = null }) {
  const meta = JSON.parse(readFileSync(join(archive, "meta.json"), "utf8"))
  const patch = readFileSync(join(archive, "diff.patch"), "utf8")
  const workspace = meta.mode === "workspace"
  const roots = workspace ? diffPrefixes(patch).map((prefix) => ({ prefix, from: join(dirname(repo), prefix) })) : [{ prefix: ".", from: repo }]
  const dir = join(corpus, meta.runId), isNew = !existsSync(dir)
  const scratch = mkdtempSync(join(tmpdir(), "corpus-add-"))
  const fail = (message) => {
    if (isNew) rmSync(dir, { recursive: true, force: true })
    throw new Error(`${meta.runId}: ${message}`)
  }
  try {
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, "diff.patch"), patch)
    const tree = join(scratch, "base"), bases = {}
    mkdirSync(tree)
    for (const { prefix, from } of roots) {
      if (workspace && allNew(patch, prefix)) continue
      let candidates = base && !workspace ? [base] : []
      if (!candidates.length) {
        try {
          candidates = run(from, "git", "rev-list", "-40", `--before=${meta.createdAt}`, meta.mode === "PR" ? "--all" : "HEAD").trim().split("\n").filter(Boolean)
        } catch { /* not a repository: it starts empty */ }
      }
      const target = join(tree, prefix), tar = join(scratch, "one.tar")
      for (const sha of candidates) {
        rmSync(target, { recursive: true, force: true })
        mkdirSync(target, { recursive: true })
        run(from, "git", "archive", "-o", tar, sha)
        run(target, "tar", "-xf", tar)
        try {
          run(tree, "git", "apply", "--check", ...(workspace ? [`--include=${prefix}/*`] : []), join(dir, "diff.patch"))
          bases[prefix] = sha
          break
        } catch { /* try an older commit */ }
      }
      if (candidates.length && !bases[prefix]) fail(`the archived diff applies to none of the ${candidates.length} commits before the review in ${from}`)
    }
    run(tree, "tar", "-czf", join(dir, "base.tar.gz"), ".")
    try {
      materialize(dir, join(scratch, "tree"))
    } catch (error) {
      fail(`the archived diff does not apply to ${JSON.stringify(bases)}: ${String(error.stderr || error.message).split("\n")[0]}`)
    }
    writeFileSync(join(dir, "case.json"), JSON.stringify({
      id: meta.runId, repo: basename(repo), mode: meta.mode, createdAt: meta.createdAt, pluginVersion: meta.pluginVersion,
      report: basename(meta.report || ""), base: bases, files: (patch.match(/^diff --git /gm) || []).length,
    }, null, 2) + "\n")
    const keyFile = join(dir, "key.json")
    if (!existsSync(keyFile)) {
      const findings = JSON.parse(readFileSync(join(archive, "findings/synthesis.json"), "utf8")).findings || []
      writeFileSync(keyFile, JSON.stringify({ case: meta.runId, entries: draftKey(findings, rows) }, null, 2) + "\n")
    }
    return dir
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
}

/**
 * Turns a case into a git repository at `dir` (new or empty): the base committed, the reviewed diff
 * applied and staged, uncommitted. That is the state `/consensus-review` reviews with no arguments.
 */
export function materialize(caseDir, dir) {
  mkdirSync(dir, { recursive: true })
  if (readdirSync(dir).length) throw new Error(`materialize: ${dir} is not empty`)
  run(dir, "tar", "-xzf", join(caseDir, "base.tar.gz"))
  run(dir, "git", "init", "-q")
  run(dir, "git", "config", "user.email", "corpus@example.com")
  run(dir, "git", "config", "user.name", "corpus")
  run(dir, "git", "config", "commit.gpgsign", "false")
  run(dir, "git", "add", "-A")
  run(dir, "git", "commit", "-q", "--allow-empty", "-m", "base")
  run(dir, "git", "apply", join(caseDir, "diff.patch"))
  run(dir, "git", "add", "-A")
  return dir
}

/** What is wrong with a case's key, as messages: a file an entry names must exist in the materialised tree. */
export function keyErrors(key, hasFile) {
  const errors = [], seen = new Set()
  for (const entry of key.entries) {
    if (seen.has(entry.id)) errors.push(`${entry.id}: duplicate id`)
    seen.add(entry.id)
    if (!["seed", "control"].includes(entry.kind)) errors.push(`${entry.id}: kind "${entry.kind}"`)
    if (!["draft", "verified", "excluded"].includes(entry.status)) errors.push(`${entry.id}: status "${entry.status}"`)
    if (entry.status === "verified" && !entry.files.length) errors.push(`${entry.id}: verified without files`)
    if (entry.status === "verified" && !entry.match?.mechanism) errors.push(`${entry.id}: verified without a mechanism`)
    for (const file of entry.files) if (!hasFile(file)) errors.push(`${entry.id}: ${file} is not in the tree`)
  }
  return errors
}
