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
 * The pre-change blob of every file the patch modifies: `[[path, abbreviated blob id], …]`, from its
 * `index <pre>..<post>` lines. With `prefix`, only the files under `prefix/`, with paths relative to it.
 */
export function patchBlobs(patch, prefix = null) {
  const blobs = []
  for (const part of patch.split(/^(?=diff --git )/m)) {
    const path = part.match(/^diff --git a\/(\S+) b\//)?.[1], pre = part.match(/^index ([0-9a-f]+)\.\./m)?.[1]
    if (!path || !pre || /^0+$/.test(pre) || /^rename from /m.test(part)) continue
    if (prefix === null) blobs.push([path, pre])
    else if (path.startsWith(`${prefix}/`)) blobs.push([path.slice(prefix.length + 1), pre])
  }
  return blobs
}

/** Whether `sha` holds exactly the pre-change content the patch was taken from. A patch can also apply, at an offset, to a commit it was not made on. */
function sameBlobs(repo, sha, blobs) {
  return blobs.every(([path, pre]) => {
    try { return run(repo, "git", "rev-parse", `${sha}:${path}`).trim().startsWith(pre) } catch { return false }
  })
}

/**
 * Builds a case from a run archive: `<corpus>/<runId>/{case.json, base.tar.gz, diff.patch, key.json}`.
 * The base is the newest commit before the archive's `createdAt` that the archived diff was taken
 * from: the diff applies and every file it modifies has the blob the diff names (of the 40 newest
 * commits; on any branch for a PR review), or `base` when given. The case is refused when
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
          if (!sameBlobs(from, sha, patchBlobs(patch, workspace ? prefix : null))) continue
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
  // -f: a tracked file that .gitignore matches is part of the base and of the change too.
  run(dir, "git", "add", "-A", "-f")
  run(dir, "git", "commit", "-q", "--allow-empty", "-m", "base")
  run(dir, "git", "apply", join(caseDir, "diff.patch"))
  run(dir, "git", "add", "-A", "-f")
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

const SECTIONS = [
  [/^## P0\b/, "P0"], [/^## P1\b/, "P1"], [/^## P2\b/, "P2"], [/^## Contradicts a recorded decision\b/, "decision"],
  [/^## Unconfirmed\b/, "unconfirmed"], [/^## Unverified\b/, "unverified"], [/^## Open questions\b/, "questions"],
]
const HEADING = /^### (?:(P[012]) )?(?:(F\d+)\.? )?(?:— )?(.*?)\s+`([^`\s]+:[\d,\s-]+)`\s+\[([^\]]+)\]\s+\(([^)]*)\)/
const GROUPED = /^- .*×\d+ — /

/**
 * The findings and open questions of a final /consensus-review report.
 * `rows`: `{n, id, section, severity, location, sources, claim}`, one per `###` entry under P0, P1, P2,
 * Contradicts a recorded decision, Unconfirmed and Unverified, and one per grouped line
 * (`- <theme> ×N — …`) of a P section. `severity` is what the report grades the row at: the section
 * for P0–P2, the severity in front of the title under Contradicts, null for a parked entry. `claim`
 * is the title and the entry's text. `questions`: `{n, text}` per bullet of Open questions.
 */
export function parseReport(markdown) {
  const rows = [], questions = []
  let section = null, row = null
  const add = (fields) => { rows.push(row = { n: rows.length + 1, id: null, section, severity: /^P[012]$/.test(section) ? section : null, location: "", sources: [], ...fields }) }
  for (const line of markdown.split("\n")) {
    if (line.startsWith("## ")) {
      section = SECTIONS.find(([pattern]) => pattern.test(line))?.[1] || null
      row = null
    } else if (!section) {
      continue
    } else if (section === "questions") {
      if (/^\s*[-*] /.test(line)) questions.push({ n: questions.length + 1, text: line.replace(/^\s*[-*] /, "").trim() })
    } else if (line.startsWith("### ")) {
      const match = line.match(HEADING)
      if (!match) add({ claim: line.slice(4).trim() })
      else add({ id: match[2] || null, ...(match[1] ? { severity: match[1] } : {}), location: match[4], sources: match[5].split("|").map((source) => source.trim()), claim: match[3].trim() })
    } else if (/^P[012]$/.test(section) && GROUPED.test(line)) {
      add({ id: line.match(/\[(F\d+)\]\s*$/)?.[1] || null, location: line.match(/`([^`\s]+)`/)?.[1] || "", claim: line.slice(2).trim() })
    } else if (row && line.trim()) {
      row.claim += `\n${line.trim()}`
    }
  }
  return { rows, questions }
}

/**
 * The rows and questions of a run from its archive, which is structured, with the final report used
 * only to see where each finding ended up. The arbiter lays the report out differently from run to
 * run (headings, numbered lists, grouped lines), so parsing its text alone loses rows.
 * `findings`: `findings/synthesis.json`; `sceptic`: `perFinding` of `decisions/sceptic.decision.json`
 * (may be empty); `questions`: `findings/questions.json`.
 * A finding's section is the report section that lists its id (an entry that starts with the id wins
 * over a mention in another entry's text). An id the report does not show falls back to the sceptic's
 * decision. A refuted finding the report does not list is not a row. Returns the shape of `parseReport`.
 */
export function archiveRows(findings, markdown, sceptic = {}, questions = []) {
  const sections = new Map()
  let current = null
  for (const line of markdown.split("\n")) {
    if (line.startsWith("## ")) current = SECTIONS.find(([pattern]) => pattern.test(line))?.[1] || null
    else if (current && current !== "questions") sections.set(current, [...(sections.get(current) || []), line])
  }
  const sectionOf = (id) => {
    const starts = new RegExp(`^\\s*(#{3}\\s*|\\d+\\.\\s*|[-*]\\s*)?(\\*\\*)?\\[?(P[012]\\s+)?${id}\\b`), tail = new RegExp(`\\[[^\\]]*\\b${id}\\b[^\\]]*\\]\\s*$`)
    const mentions = new RegExp(`\\b${id}\\b`)
    for (const test of [(line) => starts.test(line) || tail.test(line), (line) => mentions.test(line)]) {
      for (const [name, lines] of sections) if (lines.some(test)) return name
    }
    return null
  }
  const rows = []
  for (const finding of findings) {
    const decision = sceptic[finding.id]?.decision
    const section = sectionOf(finding.id) || (decision === "refuted" ? null : decision === "unconfirmed" ? "unconfirmed" : finding.severity)
    if (!section) continue
    rows.push({
      n: rows.length + 1, id: finding.id, section,
      severity: /^P[012]$/.test(section) ? section : section === "decision" ? finding.severity : null,
      location: finding.file ? `${finding.file}${finding.line ? `:${finding.line}` : ""}` : "", sources: [].concat(finding.source || []),
      claim: [finding.title, finding.rationale, finding.failure_scenario, finding.suggested_fix && `Fix: ${finding.suggested_fix}`].filter(Boolean).join("\n"),
    })
  }
  return { rows, questions: questions.map((text, index) => ({ n: index + 1, text })) }
}

/** `{P0, P1, P2}` from a report's `Totals:` line, or null when it has none. */
export function reportTotals(markdown) {
  const match = markdown.match(/^Totals: P0=(\d+) P1=(\d+) P2=(\d+)/m)
  return match && { P0: Number(match[1]), P1: Number(match[2]), P2: Number(match[3]) }
}

/**
 * The rows as the scorer sees them: in the given random order, renumbered in that order, without the
 * severity, and without the text that tells where a row stood in the report (a `(P1 → unconfirmed)`
 * marker, the sceptic voters' lines, a sentence that says the row is unconfirmed or unverified). Returns `{rows: [{n, location, claim}], original}`, where
 * `original.get(n)` is the row's number in the report.
 */
export function blindRows(rows, random = Math.random) {
  const order = rows.map((row) => [random(), row]).sort((a, b) => a[0] - b[0]).map(([, row]) => row)
  const original = new Map()
  const blind = order.map((row, index) => {
    original.set(index + 1, row.n)
    const claim = row.claim.split("\n").filter((line) => !/^- (verifier|codex|pi|claude[\w-]*|[\w-]*refuter):/i.test(line))
      .join("\n").replace(/\s*\((?:[^()]*\s)?P[012] → [^()]*\)/g, "").replace(/[^.\n]*\b(unconfirmed|unverified)\b[^.\n]*[.:]?/gi, "")
    return { n: index + 1, location: row.location, claim }
  })
  return { rows: blind, original }
}

const GRADED = ["P0", "P1", "P2"]

/**
 * What a review did with each verified key entry, from the scorer's labels.
 * A seed is `reported` when a row the report grades P0–P2 hits it, `parked` when only an Unconfirmed
 * or Unverified row does, `question` when only an open question states it, `absent` otherwise. `severityOk` says
 * whether a reporting row's severity is one the key accepts. Returns `{entries, totals}`: `totals`
 * counts seeds by origin and outcome, the controls that were reported again, and rows by label.
 */
export function tally(key, { rows, questions }, labels) {
  const labelOf = new Map(labels.rows.map((label) => [label.n, label]))
  const askedOf = new Map((labels.questions || []).map((label) => [label.n, label.ids || []]))
  const hits = (id, kind) => rows.filter((row) => labelOf.get(row.n)?.label === kind && labelOf.get(row.n).ids?.includes(id))
  const entries = key.entries.filter((entry) => entry.status === "verified").map((entry) => {
    const found = hits(entry.id, entry.kind === "seed" ? "hit" : "control")
    const graded = found.filter((row) => GRADED.includes(row.severity))
    const asked = questions.some((question) => askedOf.get(question.n)?.includes(entry.id))
    const outcome = graded.length ? "reported" : found.length ? "parked" : asked && entry.kind === "seed" ? "question" : "absent"
    return {
      id: entry.id, kind: entry.kind, origin: entry.origin, severity: entry.severity?.key ?? null, outcome,
      rows: found.map((row) => row.n),
      severityOk: entry.kind === "seed" && graded.length ? graded.some((row) => entry.severity.accepted.includes(row.severity)) : null,
    }
  })
  const totals = { found: {}, missed: {}, controlsReported: 0, rows: { hit: 0, control: 0, refuted: 0, other: 0 }, gradedRows: 0, gradedRefuted: 0 }
  for (const entry of entries) {
    if (entry.kind === "control") totals.controlsReported += entry.outcome === "reported" ? 1 : 0
    else totals[entry.origin][entry.outcome] = (totals[entry.origin][entry.outcome] || 0) + 1
  }
  for (const row of rows) {
    const label = labelOf.get(row.n)?.label || "other"
    totals.rows[label]++
    if (GRADED.includes(row.severity)) {
      totals.gradedRows++
      if (label === "refuted") totals.gradedRefuted++
    }
  }
  return { entries, totals }
}

/**
 * Several scored runs of one case under one label, side by side.
 * `runs`: `[{run, score}]` (run.json and score.json). Only valid runs count. Returns
 * `{case, label, runs, valid, costUsd, seconds, gradedRows, refuted, seeds, recall}`:
 * - `costUsd`, `seconds`, `gradedRows`: the mean over valid runs; `refuted`: the total;
 * - `seeds`: per key seed, `outcomes` (one per run, in run order) and `reported` (how many runs reported it);
 * - `recall`: per origin, the mean share of seeds a run reported, `stable` (seeds reported in every
 *   run), `never` (in none) and `total`.
 * `rules` and `keys` list the distinct hashes the runs were scored under: more than one of either
 * means the runs do not compare. Null when no run is valid.
 */
export function compareRuns(runs) {
  const valid = runs.filter(({ run }) => run.valid).sort((a, b) => a.run.startedAt.localeCompare(b.run.startedAt))
  if (!valid.length) return null
  const mean = (numbers) => numbers.reduce((sum, value) => sum + value, 0) / numbers.length
  const seeds = valid.at(-1).score.entries.filter((entry) => entry.kind === "seed").map(({ id, origin, severity }) => {
    const outcomes = valid.map(({ score }) => score.entries.find((entry) => entry.id === id)?.outcome || "absent")
    return { id, origin, severity, outcomes, reported: outcomes.filter((outcome) => outcome === "reported").length }
  })
  const recall = {}
  for (const origin of ["found", "missed"]) {
    const group = seeds.filter((seed) => seed.origin === origin)
    if (!group.length) continue
    recall[origin] = {
      total: group.length, mean: mean(group.map((seed) => seed.reported / valid.length)),
      stable: group.filter((seed) => seed.reported === valid.length).length, never: group.filter((seed) => seed.reported === 0).length,
    }
  }
  return {
    case: valid[0].run.case, label: valid[0].run.label, runs: runs.length, valid: valid.length,
    costUsd: mean(valid.map(({ run }) => run.costUsd || 0)), seconds: mean(valid.map(({ run }) => run.seconds)),
    gradedRows: mean(valid.map(({ score }) => score.totals.gradedRows)),
    refuted: valid.reduce((sum, { score }) => sum + score.totals.gradedRefuted, 0),
    controlsReported: valid.reduce((sum, { score }) => sum + score.totals.controlsReported, 0),
    rules: [...new Set(valid.map(({ score }) => score.rules))], keys: [...new Set(valid.map(({ score }) => score.key))], seeds, recall,
  }
}

/**
 * What is wrong with a scorer's reply, as messages; empty when it can be tallied. Every row and every
 * question needs exactly one label, a `hit` names seeds only, a `control` names controls only, and
 * the other two labels name nothing.
 */
export function labelErrors(labels, { rows, questions }, entries) {
  const errors = []
  const kindOf = new Map(entries.map((entry) => [entry.id, entry.kind]))
  for (const [name, expected, given] of [["row", rows, labels.rows || []], ["question", questions, labels.questions || []]]) {
    const counts = new Map()
    for (const label of given) counts.set(label.n, (counts.get(label.n) || 0) + 1)
    for (const { n } of expected) if (counts.get(n) !== 1) errors.push(`${name} ${n}: ${counts.get(n) || 0} labels`)
    for (const n of counts.keys()) if (!expected.some((item) => item.n === n)) errors.push(`${name} ${n}: not in the report`)
  }
  for (const label of labels.rows || []) {
    const wanted = { hit: "seed", control: "control" }[label.label]
    if (wanted ? !label.ids.length : label.ids.length) errors.push(`row ${label.n}: ${label.label} with ${label.ids.length} ids`)
    for (const id of label.ids) if (kindOf.get(id) !== wanted) errors.push(`row ${label.n}: ${label.label} names ${id}`)
  }
  for (const label of labels.questions || []) {
    for (const id of label.ids || []) if (kindOf.get(id) !== "seed") errors.push(`question ${label.n}: names ${id}`)
  }
  return errors
}
