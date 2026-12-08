import { test } from "node:test"
import assert from "node:assert/strict"
import {
  assignNames, brokenRows, buildDigest, groupSummaries, mergeDigest, pairReports, parseLog, parseRows, period, reportKey, rowErrors, summarize, wilson,
} from "../../evals/field/lib.mjs"

const line = (row) => JSON.stringify(row)
const user = (text, ts, cwd = "/work/shop") => line({ type: "user", timestamp: `${ts}:00.000Z`, cwd, message: { content: text } })
const says = (text, ts, cwd = "/work/shop") =>
  line({ type: "assistant", timestamp: `${ts}:00.000Z`, cwd, message: { content: [{ type: "text", text }] } })
const writes = (file, content, ts, cwd = "/work/shop") => line({
  type: "assistant", timestamp: `${ts}:00.000Z`, cwd,
  message: { content: [{ type: "tool_use", name: "Write", input: { file_path: file, content } }] },
})

const REPORT = "/work/shop/.reviews/review-pr-7-2026-11-20.md"
const REVIEW_LOG = [
  user("/consensus-review 7", "2026-11-20T10:00"),
  writes(REPORT, "# Review\nP1 F1 missing guard", "2026-11-20T10:30"),
  user("recheck .reviews/review-pr-7-2026-11-20.md", "2026-11-20T12:00"),
].join("\n")
const LONG = "F1 is real, fixing it now. ".repeat(10)
const EXECUTOR_LOG = [
  user("earlier work", "2026-11-20T09:00"),
  user("look at .reviews/review-pr-7-2026-11-20.md sceptically", "2026-11-20T11:00"),
  says(LONG, "2026-11-20T11:05"),
  says("ok", "2026-11-20T11:06"),
  user("now .reviews/review-pr-8-2026-11-21.md", "2026-11-21T09:00"),
  says(`${LONG} second report`, "2026-11-21T09:05"),
].join("\n")

test("parseLog keeps a person's message, assistant text and a written report, and drops the rest", () => {
  const log = [
    user("hello", "2026-11-20T10:00"),
    user("<system-reminder>injected</system-reminder>", "2026-11-20T10:01"),
    line({ type: "user", isSidechain: true, timestamp: "2026-11-20T10:02:00.000Z", message: { content: "subagent" } }),
    line({ type: "user", timestamp: "2026-11-20T10:03:00.000Z", message: { content: [{ type: "tool_result", content: "x" }] } }),
    writes(".reviews/r.md", "body", "2026-11-20T10:04"),
    writes("src/a.js", "code", "2026-11-20T10:05"),
    "not json",
  ].join("\n")

  assert.deepEqual(parseLog(log), [
    { kind: "U", ts: "2026-11-20T10:00", cwd: "/work/shop", text: "hello" },
    { kind: "S", ts: "2026-11-20T10:01", cwd: "/work/shop", text: "<system-reminder>injected</system-reminder>" },
    { kind: "W", ts: "2026-11-20T10:04", cwd: "/work/shop", path: "/work/shop/.reviews/r.md", text: "body" },
  ])
})

test("pairReports: the session that wrote a report is its writer, the one handed it is its reader", () => {
  const sessions = [{ id: "review", entries: parseLog(REVIEW_LOG) }, { id: "exec", entries: parseLog(EXECUTOR_LOG) }]

  const report = pairReports(sessions).get(REPORT)

  assert.deepEqual(report.writers, [{ session: "review", ts: "2026-11-20T10:30" }])
  assert.deepEqual(report.readers, [{ session: "exec", ts: "2026-11-20T11:00" }])
})

test("pairReports matches a mention from another directory by file name when one report has that name", () => {
  const sessions = [
    { id: "review", entries: parseLog(REVIEW_LOG) },
    { id: "exec", entries: parseLog(user("see .reviews/review-pr-7-2026-11-20.md", "2026-11-20T11:00", "/work/shop/api")) },
  ]

  const reports = pairReports(sessions)

  assert.deepEqual(reports.get(REPORT).readers, [{ session: "exec", ts: "2026-11-20T11:00" }])
  assert.equal(reports.has("/work/shop/api/.reviews/review-pr-7-2026-11-20.md"), false)
})

test("pairReports expands ~ and ignores a mention more than 14 days after the report's date", () => {
  const sessions = [
    { id: "day14", entries: parseLog(user("~/shop/.reviews/review-a-2026-11-01.md", "2026-11-15T23:59")) },
    { id: "day15", entries: parseLog(user("~/shop/.reviews/review-a-2026-11-01.md", "2026-11-16T00:00")) },
  ]

  const reports = pairReports(sessions, { home: "/home/u" })

  assert.deepEqual(reports.get("/home/u/shop/.reviews/review-a-2026-11-01.md").readers, [{ session: "day14", ts: "2026-11-15T23:59" }])
})

test("pairReports matches by file name against reports saved earlier, so an expired namesake is not mistaken for the survivor", () => {
  const sessions = [
    { id: "review", entries: parseLog(REVIEW_LOG) },
    { id: "exec", entries: parseLog(user("see .reviews/review-pr-7-2026-11-20.md", "2026-11-20T11:00", "/work/other")) },
  ]

  const reports = pairReports(sessions, { knownPaths: ["/work/other/.reviews/review-pr-7-2026-11-20.md"] })

  assert.deepEqual(reports.get(REPORT).readers, [])
  assert.deepEqual(reports.get("/work/other/.reviews/review-pr-7-2026-11-20.md").readers, [{ session: "exec", ts: "2026-11-20T11:00" }])
})

test("a person's message that mentions a webhook is still theirs; a hook's feedback is the harness", () => {
  const log = [user("fix the webhook findings in .reviews/r.md", "2026-11-20T10:00"), user("Stop hook feedback:\n[LOOP]", "2026-11-20T10:01")].join("\n")

  assert.deepEqual(parseLog(log).map((entry) => entry.kind), ["U", "S"])
})

test("assignNames adds the repository only where two reports share a file name", () => {
  const names = assignNames(["/w/one/apps/.reviews/r.md", "/w/two/apps/.reviews/r.md", "/w/one/apps/.reviews/solo.md"])

  assert.equal(names.get("/w/one/apps/.reviews/r.md"), "r.md#one-apps")
  assert.equal(names.get("/w/two/apps/.reviews/r.md"), "r.md#two-apps")
  assert.equal(names.get("/w/one/apps/.reviews/solo.md"), "solo.md")
})

test("assignNames keeps a saved name when a namesake appears, and never reuses a saved name for another path", () => {
  const known = { "/w/one/apps/.reviews/r.md": "r.md", "/w/a/b/.reviews/old.md": "old.md" }

  const names = assignNames(["/w/one/apps/.reviews/r.md", "/w/two/apps/.reviews/r.md", "/w/c/d/.reviews/old.md"], known)

  assert.equal(names.get("/w/one/apps/.reviews/r.md"), "r.md")
  assert.equal(names.get("/w/two/apps/.reviews/r.md"), "r.md#two-apps")
  assert.equal(names.get("/w/c/d/.reviews/old.md"), "old.md#c-d")
})

test("buildDigest holds the report, the reviewer's follow-up and the executor session up to its next hand-off", () => {
  const sessions = [{ id: "review", entries: parseLog(REVIEW_LOG) }, { id: "exec", entries: parseLog(EXECUTOR_LOG) }]
  const reports = pairReports(sessions)
  const handoffs = new Map([["exec", ["2026-11-20T11:00", "2026-11-21T09:00"]]])

  const digest = buildDigest({ path: REPORT, name: "review-pr-7-2026-11-20.md", ...reports.get(REPORT) },
    new Map(sessions.map((session) => [session.id, session.entries])), handoffs)

  assert.equal(digest, [
    "# REPORT review-pr-7-2026-11-20.md\nrepo: /work/shop\nreview session(s): 2026-11-20T10:30 review\n\n# Review\nP1 F1 missing guard\n",
    "\n# REVIEWER SESSION AFTER REPORT (review)\n--- U 2026-11-20T12:00\nrecheck .reviews/review-pr-7-2026-11-20.md",
    `\n# EXECUTOR SESSION exec from 2026-11-20T11:00 to 2026-11-21T09:00\n--- U 2026-11-20T11:00\nlook at .reviews/review-pr-7-2026-11-20.md sceptically\n--- A 2026-11-20T11:05\n${LONG}`,
  ].join("\n"))
})

test("buildDigest falls back to the report on disk when its review session has expired, and is null without any text", () => {
  const entry = { path: REPORT, name: "r.md", writers: [], readers: [] }

  assert.equal(buildDigest({ ...entry, reportText: "from disk" }, new Map(), new Map()),
    "# REPORT r.md\nrepo: /work/shop\nreview session(s): expired\n\nfrom disk\n")
  assert.equal(buildDigest(entry, new Map(), new Map()), null)
})

test("parseRows reads the JSON lines of a reply and skips prose, fences and broken lines", () => {
  const reply = 'Here are the rows:\n```\n{"kind":"finding","title":"a"}\n  {"kind":"report"}\n{broken\n```'

  assert.deepEqual(parseRows(reply), [{ kind: "finding", title: "a" }, { kind: "report" }])
})

const finding = (over = {}) => ({
  kind: "finding", title: "t", severity: "P1", dimension: "impact", review_type: "code", outcome: "fixed", reject_reason: "n/a", ...over,
})

test("rowErrors accepts a complete row and names each field outside its vocabulary", () => {
  assert.deepEqual(rowErrors(finding()), [])
  assert.deepEqual(rowErrors(finding({ outcome: "done", severity: "P3" })), ['outcome: "done"', 'severity: "P3"'])
  assert.deepEqual(rowErrors(finding({ outcome: "rejected" })), ['reject_reason: "n/a" on a rejected row'])
  assert.deepEqual(rowErrors({ kind: "report", review_type: "code", misses: [{ kind: "typo" }] }), ['misses.kind: "typo"'])
  assert.deepEqual(rowErrors({ kind: "summary" }), ['kind: "summary"'])
})

test("reportKey is the report name without .md, .txt and .jsonl, keeping the repository suffix", () => {
  assert.equal(reportKey("review-a-2026-11-20.md.txt"), "review-a-2026-11-20")
  assert.equal(reportKey("review-a-2026-11-20.md#one-apps.txt"), "review-a-2026-11-20#one-apps")
  assert.equal(reportKey("review-a-2026-11-20#one-apps.jsonl"), "review-a-2026-11-20#one-apps")
})

test("wilson gives the 95% interval for 5 of 10 and nothing for 0 of 0", () => {
  // Textbook value for the Wilson score interval at z = 1.96: 5/10 → 0.2366 … 0.7634.
  const [low, high] = wilson(5, 10)

  assert.equal(low.toFixed(4), "0.2366")
  assert.equal(high.toFixed(4), "0.7634")
  assert.equal(wilson(0, 0), null)
})

// 3 fixed + 1 partially fixed, 1 deferred, 3 rejected (one per reason below), 2 never mentioned, 1 unknown.
const ROWS = [
  finding(), finding(), finding(), finding({ outcome: "partially_fixed" }),
  finding({ outcome: "deferred", reject_reason: "already_planned_later_task" }),
  finding({ outcome: "rejected", reject_reason: "reviewer_factually_wrong" }),
  finding({ outcome: "rejected", reject_reason: "noise_style_low_value" }),
  finding({ outcome: "rejected", reject_reason: "agreement_unknown_to_reviewer" }),
  finding({ outcome: "not_addressed" }), finding({ outcome: "not_addressed" }),
  finding({ outcome: "unknown" }),
]

test("summarize counts outcomes and takes every rate over triaged rows", () => {
  const summary = summarize(ROWS)

  assert.equal(summary.n, 11)
  assert.equal(summary.triaged, 8) // 4 fixed + 1 deferred + 3 rejected
  assert.equal(summary.fixed, 4)
  assert.equal(summary.accepted, 0.5) // 4 of 8
  assert.equal(summary.wrongRate, 0.125) // 1 of 8
  assert.equal(summary.noiseRate, 0.125)
  assert.equal(summary.unknownContextRate, 0.125)
  assert.equal(summary.ignoredRate, 0.2) // 2 of (8 triaged + 2 never mentioned)
  assert.equal(summary.unknown, 1)
})

test("summarize leaves a rate empty when nothing was triaged", () => {
  const summary = summarize([finding({ outcome: "unknown" })])

  assert.equal(summary.accepted, null)
  assert.equal(summary.ignoredRate, null)
  assert.equal(summary.acceptedCI, null)
})

test("groupSummaries splits rows by key, largest group first", () => {
  const groups = groupSummaries([finding({ severity: "P2" }), finding(), finding({ outcome: "rejected", reject_reason: "other" })], (row) => row.severity)

  assert.deepEqual(groups.map(([key, summary]) => [key, summary.n, summary.accepted]), [["P1", 2, 0.5], ["P2", 1, 1]])
})

test("period names the month or the ISO week of a date", () => {
  assert.equal(period("2026-12-08", "month"), "2026-12")
  assert.equal(period("2026-12-08", "week"), "2026-W50") // a Tuesday; ISO week 1 of 2026 starts on 2025-12-29
  assert.equal(period("2027-01-01", "week"), "2026-W53") // a Friday that still belongs to 2026's last week
  assert.equal(period("2025-12-29", "week"), "2026-W01")
})

const digestOf = (sessions) => {
  const reports = pairReports(sessions)
  const handoffs = new Map()
  for (const { readers } of reports.values()) for (const { session, ts } of readers) handoffs.set(session, [...(handoffs.get(session) || []), ts])
  return buildDigest({ path: REPORT, name: "r.md", ...reports.get(REPORT) }, new Map(sessions.map((session) => [session.id, session.entries])), handoffs)
}

test("buildDigest uses the version of a rewritten report that the executor was handed", () => {
  const digest = digestOf([
    { id: "first", entries: parseLog(writes(REPORT, "VERSION ONE", "2026-11-20T10:30")) },
    { id: "exec", entries: parseLog(user("see .reviews/review-pr-7-2026-11-20.md", "2026-11-20T11:00")) },
    { id: "second", entries: parseLog(writes(REPORT, "VERSION TWO", "2026-11-20T16:00")) },
  ])

  assert.equal(digest.includes("VERSION ONE"), true)
  assert.equal(digest.includes("VERSION TWO"), false)
  assert.equal(digest.includes("review session(s): 2026-11-20T10:30 first"), true)
})

test("buildDigest ends an executor's window where that session writes another report", () => {
  const exec = [
    user("see .reviews/review-pr-7-2026-11-20.md", "2026-11-20T11:00"),
    says(`${LONG} triage of the first report`, "2026-11-20T11:05"),
    writes("/work/shop/.reviews/review-pr-9-2026-11-20.md", "another review", "2026-11-20T13:00"),
    says(`${LONG} about the other review`, "2026-11-20T13:05"),
  ].join("\n")

  const digest = digestOf([{ id: "review", entries: parseLog(REVIEW_LOG) }, { id: "exec", entries: parseLog(exec) }])

  assert.equal(digest.includes("triage of the first report"), true)
  assert.equal(digest.includes("about the other review"), false)
  assert.equal(digest.includes("from 2026-11-20T11:00 to 2026-11-20T13:00"), true)
})

const SAVED = [
  "# REPORT r.md\nreview session(s): [('2026-11-20T10:30', 'shop/rev.jsonl')]\n\nsaved report",
  "# REVIEWER SESSION AFTER REPORT (shop/rev.jsonl)\n--- U 2026-11-20T12:00\nsaved follow-up, the longer one",
  "# EXECUTOR SESSION shop/e1.jsonl from 2026-11-20T11:00 to 9999\n--- A 2026-11-20T11:05\nE1 triage",
].join("\n\n")

test("mergeDigest keeps a saved section the logs no longer hold and takes the longer text of a shared one", () => {
  const fresh = [
    "# REPORT r.md\nrepo: /work/shop\nreview session(s): 2026-11-20T10:30 -home-u-shop/rev.jsonl\n\nfresh report\n",
    "\n# REVIEWER SESSION AFTER REPORT (-home-u-shop/rev.jsonl)\n--- U 2026-11-20T12:00\nshort",
    "\n# EXECUTOR SESSION -home-u-shop/e2.jsonl from 2026-11-22T09:00 to 9999\n--- A 2026-11-22T09:05\nE2 triage",
  ].join("\n")

  assert.equal(mergeDigest(SAVED, fresh), [
    "# REPORT r.md\nrepo: /work/shop\nreview session(s): 2026-11-20T10:30 -home-u-shop/rev.jsonl\n\nfresh report",
    "# REVIEWER SESSION AFTER REPORT (shop/rev.jsonl)\n--- U 2026-11-20T12:00\nsaved follow-up, the longer one",
    "# EXECUTOR SESSION -home-u-shop/e2.jsonl from 2026-11-22T09:00 to 9999\n--- A 2026-11-22T09:05\nE2 triage",
    "# EXECUTOR SESSION shop/e1.jsonl from 2026-11-20T11:00 to 9999\n--- A 2026-11-20T11:05\nE1 triage",
  ].join("\n\n") + "\n")
})

test("mergeDigest keeps the saved report when the fresh one comes from an expired review session", () => {
  const fresh = "# REPORT r.md\nrepo: /work/shop\nreview session(s): expired\n\na later version from disk, much longer than the saved one\n"

  const merged = mergeDigest(SAVED, fresh)

  assert.equal(merged.startsWith("# REPORT r.md\nreview session(s): [('2026-11-20T10:30', 'shop/rev.jsonl')]\n\nsaved report\n\n# REVIEWER"), true)
  assert.equal(merged.includes("a later version from disk"), false)
})

test("mergeDigest of an unchanged digest changes nothing", () => {
  const once = mergeDigest(null, digestOf([{ id: "review", entries: parseLog(REVIEW_LOG) }, { id: "exec", entries: parseLog(EXECUTOR_LOG) }]))

  assert.equal(mergeDigest(once, once), once)
})

test("brokenRows counts the lines that start like a row and do not parse", () => {
  assert.equal(brokenRows('{"kind":"finding"}\n{"kind":"finding",\n"title":"split over two lines"}\nprose'), 1)
  assert.equal(brokenRows('{"kind":"finding"}'), 0)
})
