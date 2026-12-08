You are extracting structured data for a study of how code-review findings fare after hand-off. Everything you need is in this message; you have no tools.

Context: a multi-agent review tool ("consensus-review", also "plan-review") runs in one Claude session and writes a report `.reviews/<name>.md` with findings (P0/P1/P2, plus "unverified", "dropped" and "open questions" sections). Each finding is tagged with its source ([claude], [codex]), a dimension such as (tests/tests), (architecture/maintainability), (impact/correctness), (quality/...), and a sceptic verdict. The report is then handed to a separate "executor" session: the one that built the feature and knows the agreements made with the user. The executor triages: fixes some findings, defers some, rejects others.

The digest below has `# REPORT` (the full report), `# REVIEWER SESSION AFTER REPORT` (what happened in the review session afterwards, possibly re-checks) and zero or more `# EXECUTOR SESSION` sections (`--- U` user, `--- A` executor, `--- Q` a question the executor asked the user; texts are truncated and mostly Russian).

Reply with JSON objects only, one per line, no prose and no code fence. Two kinds.

1) One per finding in the report. Include P0/P1/P2 and also the items under unverified, dropped-by-sceptic and open questions:

{"kind":"finding","report":"<report name>","id":"<the finding's id in the report, e.g. F3 or Q2; '' when the report gives none>","location":"<file:line exactly as the report prints it for this finding, e.g. src/auth.ts:131 or src/a.ts:10-12; '' when it gives none>","project":"<repo or project name>","review_type":"code|plan|recheck","title":"<short English title>","severity":"P0|P1|P2|unverified|question|dropped","dimension":"architecture|quality|impact|tests|feasibility|completeness|ambiguity|scope|testability|other","subcategory":"<the second tag from the report, e.g. correctness, or ''>","source":"claude|codex|both|other","sceptic":"<verdict text from the report, short, or ''>","outcome":"fixed|partially_fixed|deferred|rejected|not_addressed|unknown","reject_reason":"agreement_unknown_to_reviewer|already_planned_later_task|out_of_scope_or_preexisting|noise_style_low_value|reviewer_factually_wrong|refactor_cost_not_worth_now|accepted_risk_at_current_scale|duplicate|n/a|other","reason_text":"<1-2 sentences in English: the stated reason, concrete>","decided_by":"executor|user|both|n/a","used_named_check":"yes|no|n/a","evidence":"<verbatim quote, at most 200 characters, from the executor session that supports the outcome, or ''>"}

Outcome rules:
- `fixed`: the executor implemented it, or said it would and nothing contradicts that.
- `partially_fixed`: part of it was implemented.
- `deferred`: recorded for a later task or backlog, not done now.
- `rejected`: explicitly dismissed as noise, wrong, against an agreement or not worth it.
- `not_addressed`: an executor session exists and never mentions the finding.
- `unknown`: no executor session in the digest, or the text is cut before the triage.

For `deferred` and `rejected` always fill `reject_reason` (never `n/a`) and `reason_text`. Otherwise `reject_reason` is `n/a`.
`agreement_unknown_to_reviewer` means the executor says the behaviour is a deliberate decision or agreement with the user, or written in the plan or spec, that the reviewer did not know or ignored. Say in `reason_text` whether that agreement was written somewhere in the repo (plan, backlog, docs, comment) or existed only in conversation, when you can tell.
`used_named_check`: when the finding as printed in the report carries a `Check:` (a check a sceptic voter named that would confirm it), `yes` if the executor ran that check or cites its result, `no` if it decided without it; `n/a` when the report shows no `Check:` for the finding.
`reviewer_factually_wrong` is for a finding whose claim about the code is false, not for one that is true and unwanted.
If a later re-check in the reviewer section confirms the executor's rejection, or the reviewer retracts, say so in `reason_text`.

2) Exactly one for the report, as the last line:

{"kind":"report","report":"<report name>","project":"...","date":"YYYY-MM-DD","review_type":"code|plan|recheck","totals":"P0=..,P1=..,P2=..","tier_and_settings":"<tier, depth, sceptic, consultant as the report header states them, short>","handoff_instruction":"<how the user phrased the hand-off, short English paraphrase>","executor_overall_judgement":"<the executor's overall opinion of the review, if stated>","user_feedback_on_review":"<user remarks about the review tool: quality, noise, cost, duration, missed bugs>","misses":[{"title":"<the problem, concrete, English>","kind":"missed_in_reviewed_change|introduced_by_fix|outside_reviewed_change","found_by":"recheck|executor|user|other_reviewer|tests|production","evidence":"<verbatim quote, at most 200 characters, or ''>"}],"notes":"<anything else notable>"}

`misses` lists real problems that surfaced after the report and that the report did not state as a finding:
- `missed_in_reviewed_change`: the problem was in the change the review looked at. A problem the report raised only as a vague open question counts here; say so in `title`.
- `introduced_by_fix`: the problem came from fixing the findings.
- `outside_reviewed_change`: it is real and not in the reviewed change (pre-existing code, environment, another task).
Use `[]` when the digest shows none. Do not list a flaky test or an executor's own later mistake in unrelated work.

Be accurate, not complete-looking: do not guess an outcome. If the text does not show it, use `unknown` or `not_addressed`.

The report name is: {{REPORT}}

---- DIGEST ----
