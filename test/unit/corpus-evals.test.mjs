import { test } from "node:test"
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { addCase, diffPrefixes, draftKey, keyErrors, materialize } from "../../evals/corpus/lib.mjs"

const finding = (id, over = {}) => ({
  id, title: `title ${id}`, file: `src/${id}.js`, line: "10-12", dimension: "impact", failure_scenario: `scenario ${id}`, ...over,
})
const row = (id, over = {}) => ({
  kind: "finding", id, severity: "P1", dimension: "impact", outcome: "fixed", reject_reason: "n/a", reason_text: "", evidence: "", ...over,
})

test("draftKey turns a fixed finding into a seed that accepts a severity one step off", () => {
  const [entry] = draftKey([finding("F1")], [row("F1", { evidence: "исправил" })])

  assert.deepEqual(entry, {
    id: "F1", kind: "seed", origin: "found", status: "verified", files: ["src/F1.js"], line: "10-12", dimension: "impact",
    severity: { key: "P1", accepted: ["P0", "P1", "P2"] },
    match: { mechanism: "title F1", consequences: ["scenario F1"] },
    evidence: { outcome: "fixed", reason: "", quote: "исправил" },
  })
})

test("draftKey keeps only fixed P0–P2 findings and factually wrong ones", () => {
  const ids = ["F1", "F2", "F3", "F4", "F5", "F6", "F7", "F8"]
  const rows = [
    row("F1", { severity: "P0" }),
    row("F2", { severity: "P2", outcome: "partially_fixed" }),
    row("F3", { outcome: "rejected", reject_reason: "reviewer_factually_wrong" }),
    row("F4", { outcome: "rejected", reject_reason: "noise_style_low_value" }),
    row("F5", { outcome: "deferred", reject_reason: "already_planned_later_task" }),
    row("F6", { severity: "question" }),
    row("F7", { outcome: "not_addressed" }),
    // F8 has no row: the classifier did not see it
  ]

  const entries = draftKey(ids.map((id) => finding(id)), rows)

  assert.deepEqual(entries.map((entry) => [entry.id, entry.kind, entry.severity?.accepted]), [
    ["F1", "seed", ["P0", "P1"]],
    ["F2", "seed", ["P1", "P2"]],
    ["F3", "control", undefined],
  ])
})

test("draftKey adds a miss in the reviewed change as a seed without files, and no other kind of miss", () => {
  const report = { kind: "report", misses: [
    { title: "array roles skip TOTP", kind: "missed_in_reviewed_change", found_by: "recheck", evidence: "q" },
    { title: "fix broke the gate", kind: "introduced_by_fix", found_by: "tests" },
    { title: "old type errors", kind: "outside_reviewed_change", found_by: "executor" },
  ] }

  assert.deepEqual(draftKey([], [report]), [{
    id: "M1", kind: "seed", origin: "missed", status: "draft", files: [], line: null, dimension: null,
    severity: { key: null, accepted: ["P0", "P1", "P2"] },
    match: { mechanism: "array roles skip TOTP", consequences: [] },
    evidence: { outcome: "found by recheck", reason: "", quote: "q" },
  }])
})

test("diffPrefixes lists the repositories a workspace diff touches", () => {
  const patch = "diff --git a/api/src/a.js b/api/src/a.js\n--- a\ndiff --git a/web/b.js b/web/b.js\ndiff --git a/api/c.js b/api/c.js\n"

  assert.deepEqual(diffPrefixes(patch), ["api", "web"])
})

test("keyErrors names a missing file, a duplicate id and a verified entry that cannot be scored", () => {
  const entry = (over) => ({ id: "F1", kind: "seed", status: "draft", files: ["src/a.js"], match: { mechanism: "m" }, ...over })
  const hasFile = (file) => file === "src/a.js"

  assert.deepEqual(keyErrors({ entries: [entry()] }, hasFile), [])
  assert.deepEqual(keyErrors({ entries: [entry({ files: ["src/gone.js"] })] }, hasFile), ["F1: src/gone.js is not in the tree"])
  assert.deepEqual(keyErrors({ entries: [entry(), entry()] }, hasFile), ["F1: duplicate id"])
  assert.deepEqual(keyErrors({ entries: [entry({ status: "verified", files: [], match: { mechanism: "" } })] }, hasFile),
    ["F1: verified without files", "F1: verified without a mechanism"])
  assert.deepEqual(keyErrors({ entries: [entry({ kind: "hint", status: "done" })] }, hasFile), ['F1: kind "hint"', 'F1: status "done"'])
})

// --- cases built from a real git repository in a temp dir ---

const git = (cwd, args, date) => execFileSync("git", args, {
  cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"],
  env: { ...process.env, ...(date ? { GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date } : {}) },
}).trim()

/** A repository with `a.txt` = "one" (10:00) then "two" (11:00); returns both commits. */
function makeRepo(dir) {
  mkdirSync(dir, { recursive: true })
  git(dir, ["init", "-q"])
  git(dir, ["config", "user.email", "t@example.com"])
  git(dir, ["config", "user.name", "t"])
  git(dir, ["config", "commit.gpgsign", "false"])
  const commit = (text, date) => {
    writeFileSync(join(dir, "a.txt"), `${text}\n`)
    git(dir, ["add", "-A"])
    git(dir, ["commit", "-qm", text], date)
    return git(dir, ["rev-parse", "HEAD"])
  }
  return { first: commit("one", "2026-11-20T10:00:00Z"), second: commit("two", "2026-11-20T11:00:00Z") }
}

const change = (path, from, to) => `diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n@@ -1 +1 @@\n-${from}\n+${to}\n`
const added = (path, text) => `diff --git a/${path} b/${path}\nnew file mode 100644\n--- /dev/null\n+++ b/${path}\n@@ -0,0 +1 @@\n+${text}\n`

function makeArchive(dir, { runId, mode = "uncommitted", patch, findings = [] }) {
  mkdirSync(join(dir, "findings"), { recursive: true })
  writeFileSync(join(dir, "meta.json"), JSON.stringify({ runId, mode, createdAt: "2026-11-20T12:00:00Z", pluginVersion: "0.0.0", report: `/x/.reviews/${runId}.md` }))
  writeFileSync(join(dir, "diff.patch"), patch)
  writeFileSync(join(dir, "findings/synthesis.json"), JSON.stringify({ findings }))
  return dir
}

function scene(t) {
  const root = mkdtempSync(join(tmpdir(), "corpus-test-"))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  return { root, repo: join(root, "ws/shop"), corpus: join(root, "corpus") }
}

test("addCase stores the commit current at review time, and materialize rebuilds the reviewed state on it", (t) => {
  const { root, repo, corpus } = scene(t)
  const { second } = makeRepo(repo)
  const archive = makeArchive(join(root, "arch"), {
    runId: "run-1", patch: change("a.txt", "two", "three") + added("b.txt", "new"), findings: [finding("F1", { file: "a.txt" })],
  })

  const dir = addCase({ archive, repo, corpus, rows: [row("F1")] })
  const tree = materialize(dir, join(root, "tree"))

  const info = JSON.parse(readFileSync(join(dir, "case.json"), "utf8"))
  assert.deepEqual([info.id, info.repo, info.mode, info.base, info.files, info.report], ["run-1", "shop", "uncommitted", { ".": second }, 2, "run-1.md"])
  assert.equal(readFileSync(join(tree, "a.txt"), "utf8"), "three\n")
  assert.equal(readFileSync(join(tree, "b.txt"), "utf8"), "new\n")
  assert.equal(git(tree, ["show", "HEAD:a.txt"]), "two")
  assert.equal(git(tree, ["diff", "--cached", "--name-only"]), "a.txt\nb.txt")
  assert.deepEqual(JSON.parse(readFileSync(join(dir, "key.json"), "utf8")).entries.map((entry) => entry.id), ["F1"])
})

test("addCase falls back to an older commit when the diff was taken from it", (t) => {
  const { root, repo, corpus } = scene(t)
  const { first } = makeRepo(repo)
  const archive = makeArchive(join(root, "arch"), { runId: "run-2", mode: "PR", patch: change("a.txt", "one", "uno") })

  const dir = addCase({ archive, repo, corpus })

  assert.deepEqual(JSON.parse(readFileSync(join(dir, "case.json"), "utf8")).base, { ".": first })
})

test("addCase refuses a diff that applies to no commit and leaves no case behind", (t) => {
  const { root, repo, corpus } = scene(t)
  makeRepo(repo)
  const archive = makeArchive(join(root, "arch"), { runId: "run-3", patch: change("a.txt", "never", "was") })

  assert.throws(() => addCase({ archive, repo, corpus }), /run-3: the archived diff applies to none of the 2 commits before the review/)
  assert.equal(existsSync(join(corpus, "run-3")), false)
})

test("addCase keeps a key that already exists", (t) => {
  const { root, repo, corpus } = scene(t)
  makeRepo(repo)
  const archive = makeArchive(join(root, "arch"), { runId: "run-4", patch: change("a.txt", "two", "three"), findings: [finding("F1", { file: "a.txt" })] })
  const dir = addCase({ archive, repo, corpus, rows: [row("F1")] })
  writeFileSync(join(dir, "key.json"), '{"entries":"checked by hand"}')

  addCase({ archive, repo, corpus, rows: [row("F1")] })

  assert.equal(readFileSync(join(dir, "key.json"), "utf8"), '{"entries":"checked by hand"}')
})

test("addCase flattens a workspace review: one folder per repository, a repository that is all new starts empty", (t) => {
  const { root, repo, corpus } = scene(t)
  const { second } = makeRepo(repo)
  makeRepo(join(root, "ws/agent"))
  const archive = makeArchive(join(root, "arch"), {
    runId: "run-5", mode: "workspace", patch: change("shop/a.txt", "two", "three") + added("agent/a.txt", "whole repo"),
  })

  const dir = addCase({ archive, repo, corpus })
  const tree = materialize(dir, join(root, "tree"))

  assert.deepEqual(JSON.parse(readFileSync(join(dir, "case.json"), "utf8")).base, { shop: second })
  assert.equal(readFileSync(join(tree, "shop/a.txt"), "utf8"), "three\n")
  assert.equal(readFileSync(join(tree, "agent/a.txt"), "utf8"), "whole repo\n")
  assert.equal(git(tree, ["ls-tree", "-r", "--name-only", "HEAD"]), "shop/a.txt")
})

test("materialize refuses a folder that already has files", (t) => {
  const { root } = scene(t)
  writeFileSync(join(root, "keep.txt"), "x")

  assert.throws(() => materialize(join(root, "no-case"), root), /is not empty/)
})

test("addCase finds each repository's base on its own in a workspace review", (t) => {
  const { root, repo, corpus } = scene(t)
  const shop = makeRepo(repo), agent = makeRepo(join(root, "ws/agent"))
  const archive = makeArchive(join(root, "arch"), {
    runId: "run-6", mode: "workspace", patch: change("shop/a.txt", "two", "three") + change("agent/a.txt", "one", "uno"),
  })

  const dir = addCase({ archive, repo, corpus })

  assert.deepEqual(JSON.parse(readFileSync(join(dir, "case.json"), "utf8")).base, { shop: shop.second, agent: agent.first })
})

test("draftKey joins a row without an id to its finding by file and line", () => {
  const rows = [row("", { location: "src/F2.js:10-12" }), row("", { location: "src/F1.js:99" })]

  assert.deepEqual(draftKey([finding("F1"), finding("F2")], rows).map((entry) => entry.id), ["F2"])
})
