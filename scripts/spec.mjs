#!/usr/bin/env node
// Checks what the spec-reader agent returned for a `spec=` run, so a decision or a match reaches
// the report only with a quote that is really in the spec.
//
//   check --wd <WD> --root <dir the spec paths are relative to>
//
// Reads $WD/settings.json (the `spec` paths), $WD/decisions.json (`{"decisions": [...]}`) and, when
// they exist, $WD/synthesis.json and $WD/spec-matches.json (`{"matches": [...]}`). Writes
// $WD/spec.decision.json: `files` (each path with its line count or its error), the verified
// `decisions`, `rejectedDecisions`, `matches` keyed by finding id and `rejectedMatches`; `decisionsFile` and
// `matchesFile` say `ok | missing | unparseable`; a file's `inDiff` says the change itself contains it. Run it once
// after the reader extracts the decisions and again after it matches the findings. Every content
// outcome exits 0, an unreadable spec file included (its decisions are then rejected); a usage
// error exits 2.

import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { join, resolve } from "node:path"
import { pathToFileURL } from "node:url"
import { parseArgs } from "node:util"
import { checkDecisions, checkMatches } from "./lib/spec.mjs"

const USAGE = "usage: spec.mjs check --wd <WD> --root <dir>"
const MAX_FILE = 2 * 1024 * 1024

const readJson = (path) => {
  try {
    return JSON.parse(readFileSync(path, "utf8"))
  } catch {
    return null
  }
}

/** `ok`, `missing` or `unparseable`, so a broken file never reads as "the spec records nothing". */
const listState = (path, key) => {
  if (!existsSync(path)) return "missing"
  return Array.isArray(readJson(path)?.[key]) ? "ok" : "unparseable"
}

export function check({ wd, root }) {
  const paths = readJson(join(wd, "settings.json"))?.settings?.spec?.value
  if (!Array.isArray(paths) || !paths.length) throw new Error("settings.json has no spec paths")
  const texts = {}
  let diff = ""
  try {
    diff = readFileSync(join(wd, "diff.patch"), "utf8")
  } catch { /* no diff: nothing is "in the diff" */ }
  const files = paths.map((path) => {
    try {
      const buf = readFileSync(resolve(root, path.replace(/^~(?=\/)/, homedir())))
      if (buf.length > MAX_FILE) return { path, error: "larger than 2 MiB" }
      texts[path] = buf.toString("utf8")
      return { path, lines: texts[path].replace(/\n$/, "").split("\n").length, inDiff: diff.includes(` b/${path.replace(/^\.\//, "")}\n`) }
    } catch (err) {
      return { path, error: err.code ?? "unreadable" }
    }
  })
  const checked = checkDecisions(readJson(join(wd, "decisions.json"))?.decisions, texts)
  const findingIds = (readJson(join(wd, "synthesis.json"))?.findings ?? []).map((f) => f?.id)
  const matched = checkMatches(readJson(join(wd, "spec-matches.json"))?.matches, findingIds, checked.decisions)
  const out = { files, decisionsFile: listState(join(wd, "decisions.json"), "decisions"), matchesFile: listState(join(wd, "spec-matches.json"), "matches"),
    decisions: checked.decisions, rejectedDecisions: checked.rejected, matches: matched.matches, rejectedMatches: matched.rejected }
  writeFileSync(join(wd, "spec.decision.json"), `${JSON.stringify(out, null, 2)}\n`)
  return out
}

function main(argv) {
  let parsed
  try {
    parsed = parseArgs({ args: argv, options: { wd: { type: "string" }, root: { type: "string" } }, allowPositionals: true })
    if (parsed.positionals[0] !== "check" || !parsed.values.wd || !parsed.values.root) throw new Error("bad arguments")
    const out = check(parsed.values)
    console.log(JSON.stringify({ files: out.files, decisionsFile: out.decisionsFile, matchesFile: out.matchesFile, decisions: out.decisions.length, rejectedDecisions: out.rejectedDecisions.length,
      matches: Object.keys(out.matches).length, rejectedMatches: out.rejectedMatches.length }))
  } catch (err) {
    console.error(`${err.message}\n${USAGE}`)
    process.exit(2)
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) main(process.argv.slice(2))
