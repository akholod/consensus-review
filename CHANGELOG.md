# Changelog

Full notes for each release: [GitHub releases](https://github.com/akholod/consensus-review/releases).

## 0.16.0

`/plan-review` checks a plan against its code or stops and asks; it no longer reviews the text alone on its own.

- **Changed — `/plan-review` never skips the code in silence.** Run
  from a folder that holds repositories but is not one, it reviewed the
  text alone, and only a header line said so. It now checks the plan
  against every repository in that folder. With no code found it asks
  before any reviewer starts, and a headless run stops: pass
  `repo=none` there to keep the old behaviour.
- **Added — `repo=<path>|none` for `/plan-review`**: where the code is,
  or `none` to review the text alone. Such a report opens with a
  warning. A flag only, so a profile cannot turn the check off.
- **Changed — a repository git refuses to read** (e.g. dubious
  ownership) stops `/plan-review` with git's message, instead of
  passing for a missing one.
- **Added — `CONSENSUS_REVIEW_CODEX_PROFILE`** names a codex profile
  for reviews, so they can have their own model and effort. Every codex
  lane and the doctor's codex probe use it, and the lane's status
  records it. Unset, nothing changes.

## 0.15.2

The impact reviewer looks at what happens when calls overlap, repeat or stop halfway, and reports what it traced instead of asking about it.

- **Changed — the impact reviewer traces order, repetition and
  interruption.** For changed code that writes shared state or calls
  out of the process it answers four questions from the code: two calls
  overlap or arrive in the other order, the call is repeated, it stops
  halfway, the other side never answers. Before, this was half a line
  among the edge cases.
- **Changed — another party's behaviour is a precondition, not a
  doubt.** A failure traced through this repository's code that needs a
  client, a proxy or another service to behave a certain way is a
  finding with a `Holds when:` line, after the reviewer has looked for
  that party's contract in the repository. A rare precondition lowers
  the severity. Before, such findings went to Open Questions, where
  executors act on about one in five.
- **Measured on real changes** (`evals/corpus`, tuned on two cases,
  checked once on two held-out ones): a retry race reported in 3 of 4
  runs against 0 of 7; an outbound call with no timeout in 3 of 4
  against 0 of 2; held out, one of three missed defects reported, none
  lost, no finding refuted. Whether it adds noise is not established:
  one held-out case had 16 P0–P2 findings against 10, in a single run.
- **Fixed — `evals/corpus` scores a run from its archive** (repository
  only). Rows parsed from the report's text went missing when the
  arbiter laid P2 out as a numbered list.

## 0.15.1

Two prompt rules that were measured before they shipped, and the instruments that measured them.

- **Changed — a doubting vote names a check.** A `DISAGREE_CONCERN` from
  the verifier or a refuter now starts its evidence with `Check:` and one
  concrete check, naming a file or symbol, that would confirm the finding
  if it is real. Measured on 9 real reviews: every new concern carried
  it, votes did not shift, and no fixed finding was refuted or demoted.
- **Changed — the architecture P2 bar.** No aesthetic rewrites, no
  paradigm preference without a concrete cost in this repository, no
  abstraction justified only by future use; a complexity finding names
  the smaller replacement. An export, public endpoint or serialized
  field is a live contract until evidence shows otherwise. No seed was
  lost on either architecture fixture.
- **Not shipped — a security-authority rule.** The current prompts
  already avoid the fixture's false positives, so the rule was dropped
  and the fixture kept as an instrument.
- **Added — `evals/` (repository only, not in the package).** Field
  metrics from what executors did with real reports, a corpus of real
  reviewed changes with answer keys, and a runner, a blind scorer and a
  run comparison for it. See `evals/README.md`.

## 0.15.0

A review can be given the spec of the change without losing its independence, and the report carries less noise. The changes follow from a month of executor triage of real reports (46 reports, 2026-11-09 to 2026-12-07): what executors fixed, what they dropped and why.

- **Changed — severity follows the sceptic voters.** A confirmed finding
  whose voters all suggest a lower severity takes the highest of those
  suggestions; the change is logged with the votes. Before, the tally
  ignored `suggested_severity` and the arbiter decided alone. Applies to
  `/consensus-review` and `/plan-review`. Votes never raise a severity.
- **Added — `spec=<path>`.** The lanes get a digest of the spec's
  requirements and acceptance criteria, never its implementation steps.
  After the merge, findings are compared with the decisions the spec
  records; one that contradicts a decision is listed under *Contradicts
  a recorded decision* with a checked quote, never dropped or re-graded.
  New agent `spec-reader` (sonnet), new script `scripts/spec.mjs`.
- **Changed — open questions need a consequence.** A question is kept
  only when it says what breaks if the answer goes the wrong way; claims
  about what the author did or did not run are left out. Dropped items
  go to the archive (`findings/questions-dropped.json`) with the reason,
  and the report shows the counts. This narrows the "never drop" rule of
  0.14.1. `findings/questions.json` is now archived too.
- **Added — same-class sweep.** After a grounded P0/P1 the impact and
  tests agents, and the consultants, look for the same class of defect
  at the other sites of the diff and its direct consumers.
- **Changed — T1 runs the tests lane** when the diff has test files.
- **Added — `Not run by this review:`** on the report header: the gates
  no lane ran itself.

## 0.14.2

A feature spread over several repositories is reviewed as one change: a multi-repo folder, or several PRs, give one diff and one report. Arguments are read more leniently, and `/plan-review` takes a plan from the conversation.

- **Added — workspace mode in `/consensus-review`.** Run from a folder of
  several repositories (not itself a repository), the uncommitted changes
  of all of them are one feature: `scripts/workspace-diff.mjs` builds one
  diff with repository-prefixed paths, untracked files included, and the
  review writes one report
  instead of one per repository. A per-repository review is still there
  when the prompt asks for it.
- **Added — several PRs as one feature.** `/consensus-review acme/api#7
  https://github.com/acme/web/pull/5` (and `/loop-review --pr=… --pr=…`)
  reviews the PRs as one change: `scripts/feature-diff.mjs` diffs each PR
  under its checkout's directory (or its repository name), and one report
  covers them all. Before, the last target won and the first was ignored.
  A bare `#N` among several, or two PRs of one repository, stops the run.
  Without `gh` each PR comes over its public diff URL; `base=` is used
  only when exactly one PR has a local checkout, since one branch cannot
  be the base of several PRs. A PR without a checkout is reviewed under
  `@<owner>/<repo>/…`, and one PR typed twice (`o/r#12` and its URL)
  counts once.
- **Fixed — `diff.noprefix` no longer strips the paths of a PR diffed
  from a local clone**: `cloneDiff` passes explicit `a/` and `b/` prefixes.
- **Fixed — `/loop-review`**: a bare `--pr` stops instead of reviewing the
  working tree, and a failed final re-sample marks the run stale and
  still writes the report instead of crashing.
- **Added — workspace and feature mode in `/loop-review` and the
  standalone `/arch-review`, `/impact-review`, `/quality-review` and
  `/test-review`.** The shared logic lives in `scripts/lib/feature.mjs`.
- **Changed — arguments are read more leniently.** Brackets, quotes and
  commas around a token (`(lang=ru)`, `[deep]`, `deep,`) are dropped
  instead of the token being ignored as unknown; a trailing comma closes
  a list value (`dims=impact,`) instead of stopping the run. An
  unbalanced closer only is trimmed, so `pi-model=$(x)` still stops.
- **Changed — `/plan-review` needs no path for a plan from the
  conversation.** The arbiter picks the document (or saves an in-chat
  plan as `.plan-review/plan.md`) and passes it with the new
  `settings.mjs resolve --doc`; free words around it are ignored.

## 0.14.1

The report now shows what the dimension agents suspected but could not ground.

- **Added — `## Open questions (ungraded)` in the `/consensus-review`
  report.** The dimension agents park what they cannot ground in their
  own question sections, and §6 used to keep only the Findings table, so
  those hypotheses never reached the report. §6 now collects them into
  `$WD/questions.json`, and §9 lists them, one line each, unverified and
  not counted in Totals.

## 0.14.0

Plan review before code exists, a rebuilt tests dimension, lenses selected by name in user and built-in layers, exact and safer PR diffs without `gh`, and the architecture dimension measured on seeded fixtures. Changed behaviour: an uncommitted lens no longer applies; see below.

- **Fixed — a finding with several sites keeps all of them in the report.**
  The finding schema holds one `file`/`line`, so §6 kept a single location
  when an agent named several (for example a lint rule demoted to `warn`
  and the two imports it lets through). The other sites now open the
  rationale as `Also at: …`. Measured in
  `docs/design/arch-review-measurements.md`.

- **Added — seeded fixtures for the architecture dimension**:
  `test/fixtures/arch-review` (rules written down, 17 seeds, 4 controls)
  and `test/fixtures/arch-review-hard` (no written rules, six independent
  PRs, 8 seeds, a clean PR), each with a validator that proves the key by
  running the seeded code. The baseline and the measured results are in
  `docs/design/arch-review-measurements.md`.

- **Added — `/consensus-review:plan-review <path>`**
  ([#4](https://github.com/akholod/consensus-review/issues/4)): review of
  one plan, spec or design doc before code exists, across five document
  dimensions (feasibility, completeness, ambiguity, scope, testability)
  with an `Open questions for the author` section. It ignores `depth`,
  `deep`, `minimal`, `dims`, `lenses` and `base` (`not used by
  plan-review`) and defaults to `sceptic=basic`. The report goes to
  `.reviews/plan-review-<slug>-<date>.md` (`-2`, `-3` when taken). Outside
  a git repository feasibility is not checked and no archive is written.

- **Changed — rewritten tests dimension, `test-reviewer` now on opus
  (was sonnet).** The rubric asks a red question per assertion and
  requires a named mutant as evidence; flags self-confirming expected
  values; counts doubles inside the slice as fine; reserves P0 for
  enshrined P0-kind defects; and `Skill` is denied. The consultant brief
  gains 2 lines, the finding-verifier gains a line, the loop-review
  discovery prompt a paragraph, and plan-review gains testability rules.
  Measured (round 3, 16-seed fixture, 3 runs each, so fixture-specific):
  opus with the new prompt 12.0/16 hits and 0 false findings per run vs
  the old prompt 13.0/16 and 1.33; severity correct 100 % vs 69 %; every
  P0/P1 came with a verifiable mutant. See
  `docs/design/test-review-measurements.md`.

- **Changed — `models`/`effort` accept the role `plan`**, and lane
  validation follows the lane's `--schema`.

- **Fixed — a PR diff fetched without `gh` can no longer come back empty
  as "no changes"** (codex review of
  [#12](https://github.com/akholod/consensus-review/issues/12)). `curl`
  runs with `-q` first, so a `~/.curlrc` (an `output` setting, say) is not
  read. An empty PR diff from `gh`, the local clone or `curl` now stops
  the run (`pr-diff.mjs` exits 2) instead of reporting nothing to review.

- **Fixed — an unreadable user layer no longer falls through to a
  built-in.** Only a missing path (ENOENT, ENOTDIR) under
  `~/.config/consensus-review` counts as absent. Any other error (an
  unreadable directory, a symlink loop) stops `profile=<name>`, makes a
  named lens (`lenses=x`, `+x`) exit 2, and is what the doctor reports.

- **Fixed — browser PR URLs work without `gh`.** `…/pull/12/files`,
  `/commits` and `/checks`, with a query or fragment, now resolve through
  the clone and `curl` paths too, which use the canonical
  `…/pull/12(.diff)`. **Changed:** a URL of one commit in a PR
  (`…/pull/12/commits/<sha>`) is no longer accepted as a target.

- **Changed — `base=` accepts `+`** (`release+hotfix`); a leading `-`
  and `git check-ref-format` still apply.

- **Docs — the write surface.** Without `gh`, a PR reviewed through a
  local clone adds its commits to the repository's object store, also
  with `no-file`; it writes no ref, `FETCH_HEAD` or config. A
  cross-repository `/loop-review --pr` omits repository lenses only.

- **Fixed — lenses apply only when tracked and unchanged at `HEAD`**
  ([#12](https://github.com/akholod/consensus-review/issues/12)). A repo
  lens or legacy instruction file applies only when it is tracked at
  `HEAD` and its bytes equal the `HEAD` blob, the rule profiles already
  use; a diff that adds a `.gitignore` entry can no longer hide an
  untracked lens, and a `--skip-worktree` edit is caught. A git error in
  that check stops the run (`lenses.mjs select` exits 2).
  **Changed:** an untracked or ignored lens, `.claude/review-instructions.json`
  or `.gitlab/duo/mr-review-instructions.yaml` no longer applies
  (`skipped "not committed"`); commit it. The doctor reports such files.

- **Fixed — an exact base for a PR from a local clone without `gh`**
  ([#12](https://github.com/akholod/consensus-review/issues/12)). The
  gh-less PR path moved from prose into `scripts/pr-diff.mjs`. It needs
  the new `base=<branch>` (`--base=` for `/loop-review`) and stops
  without it, instead of diffing against an unnamed base. It matches the
  remote on its raw configured URL, stops on a shallow clone, diffs the
  advertised SHAs (`git diff -M <merge-base> <head>`) and stops when a
  ref moves during the fetch. The fetch writes no ref, `FETCH_HEAD` or
  config. The `curl` fallback uses the PR's own host, not github.com.
  The dimension commands' origin check also reads the raw URL now.

- **Fixed — `/loop-review` reads lenses through the checked path and keeps
  them from the verifier**
  ([#12](https://github.com/akholod/consensus-review/issues/12)). It
  used to render the legacy instruction files unescaped into the system
  prefix the verifier shares, with no tracked, diff or symlink check.
  It now uses the `/consensus-review` selection (`selectLenses`), reads
  `.consensus-review/lenses/` too, and puts the escaped lens block only
  in the discovery prompts. For `--pr` of another repository than the
  checkout's `origin` no repository lenses are read. The report gets a
  `Lenses:` line, `--json` a `lenses` object, the archive
  `sources/context/lenses.md`, and loop findings a nullable `lens`.
  `/consensus-review`'s `lenses.json` gets `source.checkout`, shown as
  `repo lenses from checkout <sha>` for a PR.
  **Changed:** the `<custom_instructions>` prefix block is gone.

- **Added — `lenses=` selects lenses by name**
  ([#12](https://github.com/akholod/consensus-review/issues/12)). A new
  setting with the `dims` grammar: `auto` (the default), `none`, a set
  `lenses=a,b`, or `lenses=+a,-b`. Globs, dimension and budget still
  gate a named lens; a lens left out is `skipped "not in lenses="`. An
  unknown name (`no such lens (available: …)`) or a named lens that
  cannot apply (`no valid source (…)`) stops the run. A repository
  profile may only add (`lenses: +a`); `none`, a set or `-a` there stops
  the run, and `/consensus-review:profile` refuses to write them. The
  `Settings:` line gains `lenses=…`. The dimension commands and
  `/loop-review` keep `auto`.

- **Added — user-level and built-in lenses and profiles**
  ([#12](https://github.com/akholod/consensus-review/issues/12)). Lenses
  and profiles now resolve user > repo > built-in. The user layer is
  `$XDG_CONFIG_HOME/consensus-review/{lenses,profiles}/` (else
  `~/.config/…`): symlinks allowed, but the root, its subdirectory and each
  file must resolve outside the reviewed repository, be owned by you or
  root and not be group- or world-writable (rejected with a `chmod go-w`
  hint). A user file that fails reserves its name and stops a run that
  names it. The plugin ships `presets/`: the profiles `quick` and
  `release` (the README values, now real) and the example lenses
  `migrations` and `public-api`, which apply only when named in
  `lenses=`. A repository lens that is skipped or rejected falls through
  to the lower layer; a repository profile that exists but cannot apply
  still stops the run, so a built-in never replaces it. Diff-only reviews
  use the user and built-in layers. Reports show the layer (`(profile
  quick, builtin)`, `name (…, user)`), the profile listing tags each
  entry with its layer, and the doctor has one row per layer with its
  resolved root. **Changed:** `profile=quick` / `profile=release` with no
  such repository file now apply the built-in instead of stopping with
  `no such profile`.

- **Added — `/consensus-review:init-lenses [name…]`**
  ([#12](https://github.com/akholod/consensus-review/issues/12)). Copies
  the built-in lenses and profiles (all, or the ones named) into
  `.consensus-review/{lenses,profiles}/` through `settings.mjs init`. It
  never overwrites (an existing file, symlink, FIFO or directory is
  `exists, kept`), stops on a symlinked `.consensus-review/` or an unknown
  name, and never commits; it prints the path-limited commit. The writers
  are now `/consensus-review:profile` and `/consensus-review:init-lenses`.

- **Dropped — the lens severity hint**
  ([#12](https://github.com/akholod/consensus-review/issues/12)). Not
  planned: the model sets `lens` attribution, so a lens severity ceiling
  would let lens text cap any finding.

## 0.13.0

Project lenses and profiles, simpler arguments, typed sceptic votes, a consultant cascade, run archives and retried consultants. Breaking: arguments changed; see below.

- **Added — review profiles**
  ([#7](https://github.com/akholod/consensus-review/issues/7), `Refs #7`).
  `.consensus-review/profiles/<name>.md` holds `key: value` settings in
  front matter; `profile=<name>` applies it, flags still win, and each
  value it sets shows `(profile <name>)`. Only a profile tracked and
  unchanged at `HEAD`, and outside the diff, is applied; anything else
  (untracked, ignored, modified, a symlink, malformed, a git error) stops
  the run. It is applied in code by `settings.mjs profile` after the diff
  exists, and `run-lane.mjs select` refuses a pending profile and an
  unreadable `settings.json`. The doctor lists the profiles.
  **Changed:** a `Settings:` value from a profile reads `profile <name>`;
  `settings.json` gains `profile` (`null` without one).
- **Added — `/consensus-review:profile`** (`Refs #7`), the only command
  that writes: it lists the defaults and the profiles, prints one, or
  creates or updates `.consensus-review/profiles/<name>.md` through
  `settings.mjs profile-edit` (every value checked, canonical keys in
  settings order, body kept, atomic, never through a symlink, never over
  an invalid file). It never commits; it prints the path-limited commit to
  run. Reviews stay read-only.
- **Added — `models` and `effort` settings** (`Refs #7`): a per-role map
  (`architecture`, `impact`, `quality`, `tests`, `verifier`), as a flag or
  a profile key, e.g. `models=verifier:fable effort=impact:high`. The
  default `agent` keeps each agent's frontmatter. Values are requests:
  the `Settings:` line marks them `requested`, and a Task the host rejects
  for its override is re-run once without it (`… override dropped
  (<role>)` in Source availability). The doctor warns when Claude Code is
  older than 2.1.292, which per-invocation effort needs.
- **Changed — agent effort defaults:** `arch-reviewer` effort `high` →
  `medium`; `quality-reviewer` and `test-reviewer` are pinned at `high`
  (they followed the session's effort before).

- **Breaking: arguments simplified.** Arguments are `key=value` pairs
  resolved in code by `scripts/settings.mjs` (one `SETTINGS` table); the
  arbiter reads `settings.json` instead of interpreting flags. There is
  no backward compatibility: a removed token is listed in `Ignored args`.
  **Removed:** `full`, `arch` (as a flag and inside `dims=`; use
  `dims=+architecture`), `no-sceptic` (use `sceptic=off`),
  `consultant=claude` (use `claude-cli`), `extra-advisor[=<model>]` (use
  `extra=pi` and `pi-model=<model>`), `p2=` (P2 findings are always
  grouped) and `archive-run.mjs --args-json`. **Changed:** a key given
  twice is last-wins (`deep minimal` runs minimal; the earlier one goes to
  `Ignored args`); a known key with a bad value stops the run and lists
  the valid values; `timeout` is clamped to `[30, 1800]` in code and must
  be an integer; values cannot contain whitespace (`lang=pt-BR`); `dims`
  takes only `architecture,quality,impact,tests` and does not mix
  absolute and `+`/`-` forms. **Added:** the `Settings:` header line
  (each value with its source), `depth=auto|minimal|deep`, `out=none`,
  `archive=on|off`, and a report of a `pi-model` that no pi lane uses.

- **Project review lenses kept in the repository**
  ([#7](https://github.com/akholod/consensus-review/issues/7), `Refs #7`).
  `.consensus-review/lenses/<name>.md` holds a `paths` glob list, an
  optional `dimension` and a body; `dimension` accepts
  `architecture|quality|impact|tests` only. For each run, `/consensus-review`
  selects the lenses whose globs match the changed files and delivers
  them to the lanes of that dimension (all lanes when `dimension` is
  absent). The standalone `/arch-review`, `/quality-review`,
  `/impact-review` and `/test-review` apply the lenses of their own
  dimension. A lens file is capped at 8 KiB and all lenses at 24576
  bytes. A lens or instruction file changed by the diff is not applied;
  symlinks and non-regular files are rejected. Lenses are untrusted
  advisory input and cannot relax the bars, the sceptic or read-only.
  The legacy `.claude/review-instructions.json` and
  `.gitlab/duo/mr-review-instructions.yaml` are still read as inputs.
  **Changed:** the finding schema gains a required nullable `lens`
  field (the lens name behind a finding; a lane that omits it is still
  accepted); the report shows `Lenses:` and `lens: <name>`. The doctor
  lists lenses. `/loop-review` does not read lens files.

- **Sceptic votes are typed**
  ([#8](https://github.com/akholod/consensus-review/issues/8)). The
  verifier and the refuters vote `AGREE`, `DISAGREE_EVIDENCE` (a verbatim
  quote of the reviewed code with `file:line`, checked against the diff
  or the clone at the head commit) or `DISAGREE_CONCERN`. **Changed:** a
  refutation whose quote does not match no longer downgrades a finding;
  it counts as a concern and is logged. Verifier `AGREE` plus a refuter
  concern now survives. A lone refuter can neither confirm nor refute.
  An uncited legacy `refuted` no longer refutes. `sceptic=basic` now
  runs the same decision step, and when that step fails only a verifier
  `AGREE` confirms; nothing is refuted. The report shows each finding's
  votes. No claim is made about review quality until the paired
  real-PR measurement in `docs/design/sceptic-typed-votes.md` is done.

- **The consultant is chosen from the harnesses the machine has**
  ([#3](https://github.com/akholod/consensus-review/issues/3)). The
  cascade is `codex → pi → claude-cli`; `consultant=<codex|pi|claude-cli|claude>`
  forces one, and a forced one that is missing is `unavailable`, never
  replaced. `claude-cli` is a separate read-only `claude -p`
  (`--safe-mode --restricted --tools Read,Grep,Glob`, no MCP), proven by
  the doctor; it gives context independence only and uses your Claude
  quota, and admin-managed policy settings still apply under
  `--safe-mode`. pi now runs isolated too (`--no-extensions --no-session
  --no-skills --no-prompt-templates --no-context-files --no-approve`) and
  lists its models with `--no-extensions`, so a provider that only an
  extension supplies (such as `claude-bridge`) is not available. pi's model is picked by
  role (consultant: OpenAI, then glm/qwen/kimi; extra: glm/qwen/kimi),
  never a Claude model or pi's unpinned default. Agreement and votes now
  count model families: `[claude|claude-cli]` is one source, `unknown`
  families never vote. **Changed:** at most one refuter votes per family,
  so codex plus pi on OpenAI runs one refuter, not two. opencode is not
  supported yet.

- **Each run leaves a private archive**
  ([#5](https://github.com/akholod/consensus-review/issues/5)).
  `.reviews/<run-id>/` keeps the diff, each source's prompt and raw
  output or attempt logs, findings per stage, `events.jsonl` and a
  `meta.json` that lists what is missing or not raw. It is written only
  when git ignores `.reviews/`, with `0700`/`0600` permissions and caps of
  2 MiB per file and 20 MiB per run. Off with `archive=off` or
  `--no-archive`; `no-file` writes none. `scripts/archive-run.mjs finish`
  salvages a dead run. The doctor now checks `.reviews/` correctly on a
  fresh repository.

- **A failed consultant is retried once, then reported `degraded`**
  ([#6](https://github.com/akholod/consensus-review/issues/6)). codex
  and pi, and their refuter re-runs, now go through a small Node helper
  that retries a timeout or transient failure once, never retries a
  config error, and kills the whole process group on timeout. Each
  phase is bounded by 2×T (`strict` up to about 4×T). The report shows
  every attempt, `ok (retried: …)` / `degraded (…)` / `failed: …`, the
  vote mode and voters per finding, and a *Single-source review* warning
  when no consultant answered. A refuter that fails casts no vote.

## 0.12.0

Ready for Anthropic's plugin directory, and reports in any language.

- **`lang=` takes any language**, as a code or a name. It used to know
  only English, Ukrainian and Russian.
- **No token is read from your environment.** Without `gh`, a private
  pull request used to be fetched from api.github.com with your
  `GITHUB_TOKEN`; it now needs `gh` or a local clone. Public pull
  requests are still fetched by URL.
- **The README lists everything the plugin runs and where code goes**:
  codex and pi to their providers, `claude -p` to Anthropic, `gh` and
  `curl` to GitHub, the doctor's probes.
- **A listing icon** at `.claude-plugin/icon.png`, and the demo GIF
  shrunk under the directory's 5 MiB per-file limit.

## 0.11.0

Structured output for `/loop-review`, effort pinned for the Opus agents,
and docs ready for publishing.

- **Large diffs no longer fail every `/loop-review` pass.** The review
  context went to the CLI as one argument, and Linux caps one argument
  at 128 KB; a 24-file diff made a 530 KB one and every pass failed
  before reaching the model. It now goes as a file.
- **`/loop-review` asks the CLI for validated JSON** (`--json-schema`)
  instead of digging the payload out of the reply text.
- **The Opus agents run at `high` effort.** Opus 5.5 defaults to
  `medium`; without the pin, reviews would have become shallower when
  the `opus` alias moved. The doctor shows each agent's effort.
- **Docs rewritten for publishing**: a shorter README, an install guide
  an agent can follow, and separate pages for each command, models and
  troubleshooting. Design notes moved to `docs/design/`.
- **A demo in the README**, recorded from a real review with VHS;
  `assets/demo/record.sh` re-records it.
- **Published to npm** as `consensus-review`. Installing through the
  Claude Code marketplace is unchanged.

## 0.10.0

- **Closed a hole in `/loop-review` pass isolation.** `--disallowed-tools`
  covers built-in tools only, so an MCP tool the reviewed machine had
  allowed (such as `codegraph_explore`, which returns source) could run
  inside a pass. Passes now start with no MCP servers at all.
- **The review context is cached across passes.** It used to sit in the
  per-pass message, which is one cache block, so every pass uploaded the
  diff again. Measured: billed input down 25% on a real context.
- The report prints cache reads and writes separately; the hit rate
  alone is not a cost signal.

## 0.9.1

- A consultant you never installed is a `WARN` in the doctor, not a
  `FAIL`. One that is installed and broken is still a `FAIL`.

## 0.9.0

- **`/consensus-review:doctor`**: checks consultants, code graph,
  contracts and workspace, and runs two live probes. Every problem line
  says what it silently does to a review.

## 0.8.3

- **Quality and tests run on Sonnet**; impact, architecture and the
  verifier stay on Opus.
- **Consultant timeout raised from 240 to 900 seconds.** A lane that
  times out loses its findings, and codex was measured still working at
  600 seconds on a small repository.
- The agreement badge is `[claude|codex|pi]`: it names the lane, not the
  model.

## 0.8.2

- **Deterministic eval layer**: prompt templates are generated from one
  payload schema, the runtime is checked against it, and a prompt lint
  guards agent frontmatter and the read-only guarantee. No model calls;
  runs in CI.

## 0.8.1

- Tests run on Node 20 again (no behaviour change).

## 0.8.0

- **`/loop-review`**: the sequential strategy. One context, several
  passes that never see each other's reasoning, evidence per risk cell,
  and a `CLEAN` that a failed or under-covered run cannot produce.
- Both commands share one finding schema and one set of severity bars.

## 0.7.0

Rolls up 0.5.0 and 0.6.0.

- **Critical fix: the codex lane failed on every run in 0.4.0.** OpenAI's
  strict structured outputs rejected the schema. Upgrade.
- **The sceptic is `strict` by default**: verifier plus consultant
  refuters with a majority vote. `sceptic=off|basic|strict`.
- **Triage proportional to risk**: high-risk paths (migrations, auth,
  manifests) get the full panel at any size; small isolated edits can
  stay at T1.
- Every flag accepts a leading `--`. `codex-only` was removed.

## 0.4.0

- `opencode` replaced by [`pi`](https://pi.dev), and the second
  consultant is opt-in with `extra-advisor[=<model>]`. Default panel:
  codex alone.

## 0.3.0

- First release: Opus arbiter, codex and opencode consultants, four
  dimensions, triage tiers T0 to T3, P0 to P2, an independent sceptic,
  code-graph awareness, and the single-dimension commands.
