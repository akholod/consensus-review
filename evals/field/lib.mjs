// Field evals: what executors did with review findings. Pure functions only; the CLIs next to this
// file do the reading and writing. See evals/README.md.

import { basename, dirname, resolve } from "node:path"

export const OUTCOMES = ["fixed", "partially_fixed", "deferred", "rejected", "not_addressed", "unknown"]
export const SEVERITIES = ["P0", "P1", "P2", "unverified", "question", "dropped"]
export const REVIEW_TYPES = ["code", "plan", "recheck"]
export const REASONS = [
  "agreement_unknown_to_reviewer", "already_planned_later_task", "out_of_scope_or_preexisting",
  "noise_style_low_value", "reviewer_factually_wrong", "refactor_cost_not_worth_now",
  "accepted_risk_at_current_scale", "duplicate", "n/a", "other",
]
export const MISS_KINDS = ["missed_in_reviewed_change", "introduced_by_fix", "outside_reviewed_change"]

const REPORT_REF = /[\w./~-]*\.reviews\/[\w.-]+\.md/g
const minute = (ts) => (ts || "").slice(0, 16)
const addDays = (date, days) => new Date(Date.parse(`${date}T00:00:00Z`) + days * 86400000).toISOString().slice(0, 10)
const textOf = (content) => typeof content === "string" ? content
  : Array.isArray(content) ? content.filter((part) => part?.type === "text").map((part) => part.text || "").join(" ") : ""

/** A user-role entry the harness wrote, not the person. */
function isHarness(text) {
  const head = text.slice(0, 300)
  return head.includes("agent-message") || head.includes("task-notification")
    || text.startsWith("<system-reminder") || /^\w+ hook \w+:/i.test(text)
}

/**
 * One session log (JSONL text) as ordered entries `{kind, ts, text, cwd, path?}`:
 * U a person's message, S a harness message, A assistant text, W a report written under `.reviews/`
 * (`path` absolute, `text` its content), Q a question the assistant asked. Sidechains are skipped.
 */
export function parseLog(jsonl) {
  const entries = []
  for (const line of jsonl.split("\n")) {
    if (!line) continue
    let row
    try { row = JSON.parse(line) } catch { continue }
    if (row.isSidechain) continue
    const ts = minute(row.timestamp), cwd = row.cwd || null, content = row.message?.content
    if (row.type === "user") {
      const text = textOf(content)
      if (text.trim()) entries.push({ kind: isHarness(text) ? "S" : "U", ts, cwd, text })
    } else if (row.type === "assistant" && Array.isArray(content)) {
      for (const part of content) {
        if (part.type === "text" && part.text?.trim()) entries.push({ kind: "A", ts, cwd, text: part.text })
        if (part.type !== "tool_use") continue
        const file = part.input?.file_path || ""
        if (part.name === "Write" && file.includes(".reviews/") && file.endsWith(".md")) {
          entries.push({ kind: "W", ts, cwd, path: resolve(cwd || "/", file), text: part.input.content || "" })
        }
        if (part.name === "AskUserQuestion") entries.push({ kind: "Q", ts, cwd, text: JSON.stringify(part.input).slice(0, 3000) })
      }
    }
  }
  return entries
}

/** Report paths a person's message names, absolute. `home` expands a leading `~`. */
export function reportRefs(text, cwd, home) {
  return [...new Set((text.match(REPORT_REF) || []).map((ref) =>
    resolve(cwd || "/", ref.startsWith("~/") ? home + ref.slice(1) : ref)))]
}

/**
 * Which session wrote each report and which sessions were handed it.
 * `sessions`: `[{id, entries}]`. Returns `Map<absolute report path, {writers, readers}>`, each a list of
 * `{session, ts}`: one writer per write, oldest first; a reader's `ts` is its first mention. A session
 * that wrote a report is never its reader.
 * A mention that resolves to no written report is matched by file name when exactly one report has that
 * name among those written here and `knownPaths` (reports saved by earlier runs, whose logs may be gone).
 * A mention more than `maxDays` after the date in the report's name is a reference, not a hand-off, and is skipped.
 */
export function pairReports(sessions, { home = "", maxDays = 14, knownPaths = [] } = {}) {
  const reports = new Map()
  const slot = (path) => reports.get(path) || reports.set(path, { writers: [], readers: [] }).get(path)
  for (const { id, entries } of sessions) {
    for (const entry of entries) if (entry.kind === "W") slot(entry.path).writers.push({ session: id, ts: entry.ts })
  }
  for (const report of reports.values()) report.writers.sort((a, b) => a.ts.localeCompare(b.ts))
  const byName = new Map()
  for (const path of new Set([...reports.keys(), ...knownPaths])) byName.set(basename(path), [...(byName.get(basename(path)) || []), path])
  for (const { id, entries } of sessions) {
    for (const entry of entries) {
      if (entry.kind !== "U") continue
      for (const ref of reportRefs(entry.text, entry.cwd, home)) {
        const same = byName.get(basename(ref)) || []
        const path = same.includes(ref) || same.length !== 1 ? ref : same[0]
        const written = reportDate(basename(path))
        if (written && entry.ts.slice(0, 10) > addDays(written, maxDays)) continue
        const report = slot(path)
        if (report.writers.some((writer) => writer.session === id)) continue
        if (!report.readers.some((reader) => reader.session === id)) report.readers.push({ session: id, ts: entry.ts })
      }
    }
  }
  return reports
}

/**
 * Digest file names, `Map<path, name>`. A path in `known` (`{path: name}`, from earlier runs) keeps its
 * name for good. A new path gets the report's file name, or `<file name>#<parent dir>-<repo dir>` when
 * another path, new or known, has the same file name.
 */
export function assignNames(paths, known = {}) {
  const count = new Map()
  for (const path of new Set([...paths, ...Object.keys(known)])) count.set(basename(path), (count.get(basename(path)) || 0) + 1)
  return new Map(paths.map((path) => {
    const name = basename(path), repo = dirname(dirname(path))
    return [path, known[path] || (count.get(name) > 1 ? `${name}#${basename(dirname(repo))}-${basename(repo)}` : name)]
  }))
}

const clip = (text, max) => text.length > max ? text.slice(0, max) : text

/**
 * The text a classifier reads for one report: the report, what happened in the review session after
 * it, and each executor session from the hand-off until that session is handed, or writes, another report.
 * When the report was written more than once, the version is the last one written before the first
 * hand-off: the one the executor read. `reportText` is the fallback when no review session holds the
 * report. Null when there is no report text.
 */
export function buildDigest({ path, name, writers, readers, reportText = null }, sessionsById, handoffs) {
  const firstHandoff = readers.map((reader) => reader.ts).sort()[0] || "9999"
  const version = writers.filter((writer) => writer.ts <= firstHandoff).at(-1) || writers[0]
  const isVersion = (entry) => entry.kind === "W" && entry.path === path && entry.ts === version.ts
  const written = version && (sessionsById.get(version.session) || []).findLast(isVersion)
  const report = written?.text || reportText
  if (!report) return null
  const out = [`# REPORT ${name}\nrepo: ${dirname(dirname(path))}\nreview session(s): ${version ? `${version.ts} ${version.session}` : "expired"}\n\n${report}\n`]
  if (written) {
    const entries = sessionsById.get(version.session)
    const parts = entries.slice(entries.lastIndexOf(written) + 1)
      .filter((entry) => "UAW".includes(entry.kind)).map((entry) => `--- ${entry.kind} ${entry.ts}\n${clip(entry.text, 2500)}`)
    out.push(`\n# REVIEWER SESSION AFTER REPORT (${version.session})\n${clip(parts.join("\n"), 15000)}`)
  }
  for (const { session, ts } of readers) {
    const entries = sessionsById.get(session) || []
    const ownWrite = entries.find((entry) => entry.kind === "W" && entry.path !== path && entry.ts > ts)?.ts
    const end = [...(handoffs.get(session) || []), ownWrite].filter((other) => other > ts).sort()[0] || "9999"
    const parts = []
    for (const entry of entries) {
      if (entry.ts < ts || entry.ts >= end || entry.kind === "S" || entry.kind === "W") continue
      if (entry.kind === "A" && entry.text.length < 200) continue
      parts.push(`--- ${entry.kind} ${entry.ts}\n${clip(entry.text, entry.kind === "A" ? 7000 : 3500)}`)
    }
    let text = parts.join("\n")
    if (text.length > 70000) text = `${text.slice(0, 45000)}\n...[cut]...\n${text.slice(-25000)}`
    out.push(`\n# EXECUTOR SESSION ${session} from ${ts} to ${end}\n${text}`)
  }
  return out.join("\n")
}

const SECTION = /^# (?:(REPORT) |(REVIEWER) SESSION AFTER REPORT \(|(EXECUTOR) SESSION )(\S*)/
function sections(digest) {
  const found = []
  for (const line of digest.split("\n")) {
    const match = line.match(SECTION)
    // A session is keyed by its log's file name: earlier digests wrote the project folder differently.
    if (match) found.push({ key: match[1] || `${match[2] || match[3]} ${basename(match[4].replace(/\)$/, ""))}`, lines: [] })
    found.at(-1)?.lines.push(line)
  }
  return found.map(({ key, lines }) => ({ key, text: lines.join("\n").replace(/\n+$/, "") }))
}

/**
 * A saved digest brought up to date without losing what the logs no longer hold. Per section (the
 * report, the reviewer follow-up, each executor session) the longer text wins, and a saved section the
 * fresh digest lacks is kept. The saved report stays when the fresh one comes from an expired review
 * session, because the file on disk may be a later version than the one the executor read.
 */
export function mergeDigest(saved, fresh) {
  const old = new Map(sections(saved || "").map((section) => [section.key, section.text]))
  const merged = sections(fresh).map(({ key, text }) => {
    const before = old.get(key)
    old.delete(key)
    if (before === undefined) return text
    if (key === "REPORT") return text.includes("\nreview session(s): expired\n") ? before : text
    return before.length > text.length ? before : text
  })
  return [...merged, ...old.values()].join("\n\n") + "\n"
}

const rowLines = (text) => text.split("\n").map((line) => line.trim()).filter((line) => line.startsWith("{"))
const parsed = (line) => { try { return JSON.parse(line) } catch { return undefined } }

/** JSON objects, one per line, from a model reply that may wrap them in prose or a code fence. */
export const parseRows = (text) => rowLines(text).map(parsed).filter((row) => row !== undefined)

/** How many lines of a reply start like a row and do not parse: rows `parseRows` silently lost. */
export const brokenRows = (text) => rowLines(text).filter((line) => parsed(line) === undefined).length

/** What is wrong with a classified row, as messages; empty when the row is usable. */
export function rowErrors(row) {
  const errors = []
  const oneOf = (field, allowed) => { if (!allowed.includes(row[field])) errors.push(`${field}: "${row[field]}"`) }
  if (row.kind === "finding") {
    oneOf("outcome", OUTCOMES); oneOf("severity", SEVERITIES); oneOf("review_type", REVIEW_TYPES); oneOf("reject_reason", REASONS)
    if (!row.title) errors.push("title: empty")
    if (!row.dimension) errors.push("dimension: empty")
    if (["rejected", "deferred"].includes(row.outcome) && row.reject_reason === "n/a") errors.push(`reject_reason: "n/a" on a ${row.outcome} row`)
  } else if (row.kind === "report") {
    oneOf("review_type", REVIEW_TYPES)
    for (const miss of row.misses || []) if (!MISS_KINDS.includes(miss.kind)) errors.push(`misses.kind: "${miss.kind}"`)
  } else errors.push(`kind: "${row.kind}"`)
  return errors
}

/** `2026-11-27` out of a report name or a report row's date; null when there is none. */
export const reportDate = (text) => (text || "").match(/\d{4}-\d{2}-\d{2}/)?.[0] || null

/** The key rows and digests share for one report: the file name without `.md`, `.txt` or `.jsonl`. */
export const reportKey = (name) => name.replace(/\.(txt|jsonl)$/, "").replace(/\.md(?=#|$)/, "")

/** Wilson 95% interval for k successes of n, as `[low, high]` fractions; null when n is 0. */
export function wilson(k, n) {
  if (!n) return null
  const z = 1.96, p = k / n, denom = 1 + z * z / n
  const centre = (p + z * z / (2 * n)) / denom
  const half = z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / denom
  return [Math.max(0, centre - half), Math.min(1, centre + half)]
}

/**
 * Counts and rates for a set of finding rows.
 * - `triaged`: the executor decided (fixed, partially fixed, deferred or rejected);
 * - `fixed`: fixed or partially fixed; `accepted` = fixed / triaged — how often a finding was worth acting on;
 * - `wrong`, `noise`, `unknownContext`: triaged rows turned down because the reviewer was factually wrong,
 *   the finding was style or low value, or it contradicted a decision the reviewer did not know; each over triaged;
 * - `ignored`: not_addressed / (triaged + not_addressed) — an executor session exists and never mentions the row.
 * A rate is null when its denominator is 0.
 */
export function summarize(rows) {
  const count = (test) => rows.filter(test).length
  const reason = (name) => count((row) => ["rejected", "deferred"].includes(row.outcome) && row.reject_reason === name)
  const fixed = count((row) => row.outcome === "fixed" || row.outcome === "partially_fixed")
  const deferred = count((row) => row.outcome === "deferred"), rejected = count((row) => row.outcome === "rejected")
  const notAddressed = count((row) => row.outcome === "not_addressed")
  const triaged = fixed + deferred + rejected
  const rate = (k, n) => n ? k / n : null
  const wrong = reason("reviewer_factually_wrong"), noise = reason("noise_style_low_value")
  const unknownContext = reason("agreement_unknown_to_reviewer")
  return {
    n: rows.length, triaged, fixed, deferred, rejected, notAddressed, unknown: count((row) => row.outcome === "unknown"),
    wrong, noise, unknownContext,
    accepted: rate(fixed, triaged), acceptedCI: wilson(fixed, triaged),
    wrongRate: rate(wrong, triaged), noiseRate: rate(noise, triaged), unknownContextRate: rate(unknownContext, triaged),
    ignoredRate: rate(notAddressed, triaged + notAddressed),
  }
}

/** `summarize` per group, largest group first: `[[key, summary], …]`. */
export function groupSummaries(rows, keyOf) {
  const groups = new Map()
  for (const row of rows) {
    const key = keyOf(row)
    groups.set(key, [...(groups.get(key) || []), row])
  }
  return [...groups].map(([key, group]) => [key, summarize(group)]).sort((a, b) => b[1].n - a[1].n || String(a[0]).localeCompare(String(b[0])))
}

/** The period a date falls in: `2026-11` for month, `2026-W46` (ISO week) for week. */
export function period(date, by) {
  if (by === "month") return date.slice(0, 7)
  const day = new Date(`${date}T00:00:00Z`)
  day.setUTCDate(day.getUTCDate() + 3 - (day.getUTCDay() + 6) % 7) // the Thursday of this ISO week
  const first = new Date(Date.UTC(day.getUTCFullYear(), 0, 4))
  const week = 1 + Math.round(((day - first) / 86400000 - 3 + (first.getUTCDay() + 6) % 7) / 7)
  return `${day.getUTCFullYear()}-W${String(week).padStart(2, "0")}`
}
