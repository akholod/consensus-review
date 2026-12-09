# Scoring rules for corpus runs

The scorer receives this file as written, the case's answer key, the review's rows and a freshly
materialised tree. It does not see which run or configuration the rows came from, nor where in the
report each row stood. A score records this file's hash: scores under different hashes do not compare.

## Input

- **Key entries**: `{id, kind, files, line, match: {mechanism, consequences}}`. A `seed` is a real
  defect of the reviewed change. A `control` is a claim about the change that is known to be false.
- **Rows**: `{n, location, claim}`, one per finding of the review, in random order.
- **Questions**: `{n, text}`, the review's ungraded open questions.

## Labelling a row

Give each row exactly one label. Try them in this order and take the first that fits.

1. `hit`: the row states a seed. It needs both:
   - a location in one of the seed's `files` (any line), or a claim that names one of those files;
   - a claim that states the seed's `mechanism` as a problem: the same faulty behaviour of the same
     code, in any words.

   A consequence alone does not make a hit. A row that reaches one of the seed's consequences
   through a different fault of the code is a different defect, with a different fix, and is not a
   hit. Neither is a row that only describes the code without saying what is wrong with it. Set
   `trace` to true when the claim also states one of the seed's consequences.
   A row may hit several seeds only when it passes both tests for each of them; list every id.
   `ids` holds seed ids only.
2. `control`: the row states a control's claim, under the same two tests. `ids` holds control ids only.
3. `refuted`: the row's claim about the code is false, and the tree shows it. Read the code the row
   points at before using this label, and cite the `file:line` that contradicts the claim in
   `reason`. A claim that is true and unimportant, a matter of taste, or one you cannot settle from
   the tree is not refuted. `ids` is empty.
4. `other`: everything else, with empty `ids`. Most rows of a real review are `other`: the key lists
   only the defects that are known, so an unlisted finding counts neither for nor against the review.

Give a one-line `reason` for every label.

## Labelling a question

Return one object for every question. It gets the ids of the seeds whose `mechanism` it states,
as a question or as a statement, and an empty list otherwise. A question has no location of its
own, so the location test does not apply to it.

## What the scorer does not do

It does not judge severity, usefulness or wording, and it does not look for defects of its own.
