# Evals

How well the reviews work, measured. This folder is not part of the published plugin.

| Question | Instrument | Where |
|---|---|---|
| Did a change break a contract or a prompt's structure? | deterministic checks, in CI | `npm run check:all` |
| Does a reviewer still catch planted defects? | seeded fixtures, scored blind | `test/fixtures/`, `docs/design/*-measurements.md` |
| Are the findings worth acting on in real work? | field metrics | `evals/field/` (this page) |
| Does a review find the defects of real changes? | corpus of real reviewed changes | `evals/corpus/` |

## Field metrics

A review report goes to an executor session, which fixes, defers or rejects each finding. That
triage is the measurement: nobody labels anything by hand.

```sh
node evals/field/snapshot.mjs            # save a digest per report from the session logs
node evals/field/classify.mjs            # one `claude -p` call per new digest; spends quota
node evals/field/report.mjs --by week --misses
```

Run `snapshot.mjs` at least every few weeks. Claude Code keeps session logs about 30 days, and a
report whose executor session has expired cannot be measured any more. A saved digest is never
replaced by a shorter one.

Data lives outside the repository, in `~/.local/share/consensus-review/field/` (`--data` moves it):
`digests/<report>.txt` and `rows/<report>.jsonl`. It holds text from the reviewed projects, so it is
not committed anywhere.

### Metrics

All rates are over **triaged** rows: those the executor fixed, deferred or rejected.

| Metric | Meaning | Reads as |
|---|---|---|
| Accepted | fixed or partially fixed | how often a finding was worth acting on |
| Wrong | rejected or deferred because the reviewer's claim about the code was false | the false-positive rate |
| Noise | rejected or deferred as style or low value | the bar is too low |
| Unknown decision | contradicts a decision the reviewer did not know | missing context, not a wrong claim |
| Ignored | never mentioned by the executor, over triaged + never mentioned | the row was not worth reading |

Compare periods with `--by week` or `--since` / `--until`. Rows of one report are not independent,
so the printed 95% interval is narrower than the real spread: treat a difference of a few points
between two weeks as noise.

### Limits

- The classifier is a model reading truncated logs. Check it before trusting a new number:
  `report.mjs --sample 20` prints random rows with the quote each outcome rests on.
- Acceptance measures usefulness to one executor, who was told to be sceptical. It is not precision.
- Nothing here measures recall. `--misses` lists only the problems that happened to surface later:
  a lower bound, and the source of cases for a corpus of real defects.
- The reports of the first analysis (2026-11-09 to 2026-12-07) came from an earlier prompt. Their report rows carry a
  free-text `missed_by_review` instead of the structured `misses`, shown as `unsorted`.

## Corpus of real changes

A case is a change a review actually looked at, kept so the review can be run on it again:

```
~/.local/share/consensus-review/corpus/<run id>/
  case.json      where it came from: repository, mode, base commit(s), plugin version
  base.tar.gz    the tree the change was made on
  diff.patch     the reviewed diff, byte for byte from the run archive
  key.json       the answer key
```

```sh
node evals/corpus/corpus.mjs add --archive <repo>/.reviews/<run id>   # needs the report's field rows
node evals/corpus/corpus.mjs materialize <run id> <dir>               # a git repo, the change staged
node evals/corpus/corpus.mjs check                                    # every case applies, every key is sound
```

`add` works from a run archive (`.reviews/<run id>/`, written since v0.14) and the field rows of the
same report, so classify the report first. The archive does not record the commit the review ran on:
`add` takes the newest commit before the run that the diff applies to.

### The key

| Entry | Comes from | Counts as |
|---|---|---|
| seed, `found` | a P0–P2 finding the executor fixed | a defect the review found once; lost if a later version stops finding it |
| seed, `missed` | a problem in the reviewed change that surfaced later | a defect the review did not find |
| control | a finding rejected because its claim about the code was false | a false positive if reported again |

Findings rejected as noise or for an unknown decision are in neither set: reporting them is not
scored. A `found` entry is `verified` by the executor's decision. A `missed` entry is a `draft`
until someone locates it in the materialised tree and fills `files` and `match`; only `verified`
entries are scored. Entries use the shape of `test/fixtures/arch-review/answer-key.json`
(`files`, `match.mechanism`, `match.consequences`, `severity.accepted`), so the frozen scoring rules
in `docs/design/arch-review-measurements.md` apply to them.

### Running a review on a case

```sh
node evals/corpus/run.mjs <run id> --label baseline            # a full /consensus-review, in a temp repo
node evals/corpus/run.mjs <run id> --label no-sceptic --args "sceptic=off"
node evals/corpus/score.mjs ~/.local/share/consensus-review/runs/<run id>/<stamp>-<label>
```

`run.mjs` reviews the materialised case with a nested `claude -p --permission-mode auto` and this
working tree as the plugin (`--plugin <dir>` for another version). It keeps the session stream, the
final report and the run archive, and marks the run `valid` only when it reached its report with no
permission denied. One run costs dollars and quota.

`score.mjs` hands the report's rows to a fresh read-only model session together with the key and
`scoring-rules.md`. The rows are renumbered in random order and stripped of their severity and of
the text that says where they stood in the report. Each row becomes `hit` (states a seed),
`control` (repeats a known false claim), `refuted` (the scorer shows from the code that the claim is
false) or `other`. Most rows of a real review are `other`: the key holds only the known defects, so
an unlisted finding counts neither way. Per seed the outcome is `reported` (under P0–P2), `parked`
(only under Unconfirmed or Unverified), `question` or `absent`.

`score.json` records the hash of `scoring-rules.md` and of the key entries it used. Scores under
different hashes do not compare: after changing the rules or a key, score the runs again (scoring is
cheap, the runs are kept).

```sh
node evals/corpus/summary.mjs [--case <regex>] [--label <regex>]   # runs side by side, per seed
```

The review session runs with your rights. Nothing stops it from reading the answer keys or earlier
runs under `~/.local/share/consensus-review/`; the plugin has no reason to look there, and a run
that did would show it in `session.jsonl`.

### What the numbers can and cannot say

- Recall over `found` seeds is biased upward: the review found each of them once already. Use it to
  compare configurations and versions (does it still find them without the consultant?) and to
  measure run-to-run stability, not as an absolute recall.
- `missed` seeds are the unbiased part and there are few of them. They grow as re-checks, other
  reviewers and production surface problems; fix commits in the reviewed repositories are the other source.
- A workspace review is replayed as one repository with a folder per repository, not as the original
  set of repositories.
- The base tree is the commit, without untracked or ignored files that were on disk during the review.
