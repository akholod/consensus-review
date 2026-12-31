#!/usr/bin/env node
// The input side of /consensus-review:plan-review: the one document under review, and where its report goes.
//
//   prepare --wd <WD> --invoke <dir> --doc <path> [--repo <path|none>]
//   report --wd <WD>
//
// `prepare` checks the document (a regular file, symlinks followed, 1..131072 bytes, UTF-8 text, not
// only whitespace), finds the code to check it against (`findCode`), and writes <WD>/diff.patch (the
// document as a new-file diff under its label), <WD>/doc.json and, in doc-only mode,
// <WD>/doc-cwd/<basename> (the lanes' empty starting directory). doc.json `mode` is `repo` (REPO is a
// work tree), `workspace` (REPO is a folder holding `repos`) or `doc-only` (REPO null). The label is
// the REPO-relative path inside REPO, else `.plan-review/<basename>`. It prints doc.json.
// Doc-only runs only on request: `--repo none`, or `repo=none` in <WD>/settings.json. With no code
// found and no such request it is exit 3, so a review never skips the code unasked. Any other failure
// is exit 2. Both print one stderr line and write nothing.
// `report`, run after the profile, reads the final <WD>/settings.json `out` and writes the report
// path to doc.json `report`: null for `none`, an explicit file path as given, else
// `plan-review-<slug>-<YYYY-MM-DD>[-N].md` in `.reviews/` or the `out` directory, reserved by an
// empty placeholder (`wx`), so two overlapping runs never get the same name. Relative paths resolve
// against doc.json `invoke`.

import { spawnSync } from "node:child_process"
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, realpathSync, renameSync, statSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { basename, dirname, extname, isAbsolute, join, relative, resolve } from "node:path"
import { pathToFileURL } from "node:url"
import { parseArgs } from "node:util"
import { MAX_DEPTH, findRepos } from "./lib/feature.mjs"

const USAGE = "usage: plan-input.mjs prepare --wd <WD> --invoke <dir> --doc <path> [--repo <path|none>] | report --wd <WD>"
const MAX_BYTES = 131072
const MAX_SUFFIX = 1000

const fail = (message, code = 2) => {
  process.stderr.write(`${message}\n`)
  return code
}

const writeJson = (path, value) => {
  const text = `${JSON.stringify(value, null, 2)}\n`
  writeFileSync(`${path}.tmp`, text)
  renameSync(`${path}.tmp`, path)
  return text
}

/** The document as a git new-file diff under `label`: every line on the new side, in order. */
export function docDiff(label, text) {
  const lines = text.split("\n")
  const newline = text.endsWith("\n")
  if (newline) lines.pop()
  const body = lines.map((line) => `+${line}\n`).join("")
  return `diff --git a/${label} b/${label}\nnew file mode 100644\n--- /dev/null\n+++ b/${label}\n`
    + `@@ -0,0 +1,${lines.length} @@\n${body}${newline ? "" : "\\ No newline at end of file\n"}`
}

/** The document's bytes and text, or `{ error }` without the `plan-review: <path>: ` prefix. */
const readDoc = (path) => {
  let st
  try {
    st = statSync(path)
  } catch (error) {
    return { error: error.code === "ENOENT" ? "no such file" : String(error.code ?? error.message) }
  }
  if (!st.isFile()) return { error: "not a regular file" }
  if (st.size > MAX_BYTES) return { error: `too large (over ${MAX_BYTES} bytes)` }
  let raw
  try {
    raw = readFileSync(path)
  } catch (error) {
    return { error: String(error.code ?? error.message) }
  }
  if (raw.length > MAX_BYTES) return { error: `too large (over ${MAX_BYTES} bytes)` }
  if (!raw.length) return { error: "empty document" }
  let text
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(raw)
  } catch {
    return { error: "not a text file" }
  }
  if (text.includes("\0")) return { error: "not a text file" }
  if (!text.trim()) return { error: "empty document" }
  return { raw, text }
}

/** A user-given path as an absolute one: `~` is the home directory, anything relative is under `invoke`. */
const absPath = (path, invoke) => (path === "~" || path.startsWith("~/") ? join(homedir(), path.slice(1)) : resolve(invoke, path))

/** Is `path` `dir` itself or below it? Both real paths. */
const isWithin = (path, dir) => {
  const rel = relative(dir, path)
  return rel !== ".." && !rel.startsWith("../") && !isAbsolute(rel)
}

const workspaceOf = (root, found) => ({ mode: "workspace", repo: root, repos: found.map((dir) => relative(root, dir)) })
const repoOf = (top) => ({ mode: "repo", repo: top, repos: null })

/**
 * The work tree holding `dir`: `{ top }`, null outside one, or `{ error }` when git refuses (dubious
 * ownership, a broken repository, no git): that is not "no repository here", and must not read as it.
 */
const treeAt = (dir) => {
  const r = spawnSync("git", ["-C", dir, "rev-parse", "--show-toplevel"],
    { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, LC_ALL: "C" } })
  if (r.status === 0 && r.stdout.trim()) return { top: r.stdout.trim() }
  const why = r.error?.message ?? r.stderr.trim().split("\n")[0]
  return /not a git repository|must be run in a work tree/.test(why) ? null : { error: `git failed in ${dir}: ${why}`, code: 2 }
}

/**
 * The code the document is checked against: `{ mode, repo, repos }`, or `{ error, code }`.
 * `asked` is the user's `repo=` (null when unset) and always wins. Unset: the work tree holding
 * `invoke`; else the folder of repositories `invoke` is; else the document's own work tree. Where the
 * document is kept comes last: a plan often lives in a notes repository that holds none of the code.
 * The home directory and its parents are never taken as a folder of repositories: every checkout on
 * the machine is not the code of one plan.
 */
const findCode = ({ asked, invoke, docDir }) => {
  if (asked === "none") return { mode: "doc-only", repo: null, repos: null }
  if (asked) {
    const dir = absPath(asked, invoke)
    if (!existsSync(dir) || !statSync(dir).isDirectory()) return { error: `repo=${asked}: not a directory`, code: 2 }
    const tree = treeAt(dir)
    if (tree) return tree.error ? tree : repoOf(tree.top)
    const root = realpathSync(dir)
    const found = findRepos(root)
    return found.length ? workspaceOf(root, found) : { error: `repo=${asked}: no git repository there (searched ${MAX_DEPTH} levels)`, code: 2 }
  }
  const tree = treeAt(invoke)
  if (tree) return tree.error ? tree : repoOf(tree.top)
  const root = realpathSync(invoke)
  const broad = existsSync(homedir()) && isWithin(realpathSync(homedir()), root)
  const found = broad ? [] : findRepos(root)
  const docTree = treeAt(docDir)
  if (found.length) {
    // The document's own repository may sit where the search does not look (deeper, a dot folder).
    const own = docTree?.top
    if (own && isWithin(own, root) && !found.some((dir) => isWithin(own, realpathSync(dir)))) found.push(own)
    return workspaceOf(root, found)
  }
  if (docTree) return docTree.error ? docTree : repoOf(docTree.top)
  const why = broad ? "is too broad to search for one" : `holds none (searched ${MAX_DEPTH} levels)`
  return { error: `no code to check the document against: ${invoke} is not in a git repository and ${why}; pass repo=<path>, or repo=none to review the text alone`, code: 3 }
}

/** `repo=` as `resolve` settled it, null when unset or when there is no settings.json. */
const askedRepo = (wd) => {
  const path = join(wd, "settings.json")
  return existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")).settings.repo?.value ?? null) : null
}

const prepare = ({ wd, invoke: invokeArg, doc: docArg, repo: repoArg }) => {
  const invoke = resolve(invokeArg)
  if (!existsSync(invoke) || !statSync(invoke).isDirectory()) return fail(`plan-review: ${invokeArg}: not a directory`)
  const path = absPath(docArg, invoke)
  const read = readDoc(path)
  if (read.error) return fail(`plan-review: ${docArg}: ${read.error}`)
  let asked
  try {
    asked = repoArg ?? askedRepo(wd)
  } catch (error) {
    return fail(`plan-review: cannot read settings.json (${error.code ?? error.message})`)
  }
  const code = findCode({ asked, invoke, docDir: dirname(path) })
  if (code.error) return fail(`plan-review: ${code.error}`, code.code)
  const { mode, repo, repos } = code
  // The real parent directory and the name as given: a symlinked document keeps its own name.
  const name = basename(path)
  const real = join(realpathSync(dirname(path)), name)
  const inRepo = Boolean(repo) && isWithin(real, realpathSync(repo))
  const label = inRepo ? relative(realpathSync(repo), real) : `.plan-review/${name}`
  const lines = read.text.split("\n").length - (read.text.endsWith("\n") ? 1 : 0)
  writeFileSync(join(wd, "diff.patch"), docDiff(label, read.text))
  if (!repo) {
    mkdirSync(join(wd, "doc-cwd"), { recursive: true })
    writeFileSync(join(wd, "doc-cwd", name), read.raw)
  }
  const doc = { label, path, bytes: read.raw.length, lines, mode, repo, repos, inRepo, invoke }
  process.stdout.write(writeJson(join(wd, "doc.json"), doc))
  return 0
}

const slugOf = (path) => basename(path, extname(path)).toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "") || "doc"

const today = () => {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`
}

/** The first free `plan-review-<slug>-<date>[-N].md` in `dir`, created empty so no other run takes it. */
const reserve = (dir, stem) => {
  mkdirSync(dir, { recursive: true })
  for (let n = 1; n <= MAX_SUFFIX; n++) {
    const file = join(dir, n === 1 ? `${stem}.md` : `${stem}-${n}.md`)
    try {
      closeSync(openSync(file, "wx"))
      return { file }
    } catch (error) {
      if (error.code !== "EEXIST") return { error: `${file}: ${error.code ?? error.message}` }
    }
  }
  return { error: `${join(dir, stem)}: no free name up to -${MAX_SUFFIX}` }
}

const report = ({ wd }) => {
  let doc
  let out
  try {
    doc = JSON.parse(readFileSync(join(wd, "doc.json"), "utf8"))
    out = JSON.parse(readFileSync(join(wd, "settings.json"), "utf8")).settings.out.value
  } catch (error) {
    return fail(`plan-review: cannot read doc.json or settings.json (${error.code ?? error.message})`)
  }
  let file = null
  if (out !== "none") {
    const target = out === "default" ? join(doc.invoke, ".reviews") : absPath(out, doc.invoke)
    const isDir = out === "default" || out.endsWith("/") || (existsSync(target) && statSync(target).isDirectory())
    if (isDir) {
      const reserved = reserve(target, `plan-review-${slugOf(doc.path)}-${today()}`)
      if (reserved.error) return fail(`plan-review: ${reserved.error}`)
      file = reserved.file
    } else {
      file = target
    }
  }
  process.stdout.write(writeJson(join(wd, "doc.json"), { ...doc, report: file }))
  return 0
}

export function main(argv) {
  let values
  let positionals
  try {
    ({ values, positionals } = parseArgs({
      args: argv,
      options: { wd: { type: "string" }, invoke: { type: "string" }, doc: { type: "string" }, repo: { type: "string" } },
      allowPositionals: true,
    }))
  } catch {
    return fail(USAGE)
  }
  if (positionals.length !== 1 || !values.wd || !existsSync(values.wd)) return fail(USAGE)
  if (positionals[0] === "prepare" && values.invoke && values.doc && values.repo !== "") return prepare(values)
  if (positionals[0] === "report") return report(values)
  return fail(USAGE)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main(process.argv.slice(2))
}
