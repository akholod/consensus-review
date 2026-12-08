import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { spawnSync } from "node:child_process"
import { checkDecisions, checkMatches } from "../../scripts/lib/spec.mjs"

// docs/plan.md: the decision D4 sits on line 4.
const PLAN = [
  "# Plan",
  "",
  "## Decisions",
  "- D4: orders and users keep numeric ids; no publicId in admin responses.",
  "- D7: the form validates stricter than the server, never softer.",
  "",
  "## Steps",
  "1. Add the endpoint.",
].join("\n")
const FILES = { "docs/plan.md": PLAN }
const D4 = { id: "D4", text: "Admin responses keep numeric ids", file: "docs/plan.md", line: 4, quote: "orders and users keep numeric ids; no publicId in admin responses" }

test("checkDecisions: a quote near its line verifies; the decision is kept as given", () => {
  assert.deepEqual(checkDecisions([D4], FILES), { decisions: [D4], rejected: [] })
  // the line may be off by up to five
  assert.equal(checkDecisions([{ ...D4, line: 8 }], FILES).decisions.length, 1)
})

test("checkDecisions: a quote that is not in the spec, or not near the line, is rejected", () => {
  const changed = { ...D4, quote: "orders and users keep string ids; no publicId in admin responses" }
  assert.deepEqual(checkDecisions([changed], FILES), { decisions: [], rejected: [{ id: "D4", reason: "quote not found near the line" }] })
  const far = PLAN.split("\n").concat(Array(20).fill("filler line"), "- D9: retries stop after three attempts in a row.").join("\n")
  const d9 = { id: "D9", text: "t", file: "docs/plan.md", line: 1, quote: "retries stop after three attempts in a row" }
  assert.deepEqual(checkDecisions([d9], { "docs/plan.md": far }).rejected, [{ id: "D9", reason: "quote not found near the line" }])
  assert.equal(checkDecisions([{ ...d9, line: 29 }], { "docs/plan.md": far }).decisions.length, 1)
})

test("checkDecisions: each malformed decision is rejected with its reason", () => {
  const cases = [
    [{ ...D4, file: "docs/other.md" }, "file not in spec="],
    [{ ...D4, id: "D 4" }, "invalid id"],
    [{ ...D4, text: " " }, "no text"],
    [{ ...D4, line: 0 }, "no line"],
    [{ ...D4, line: "4" }, "no line"],
    [{ ...D4, quote: "numeric" }, "quote shorter than 10 characters"],
    [{ ...D4, quote: "x".repeat(601) }, "quote longer than 600 characters"],
  ]
  for (const [decision, reason] of cases) {
    const got = checkDecisions([decision], FILES)
    assert.deepEqual([got.decisions.length, got.rejected.map((r) => r.reason)], [0, [reason]], reason)
  }
  assert.deepEqual(checkDecisions([D4, D4], FILES).rejected, [{ id: "D4", reason: "duplicate id" }])
  // padding does not buy length: "s          k" collapses to "s k", which is inside "users keep"
  assert.deepEqual(checkDecisions([{ ...D4, quote: "s          k" }], FILES).rejected, [{ id: "D4", reason: "quote shorter than 10 characters" }])
  // the boundary: 9 non-space characters are too few, 10 are enough
  assert.equal(checkDecisions([{ ...D4, quote: "numeric i" }], FILES).rejected[0].reason, "quote shorter than 10 characters")
  assert.equal(checkDecisions([{ ...D4, quote: "numeric ids" }], FILES).decisions.length, 1)
  // a line past the end of the file, or one no loop could reach, is no line
  for (const line of [9, 1e20]) assert.deepEqual(checkDecisions([{ ...D4, line }], FILES).rejected, [{ id: "D4", reason: "no line" }])
  assert.deepEqual(checkDecisions(null, FILES), { decisions: [], rejected: [] })
})

test("checkMatches: a finding of this run joined to a verified decision carries its quote", () => {
  const got = checkMatches([{ id: "F2", decision: "D4", why: "asks for publicId" }], ["F1", "F2"], [D4])
  assert.deepEqual(got, {
    matches: { F2: { decision: "D4", file: "docs/plan.md", line: 4, quote: D4.quote, why: "asks for publicId" } },
    rejected: [],
  })
})

test("checkMatches: an unknown finding, an unverified decision and a second match are rejected", () => {
  const got = checkMatches([
    { id: "F9", decision: "D4" }, { id: "F1", decision: "D7" }, { id: "F1", decision: "D4" }, { id: "F1", decision: "D4" },
  ], ["F1"], [D4])
  assert.deepEqual(Object.keys(got.matches), ["F1"])
  assert.deepEqual(got.rejected.map((r) => r.reason), ["unknown finding id", "unknown or unverified decision", "finding already matched"])
  // a finding without an id never becomes the key "undefined"
  assert.deepEqual(checkMatches([{ decision: "D4" }], [undefined, "F1"], [D4]), { matches: {}, rejected: [{ id: null, decision: "D4", reason: "unknown finding id" }] })
})

const CLI = new URL("../../scripts/spec.mjs", import.meta.url).pathname

test("CLI check: writes spec.decision.json from the run files; a missing spec file rejects its decisions", (t) => {
  const base = mkdtempSync(join(tmpdir(), "spec-"))
  t.after(() => rmSync(base, { recursive: true, force: true }))
  const wd = join(base, "wd")
  const root = join(base, "repo")
  mkdirSync(wd)
  mkdirSync(join(root, "docs"), { recursive: true })
  writeFileSync(join(root, "docs/plan.md"), `${PLAN}\n`)
  writeFileSync(join(wd, "diff.patch"), "diff --git a/docs/plan.md b/docs/plan.md\n--- a/docs/plan.md\n+++ b/docs/plan.md\n@@ -1 +1 @@\n-# Old\n+# Plan\n")
  const json = (name, value) => writeFileSync(join(wd, name), JSON.stringify(value))
  json("settings.json", { settings: { spec: { value: ["docs/plan.md", "docs/gone.md"], source: "flag" } } })
  json("decisions.json", { decisions: [D4, { ...D4, id: "G1", file: "docs/gone.md" }] })
  json("synthesis.json", { findings: [{ id: "F1" }, { id: "F2" }] })
  json("spec-matches.json", { matches: [{ id: "F2", decision: "D4", why: "w" }, { id: "F1", decision: "G1", why: "w" }] })
  const r = spawnSync(process.execPath, [CLI, "check", "--wd", wd, "--root", root], { encoding: "utf8" })
  assert.equal(r.status, 0, r.stderr)
  assert.deepEqual(JSON.parse(r.stdout), {
    files: [{ path: "docs/plan.md", lines: 8, inDiff: true }, { path: "docs/gone.md", error: "ENOENT" }],
    decisionsFile: "ok", matchesFile: "ok", decisions: 1, rejectedDecisions: 1, matches: 1, rejectedMatches: 1,
  })
  const out = JSON.parse(readFileSync(join(wd, "spec.decision.json"), "utf8"))
  assert.deepEqual(out.rejectedDecisions, [{ id: "G1", reason: "file not in spec=" }])
  assert.deepEqual(Object.keys(out.matches), ["F2"])
})

test("CLI check: a broken decisions.json is reported as unparseable, never as an empty list", (t) => {
  const wd = mkdtempSync(join(tmpdir(), "spec-"))
  t.after(() => rmSync(wd, { recursive: true, force: true }))
  writeFileSync(join(wd, "plan.md"), PLAN)
  writeFileSync(join(wd, "settings.json"), JSON.stringify({ settings: { spec: { value: ["plan.md"] } } }))
  writeFileSync(join(wd, "decisions.json"), JSON.stringify([D4])) // a bare array, not {"decisions": [...]}
  const r = spawnSync(process.execPath, [CLI, "check", "--wd", wd, "--root", wd], { encoding: "utf8" })
  assert.equal(r.status, 0, r.stderr)
  const out = JSON.parse(r.stdout)
  assert.deepEqual([out.decisionsFile, out.matchesFile, out.decisions], ["unparseable", "missing", 0])
  assert.deepEqual(out.files, [{ path: "plan.md", lines: 8, inDiff: false }])
})

test("CLI check: no spec paths in settings.json is a usage error (exit 2)", (t) => {
  const wd = mkdtempSync(join(tmpdir(), "spec-"))
  t.after(() => rmSync(wd, { recursive: true, force: true }))
  writeFileSync(join(wd, "settings.json"), JSON.stringify({ settings: { spec: { value: null } } }))
  const r = spawnSync(process.execPath, [CLI, "check", "--wd", wd, "--root", wd], { encoding: "utf8" })
  assert.equal(r.status, 2)
  assert.match(r.stderr, /settings\.json has no spec paths/)
})
