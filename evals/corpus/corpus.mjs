#!/usr/bin/env node
// The corpus of real reviewed changes.
//
//   corpus.mjs add --archive <run archive dir> [--repo <dir>] [--base <sha>] [--corpus <dir>] [--field <dir>]
//   corpus.mjs materialize <case id> <dir> [--corpus <dir>]
//   corpus.mjs check [--corpus <dir>]
//
// add          builds a case from `<repo>/.reviews/<run id>/` and drafts its key from the field rows of
//              that report (evals/field). --repo defaults to the archive's repository; --base names the
//              base commit instead of searching for it.
// materialize  writes the case as a git repository with the reviewed change staged
// check        materialises every case and validates its key; prints one line per case, exits 1 on an error
//
// Cases hold code from the reviewed projects and live outside this repository.

import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs"
import { homedir, tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { parseArgs } from "node:util"
import { parseRows, reportKey } from "../field/lib.mjs"
import { addCase, keyErrors, materialize } from "./lib.mjs"

const USAGE = "usage: corpus.mjs add --archive <dir> [--repo <dir>] [--base <sha>] | materialize <case id> <dir> | check   [--corpus <dir>] [--field <dir>]"
const SHARE = join(homedir(), ".local/share/consensus-review")
let values, positionals
try {
  ({ values, positionals } = parseArgs({ allowPositionals: true, options: {
    archive: { type: "string" }, repo: { type: "string" }, base: { type: "string" },
    corpus: { type: "string", default: join(SHARE, "corpus") }, field: { type: "string", default: join(SHARE, "field") },
  } }))
} catch (error) {
  console.error(`${error.message}\n${USAGE}`)
  process.exit(2)
}
const [command, ...rest] = positionals

if (command === "add" && values.archive) {
  const archive = resolve(values.archive)
  const repo = resolve(values.repo || dirname(dirname(archive)))
  const report = JSON.parse(readFileSync(join(archive, "meta.json"), "utf8")).report || ""
  const rowsFile = join(values.field, "rows", `${reportKey(report.split("/").pop())}.jsonl`)
  const rows = existsSync(rowsFile) ? parseRows(readFileSync(rowsFile, "utf8")) : []
  try {
    const dir = addCase({ archive, repo, corpus: values.corpus, rows, base: values.base })
    const key = JSON.parse(readFileSync(join(dir, "key.json"), "utf8"))
    console.log(JSON.stringify({ dir, rows: rows.length, entries: key.entries.length }))
  } catch (error) {
    console.error(error.message)
    process.exit(1)
  }
} else if (command === "materialize" && rest.length === 2) {
  console.log(materialize(join(values.corpus, rest[0]), resolve(rest[1])))
} else if (command === "check") {
  let failed = false
  for (const id of existsSync(values.corpus) ? readdirSync(values.corpus).sort() : []) {
    const dir = join(values.corpus, id)
    if (!existsSync(join(dir, "case.json"))) continue
    const tree = mkdtempSync(join(tmpdir(), "corpus-"))
    try {
      materialize(dir, tree)
      const key = JSON.parse(readFileSync(join(dir, "key.json"), "utf8"))
      const errors = keyErrors(key, (file) => existsSync(join(tree, file)))
      const count = (test) => key.entries.filter(test).length
      failed ||= errors.length > 0
      console.log(JSON.stringify({
        case: id, seedsFound: count((e) => e.kind === "seed" && e.origin === "found"), seedsMissed: count((e) => e.origin === "missed"),
        controls: count((e) => e.kind === "control"), verified: count((e) => e.status === "verified"), draft: count((e) => e.status === "draft"), errors,
      }))
    } catch (error) {
      failed = true
      console.log(JSON.stringify({ case: id, errors: [String(error.stderr || error.message).split("\n")[0]] }))
    } finally {
      rmSync(tree, { recursive: true, force: true })
    }
  }
  if (failed) process.exit(1)
} else {
  console.error(USAGE)
  process.exit(2)
}
