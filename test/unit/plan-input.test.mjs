// scripts/plan-input.mjs: `prepare` (input validation, the synthesized diff, doc.json) and `report`
// (the report path). Expected values come from "Other decisions: Input validation, Diff label,
// Doc-only mode, Report" and the I rows of .omc/plans/issue-4-plan-review.md.

import { after, test } from "node:test"
import assert from "node:assert/strict"
import { execFileSync, spawnSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

const SCRIPT = new URL("../../scripts/plan-input.mjs", import.meta.url).pathname

const dirs = []
after(() => { for (const dir of dirs) rmSync(dir, { recursive: true, force: true }) })

const git = (repo, ...args) => execFileSync("git", args, { cwd: repo, encoding: "utf8" })

/** A temp root with an empty `wd/` and an `invoke/` dir, which is a git repo with one commit when `repo`. */
function space({ repo = true } = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plan-input-")))
  dirs.push(root)
  const wd = join(root, "wd")
  const invoke = join(root, "invoke")
  mkdirSync(wd)
  mkdirSync(invoke)
  if (repo) {
    git(invoke, "init", "-q")
    git(invoke, "config", "user.email", "t@example.com")
    git(invoke, "config", "user.name", "t")
    writeFileSync(join(invoke, "README"), "r\n")
    git(invoke, "add", "-A")
    git(invoke, "commit", "-q", "-m", "init")
  }
  return { root, wd, invoke }
}

const put = (root, path, content) => {
  mkdirSync(join(root, path, ".."), { recursive: true })
  writeFileSync(join(root, path), content)
}

const run = (args, options = {}) => spawnSync(process.execPath, [SCRIPT, ...args], { encoding: "utf8", ...options })
const prepare = (ws, doc, extra = []) => run(["prepare", "--wd", ws.wd, "--invoke", ws.invoke, "--doc", doc, ...extra])
const docJson = (ws) => JSON.parse(readFileSync(join(ws.wd, "doc.json"), "utf8"))

/** Exit 2 (or `code`), exactly one stderr line, and an untouched $WD. */
const assertRefused = (ws, result, message, code = 2) => {
  assert.equal(result.status, code, result.stderr)
  assert.equal(result.stderr, `${message}\n`)
  assert.deepEqual(readdirSync(ws.wd), [])
}

test("I1: a doc in the repo is labelled by its repo path, with the new-file diff", () => {
  const ws = space()
  put(ws.invoke, "docs/p.md", "a\nb\n")
  const r = prepare(ws, "docs/p.md")
  assert.equal(r.status, 0, r.stderr)
  const doc = docJson(ws)
  assert.deepEqual(doc, {
    label: "docs/p.md", path: join(ws.invoke, "docs/p.md"), bytes: 4, lines: 2, mode: "repo", repo: ws.invoke, repos: null, inRepo: true, invoke: ws.invoke,
  })
  assert.deepEqual(JSON.parse(r.stdout), doc)
  assert.equal(readFileSync(join(ws.wd, "diff.patch"), "utf8"),
    "diff --git a/docs/p.md b/docs/p.md\nnew file mode 100644\n--- /dev/null\n+++ b/docs/p.md\n@@ -0,0 +1,2 @@\n+a\n+b\n")
  assert.equal(existsSync(join(ws.wd, "doc-cwd")), false)
})

test("I2b: a ~/ path is resolved against the home directory, not INVOKE", () => {
  const ws = space()
  put(ws.root, "home/notes/design.md", "step one\n")
  const r = run(["prepare", "--wd", ws.wd, "--invoke", ws.invoke, "--doc", "~/notes/design.md"],
    { env: { ...process.env, HOME: join(ws.root, "home") } })
  assert.equal(r.status, 0, r.stderr)
  const doc = docJson(ws)
  assert.equal(doc.path, join(ws.root, "home/notes/design.md"))
  assert.equal(doc.label, ".plan-review/design.md")
})

test("I2: a doc outside the repo is labelled .plan-review/<basename>", () => {
  const ws = space()
  put(ws.root, "x/plan.md", "step one\n")
  const r = prepare(ws, join(ws.root, "x/plan.md"))
  assert.equal(r.status, 0, r.stderr)
  const doc = docJson(ws)
  assert.equal(doc.label, ".plan-review/plan.md")
  assert.equal(doc.inRepo, false)
  assert.equal(doc.repo, ws.invoke)
  assert.match(readFileSync(join(ws.wd, "diff.patch"), "utf8"), /^\+\+\+ b\/\.plan-review\/plan\.md$/m)
})

test("I3: repo=none is doc-only: repo null and doc-cwd holds only the copy", () => {
  const ws = space({ repo: false })
  put(ws.invoke, "plan.md", "step one\n")
  const r = prepare(ws, "plan.md", ["--repo", "none"])
  assert.equal(r.status, 0, r.stderr)
  const doc = docJson(ws)
  assert.equal(doc.mode, "doc-only")
  assert.equal(doc.repo, null)
  assert.equal(doc.label, ".plan-review/plan.md")
  assert.deepEqual(readdirSync(join(ws.wd, "doc-cwd")), ["plan.md"])
  assert.equal(readFileSync(join(ws.wd, "doc-cwd/plan.md"), "utf8"), "step one\n")
})

// ---------------------------------------------------------------------------------------------
// Which code the document is checked against. Expected values come from "Which code it is checked
// against" in docs/plan-review.md: the code check is never dropped unless the user asks for it.
// ---------------------------------------------------------------------------------------------

const initRepo = (dir) => {
  mkdirSync(dir, { recursive: true })
  git(dir, "init", "-q")
}

/** A non-git INVOKE holding the repositories `api` and `web`. */
function workspace() {
  const ws = space({ repo: false })
  initRepo(join(ws.invoke, "api"))
  initRepo(join(ws.invoke, "web"))
  return ws
}

/** The code `prepare` settled on. */
const codeOf = (ws, result) => {
  assert.equal(result.status, 0, result.stderr)
  const { mode, repo, repos, label } = docJson(ws)
  return { mode, repo, repos, label }
}

test("C1: no code found and none asked for is exit 3 with nothing written, never a silent doc-only run", () => {
  const ws = space({ repo: false })
  put(ws.invoke, "plan.md", "step one\n")
  assertRefused(ws, prepare(ws, "plan.md"),
    `plan-review: no code to check the document against: ${ws.invoke} is not in a git repository and holds none (searched 2 levels); pass repo=<path>, or repo=none to review the text alone`, 3)
})

test("C2: a folder of repositories is one workspace, all of them named", () => {
  const ws = workspace()
  put(ws.invoke, ".omc/plans/p.md", "step one\n")
  assert.deepEqual(codeOf(ws, prepare(ws, ".omc/plans/p.md")),
    { mode: "workspace", repo: ws.invoke, repos: ["api", "web"], label: ".omc/plans/p.md" })
  assert.equal(existsSync(join(ws.wd, "doc-cwd")), false)
})

test("C3: a document kept in one repository of the workspace is still checked against all of them", () => {
  const ws = workspace()
  put(ws.invoke, "api/docs/p.md", "step one\n")
  assert.deepEqual(codeOf(ws, prepare(ws, "api/docs/p.md")),
    { mode: "workspace", repo: ws.invoke, repos: ["api", "web"], label: "api/docs/p.md" })
})

test("C4: a document kept in a repository outside the workspace does not replace the workspace", () => {
  const ws = workspace()
  const notes = join(ws.root, "notes")
  initRepo(notes)
  put(notes, "p.md", "step one\n")
  assert.deepEqual(codeOf(ws, prepare(ws, join(notes, "p.md"))),
    { mode: "workspace", repo: ws.invoke, repos: ["api", "web"], label: ".plan-review/p.md" })
})

test("C4b: the document's own repository joins the workspace when the search does not reach it", () => {
  const ws = workspace()
  initRepo(join(ws.invoke, "a/b/deep"))
  put(ws.invoke, "a/b/deep/p.md", "step one\n")
  assert.deepEqual(codeOf(ws, prepare(ws, "a/b/deep/p.md")),
    { mode: "workspace", repo: ws.invoke, repos: ["api", "web", "a/b/deep"], label: "a/b/deep/p.md" })
})

test("C4c: a workspace entered through a symlink labels the document by its path in the workspace", () => {
  const ws = workspace()
  put(ws.invoke, "plans/p.md", "step one\n")
  symlinkSync(ws.invoke, join(ws.root, "link"))
  assert.deepEqual(codeOf(ws, prepare({ ...ws, invoke: join(ws.root, "link") }, "plans/p.md")),
    { mode: "workspace", repo: ws.invoke, repos: ["api", "web"], label: "plans/p.md" })
})

test("C5: with no repository at INVOKE, the document's own repository is used", () => {
  const ws = space({ repo: false })
  const other = join(ws.root, "other")
  initRepo(other)
  put(other, "docs/p.md", "step one\n")
  assert.deepEqual(codeOf(ws, prepare(ws, join(other, "docs/p.md"))), { mode: "repo", repo: other, repos: null, label: "docs/p.md" })
})

test("C6: repo= in settings.json wins over the repository INVOKE is in, and is relative to INVOKE", () => {
  const ws = space()
  initRepo(join(ws.root, "shop"))
  put(ws.root, "shop/src/a.js", "1\n")
  put(ws.invoke, "p.md", "step one\n")
  writeFileSync(join(ws.wd, "settings.json"), JSON.stringify({ settings: { repo: { value: "../shop/src", source: "flag" } } }))
  assert.deepEqual(codeOf(ws, prepare(ws, "p.md")),
    { mode: "repo", repo: join(ws.root, "shop"), repos: null, label: ".plan-review/p.md" })
})

test("C7: --repo, the user's answer on a re-run, overrides settings.json", () => {
  const ws = workspace()
  put(ws.invoke, "p.md", "step one\n")
  writeFileSync(join(ws.wd, "settings.json"), JSON.stringify({ settings: { repo: { value: "none", source: "flag" } } }))
  assert.deepEqual(codeOf(ws, prepare(ws, "p.md", ["--repo", "api"])),
    { mode: "repo", repo: join(ws.invoke, "api"), repos: null, label: ".plan-review/p.md" })
})

test("C7b: repo=none reviews the text alone even from inside a repository", () => {
  const ws = space()
  put(ws.invoke, "docs/p.md", "step one\n")
  assert.deepEqual(codeOf(ws, prepare(ws, "docs/p.md", ["--repo", "none"])),
    { mode: "doc-only", repo: null, repos: null, label: ".plan-review/p.md" })
})

test("C11: a repository git refuses to read stops with git's reason, not as a missing repository", () => {
  const ws = space()
  put(ws.invoke, "p.md", "step one\n")
  // git's own test hook for "dubious ownership"; an empty global config leaves no safe.directory.
  const env = { ...process.env, GIT_TEST_ASSUME_DIFFERENT_OWNER: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" }
  const r = run(["prepare", "--wd", ws.wd, "--invoke", ws.invoke, "--doc", "p.md"], { env })
  assertRefused(ws, r, `plan-review: git failed in ${ws.invoke}: fatal: detected dubious ownership in repository at '${ws.invoke}'`)
})

test("C8: repo= may name a folder of repositories", () => {
  const ws = space()
  initRepo(join(ws.root, "apps/api"))
  put(ws.invoke, "p.md", "step one\n")
  assert.deepEqual(codeOf(ws, prepare(ws, "p.md", ["--repo", "../apps"])),
    { mode: "workspace", repo: join(ws.root, "apps"), repos: ["api"], label: ".plan-review/p.md" })
})

for (const [name, repo, message] of [
  ["a missing folder", "../gone", "plan-review: repo=../gone: not a directory"],
  ["a folder with no repository", "../empty", "plan-review: repo=../empty: no git repository there (searched 2 levels)"],
]) {
  test(`C9: repo= naming ${name} stops instead of falling back to the code at INVOKE`, () => {
    const ws = space()
    mkdirSync(join(ws.root, "empty"))
    put(ws.invoke, "p.md", "step one\n")
    assertRefused(ws, prepare(ws, "p.md", ["--repo", repo]), message)
  })
}

for (const [name, home] of [["the home directory", "invoke"], ["a parent of it", "invoke/me"]]) {
  test(`C10: ${name} is not a workspace, whatever repositories it holds`, () => {
    const ws = workspace()
    mkdirSync(join(ws.root, home), { recursive: true })
    put(ws.invoke, "p.md", "step one\n")
    const r = run(["prepare", "--wd", ws.wd, "--invoke", ws.invoke, "--doc", "p.md"], { env: { ...process.env, HOME: join(ws.root, home) } })
    assertRefused(ws, r,
      `plan-review: no code to check the document against: ${ws.invoke} is not in a git repository and is too broad to search for one; pass repo=<path>, or repo=none to review the text alone`, 3)
  })
}

test("I4: a missing path stops and writes nothing", () => {
  const ws = space()
  assertRefused(ws, prepare(ws, "docs/none.md"), "plan-review: docs/none.md: no such file")
})

test("I5: a directory stops", () => {
  const ws = space()
  mkdirSync(join(ws.invoke, "docs"))
  assertRefused(ws, prepare(ws, "docs"), "plan-review: docs: not a regular file")
})

for (const [name, content] of [["0 bytes", ""], ["whitespace only", "  \n\n"]]) {
  test(`I6: ${name} is an empty document`, () => {
    const ws = space()
    put(ws.invoke, "p.md", content)
    assertRefused(ws, prepare(ws, "p.md"), "plan-review: p.md: empty document")
  })
}

test("I7: exactly 131072 bytes is accepted", () => {
  const ws = space()
  put(ws.invoke, "p.md", "a".repeat(131072))
  const r = prepare(ws, "p.md")
  assert.equal(r.status, 0, r.stderr)
  assert.equal(docJson(ws).bytes, 131072)
})

test("I8: 131073 bytes is too large", () => {
  const ws = space()
  put(ws.invoke, "p.md", "a".repeat(131073))
  assertRefused(ws, prepare(ws, "p.md"), "plan-review: p.md: too large (over 131072 bytes)")
})

for (const [name, content] of [["a NUL byte", Buffer.from("a\0b\n")], ["the invalid UTF-8 byte 0xff", Buffer.from([0x61, 0xff, 0x0a])]]) {
  test(`I9: ${name} is not a text file`, () => {
    const ws = space()
    put(ws.invoke, "p.md", content)
    assertRefused(ws, prepare(ws, "p.md"), "plan-review: p.md: not a text file")
  })
}

test("I10: no trailing newline ends the diff with the no-newline marker", () => {
  const ws = space()
  put(ws.invoke, "p.md", "a\nb")
  assert.equal(prepare(ws, "p.md").status, 0)
  assert.equal(docJson(ws).lines, 2)
  assert.ok(readFileSync(join(ws.wd, "diff.patch"), "utf8").endsWith("@@ -0,0 +1,2 @@\n+a\n+b\n\\ No newline at end of file\n"))
})

test("I11: a symlink to a regular file is followed and labelled by the symlink's path", () => {
  const ws = space()
  put(ws.invoke, "docs/real.md", "a\nb\n")
  symlinkSync(join(ws.invoke, "docs/real.md"), join(ws.invoke, "docs/link.md"))
  const r = prepare(ws, "docs/link.md")
  assert.equal(r.status, 0, r.stderr)
  assert.equal(docJson(ws).label, "docs/link.md")
  assert.match(readFileSync(join(ws.wd, "diff.patch"), "utf8"), /^\+\+\+ b\/docs\/link\.md$/m)
})

test("I12: an untracked, gitignored doc is accepted and no tracked state is reported", () => {
  const ws = space()
  put(ws.invoke, ".gitignore", ".omc/\n")
  put(ws.invoke, ".omc/plans/p.md", "a\nb\n")
  const r = prepare(ws, ".omc/plans/p.md")
  assert.equal(r.status, 0, r.stderr)
  assert.deepEqual(Object.keys(docJson(ws)), ["label", "path", "bytes", "lines", "mode", "repo", "repos", "inRepo", "invoke"])
  assert.equal(docJson(ws).label, ".omc/plans/p.md")
})

// ---------------------------------------------------------------------------------------------
// report
// ---------------------------------------------------------------------------------------------

const DATE = (() => {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`
})()

/** A prepared docs/p.md and a final settings.json whose `out` is `out`. */
function prepared(out) {
  const ws = space()
  put(ws.invoke, "docs/p.md", "a\nb\n")
  assert.equal(prepare(ws, "docs/p.md").status, 0)
  writeFileSync(join(ws.wd, "settings.json"), JSON.stringify({ settings: { out } }))
  return ws
}
const report = (ws, options) => {
  const r = run(["report", "--wd", ws.wd], options)
  assert.equal(r.status, 0, r.stderr)
  return docJson(ws).report
}

test("I13: a second report on the same day, after the first was written, takes -2", () => {
  const ws = prepared({ value: "default", source: "default" })
  const first = report(ws)
  assert.equal(first, join(ws.invoke, `.reviews/plan-review-p-${DATE}.md`))
  writeFileSync(first, "# report\n")
  assert.equal(report(ws), join(ws.invoke, `.reviews/plan-review-p-${DATE}-2.md`))
  assert.equal(readFileSync(first, "utf8"), "# report\n")
})

test("I14: out=none from a profile gives report null and writes no file", () => {
  const ws = prepared({ value: "none", source: "profile" })
  assert.equal(report(ws), null)
  assert.equal(existsSync(join(ws.invoke, ".reviews")), false)
})

test("I15: a relative out directory resolves against doc.json invoke, not the process cwd", () => {
  const ws = prepared({ value: "reviews/", source: "profile" })
  mkdirSync(join(ws.invoke, "reviews"))
  const elsewhere = join(ws.root, "elsewhere")
  mkdirSync(elsewhere)
  assert.equal(report(ws, { cwd: elsewhere }), join(ws.invoke, `reviews/plan-review-p-${DATE}.md`))
  assert.deepEqual(readdirSync(elsewhere), [])
})

test("I16: two overlapping reports with nothing written between them get distinct empty placeholders", () => {
  const ws = prepared({ value: "default", source: "default" })
  const first = report(ws)
  const second = report(ws)
  assert.equal(first, join(ws.invoke, `.reviews/plan-review-p-${DATE}.md`))
  assert.equal(second, join(ws.invoke, `.reviews/plan-review-p-${DATE}-2.md`))
  assert.equal(readFileSync(first, "utf8"), "")
  assert.equal(readFileSync(second, "utf8"), "")
})

test("report: an explicit file path is used as given, with no placeholder and no suffix", () => {
  const ws = prepared({ value: "out/review.md", source: "flag" })
  assert.equal(report(ws), join(ws.invoke, "out/review.md"))
  assert.equal(existsSync(join(ws.invoke, "out")), false)
})
