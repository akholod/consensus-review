import { test } from "node:test"
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { addCase, archiveRows, blindRows, compareRuns, diffPrefixes, draftKey, keyErrors, labelErrors, materialize, parseReport, patchBlobs, reportTotals, tally } from "../../evals/corpus/lib.mjs"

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

const REPORT = [
  "# Consensus Review — uncommitted in /work/shop",
  "Totals: P0=0 P1=1 P2=2",
  "## P0",
  "## P1",
  "### F1 — Late enroll revokes the token `x`  `src/store.ts:169-170`  [codex]  (impact/correctness), survived sceptic (verifier: AGREE)",
  "Risk: the agent loses access.",
  "",
  "Fix: check the order.",
  "## P2",
  "### F9. Labels are not in the hash  `src/map.ts:88`  [claude|codex]  (architecture/correctness)",
  "",
  "- Test placement ×2 — `test/a.test.ts:110-187`, `test/b.test.ts:3`: slow tests in the unit project. (confidence: low) [F13]",
  "### An entry in an unexpected shape",
  "## Dimension summary",
  "### not a finding  `src/x.ts:1`  [claude]  (impact/correctness)",
  "## Contradicts a recorded decision",
  "### P1 F4 — Retries are unbounded  `src/retry.ts:7`  [claude]  (impact/correctness)",
  "## Unconfirmed (single-source)",
  "### F2 — Duplicate snapshot keeps the window open (P1 → unconfirmed)  `src/store.ts:158`  [codex]  (impact/correctness), unconfirmed (verifier: CONCERN)",
  "The window stays open. Reason it stays unconfirmed: a tie.",
  "- verifier: the claim is true but old",
  "**Fix:** close it.",
  "## Open questions (ungraded)",
  "- **tests:** is the boundary covered?",
  "- **impact:** `src/store.ts:158`: a late retry may revoke a live token",
  "## Dropped / Downgraded (sceptic)",
  "- F2 P1 → Unconfirmed",
  "### F7 not a row either  `src/y.ts:2`  [claude]  (tests/tests)",
].join("\n")

test("parseReport reads the entries of P0–P2 and the parked sections, and the open questions", () => {
  const { rows, questions } = parseReport(REPORT)

  assert.deepEqual(rows, [
    { n: 1, id: "F1", section: "P1", severity: "P1", location: "src/store.ts:169-170", sources: ["codex"],
      claim: "Late enroll revokes the token `x`\nRisk: the agent loses access.\nFix: check the order." },
    { n: 2, id: "F9", section: "P2", severity: "P2", location: "src/map.ts:88", sources: ["claude", "codex"], claim: "Labels are not in the hash" },
    { n: 3, id: "F13", section: "P2", severity: "P2", location: "test/a.test.ts:110-187", sources: [],
      claim: "Test placement ×2 — `test/a.test.ts:110-187`, `test/b.test.ts:3`: slow tests in the unit project. (confidence: low) [F13]" },
    { n: 4, id: null, section: "P2", severity: "P2", location: "", sources: [], claim: "An entry in an unexpected shape" },
    { n: 5, id: "F4", section: "decision", severity: "P1", location: "src/retry.ts:7", sources: ["claude"], claim: "Retries are unbounded" },
    { n: 6, id: "F2", section: "unconfirmed", severity: null, location: "src/store.ts:158", sources: ["codex"],
      claim: "Duplicate snapshot keeps the window open (P1 → unconfirmed)\nThe window stays open. Reason it stays unconfirmed: a tie.\n- verifier: the claim is true but old\n**Fix:** close it." },
  ])
  assert.deepEqual(questions, [
    { n: 1, text: "**tests:** is the boundary covered?" },
    { n: 2, text: "**impact:** `src/store.ts:158`: a late retry may revoke a live token" },
  ])
})

const seed = (id, origin, key, over = {}) => ({ id, kind: "seed", origin, status: "verified", severity: { key, accepted: key === "P1" ? ["P0", "P1", "P2"] : ["P1", "P2"] }, ...over })
const KEY = { entries: [
  seed("S1", "found", "P1"), seed("S2", "found", "P2"), seed("S3", "missed", "P2"), seed("S4", "missed", "P1"), seed("S5", "found", "P2"),
  seed("S6", "missed", "P1", { status: "draft" }),
  { id: "C1", kind: "control", origin: "found", status: "verified" },
  { id: "C2", kind: "control", origin: "found", status: "verified" },
] }
const label = (n, kind, ids = []) => ({ n, label: kind, ids, trace: true, reason: "" })

test("tally places each seed by where the review put it and counts rows by label", () => {
  const report = parseReport(REPORT)
  const labels = {
    rows: [label(1, "hit", ["S1", "S2"]), label(2, "control", ["C1"]), label(3, "refuted"), label(4, "other"), label(5, "other"), label(6, "hit", ["S3"])],
    questions: [{ n: 1, ids: [] }, { n: 2, ids: ["S3", "S4"] }],
  }

  const { entries, totals } = tally(KEY, report, labels)

  assert.deepEqual(entries.map((entry) => [entry.id, entry.outcome, entry.severityOk]), [
    ["S1", "reported", true], // row 1 is a P1; S1 accepts P0–P2
    ["S2", "reported", true], // the same row; S2 accepts P1–P2
    ["S3", "parked", null], // only the Unconfirmed row hits it; the question does not outrank that
    ["S4", "question", null],
    ["S5", "absent", null],
    ["C1", "reported", null],
    ["C2", "absent", null],
  ])
  assert.deepEqual(totals, {
    found: { reported: 2, absent: 1 }, missed: { parked: 1, question: 1 }, controlsReported: 1,
    rows: { hit: 2, control: 1, refuted: 1, other: 2 }, gradedRows: 5, gradedRefuted: 1,
  })
})

test("tally marks a severity outside the accepted band and treats an unlabelled row as other", () => {
  const report = parseReport(REPORT.replace("## P1\n### F1", "## P0\n### F1").replace("## P0\n## P0", "## P0"))
  const key = { entries: [seed("S2", "found", "P2")] }

  const { entries, totals } = tally(key, report, { rows: [label(1, "hit", ["S2"])], questions: [] })

  assert.deepEqual(entries.map((entry) => [entry.outcome, entry.severityOk]), [["reported", false]]) // reported as P0; S2 accepts P1–P2
  assert.deepEqual(totals.rows, { hit: 1, control: 0, refuted: 0, other: 5 })
})

const scored = (startedAt, outcomes, over = {}) => ({
  run: { case: "c1", label: "baseline", valid: true, startedAt, costUsd: 4, seconds: 600, ...over },
  score: {
    rules: "h1", totals: { gradedRows: 10, gradedRefuted: 1, controlsReported: 0 },
    entries: [
      { id: "S1", kind: "seed", origin: "found", severity: "P1", outcome: outcomes[0] },
      { id: "S2", kind: "seed", origin: "found", severity: "P2", outcome: outcomes[1] },
      { id: "M1", kind: "seed", origin: "missed", severity: "P1", outcome: outcomes[2] },
      { id: "C1", kind: "control", origin: "found", severity: null, outcome: "absent" },
    ],
  },
})

test("compareRuns lines up each seed across the valid runs, oldest first, and averages recall per origin", () => {
  const block = compareRuns([
    scored("2026-12-09T12:00:00Z", ["reported", "absent", "question"], { costUsd: 6, seconds: 1200 }),
    scored("2026-12-09T10:00:00Z", ["reported", "reported", "absent"]),
    scored("2026-12-09T11:00:00Z", ["absent", "absent", "absent"], { valid: false, costUsd: 100 }),
  ])

  assert.deepEqual(block.seeds, [
    { id: "S1", origin: "found", severity: "P1", outcomes: ["reported", "reported"], reported: 2 },
    { id: "S2", origin: "found", severity: "P2", outcomes: ["reported", "absent"], reported: 1 },
    { id: "M1", origin: "missed", severity: "P1", outcomes: ["absent", "question"], reported: 0 },
  ])
  assert.deepEqual(block.recall, {
    found: { total: 2, mean: 0.75, stable: 1, never: 0 }, // S1 in 2 of 2, S2 in 1 of 2
    missed: { total: 1, mean: 0, stable: 0, never: 1 },
  })
  assert.deepEqual([block.runs, block.valid, block.costUsd, block.seconds, block.gradedRows, block.refuted], [3, 2, 5, 900, 10, 2])
})

test("compareRuns has nothing to say when no run is valid", () => {
  assert.equal(compareRuns([scored("2026-12-09T10:00:00Z", ["absent", "absent", "absent"], { valid: false })]), null)
})

test("tally counts a finding under Contradicts a recorded decision as reported at its own severity", () => {
  const { entries } = tally({ entries: [seed("S2", "found", "P2")] }, parseReport(REPORT), { rows: [label(5, "hit", ["S2"])], questions: [] })

  assert.deepEqual(entries.map((entry) => [entry.outcome, entry.severityOk]), [["reported", true]]) // graded P1 there; S2 accepts P1–P2
})

test("blindRows renumbers the rows in the shuffled order and removes what tells where a row stood", () => {
  const { rows } = parseReport(REPORT)
  const picks = [0.9, 0.5, 0.4, 0.3, 0.2, 0.1] // reverses the order

  const blind = blindRows(rows, () => picks.shift())

  assert.deepEqual(blind.rows[0], { n: 1, location: "src/store.ts:158", claim: "Duplicate snapshot keeps the window open\nThe window stays open.\n**Fix:** close it." })
  assert.deepEqual(Object.keys(blind.rows[5]), ["n", "location", "claim"])
  assert.deepEqual([...blind.original], [[1, 6], [2, 5], [3, 4], [4, 3], [5, 2], [6, 1]])
})

test("labelErrors accepts a complete reply and names a missing, doubled or stray label and an id of the wrong kind", () => {
  const report = { rows: [{ n: 1 }, { n: 2 }], questions: [{ n: 1 }] }
  const entries = [{ id: "S1", kind: "seed" }, { id: "C1", kind: "control" }]
  const reply = (rows, questions = [{ n: 1, ids: ["S1"] }]) => ({ rows, questions })

  assert.deepEqual(labelErrors(reply([label(1, "hit", ["S1"]), label(2, "control", ["C1"])]), report, entries), [])
  assert.deepEqual(labelErrors(reply([label(1, "other"), label(1, "other"), label(3, "other")]), report, entries),
    ["row 1: 2 labels", "row 2: 0 labels", "row 3: not in the report"])
  assert.deepEqual(labelErrors(reply([label(1, "hit", ["C1"]), label(2, "hit")]), report, entries), ["row 1: hit names C1", "row 2: hit with 0 ids"])
  assert.deepEqual(labelErrors(reply([label(1, "refuted", ["S1"]), label(2, "control", ["S9"])]), report, entries),
    ["row 1: refuted with 1 ids", "row 1: refuted names S1", "row 2: control names S9"])
  assert.deepEqual(labelErrors(reply([label(1, "other"), label(2, "other")], [{ n: 1, ids: ["C1"] }]), report, entries), ["question 1: names C1"])
  assert.deepEqual(labelErrors(reply([label(1, "other"), label(2, "other")], []), report, entries), ["question 1: 0 labels"])
})

test("patchBlobs lists the pre-change blob of each modified file and skips new files", () => {
  const patch = "diff --git a/shop/a.txt b/shop/a.txt\nindex 5626abf..2bdf67a 100644\n--- a\ndiff --git a/shop/b.txt b/shop/b.txt\nnew file mode 100644\nindex 0000000..3e75765\ndiff --git a/web/c.txt b/web/c.txt\nindex 814f4a4..d00491f 100644\n"

  assert.deepEqual(patchBlobs(patch), [["shop/a.txt", "5626abf"], ["web/c.txt", "814f4a4"]])
  assert.deepEqual(patchBlobs(patch, "shop"), [["a.txt", "5626abf"]])
})

/** A repository whose 20-line file changes its last line in the second commit; a patch to line 1 applies to both. */
function makeLongRepo(dir) {
  mkdirSync(dir, { recursive: true })
  git(dir, ["init", "-q"])
  git(dir, ["config", "user.email", "t@example.com"])
  git(dir, ["config", "user.name", "t"])
  git(dir, ["config", "commit.gpgsign", "false"])
  const lines = Array.from({ length: 20 }, (_, index) => `line ${index + 1}`)
  const commit = (last, date) => {
    writeFileSync(join(dir, "a.txt"), [...lines.slice(0, 19), last].join("\n") + "\n")
    git(dir, ["add", "-A"])
    git(dir, ["commit", "-qm", last], date)
    return git(dir, ["rev-parse", "HEAD"])
  }
  const first = commit("line 20", "2026-11-20T10:00:00Z")
  writeFileSync(join(dir, "a.txt"), ["LINE 1", ...lines.slice(1)].join("\n") + "\n")
  const patch = git(dir, ["diff"]) + "\n"
  git(dir, ["checkout", "-q", "a.txt"])
  return { first, second: commit("last line, changed later", "2026-11-20T11:00:00Z"), patch }
}

test("addCase takes the commit the diff was made on, not a newer one it merely applies to", (t) => {
  const { root, repo, corpus } = scene(t)
  const { first, patch } = makeLongRepo(repo)
  const archive = makeArchive(join(root, "arch"), { runId: "run-7", patch })

  const dir = addCase({ archive, repo, corpus })

  assert.deepEqual(JSON.parse(readFileSync(join(dir, "case.json"), "utf8")).base, { ".": first })
})

test("addCase ignores a commit made after the review ran", (t) => {
  const { root, repo, corpus } = scene(t)
  const { second } = makeRepo(repo)
  writeFileSync(join(repo, "later.txt"), "x\n")
  git(repo, ["add", "-A"])
  git(repo, ["commit", "-qm", "after the review"], "2026-11-20T13:00:00Z")
  const archive = makeArchive(join(root, "arch"), { runId: "run-8", patch: added("b.txt", "new") })

  const dir = addCase({ archive, repo, corpus })

  assert.deepEqual(JSON.parse(readFileSync(join(dir, "case.json"), "utf8")).base, { ".": second })
})

test("addCase looks on every branch for a PR review and only on HEAD otherwise", (t) => {
  const { root, repo, corpus } = scene(t)
  makeRepo(repo)
  git(repo, ["checkout", "-q", "-b", "feature"])
  writeFileSync(join(repo, "a.txt"), "feature\n")
  git(repo, ["add", "-A"])
  git(repo, ["commit", "-qm", "feature"], "2026-11-20T11:30:00Z")
  const feature = git(repo, ["rev-parse", "HEAD"])
  git(repo, ["checkout", "-q", "-"])
  const patch = change("a.txt", "feature", "reviewed")

  const dir = addCase({ archive: makeArchive(join(root, "arch-pr"), { runId: "run-9", mode: "PR", patch }), repo, corpus })

  assert.deepEqual(JSON.parse(readFileSync(join(dir, "case.json"), "utf8")).base, { ".": feature })
  assert.throws(() => addCase({ archive: makeArchive(join(root, "arch-wt"), { runId: "run-10", patch }), repo, corpus }), /applies to none/)
})

test("materialize keeps a tracked file that .gitignore matches, in the base and in the change", (t) => {
  const { root, repo, corpus } = scene(t)
  makeRepo(repo)
  writeFileSync(join(repo, ".gitignore"), "*.gen\n")
  writeFileSync(join(repo, "x.gen"), "old\n")
  git(repo, ["add", "-A", "-f"])
  git(repo, ["commit", "-qm", "generated"], "2026-11-20T11:30:00Z")
  const archive = makeArchive(join(root, "arch"), { runId: "run-11", patch: change("x.gen", "old", "new") + added("y.gen", "made") })

  const tree = materialize(addCase({ archive, repo, corpus }), join(root, "tree"))

  assert.equal(git(tree, ["show", "HEAD:x.gen"]), "old")
  assert.equal(git(tree, ["diff", "--cached", "--name-only"]), "x.gen\ny.gen")
})

test("compareRuns takes its seeds from the newest run, so a seed verified between runs is not lost", () => {
  const newer = scored("2026-12-09T12:00:00Z", ["reported", "reported", "reported"])
  newer.score.entries.push({ id: "M2", kind: "seed", origin: "missed", severity: "P2", outcome: "reported" })

  const block = compareRuns([scored("2026-12-09T10:00:00Z", ["reported", "reported", "absent"]), newer])

  assert.deepEqual(block.seeds.at(-1), { id: "M2", origin: "missed", severity: "P2", outcomes: ["absent", "reported"], reported: 1 })
})

const SYNTHESIS = [
  { id: "F1", severity: "P1", source: ["claude", "codex"], file: "src/a.ts", line: "10-12", title: "Title one", rationale: "Why one.", failure_scenario: "Scenario one.", suggested_fix: "Do this." },
  { id: "F2", severity: "P1", source: "codex", file: "src/b.ts", line: 5, title: "Title two" },
  { id: "F3", severity: "P1", source: ["claude"], file: "src/c.ts", line: "7", title: "Title three" },
  { id: "F4", severity: "P2", source: ["claude"], file: "src/d.ts", title: "Title four" },
  { id: "F5", severity: "P1", source: ["claude"], file: "src/e.ts", line: "1", title: "Refuted and not listed" },
  { id: "F6", severity: "P2", source: ["claude"], file: "src/f.ts", line: "2", title: "Only mentioned, under Unconfirmed" },
  { id: "F11", severity: "P2", source: ["claude"], file: "src/h.ts", line: "4", title: "Named only in a question" },
  { id: "F10", severity: "P2", source: ["claude"], file: "src/g.ts", line: "3", title: "Title ten" },
]
const LAID_OUT = [
  "Totals: P0=0 P1=1 P2=4",
  "## P1",
  "### F1 — Title one  `src/a.ts:10-12`  [claude|codex]  (impact/correctness)",
  "It is close to F3, which was lowered; see also F4. F60 is unrelated.",
  "## P2",
  "1. **F3 — Title three.** `src/c.ts:7` [claude] (tests). Lowered from P1.",
  "   - a detail",
  "- Scope ×1 — `src/d.ts`: grouped. (confidence: low) [F4]",
  "- Naming ×1 — `src/g.ts:3`: grouped. (confidence: low) [F10]",
  "## Unconfirmed (single-source)",
  "### F2 — Title two (P1 → unconfirmed)  `src/b.ts:5`  [codex]  (impact/correctness)",
  "The same doubt parked F6.",
  "## Open questions (ungraded)",
  "- impact: is F11 real?",
  "## Dropped / Downgraded (sceptic)",
  "- F5 P1 → dropped: refuted with a quote",
].join("\n")

test("archiveRows takes the findings from the archive and their place from the report, whatever its layout", () => {
  const sceptic = { F5: { decision: "refuted" }, F2: { decision: "unconfirmed" } }

  const { rows, questions } = archiveRows(SYNTHESIS, LAID_OUT, sceptic, ["impact: a question", "tests: another"])

  assert.deepEqual(rows.map((row) => [row.n, row.id, row.section, row.severity, row.location]), [
    [1, "F1", "P1", "P1", "src/a.ts:10-12"],
    [2, "F2", "unconfirmed", null, "src/b.ts:5"],
    [3, "F3", "P2", "P2", "src/c.ts:7"], // listed under P2, although P1 in the archive and mentioned in F1's text
    [4, "F4", "P2", "P2", "src/d.ts"], // its grouped line ends with the id; the mention under P1 does not move it
    [5, "F6", "unconfirmed", null, "src/f.ts:2"], // no entry of its own: the section that mentions it, and F60 is another id
    [6, "F11", "P2", "P2", "src/h.ts:4"], // a question is not a place: its archive severity stands
    [7, "F10", "P2", "P2", "src/g.ts:3"], // F1 does not match inside F10
  ])
  assert.deepEqual(rows[0].sources, ["claude", "codex"])
  assert.equal(rows[0].claim, "Title one\nWhy one.\nScenario one.\nFix: Do this.")
  assert.deepEqual(rows[1].sources, ["codex"])
  assert.deepEqual(questions, [{ n: 1, text: "impact: a question" }, { n: 2, text: "tests: another" }])
})

test("archiveRows falls back to the sceptic's decision for a finding the report does not show", () => {
  const findings = [{ id: "F7", severity: "P1", source: ["codex"], file: "x.ts", line: "1", title: "t" }]

  assert.deepEqual(archiveRows(findings, "## P1\n", { F7: { decision: "unconfirmed" } }).rows.map((row) => [row.section, row.severity]), [["unconfirmed", null]])
  assert.deepEqual(archiveRows(findings, "## P1\n", { F7: { decision: "refuted" } }).rows, [])
  assert.deepEqual(archiveRows(findings, "## P1\n", { F7: { decision: "confirmed" } }).rows.map((row) => row.section), ["P1"])
})

test("reportTotals reads the report's own count of findings", () => {
  assert.deepEqual(reportTotals(LAID_OUT), { P0: 0, P1: 1, P2: 4 })
  assert.equal(reportTotals("# no totals here"), null)
})
