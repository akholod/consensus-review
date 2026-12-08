#!/usr/bin/env node
// Saves a digest per review report before the session logs it comes from expire (Claude Code keeps
// them about 30 days). A digest holds the report, the review session's follow-up and every executor
// session that was handed the report. Run it at least every few weeks.
//
//   snapshot.mjs [--logs <dir>] [--data <dir>] [--skip <regex>] [--dry-run]
//
// A saved digest is merged with the fresh one section by section, so an expired log never removes
// saved data. `digests/names.json` records each report's path and digest name; a name never changes.
// Prints one JSON line: {"reports", "written", "kept", "noText"}.

import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { basename, join } from "node:path"
import { parseArgs } from "node:util"
import { assignNames, buildDigest, mergeDigest, pairReports, parseLog } from "./lib.mjs"

const DATA = join(homedir(), ".local/share/consensus-review/field")
const USAGE = "usage: snapshot.mjs [--logs <dir>] [--data <dir>] [--skip <regex>] [--dry-run]"

let values
try {
  ({ values } = parseArgs({ options: {
    logs: { type: "string", default: join(homedir(), ".claude/projects") },
    data: { type: "string", default: DATA },
    skip: { type: "string", default: "seeded|probe" },
    "dry-run": { type: "boolean" },
  } }))
} catch (error) {
  console.error(`${error.message}\n${USAGE}`)
  process.exit(2)
}

// Project folders under a temp dir are benchmark runs of the plugin, not real reviews.
const sessions = []
for (const project of readdirSync(values.logs)) {
  if (project.startsWith("-tmp")) continue
  let files
  try { files = readdirSync(join(values.logs, project)) } catch { continue }
  for (const file of files) {
    if (!file.endsWith(".jsonl")) continue
    const text = readFileSync(join(values.logs, project, file), "utf8")
    if (text.includes(".reviews/")) sessions.push({ id: `${project}/${file}`, entries: parseLog(text) })
  }
}

const skip = new RegExp(values.skip)
const dir = join(values.data, "digests"), namesFile = join(dir, "names.json")
const known = existsSync(namesFile) ? JSON.parse(readFileSync(namesFile, "utf8")) : {}
const reports = pairReports(sessions, { home: homedir(), knownPaths: Object.keys(known) })
const sessionsById = new Map(sessions.map((session) => [session.id, session.entries]))
const handoffs = new Map()
for (const { readers } of reports.values()) {
  for (const { session, ts } of readers) handoffs.set(session, [...(handoffs.get(session) || []), ts])
}

const kept = [...reports.keys()].filter((path) => !skip.test(basename(path)))
const names = assignNames(kept, known)
if (!values["dry-run"]) {
  mkdirSync(dir, { recursive: true })
  writeFileSync(namesFile, JSON.stringify({ ...known, ...Object.fromEntries(names) }, null, 1))
}
const result = { reports: kept.length, written: 0, kept: 0, noText: 0 }
for (const path of kept) {
  const name = names.get(path)
  const reportText = existsSync(path) ? readFileSync(path, "utf8") : null
  const fresh = buildDigest({ path, name, ...reports.get(path), reportText }, sessionsById, handoffs)
  if (!fresh) { result.noText++; continue }
  const file = join(dir, `${name}.txt`)
  const saved = existsSync(file) ? readFileSync(file, "utf8") : null
  const digest = mergeDigest(saved, fresh)
  if (digest === saved) { result.kept++; continue }
  if (!values["dry-run"]) writeFileSync(file, digest)
  result.written++
}
console.log(JSON.stringify(result))
