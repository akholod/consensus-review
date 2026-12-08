// The mechanical half of `spec=` (/consensus-review §1.6 and §7.5): a decision counts only when its
// quote is in the spec file near the cited line, and a match only when it joins a finding of this run
// to such a decision. Whether the finding really contradicts the decision is the reader's call: the
// report prints the quote next to it. Pure; scripts/spec.mjs does the reading and writing.

import { inWindow } from "./quote-check.mjs"

const MIN_QUOTE = 10
const MAX_QUOTE = 600
const isId = (x) => typeof x === "string" && /^[A-Za-z0-9._-]{1,40}$/.test(x)

/**
 * `decisions` as the spec-reader returned them, `files` as `{ <path as typed in spec=>: text }`.
 * → `{ decisions, rejected }`: the verified ones as `{id, text, file, line, quote}`, the rest as
 * `{id, reason}`. A repeated id keeps its first verified decision.
 */
export function checkDecisions(decisions, files) {
  const kept = []
  const rejected = []
  const seen = new Set()
  for (const d of Array.isArray(decisions) ? decisions : []) {
    const id = isId(d?.id) ? d.id : null
    const no = (reason) => rejected.push({ id, reason })
    if (!id) no("invalid id")
    else if (seen.has(id)) no("duplicate id")
    else if (typeof d.text !== "string" || !d.text.trim()) no("no text")
    else if (!Object.hasOwn(files, d.file)) no("file not in spec=")
    else if (!Number.isInteger(d.line) || d.line < 1 || d.line > files[d.file].split("\n").length) no("no line")
    // Counted without whitespace, as the citation check does: `inWindow` collapses it, so padding must not buy length.
    else if (typeof d.quote !== "string" || d.quote.replace(/\s/g, "").length < MIN_QUOTE) no(`quote shorter than ${MIN_QUOTE} characters`)
    else if (d.quote.length > MAX_QUOTE) no(`quote longer than ${MAX_QUOTE} characters`)
    else if (!inWindow(new Map(files[d.file].split("\n").map((text, i) => [i + 1, text])), d.line, d.quote)) no("quote not found near the line")
    else {
      seen.add(id)
      kept.push({ id, text: d.text.trim(), file: d.file, line: d.line, quote: d.quote })
    }
  }
  return { decisions: kept, rejected }
}

/**
 * `matches` as the spec-reader returned them (`[{id, decision, why}]`), against the ids of
 * synthesis.json and the verified decisions. → `{ matches: { <finding id>: {decision, file, line,
 * quote, why} }, rejected }`. One decision per finding: the first valid match wins.
 */
export function checkMatches(matches, findingIds, decisions) {
  const byId = new Map(decisions.map((d) => [d.id, d]))
  const known = new Set((Array.isArray(findingIds) ? findingIds : []).filter(isId))
  const kept = {}
  const rejected = []
  for (const m of Array.isArray(matches) ? matches : []) {
    const no = (reason) => rejected.push({ id: m?.id ?? null, decision: m?.decision ?? null, reason })
    if (!known.has(m?.id)) no("unknown finding id")
    else if (!byId.has(m.decision)) no("unknown or unverified decision")
    else if (Object.hasOwn(kept, m.id)) no("finding already matched")
    else {
      const { file, line, quote } = byId.get(m.decision)
      kept[m.id] = { decision: m.decision, file, line, quote, why: typeof m.why === "string" ? m.why.trim() : "" }
    }
  }
  return { matches: kept, rejected }
}
