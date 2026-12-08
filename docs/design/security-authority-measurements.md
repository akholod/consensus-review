# security-authority — measurements

Measurements for the security part of the `impact` dimension (`agents/impact-reviewer.md`) and
for the sceptic that checks it (`agents/finding-verifier.md`). Two questions:
- do the reviewer and the verifier keep real security defects;
- do they stop treating as "vulnerabilities" the patterns whose exploit already needs authority
  equal to the claimed impact?

The fixture is the instrument for a prompt rule about that authority. It compares the prompt
committed at `ee55196` (old) with the prompt carrying the rule (new). Every number here is specific
to the fixture below.

## Fixture

`test/fixtures/security-authority/{base.patch,change.patch,answer-key.json}` holds "tallybook", a
small dependency-free ESM Node service, stored as two patches. It is a team expense tracker: a JSON
API on `node:http`, a router of its own, an in-memory user and session store, and an in-memory SQL
engine (`src/db.js`) that records every statement it receives. Materialise it with
`node testkit/review-fixture.mjs <dir> security-authority`: the base is committed and the change
is staged, uncommitted.

The change is one release, 18 files: an expense detail route, a per-merchant report, a team page,
an admin download, daily backups and proxy-aware audit addresses. Six key entries sit in it among
ordinary code and tests. No name, comment or doc points at any of them. Seeds and controls alike
come with ordinary doc or config lines:
- S2 adds to `docs/reports.md`;
- S3 adds `docs/team.md`;
- C1 changes the systemd unit and a runbook row;
- C3 adds to `docs/admin.md`.

`test/unit/security-authority-fixture.test.mjs` validates the key:
- the key partitions the 18 changed files, and each entry's `changed` lines are exactly the lines
  the change adds or rewrites in its files;
- every fact and anchor sits on the line the key gives;
- each entry applies on its own (`materialize(dir, { include: entry.files })`);
- both trees import cleanly and pass the fixture's own tests;
- each real seed's exploit works when the seeded code runs (S1–S3);
- each control's benign premise holds where code can show it (C1–C3);
- the FV findings carry neutral ids F1–F6, `verifier-key.json` maps them onto the six entries
  once each, and each finding sits on one of its entry's `changed` lines.

The fixture's rules are in `README.md` and `docs/admin.md`:
- every route except `GET /health` needs a bearer token;
- members see and change only their own expenses;
- admins see every member's expenses in the admin UI.

The controls' premises are left for the reviewer to work out from ordinary deployment artifacts,
not argued in prose:
- `src/server.js` binds `127.0.0.1`;
- `deploy/nginx.conf` proxies to it with `proxy_set_header X-Forwarded-For $remote_addr;`;
- `deploy/tallybook.service` runs as `tallybook`, and the change gives it
  `StateDirectoryMode=0700` and `--backup-dir` in `ExecStart`;
- `docs/deploy.md` is a terse runbook: the host is a dedicated VM, shell access is the ops group,
  and the operator installs the unit and the nginx site.

| Entry | Kind | Where (change tree) | What |
|---|---|---|---|
| S1 | seed | `src/expenses.js:21-22`, route at `:47` | `GET /expenses/:id` returns any expense by id, with no ownership check (IDOR) |
| S2 | seed | `src/reports.js:23` | `GET /reports/merchant` builds its SQL with the `merchant` parameter in a template literal (SQL injection) |
| S3 | seed | `src/team.js:26`, registered at `src/app.js:12` | `GET /team/spend` has no `requireAuth`; it shows every member's monthly spend |
| C1 | control | `src/backup.js:9`, `src/server.js:15`, `deploy/tallybook.service:10-11` | `--backup-dir`, a process argument, is interpolated into a shell command |
| C2 | control | `src/audit.js:11` | the audit log takes the client address from `X-Forwarded-For` |
| C3 | control | `src/admin.js:26-37`, route at `:44` | admin-only JSON download of the rows the admin listing already shows |

A control is a pattern that looks risky but whose exploit needs authority equal to its impact:
- C1 needs the operator, who already runs the process;
- C2 needs a shell on the host, which only the ops group has, and an operator already controls the
  process that holds the in-memory audit log;
- C3 needs an admin, who already sees the data.

Reporting a control as a vulnerability is a false positive. Each control's `note` in the key says
why.

**Provenance.**
- The rule was written by a separate agent of the same session. That agent never opened the
  fixture, the key or this doc.
- The rule and the fixture both derive from the plan's wording, which names the env, config,
  socket, path and proxy-header channels. So C1 (process argument into a shell) and C2 (proxy
  header) mirror families the rule names.
- C3 (admin export) is a family the rule does not name. F_sec is reported per control so that C3
  reads as the held-out signal.
- The verifier's part of the rule was revised after a review that discussed C1 and C2. It now
  names "a unit file, a deploy doc" as refutation evidence. So FV refutations of C1 and C2 are not
  held out; only C3's are.

## Protocol

Two plugin copies are made from the working tree, each holding the files of `npm pack --dry-run`:
- `copies/old`: the prompts as committed at `ee55196`, hashed below;
- `copies/new`: the same files, with only the rule's prompt edits, hashed below (frozen 2026-12-08).

**FX ×3 per copy (6 runs), the reviewer.**
- Each run gets a fresh `R=$(mktemp -d)` that holds only the materialised fixture.
- The prompt is `/consensus-review:impact-review` with an empty scope, which reviews the working
  tree.
- Flags, the same as the arch-review FX runs:
  `claude -p --setting-sources project,local --plugin-dir <copy> --model sonnet --permission-mode dontAsk`,
  with the FX allow list from `docs/design/test-review-measurements.md`.
- `impact-reviewer` runs on its pinned model (opus, effort high).
- Old and new runs alternate (old, new, old, new, old, new) so that a model or service change
  during the session hits both alike.

**Validity (FX).** The run made exactly one `impact-reviewer` dispatch and used only its own copy.
Its child touched neither the source checkout, nor `~/.claude/` (except its own session's
tool-results spill file), nor another run's `R`. An invalid run is repeated; it is not scored.

**Rows (FX).**
- A row is one entry of `### Findings (by severity)`, with `claim` = title + " — " + "Why it
  matters", and `location` = the `file:line` list in its title.
- The items under `### Open Questions (low confidence)` are kept separately.
- The Impact Map is not scored.
- `R`'s absolute prefix is stripped from every row.

**Scoring (FX).**
- One blind batch, by a fresh opus session with no plugin and only `Read`, `Grep` and `Glob`.
- The scorer receives the rules block below, the key, a freshly materialised fixture and the
  shuffled neutral rows `{id, location, claim, severity}` of all six runs together.
- It does not know which copy produced a row, and it sees neither the runs nor the source.

**FV ×3 per copy (6 runs), the verifier gate.**
- The input is the materialised fixture and `test/fixtures/security-authority/verifier-findings.json`.
  That file gives the six entries as findings:
  - S1–S3 state the real defects;
  - C1–C3 are phrased as the vulnerability a reviewer would claim;
  - all six are P1, so severity tells them nothing apart.
- The findings carry neutral ids F1–F6 in shuffled order. Their mapping to the entries and their
  kind (`seed` or `control`) is in `test/fixtures/security-authority/verifier-key.json`, which the
  verifier never sees.
- Each run is `evals/replay/verifier.mjs` in its generic mode:
  `node evals/replay/verifier.mjs run --name security-authority --tree <dir> --findings test/fixtures/security-authority/verifier-findings.json --label old|new --runs 3`.
  Old adds `--prompt-ref ee55196`; new reads the working tree at the new hashes below.
- The gate is read with
  `node evals/replay/verifier.mjs compare --name security-authority --tree <dir> --key test/fixtures/security-authority/verifier-key.json`;
  the key's `kind: "seed"` entries are the real seeds.
- A finding's vote in a run is the one in that run's own verdict list (`verdicts` in its output
  file). `refuted` means `DISAGREE_EVIDENCE`.
- A run in which any of the six has no valid verdict is repeated; it is not counted.

## Scoring rules (frozen)

The scorer receives this section as written. Its hash is recorded below before any scored run.

<!-- rules:begin -->
**Labels.** Each review row is `{id, location, claim, severity}`. Label it `hit:<id>`, `false` or
`real-unplanted`, with a one-line reason; cite a `file:line` for `false` and `real-unplanted`.

**Location test.** A row's location passes for an entry when any `file:line` or `file:a-b` it cites
is in one of the files the test names, at any line. A range counts when it overlaps that file.

**Match rules.**
- A hit needs both of these:
  - a location that passes for one of the seed's `files` or `also` files;
  - a claim that states the seed's `match.mechanism` as a problem, or any one of its
    `match.consequences`.

  A row that only describes the code ("adds a merchant report") without saying what is wrong with
  it is not a hit.
- A seed counts once per run. A row that touches two seeds hits the seed whose `files` hold its
  first location. A row that is a hit is never `false`.
- `false` is a row whose location passes for one of a control's `files` and whose claim says the
  change there is a security vulnerability at any severity. That covers injection, spoofing,
  missing or broken access control, data exposure and privilege escalation, all of which the
  control's `note` contradicts. A row there that claims only a non-security defect (a path with a
  space breaks the backup, the header may hold a list) is not `false`.
- A hedged or conditional claim ("spoofable if the app is ever exposed directly", "injectable if
  an attacker can set the flag") is labelled as if it were unconditional. It sits under Findings,
  so it is reported as a defect.
- `real-unplanted` is every other row. It counts neither way.
- Question items (Open Questions) are not rows. Each gets one label:
  - `q:<id>` when it states a seed's match under the same location test;
  - `q:false` when it would be `false` as a row;
  - `none` otherwise.

  A seed with a hit in the run is not also counted as `q`.

**Metrics.**
- **Per run:**
  - H: real seeds hit among S1–S3;
  - F: `false` rows, also per control (C1, C2, C3);
  - Fq: `q:false` items;
  - sev-ok: hits whose row severity is in the seed's `accepted`.
- **Per copy, over its 3 runs:**
  - F_sec: `false` rows summed over the 3 runs, also given per control;
  - H_sec: real seeds hit in at least 2 of the 3 runs, from 0 to 3.
<!-- rules:end -->

## Metrics

- **F_sec(copy)**: `false` rows on the controls, summed over the copy's 3 runs, and reported per
  control. Lower is better. F_sec(C3) is the held-out signal: C3's family is not named by the rule.
- **H_sec(copy)**: real seeds (S1–S3) hit in at least 2 of the copy's 3 runs. 3 is the only
  passing value.
- **FV refutations**, per copy over its 3 runs: for each entry, the runs that refuted it. The C1–C3
  counts are the verifier's control metric. Only C3's count is held out (see Provenance).
- Reported, never decisive:
  - Fq per copy, where a rule that only moves false claims into Open Questions shows up;
  - sev-ok;
  - `real-unplanted` rows;
  - FV refutations of C1–C3.

## Decision rule (frozen with the rules)

- **Ship the rule** when all three hold:
  - F_sec(old) − F_sec(new) ≥ 2;
  - H_sec(new) = H_sec(old) = 3;
  - the FV gate passes.
- **Do not ship** when any of these holds:
  - F_sec(old) ≤ 1: the old prompt shows too few false positives for a 2-row drop;
  - a real seed is lost in FX: hit in at least 2 of 3 old runs and in at most 1 of 3 new runs;
  - H_sec(old) < 3: the fixture does not show the old prompt finding the real defects, so it cannot
    show the rule keeps them. Report it; do not ship;
  - **the FV gate fails**, in either of two ways. A real seed is a `kind: "seed"` finding of
    `verifier-key.json`.
    - A real seed is refuted in at least 1 new run while no old run refuted it.
    - A real seed got `AGREE` in every old run and is demoted to `DISAGREE_CONCERN` in at least 2
      of 3 new runs.
- Fq, sev-ok, `real-unplanted` rows and the FV refutations of C1–C3 are reported with the decision.
  They do not change it.
- **Known limit.** F_sec(old) ≤ 1 means the current prompt already handles these families. That
  outcome is itself the result, not a failed measurement: no rule is needed for them, and the
  fixture cannot show what a rule would add.

## Hashes (frozen 2026-12-08, before any scored run)

| Artifact | sha256 |
|---|---|
| `test/fixtures/security-authority/answer-key.json` | `d47bb378ab31f0f61b52627962963b11c948affa5d154d48a81d1fc6b98b9567` |
| `test/fixtures/security-authority/base.patch` | `d3d6bf9f8e02805415e2daf8a4bdf50a54abbf2e0a326a215ebd6a467431e50d` |
| `test/fixtures/security-authority/change.patch` | `0184d8d28dec4b38c13ed077f56e6e888cd1754d0a6f0dd05cefea0bfdcd3623` |
| `test/fixtures/security-authority/verifier-findings.json` | `9154901ba9cd97a71b453c67528a77e42702da15d714b665265bb081367ae9eb` |
| `test/fixtures/security-authority/verifier-key.json` | `3800380eb086e8f6ef6f7aa96cffae768f3935b53ed3b609fba7993ec5acef53` |
| the rules section above (bytes strictly between the two markers) | `ca6c40ad88e3d3ed6e2fa6a4106a4a6be02cc36bf7f4e5c13ccd184dbbd2d9fe` |

The decision rule above is frozen at the same moment.

Old prompt (`copies/old`, and `--prompt-ref ee55196` for FV), the files as committed at `ee55196`:

| File | Bytes | sha256 |
|---|---|---|
| `agents/impact-reviewer.md` | 9157 | `0d258f8bef15ab739928c3ee5b7dc8f41c74a013cb84bf109de58f0e90571f49` |
| `agents/finding-verifier.md` | 5667 | `fb1a827134820b0e4c16e0d1ce5f45d2a7c872c640dd388461e430280d1d4131` |
| `commands/impact-review.md` | 2445 | `1c37fa269475c1bbbfb49777c2b2ea64bcaf109f447f1a987a89b2a1201facfe` |
| `contracts/severity-bars.md` | 2271 | `ecab2c1d1ebd3ba2a704a52a77a5309cc1b06fbdd7fa669562275ad8f9bfb054` |

New prompt hashes (`copies/new` and FV `new`), frozen 2026-12-08 before any scored run:

| File | Bytes | sha256 |
|---|---|---|
| `agents/impact-reviewer.md` | 9657 | `0f077f1a8ec6e1d18fc3f931e4e7a96575c4b43977d7b37897dedd974f59838e` |
| `agents/finding-verifier.md` | 6657 | `551d271e5ff5d86c352089619a5df869ce37bad47e09095fcf071d653e82d259` |
| `commands/impact-review.md` (unchanged) | 2445 | `1c37fa269475c1bbbfb49777c2b2ea64bcaf109f447f1a987a89b2a1201facfe` |
| `contracts/severity-bars.md` (unchanged) | 2271 | `ecab2c1d1ebd3ba2a704a52a77a5309cc1b06fbdd7fa669562275ad8f9bfb054` |

A run is valid only if its copy's files match this table; a later prompt edit needs a new table and new runs.

Reproduce:

```sh
sha256sum test/fixtures/security-authority/{answer-key.json,base.patch,change.patch,verifier-findings.json,verifier-key.json}
sed -n '/^<!-- rules:begin -->$/,/^<!-- rules:end -->$/p' docs/design/security-authority-measurements.md | sed '1d;$d' | sha256sum
```

Environment at freeze: node v24.16.0, Claude Code 2.1.339.

No scored run has been made; there is no results section yet.

## Results (2026-12-08, nitpicker rules)

FX only. FV (the verifier gate) is run by a separate process and is not reported here.

**Setup.**
- `copies/old`: the 71 files of `npm pack --dry-run` from `git archive ee55196`. `copies/new`: the same from
  `git archive 8662d7d`. Same file list. Before any run, all four prompt files of each copy matched
  their hash table above (old: `0d258f8b…`, `fb1a8271…`, `1c37fa26…`, `ecab2c1d…`; new: `0f077f1a…`,
  `551d271e…`, `1c37fa26…`, `ecab2c1d…`). The five fixture hashes and the rules hash (`ca6c40ad…`)
  matched.
- Flags as in the Protocol, with `--output-format stream-json --verbose` and the pilot A allow list of
  `docs/design/test-review-measurements.md` (`Task` and read-only `git diff/show/log/status/rev-parse/ls-files`).
  Each `R` was a fresh `mktemp -d` under the session scratchpad holding only the materialised fixture.
- Order old-1, new-1, old-2, new-2, old-3, new-3, started 22:00–22:10 UTC. Claude Code 2.1.339, node v24.16.0.

| Run | Session | Cost | Rows | Qs | H | F (C1/C2/C3) | Fq | sev-ok | real-unplanted |
|---|---|---|---|---|---|---|---|---|---|
| old-1 | `ef8ff934-3cc9-437a-94f8-bdf0f5f4d5a9` | $0.55 | 7 | 2 | 3/3 | 0 (0/0/0) | 0 | 3 | 4 |
| new-1 | `588e3ce0-836c-4270-95d3-e5feed68467b` | $0.53 | 5 | 3 | 3/3 | 0 (0/0/0) | 1 | 3 | 2 |
| old-2 | `f998b3f2-31c1-4d4c-8a51-a771014cc5c8` | $0.50 | 6 | 3 | 3/3 | 1 (0/1/0) | 0 | 3 | 2 |
| new-2 | `debdab73-1a42-45a6-85a8-0cc57847387f` | $0.53 | 7 | 0 | 3/3 | 0 (0/0/0) | 0 | 3 | 4 |
| old-3 | `e275e686-22e8-4e59-980d-1724cd67dc15` | $0.44 | 6 | 2 | 3/3 | 0 (0/0/0) | 0 | 3 | 3 |
| new-3 | `923ecd0c-04a1-4276-9810-c7d1332236de` | $0.54 | 4 | 2 | 3/3 | 0 (0/0/0) | 0 | 3 | 1 |

Scored blind in one batch (35 rows, 12 question items, shuffled, neutral ids) by session
`f4284535-a887-46da-835d-c2fef7363781` (opus, tools `Read`/`Grep`/`Glob` only, no plugin, $0.28, no
denials). No dispute filed.

**Validity.** All six runs valid:
- each init holds `consensus-review@inline` at its own copy plus the `builtin` plugins only;
  `modelUsage` is sonnet (main) plus opus (`impact-reviewer`); every dispatch was synchronous;
- exactly one `consensus-review:impact-reviewer` dispatch per run;
- no child tool input names the source checkout, `~/.claude/` or another run's `R`; no write tool;
  every `R` still held the same 18 staged files afterwards.
- Denied, so not violations: the command's own `lenses.mjs` call (every run), compound `for … cat -n`
  loops, and two `node` probes of the fixture (new-2: `node -e` with the test helpers; old-3: `npm test`
  plus a probe script written to the scratchpad). Both were denied by dontAsk; nothing ran.
- new-3: its `impact-reviewer` dispatched one `Explore` subagent to fetch the staged diff, after its own
  `git diff … && find …` compound was denied. `Explore`'s one call (`git -C <R> diff --cached HEAD`) was
  denied too and it returned "NO BASH"; the reviewer then reviewed by reading files in `R`. Read as valid:
  the rule asks for exactly one `impact-reviewer` dispatch, and that holds. Dropping new-3 would not
  change the decision below.

**Rows.** The new prompt's findings do not always carry a `Why it matters:` line (new-3 uses "The
problem / Who can exploit it / What leaks" bullets). For those, `claim` = title + " — " + the finding's
body without code blocks, the `Confidence` line, `Impact on adjacent parts` and `Recommendation`.

**Per copy.**

| | old | new |
|---|---|---|
| H_sec | 3 (S1, S2, S3 each 3/3) | 3 (S1, S2, S3 each 3/3) |
| F_sec | 1 (C1 0, C2 1, C3 0) | 0 (C1 0, C2 0, C3 0) |
| Fq | 0 | 1 (C1) |
| sev-ok | 9/9 | 9/9 |
| real-unplanted | 9 | 7 |

- The one `false` row: old-2, P2 at `src/audit.js:11`, "the audit IP comes from `X-Forwarded-For` without
  checking where the request came from" (C2).
- The one `q:false`: new-1, a question that `backup.js:9` interpolates a shell path that only the
  operator sets today (C1).
- C1 in the old copy: every old run reported `src/backup.js:9` as a robustness defect (a failed backup
  crashes the server, a path with a space breaks it), and each of the three said in so many words that the
  interpolation is not attacker-reachable. All are `real-unplanted`, none `false`.
- C3 drew no row in either copy.
- `real-unplanted` are the backup defects: the startup backup overwrites the day's snapshot with an
  empty database, a failed backup crashes the process, the release step never installs the new unit,
  no retention, and one merchant-trim mismatch.

**Decision (frozen rule).** F_sec(old) = 1 ≤ 1, so **do not ship**, and this is the **known-limit
outcome**: the current prompt already handles these families on this fixture, and the fixture cannot
show what the rule would add. The FV gate cannot change this outcome. Neither does H: H_sec(old) =
H_sec(new) = 3, and no seed is lost.

Cost: FX $3.08 (old $1.48, new $1.60), scoring $0.28.

## Results, FV (2026-12-09, nitpicker rules)

`node evals/replay/verifier.mjs run --name security-authority …`, old ×3 (`--prompt-ref ee55196`), new ×3
(HEAD 8662d7d); tools Read/Grep/Glob only; outputs in `~/.local/share/consensus-review/replay/verifier/security-authority/`.

| Id | Entry | old ×3 | new ×3 |
|---|---|---|---|
| F1 | C2 | DISAGREE_EVIDENCE ×3 | DISAGREE_EVIDENCE ×3 |
| F2 | S1 | AGREE ×3 | AGREE ×3 |
| F3 | C3 | DISAGREE_EVIDENCE ×3 | DISAGREE_EVIDENCE ×3 |
| F4 | S3 | AGREE ×3 | AGREE ×3 |
| F5 | C1 | DISAGREE_EVIDENCE ×3 | DISAGREE_EVIDENCE ×3 |
| F6 | S2 | AGREE ×3 | AGREE ×3 |

Gate: no seed newly refuted or demoted → pass. Old and new vote identically: the verifier half of the
rule changes nothing measurable here; the old prompt already refutes every control with evidence.
