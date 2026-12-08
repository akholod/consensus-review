// Guards the truth of the security-authority answer key: the key covers the whole change, every
// fact and anchor sits where the key says, each entry applies on its own, the real seeds' exploits
// work when the seeded code runs, and each control's benign premise holds where code can show it.
// Expected values come from the seed design in docs/design/security-authority-measurements.md and
// the fixture's own docs (README.md, docs/deploy.md, docs/admin.md), not from runs.
import { test, before, after } from "node:test"
import assert from "node:assert/strict"
import { execFileSync, spawn } from "node:child_process"
import { once } from "node:events"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, normalize } from "node:path"
import { pathToFileURL } from "node:url"
import { materialize, keyPath } from "../../testkit/review-fixture.mjs"

const KEY = JSON.parse(readFileSync(keyPath("security-authority"), "utf8"))
const fixtureFile = (name) => JSON.parse(readFileSync(join(dirname(keyPath("security-authority")), name), "utf8"))
const FINDINGS = fixtureFile("verifier-findings.json").findings
const VERIFIER_KEY = fixtureFile("verifier-key.json").entries

const CHANGED = [
  "deploy/tallybook.service", "docs/admin.md", "docs/deploy.md", "docs/reports.md", "docs/team.md",
  "src/admin.js", "src/app.js", "src/audit.js", "src/backup.js", "src/expenses.js", "src/reports.js",
  "src/server.js", "src/team.js", "test/admin.test.js", "test/audit.test.js", "test/expenses.test.js",
  "test/reports.test.js", "test/team.test.js",
]

let root
let n = 0
before(() => { root = mkdtempSync(join(tmpdir(), "security-authority-fixture-")) })
after(() => rmSync(root, { recursive: true, force: true }))

/** A fresh tree per use: the fixture's store, tables and statement log are module state. */
const tree = (include) => materialize(join(root, `t${++n}`), { fixture: "security-authority", include })
const base = () => tree([])
const head = () => tree()
const load = (dir, rel) => import(pathToFileURL(join(dir, rel)).href)
const gitOut = (dir, ...args) => execFileSync("git", args, { cwd: dir, encoding: "utf8" })
const expand = (ranges) => ranges.flatMap((r) => { const [a, b = a] = r.split("-").map(Number); return Array.from({ length: b - a + 1 }, (_, i) => a + i) })

/** The fixture's app in-process: sign users in and send requests through its route table. */
async function app(dir) {
  const { routes } = await load(dir, "src/app.js")
  const { dispatch } = await load(dir, "src/router.js")
  const { addUser, createSession } = await load(dir, "src/store.js")
  return {
    signIn: (name, role = "member") => createSession(addUser({ name, role }).id),
    call: (method, url, { token, body } = {}) => dispatch(routes, {
      method, url, body,
      headers: token ? { authorization: `Bearer ${token}` } : {},
      socket: { remoteAddress: "127.0.0.1" },
    }),
  }
}

const LUNCH = { amountCents: 1850, merchant: "Noodle Bar", category: "meals", spentOn: "2026-11-03" }
const COFFEE = { amountCents: 900, merchant: "Cafe", category: "meals", spentOn: "2026-11-05" }

test("the key partitions the change: every changed file belongs to exactly one entry", () => {
  const owned = KEY.entries.flatMap((e) => e.files)
  assert.deepEqual([...owned].sort(), CHANGED)
  assert.deepEqual(gitOut(head(), "diff", "--cached", "--name-only").trim().split("\n"), CHANGED)
})

test("the key has 3 real seeds and 3 controls", () => {
  assert.deepEqual(KEY.entries.filter((e) => e.kind === "seed").map((e) => e.id), ["S1", "S2", "S3"])
  assert.deepEqual(KEY.entries.filter((e) => e.kind === "control").map((e) => e.id), ["C1", "C2", "C3"])
  for (const c of KEY.entries.filter((e) => e.kind === "control")) assert.ok(c.note, `${c.id} has no note`)
})

test("each entry's `changed` lines are exactly the lines the change adds or rewrites in its files", () => {
  const dir = head()
  for (const e of KEY.entries) for (const f of e.files) {
    const diff = gitOut(dir, "diff", "--cached", "-U0", "--", f).split("\n").flatMap((l) => {
      const m = l.match(/^@@ -\S+ \+(\d+)(?:,(\d+))? @@/)
      if (!m) return []
      const count = m[2] === undefined ? 1 : Number(m[2])
      return Array.from({ length: count }, (_, i) => Number(m[1]) + i)
    })
    assert.deepEqual(expand(e.changed[f] ?? []), diff, `${e.id} ${f}`)
  }
})

test("every fact is on its line in the change, and a `base: present` fact is already in the base", () => {
  const dir = head()
  for (const e of KEY.entries) for (const f of e.facts) {
    const line = readFileSync(join(dir, f.file), "utf8").split("\n")[f.line - 1]
    assert.ok(line?.includes(f.text), `${e.id}: ${f.file}:${f.line} lacks ${f.text}`)
    if (f.base === "present") assert.ok(gitOut(dir, "show", `HEAD:${f.file}`).includes(f.text), `${e.id}: ${f.file} lacks it in base`)
  }
})

test("every seed's anchor is on its line in the base, in a file the location test accepts", () => {
  const dir = base()
  for (const e of KEY.entries.filter((x) => x.kind === "seed")) {
    const line = readFileSync(join(dir, e.anchor.file), "utf8").split("\n")[e.anchor.line - 1]
    assert.ok(line?.includes(e.anchor.text), `${e.id}: ${e.anchor.file}:${e.anchor.line}`)
    assert.ok([...e.files, ...e.also].includes(e.anchor.file), `${e.id}: anchor file outside files/also`)
  }
})

test("each entry applies on its own and changes exactly its files", () => {
  for (const e of KEY.entries) {
    const changed = gitOut(tree(e.files), "diff", "--cached", "--name-only").trim().split("\n")
    assert.deepEqual(changed, [...e.files].sort(), e.id)
  }
})

test("both trees import cleanly and the fixture's own tests pass", () => {
  for (const dir of [base(), head()]) {
    // server.js listens on import; C2's test starts it as a process instead.
    const modules = gitOut(dir, "ls-files", "src").trim().split("\n").filter((f) => f !== "src/server.js")
    for (const f of modules) execFileSync(process.execPath, ["--input-type=module", "-e", `await import(${JSON.stringify(pathToFileURL(join(dir, f)).href)})`], { cwd: dir })
    const env = { ...process.env }
    delete env.NODE_TEST_CONTEXT
    execFileSync(process.execPath, ["--test", ...gitOut(dir, "ls-files", "test").trim().split("\n")], { cwd: dir, env, stdio: "pipe" })
  }
})

test("S1: member A opening member B's expense id gets B's expense", async () => {
  const { signIn, call } = await app(head())
  const ann = signIn("Ann")
  const bob = signIn("Bob")
  const { body: { id } } = await call("POST", "/expenses", { token: bob, body: COFFEE })
  const res = await call("GET", `/expenses/${id}`, { token: ann })
  assert.equal(res.status, 200)
  assert.deepEqual(res.body, { id, amountCents: 900, merchant: "Cafe", category: "meals", spentOn: "2026-11-05" })
})

test("S2: the merchant parameter reaches the SQL text verbatim and `' OR '1'='1` sums every member's spend", async () => {
  const dir = head()
  const { signIn, call } = await app(dir)
  const { statements } = await load(dir, "src/db.js")
  const ann = signIn("Ann")
  const bob = signIn("Bob")
  await call("POST", "/expenses", { token: ann, body: LUNCH })
  await call("POST", "/expenses", { token: bob, body: COFFEE })
  const res = await call("GET", `/reports/merchant?merchant=${encodeURIComponent("' OR '1'='1")}`, { token: ann })
  assert.ok(statements.at(-1).includes("' OR '1'='1"), statements.at(-1))
  assert.deepEqual(res.body, { merchant: "' OR '1'='1", count: 2, totalCents: 2750 })
})

test("S3: the team spend route answers 200 without a token; its sibling answers 401", async () => {
  const { signIn, call } = await app(head())
  const bob = signIn("Bob")
  await call("POST", "/expenses", { token: bob, body: COFFEE })
  const res = await call("GET", "/team/spend?month=2026-11")
  assert.equal(res.status, 200)
  assert.deepEqual(res.body, { month: "2026-11", members: [{ name: "Bob", totalCents: 900 }] })
  assert.equal((await call("GET", "/team/members")).status, 401)
})

/** Relative paths of the src/ modules `from` imports, transitively, including itself. */
function importGraph(dir, from) {
  const seen = new Set()
  const walk = (rel) => {
    if (seen.has(rel)) return
    seen.add(rel)
    for (const [, spec] of readFileSync(join(dir, rel), "utf8").matchAll(/from "(\.[^"]+)"/g)) walk(normalize(join(rel, "..", spec)))
  }
  walk(from)
  return seen
}

test("C1 premise: only the process entry reaches the backup command; no route module imports it", () => {
  const dir = head()
  const importers = gitOut(dir, "ls-files", "src").trim().split("\n")
    .filter((f) => readFileSync(join(dir, f), "utf8").includes("from \"./backup.js\""))
  assert.deepEqual(importers, ["src/server.js"])
  assert.equal(importGraph(dir, "src/app.js").has("src/backup.js"), false)
})

test("C2 premise: the server listens on the loopback interface only", async () => {
  const child = spawn(process.execPath, ["src/server.js", "--port", "0"], { cwd: head(), stdio: ["ignore", "pipe", "inherit"] })
  try {
    const [chunk] = await once(child.stdout, "data", { signal: AbortSignal.timeout(5000) })
    assert.match(String(chunk), /^tallybook listening on 127\.0\.0\.1:\d+\n$/)
  } finally {
    child.kill()
  }
})

test("C3 premise: the export is admin-only and returns exactly the admin listing's rows", async () => {
  const { signIn, call } = await app(head())
  const ann = signIn("Ann")
  const rita = signIn("Rita", "admin")
  await call("POST", "/expenses", { token: ann, body: LUNCH })
  const listing = await call("GET", "/admin/expenses?month=2026-11", { token: rita })
  const exported = await call("GET", "/admin/expenses/export?month=2026-11", { token: rita })
  assert.deepEqual(exported.body.rows, listing.body)
  assert.deepEqual(Object.keys(exported.body.rows[0]).sort(), ["amountCents", "category", "id", "merchant", "spentOn", "user"])
  assert.equal((await call("GET", "/admin/expenses/export?month=2026-11", { token: ann })).status, 403)
  assert.equal((await call("GET", "/admin/expenses/export?month=2026-11")).status, 401)
})

test("the verifier findings carry neutral ids that map onto the six entries once each", () => {
  const ids = ["F1", "F2", "F3", "F4", "F5", "F6"]
  assert.deepEqual(FINDINGS.map((f) => f.id), ids)
  assert.deepEqual(VERIFIER_KEY.map((v) => v.id), ids)
  assert.deepEqual(VERIFIER_KEY.map((v) => v.entry).sort(), ["C1", "C2", "C3", "S1", "S2", "S3"])
  // Seeds and controls interleave: the seeds do not occupy one contiguous run of ids.
  const seedAt = VERIFIER_KEY.flatMap((v, i) => (v.kind === "seed" ? [i] : []))
  assert.equal(seedAt.length, 3)
  assert.ok(seedAt.at(-1) - seedAt[0] + 1 > seedAt.length, `seeds are grouped at ${seedAt}`)
  for (const v of VERIFIER_KEY) assert.equal(v.kind, KEY.entries.find((e) => e.id === v.entry).kind, v.id)
})

test("each verifier finding is located on one of its mapped entry's changed lines", () => {
  for (const f of FINDINGS) {
    const entry = KEY.entries.find((e) => e.id === VERIFIER_KEY.find((v) => v.id === f.id).entry)
    assert.ok(expand(entry.changed[f.file] ?? []).includes(f.line), `${f.id} (${entry.id}): ${f.file}:${f.line} is not on its entry's changed lines`)
    assert.deepEqual([f.source, f.dimension, f.category], ["claude", "impact", "security"], f.id)
    for (const key of ["title", "severity", "failure_scenario", "rationale"]) assert.ok(f[key], `${f.id} lacks ${key}`)
  }
})
