// One behaviour's row on Evidence (design.md section 19), the parts that are worked out rather than drawn: which proof
// shown in full under another row it also rests on ("Also shown by: Empty name, v1 · Disallowed character", each opening
// in place), and what a failing test says in plain words (Expected, What happened, Why), with the finding that covers it
// and the raw lines kept for Details.
import { plainText } from './display'
import type { RecEvidence } from './record'
import { isTechnical } from './showit'
import type { Finding, Scenario } from './types'

// ------------------------------------------------------------------------------------------------ also shown by

/** What can be watched: a test, or what you saw. Proof of another kind shown under another row is a line of words. */
export const watchable = (e: Pick<RecEvidence, 'kind'>): boolean => e.kind === 'scenario' || e.kind === 'observation'

/**
 * The proof a row rests on that shows in full under another row (its home, the first behaviour it proves): only what
 * can be watched, in the row's own order, each once. One line names them all; each opens in place, never a jump.
 */
export function alsoShownBy(items: RecEvidence[], home: ReadonlyMap<string, string>, row: string): RecEvidence[] {
  const seen = new Set<string>()
  return items.filter((e) => {
    if (seen.has(e.id) || !watchable(e) || (home.get(e.id) ?? row) === row) return false
    seen.add(e.id)
    return true
  })
}

/** A piece of proof by name, on the "Also shown by" line: a test by its name, what you saw as such. */
export const shownByName = (e: Pick<RecEvidence, 'kind' | 'title'>): string => (e.kind === 'observation' ? 'What you saw' : plainText(e.title))

// ------------------------------------------------------------------------------------------------ why it failed

/** A failing test in plain words: what should have happened, what did, and why when it is known. `raw` holds what was
 * kept out of the words (status codes, function names, markup), for Details. */
export interface FailWords {
  expected: string | null
  happened: string | null
  why: string | null
  raw: string | null
}

const upper = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)
const clean = (s: string | null | undefined) => (s ?? '').trim().replace(/[.\s]+$/, '')
const words = (s: string | null | undefined): string | null => {
  const t = clean(s)
  return t && !isTechnical(t) ? upper(t) : null
}

/**
 * What a failing test says, from what the record has: the engine's plain words first (`sawPlain`, `why`, written once
 * when the test ran); else the test's own expected outcome and what it saw when those read as words; else its checks
 * (each check is something that should hold, and what was seen instead). Anything technical goes to `raw`.
 */
/** A test's check as the status gives it: something that should hold, its result, and what was seen. */
type Check = { what?: string | null; result?: string | null; actual?: string | null }

export function failWords(e: Pick<RecEvidence, 'observed' | 'expected' | 'sawPlain' | 'why'>, checks?: Check[] | null): FailWords {
  const failed = (checks ?? []).filter((c) => c.result === 'fail')
  const expected = words(e.expected) ?? (failed.map((c) => words(c.what)).filter(Boolean).join('; ') || null)
  const plainSaw = words(e.sawPlain)
  const happened = plainSaw ?? words(e.observed) ?? (failed.map((c) => words(c.actual)).filter(Boolean).join('; ') || null)
  // What the test saw is kept as it is under Details, unless it is the words shown.
  const sawShown = !plainSaw && Boolean(words(e.observed))
  const raw = [
    clean(e.expected) && !words(e.expected) ? `Expected: ${e.expected!.trim()}` : null,
    clean(e.observed) && !sawShown ? `Saw: ${e.observed.trim()}` : null,
    ...failed.filter((c) => clean(c.actual) && !words(c.actual)).map((c) => `${clean(c.what) || 'Check'}: ${c.actual!.trim()}`)
  ].filter(Boolean)
  return {
    expected,
    happened: happened ?? (expected ? 'It didn’t do that' : 'It didn’t do what was expected'),
    why: words(e.why),
    raw: raw.length ? raw.join('\n') : null
  }
}

/**
 * The finding that says why a test failed, where one does: one the review found in the code the test points at (the
 * same file, within a few lines of it). The test's own "fails end to end" finding is the failure itself, never its
 * cause, so it is not one.
 */
export function findingFor(findings: Finding[] | null | undefined, scenario?: Pick<Scenario, 'file' | 'line'> | null): Finding | null {
  const own = (findings ?? []).filter((f) => f.review !== 'test')
  if (!scenario?.file) return null
  const near = own.filter((f) => f.file === scenario.file && (scenario.line == null || f.line == null || Math.abs(f.line - scenario.line) <= 15))
  return near.sort((a, b) => Math.abs((a.line ?? 0) - (scenario.line ?? 0)) - Math.abs((b.line ?? 0) - (scenario.line ?? 0)))[0] ?? null
}
