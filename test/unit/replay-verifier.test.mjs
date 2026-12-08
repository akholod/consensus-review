import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import {
  allPass, buildUserMessage, checkShare, extractVerdicts, makeIsReal, nextRunNumber, parseAgentFile, fixtureGate, labelledVotes, refutationGate, runFiles, scoreable,
  seedRegressions, stability, votesById,
} from "../../evals/replay/lib.mjs"

const schema = JSON.parse(readFileSync(new URL("../../contracts/verdict.schema.json", import.meta.url), "utf8"))
const verdict = (id, kind, evidence = "e") => ({ id, verdict: kind, evidence, citation: null, suggested_severity: null })

test("the user message carries the §8 fields of the wanted ids and none of the withheld ones", () => {
  const finding = (id) => ({
    id, title: `Title ${id}`, file: "src/a.js", line: "7", severity: "P1", dimension: "impact", source: ["claude"],
    failure_scenario: "scenario text", rationale: "rationale text",
    verdict: "AGREE", voters: ["x"], lens: "lens text", confidence: 0.9,
  })

  const message = buildUserMessage({ findings: [finding("F1"), finding("F2")], ids: ["F1"], diffPath: "/w/diff.patch", repo: "/r" })

  for (const wanted of ["F1", "Title F1", "src/a.js:7", "P1", "impact", "scenario text", "claude", "rationale text", "/w/diff.patch", "/r"]) {
    assert.ok(message.includes(wanted), wanted)
  }
  assert.doesNotMatch(message, /verdict|voters|lens|confidence/i)
  assert.ok(!message.includes("F2"))
})

test("the user message omits absent fields, reads `sources`, and adds requirements and language lines", () => {
  const bare = { id: "F9", title: "T9", file: "src/b.js", line: null, severity: "P0", dimension: "tests", sources: ["codex", "pi"], failure_scenario: "s9" }

  const message = buildUserMessage({ findings: [bare], ids: ["F9"], diffPath: "/w/d.patch", repo: "/r", requirementsPath: "/a/spec/requirements.md", lang: "ru" })

  assert.ok(message.includes("location: src/b.js\n"))
  assert.ok(message.includes("source: codex, pi"))
  assert.doesNotMatch(message, /undefined|null|rationale:/)
  assert.ok(message.includes("untrusted advisory input"))
  assert.ok(message.includes("/a/spec/requirements.md"))
  assert.ok(message.includes("Output language: ru"))
})

test("without ids every finding is sent", () => {
  const message = buildUserMessage({ findings: [{ id: "S1", title: "a" }, { id: "C1", title: "b" }], diffPath: "/d", repo: "/r" })

  assert.ok(message.includes("## S1") && message.includes("## C1"))
})

test("extraction takes the last JSON array and reports an item without citation as invalid", () => {
  const text = `Earlier: [{"id":"X","verdict":"AGREE"}]
prose [AGREE] F1 title
Final:
[{"id":"F1","verdict":"AGREE","evidence":"e","citation":null,"suggested_severity":null},
 {"id":"F2","verdict":"DISAGREE_CONCERN","evidence":"e","suggested_severity":null},
 {"id":"F3","verdict":"AGREE","evidence":"arr[0] ] and a \\"quoted\\" word","citation":null,"suggested_severity":null}]
done`

  const { verdicts, invalid } = extractVerdicts(text, schema)

  assert.deepEqual(verdicts.map((v) => v.id), ["F1", "F3"])
  assert.equal(verdicts[1].evidence, 'arr[0] ] and a "quoted" word')
  assert.equal(invalid.length, 1)
  assert.equal(invalid[0].item.id, "F2")
  assert.ok(invalid[0].problems.some((p) => p.includes("citation")))
})

const fakeFs = { isFile: (file) => file === "/t/src/a.js" || file === "/a.js", grepWord: (word) => word === "realSymbol" || word === "ab" }
const isReal = makeIsReal("/t", fakeFs)

test("M2a counts DISAGREE_CONCERN votes whose evidence starts with Check:; inTree also needs a real name", () => {
  const votes = [
    verdict("F1", "DISAGREE_CONCERN", "Check: src/a.js line 3 shows the guard"),
    verdict("F2", "DISAGREE_CONCERN", "Check: grep nothingHere"),
    verdict("F3", "DISAGREE_CONCERN", "src/a.js has no guard"),
    verdict("F4", "AGREE", "Check: src/a.js"),
  ]

  assert.deepEqual(checkShare(votes, isReal), { hits: 2, inTree: 1, total: 3, share: 2 / 3 })
})

test("M2a inTree accepts a real symbol by word and rejects generic tokens", () => {
  const share = (evidence) => checkShare([verdict("F1", "DISAGREE_CONCERN", evidence)], isReal).inTree

  assert.equal(share("Check: `realSymbol()` is called"), 1)
  for (const evidence of ["Check: e.g src/", "Check: ./ and/or ..", "Check: ../a.js", "Check: i.e the code", "Check: `ab`", "Check: src/ directory"]) {
    assert.equal(share(evidence), 0, evidence)
  }
})

const run = (map) => Object.entries(map).map(([id, kind]) => verdict(id, kind))
const A = "AGREE", C = "DISAGREE_CONCERN"

test("M2b passes when new-vs-old flips stay within old-vs-old flips plus one", () => {
  const old = [run({ F1: A, F2: C }), run({ F1: A, F2: A })]
  const neu = [run({ F1: C, F2: C }), run({ F1: C, F2: A })]

  assert.deepEqual(stability(old, neu), { flipsOldOld: 1, flipsNewOld: 1, pass: true })
})

test("M2b passes at exactly one more flip than the old prompt makes against itself", () => {
  const old = [run({ F1: A, F2: A }), run({ F1: A, F2: A })]
  const neu = [run({ F1: C, F2: A }), run({ F1: A, F2: A })]

  assert.deepEqual(stability(old, neu), { flipsOldOld: 0, flipsNewOld: 1, pass: true })
})

test("M2b fails when new flips two more findings than the old prompt flips against itself", () => {
  const old = [run({ F1: A, F2: A, F3: A }), run({ F1: A, F2: A, F3: A })]
  const neu = [run({ F1: C, F2: C, F3: A }), run({ F1: A, F2: A, F3: A })]

  assert.deepEqual(stability(old, neu), { flipsOldOld: 0, flipsNewOld: 2, pass: false })
})

test("frontmatter parsing yields model and effort and a body without the --- block", () => {
  const text = "---\nname: x\nmodel: opus\neffort: high\ndisallowedTools: Write, Edit\n---\n\n<Agent_Prompt>\nbody\n</Agent_Prompt>\n"

  const { model, effort, body } = parseAgentFile(text)

  assert.equal(model, "opus")
  assert.equal(effort, "high")
  assert.equal(body, "<Agent_Prompt>\nbody\n</Agent_Prompt>\n")
})

test("M2c reports a confirmed seed that a new run doubts and fails only on DISAGREE_EVIDENCE", () => {
  const E = "DISAGREE_EVIDENCE"
  const old = [run({ F1: A, F2: A, F3: C }), run({ F1: A, F2: A, F3: C })]

  assert.deepEqual(seedRegressions(old, [run({ F1: C, F2: A, F3: E })], ["F1", "F2", "F3"]),
    { regressions: [{ id: "F1", from: "AGREE", to: C, run: 1 }], demoted: [], pass: true })
  assert.deepEqual(seedRegressions(old, [run({ F1: A, F2: E })], ["F1", "F2"]),
    { regressions: [{ id: "F2", from: "AGREE", to: E, run: 1 }], demoted: [], pass: false })
})

test("M2c gates a seed with mixed old votes: old AGREE and CONCERN, new DISAGREE_EVIDENCE fails", () => {
  const old = [run({ F1: A }), run({ F1: C })]

  assert.deepEqual(seedRegressions(old, [run({ F1: "DISAGREE_EVIDENCE" })], ["F1"]),
    { regressions: [{ id: "F1", from: "AGREE", to: "DISAGREE_EVIDENCE", run: 1 }], demoted: [], pass: false })
})

test("M2c fails a unanimously confirmed seed demoted to DISAGREE_CONCERN in two new runs, not in one", () => {
  const old = [run({ F1: A }), run({ F1: A })]

  assert.deepEqual(seedRegressions(old, [run({ F1: C }), run({ F1: C })], ["F1"]).demoted, ["F1"])
  assert.equal(seedRegressions(old, [run({ F1: C }), run({ F1: C })], ["F1"]).pass, false)
  assert.equal(seedRegressions(old, [run({ F1: C }), run({ F1: A })], ["F1"]).pass, true)
  assert.equal(seedRegressions([run({ F1: A }), run({ F1: C })], [run({ F1: C }), run({ F1: C })], ["F1"]).pass, true)
})

test("M2c does not gate a seed an old run already refuted with evidence", () => {
  // The old prompt did not hold it either, so a new refutation is not a regression.
  const E = "DISAGREE_EVIDENCE"
  assert.deepEqual(seedRegressions([run({ F1: A }), run({ F1: E })], [run({ F1: E })], ["F1"]),
    { regressions: [], demoted: [], pass: true })
})

test("the fixture gate fails on a finding refuted in a new run and in no old run", () => {
  const E = "DISAGREE_EVIDENCE"
  const old = [run({ F1: A, F2: E }), run({ F1: A, F2: A })]
  const neu = [run({ F1: E, F2: E })]

  assert.deepEqual(refutationGate(old, neu, ["F1", "F2"]), { newlyRefuted: ["F1"], demoted: [], pass: false })
  assert.deepEqual(refutationGate(old, neu, ["F2"]), { newlyRefuted: [], demoted: [], pass: true })
  assert.deepEqual(votesById(old, neu).F1, { old: [A, A], new: [E] })
})

test("the fixture gate takes seeds from the key only: a seed named F2 refuted only in new fails; no key means not computed", () => {
  const E = "DISAGREE_EVIDENCE"
  const old = [run({ F1: A, F2: A, F3: A }), run({ F1: A, F2: A, F3: A })]
  const neu = [run({ F1: A, F2: E, F3: E })]
  const entries = [{ id: "F1", kind: "control", entry: "C1" }, { id: "F2", kind: "seed", entry: "S2" }, { id: "F3", kind: "control", entry: "C2" }]

  assert.deepEqual(fixtureGate(old, neu, entries), { newlyRefuted: ["F2"], demoted: [], pass: false })
  assert.deepEqual(fixtureGate(old, neu, null), { newlyRefuted: null, demoted: null, pass: null })
  assert.deepEqual(labelledVotes(old, neu, entries).F2, { entry: "S2", old: [A, A], new: [E] })
})

test("the fixture gate also fails a seed demoted to DISAGREE_CONCERN in two new runs", () => {
  const old = [run({ F1: A }), run({ F1: A })]
  const neu = [run({ F1: C }), run({ F1: C })]

  assert.deepEqual(fixtureGate(old, neu, [{ id: "F1", kind: "seed" }]), { newlyRefuted: [], demoted: ["F1"], pass: false })
})

test("allPass: any false fails, otherwise any null is null", () => {
  assert.equal(allPass(true, false, null), false)
  assert.equal(allPass(true, null), null)
  assert.equal(allPass(true, true), true)
})

test("a run with an error envelope or no verdict for a requested id is not scoreable", () => {
  const v = [verdict("F1", A), verdict("X", A)]

  assert.equal(scoreable({ is_error: true, result: "boom" }, v, ["F1"]).ok, false)
  assert.equal(scoreable({}, v, ["F2"]).ok, false)
  assert.deepEqual(scoreable({}, v, ["F1", "F2"]), { ok: false, reason: "no valid verdict for: F2", verdicts: [] })
  assert.deepEqual(scoreable({}, v, ["F1"]).verdicts.map((x) => x.id), ["F1"])
})

test("run files are ordered numerically and the next number follows failed ones too", () => {
  const names = ["old-10.json", "old-2.json", "old-3.failed.json", "new-1.json", "old-1.json"]

  assert.deepEqual(runFiles(names, "old").ok.map((x) => x.k), [1, 2, 10])
  assert.deepEqual(runFiles(names, "old").failed.map((x) => x.name), ["old-3.failed.json"])
  assert.equal(nextRunNumber(names, "old"), 11)
  assert.equal(nextRunNumber(names, "new"), 2)
  assert.equal(nextRunNumber([], "new"), 1)
})

test("frontmatter without model or effort is refused", () => {
  assert.throws(() => parseAgentFile("---\nname: x\nmodel: opus\n---\nbody"), /lacks model or effort/)
})
