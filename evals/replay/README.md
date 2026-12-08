# Verifier replay

Replays the `finding-verifier` agent on the exact inputs of an archived real review, with two
versions of its prompt, to compare votes old vs new (measures a prompt change).

**Cost: every non-dry `run` is a paid Opus session (`--effort high`) per run. Use `--dry-run` first.**

```
node evals/replay/verifier.mjs run --case <id> --archive <repo>/.reviews/<id> --label old --runs 2 --prompt-ref consensus-review--v0.15.0
node evals/replay/verifier.mjs run --case <id> --archive <repo>/.reviews/<id> --label new --runs 2
node evals/replay/verifier.mjs compare --case <id>
```

- Input: the corpus case (`~/.local/share/consensus-review/corpus/<id>`, materialised into a temp git repo with the change staged) and the archive's `findings/verification.json` + `decisions/ids.json`. The user message holds only the fields `commands/consensus-review.md` §8 hands the verifier.
- `old` takes the prompt from `--prompt-ref`, `new` from the working-tree `agents/finding-verifier.md`. Results: `~/.local/share/consensus-review/replay/verifier/<id>/<label>-<k>.json`.
- `compare` prints M2a (share of `new` DISAGREE_CONCERN votes whose evidence starts with `Check:`; `inTree`, informational, counts those that also name a path or symbol in the tree) and M2b (`flipsOldOld`, `flipsNewOld`, `pass = flipsNewOld <= flipsOldOld + 1`; needs 2 old runs) plus vote counts per file. Use `--tree <dir>` to look names up in an existing tree instead of re-materialising.
- Pure parts (message, extraction, M2a/M2b) are in `lib.mjs`, tested by `test/unit/replay-verifier.test.mjs`.

## Fixture mode (no corpus case, no archive)

```
node evals/replay/verifier.mjs run --name <id> --tree <materialised git dir, change staged> --findings <findings.json> --label old|new --runs 2 [--prompt-ref <ref>] [--lang <language>]
node evals/replay/verifier.mjs compare --name <id> [--key <answer-key.json>] [--tree <dir>]
```

All findings in the file are sent; the diff is `git -C <tree> diff --cached`. `compare` prints votes per finding id and a gate: a seed refuted (`DISAGREE_EVIDENCE`) in any new run and in no old run fails. Seeds are the `--key` entries with `kind: "seed"` (`{"entries": [{"id", "kind": "seed"|"control", "entry"}]}`); the optional `entry` label is shown per id. Without `--key` the gate is `null` (not computed); ids are never guessed.

## Reading the result

- Overall `pass` needs M2b and M2c (corpus mode: every key seed (`kind=seed`, `origin=found`) that all old runs AGREEd with and a new run doubts is listed; `DISAGREE_EVIDENCE` on one fails) or the gate (fixture mode).
- M2a `inTree` counts a `Check:` as naming the tree only when it names an existing file inside it, or an identifier of 3+ characters found as a whole word (`git grep -w -F`). It is not a pass bar: the rule asks for checks that cannot be completed here, which often name code outside the tree.
- A run whose envelope is an error, or that has no valid verdict for a requested id, is written as `<label>-<k>.failed.json`; `compare` skips and lists it. New runs never overwrite: numbering continues after the highest existing run, and the script says so.
- The user message carries `<archive>/spec/requirements.md` (copied into the scratch work dir, with §8's advisory framing) when it exists. It also carries an `Output language: <lang>` line (archive `decisions/settings.json`, or `--lang`); that deviates from §8's input list, where the production orchestrator passes `lang` per §0 instead. Nothing in the message points into the archive or the real repository.
- M2c: a seed some old run AGREEd with and no old run refuted is reported when a new run doubts it. It fails on a `DISAGREE_EVIDENCE` vote, and when every old run AGREEd and at least 2 new runs vote `DISAGREE_CONCERN` (with one new run this second rule cannot fire). The fixture gate applies the same two rules.
- A run lacking a valid verdict for ANY requested id is failed, not scored.

## Environment differs from production

The replay verifier runs with `--permission-mode dontAsk`, `--strict-mcp-config` and only `Read, Grep, Glob`: no Bash at all, because the reviewed diff is third-party text and `git log --output`, `git grep -O` or `rg --pre` can write files or run programs. Production verifiers can run commands, so the replay cannot reproduce by running code. That biases toward fewer runtime reproductions: more `DISAGREE_CONCERN` and fewer `AGREE` backed by a repro than in production. Compare old vs new only within the replay. Fixture mode copies `--tree` into a scratch dir and runs there, never in your tree.
