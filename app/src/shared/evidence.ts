// The Evidence tab's one list (design.md section 19): the project's own checks in one line at its top, each behaviour
// with what proves it, the tests of the change that fit no behaviour ("Also tested"), and, only when there is any, the
// rest of the proof tied to no behaviour under a quiet divider. The project's own checks are its lint, formatting,
// types, build and test suite as the test pass ran them (the engine's `check`) and CI's checks; they show once, here. Each row of the list is read
// like a behaviour on the Behaviour tab (shared/readmarks.ts): its mark keeps a fingerprint of its proof's results, so
// a new round of a review clears only the rows whose results changed, and the code checks' line says which check's
// result changed since the person last read it.
import { behaviourReadItem, contentHash, criterionRow, proofSeen, type ReadItem } from './readmarks'
import { foldPrint, foldWords, rowKey, type Folded } from './fold'
import type { Criterion } from './behaviour'
import { behaviourFor, behaviourTitle, countsAsBehaviour, evidenceModel, facetEvidence, looseEvidence, proofFor, type CardRecord, type EvidenceResult, type RecBehaviour, type RecEvidence, type RowRef } from './record'
import { plainText } from './display'

/** How a test pass ran a scenario: the repository's own checks run as `suite` (or a bare `command`). */
const CHECK_VIA = new Set(['suite', 'command'])

type Via = { id: string; via?: string | null }

/** The repository's own checks by what they are called or ran (lib/flowrecord.py PROJECT_CHECK): lint, formatting, a
 * type check, a build, or its own test suite. A scenario of the change run as a suite test is none of these. */
const PROJECT_CHECK = new RegExp([
  String.raw`lint(?:er|ing)?\b|\bruff\b|\bflake8\b|\bclippy\b|\bgo vet\b|\bformat(?:ting|ter|[ -]check)\b|\bprettier\b|\bblack\b|fmt\b`,
  String.raw`\btype[ -]?check|\btsc\b|\bmypy\b|\bpyright\b|\bcompile|\bmake (?:check|test|lint)\b`,
  String.raw`\bproject[’']?s (?:own )?(?:tests|test suite|checks)|\b(?:npm|pnpm|yarn) (?:run )?test\b|\bpytest\b`,
  String.raw`\bgo test\b|\bcargo test\b|\bmix test\b|\bmvn test\b|\bgradlew? test\b|\brspec\b|\brake test\b`,
  String.raw`\bunit tests?\b|\btest suite\b`
].join('|'), 'i')

/**
 * Whether a piece of proof tied to no behaviour is one of the project's own checks: a CI check, or what the test pass
 * ran of the repository's own (lint, formatting, types, its test suite). The engine says which (`check`); for a record
 * from before it did, a test the pass ran as a suite or a command that is named as one. A scenario of the change is
 * never one, however the pass ran it: it is its behaviour's, or "Also tested".
 */
export function isCodeCheck(e: RecEvidence, scenarios: Via[] | null | undefined): boolean {
  if (e.kind === 'ci') return true
  if (e.kind !== 'scenario' || !e.scenario) return false
  if (typeof e.check === 'boolean') return e.check
  return CHECK_VIA.has(scenarios?.find((s) => s.id === e.scenario)?.via ?? '') && PROJECT_CHECK.test(plainText(e.title))
}

/** The proof no behaviour claims, split: the project's own checks, and the rest (a test of the change that fits no
 * behaviour, a note about the whole change). */
export function looseProof(r: Pick<CardRecord, 'behaviours' | 'decisions' | 'evidence'>, scenarios: Via[] | null | undefined): { checks: RecEvidence[]; other: RecEvidence[] } {
  const loose = looseEvidence(r)
  return { checks: loose.filter((e) => isCodeCheck(e, scenarios)), other: loose.filter((e) => !isCodeCheck(e, scenarios)) }
}

// What each check is, in a word or two: "oxlint on changed pages" is lint, "frontend type check" types.
const CHECK_WORDS: [RegExp, string][] = [
  [/\btype[ -]?check|\btsc\b|\bmypy\b|\bpyright\b|\btypes\b/i, 'types'],
  [/lint\b|\bruff\b|\bflake8\b|\bclippy\b|\bvet\b/i, 'lint'],
  [/\bformat|fmt\b|\bprettier\b|\bblack\b/i, 'formatting'],
  [/\be2e\b|end[ -]to[ -]end|\bintegration\b/i, 'end-to-end tests'],
  [/\bunit\b|\btests?\b|\btest suite\b|\bpytest\b|\brspec\b/i, 'tests'],
  [/\bbuild\b|\bcompile/i, 'build']
]

/** A check's name in plain words: what kind of check it is, else its own name. */
export function checkName(e: Pick<RecEvidence, 'title'>): string {
  const title = plainText(e.title).trim()
  const known = CHECK_WORDS.find(([re]) => re.test(title))
  if (known) return known[1]
  return title ? title[0].toLowerCase() + title.slice(1) : 'a check'
}

/** "lint", "lint and types", "lint, formatting and types". */
function list(names: string[]): string {
  const u = [...new Set(names)]
  return u.length <= 1 ? u.join('') : `${u.slice(0, -1).join(', ')} and ${u.at(-1)}`
}

/** "lint passes", "types pass", "lint and types pass": several checks, or one named in the plural, take the plural. */
function verb(names: string[], one: string, many: string): string {
  const u = [...new Set(names)]
  return `${list(u)} ${u.length > 1 || /s$/.test(u[0] ?? '') ? many : one}`
}

export type ChecksState = 'passed' | 'failed' | 'unsure' | 'stale'

/**
 * The project's own checks in one line: "tests, lint and types all pass"; a failure leads, in plain words ("types
 * fail · tests and lint pass"), with what did not finish and what is out of date after it.
 */
export function checksLine(checks: RecEvidence[]): { text: string; state: ChecksState } {
  const failed = checks.filter((e) => e.fresh && e.result === 'fails').map(checkName)
  const unsure = checks.filter((e) => e.fresh && e.result === 'unsure').map(checkName)
  const stale = checks.filter((e) => !e.fresh).map(checkName)
  const passed = checks.filter((e) => e.fresh && e.result === 'holds').map(checkName)
  const state: ChecksState = failed.length ? 'failed' : unsure.length ? 'unsure' : stale.length ? 'stale' : 'passed'
  if (state === 'passed') return { text: new Set(passed).size > 1 ? `${list(passed)} all pass` : verb(passed, 'passes', 'pass'), state }
  const parts = [
    failed.length && verb(failed, 'fails', 'fail'),
    unsure.length && `${list(unsure)} didn’t finish`,
    stale.length && `${list(stale)} out of date`,
    passed.length && verb(passed, 'passes', 'pass')
  ].filter(Boolean)
  return { text: parts.join(' · '), state }
}

// ------------------------------------------------------------------------------------------------ reading the list

const RESULT_DIGIT: Record<EvidenceResult, string> = { holds: '1', fails: '2', unsure: '3' }
const DIGIT_RESULT: Record<string, EvidenceResult> = { 1: 'holds', 2: 'fails', 3: 'unsure' }
/** A mark's hash is 32 hex digits at most: 8 for which checks, one for each check's result. */
const MAX_CHECKS = 24

const byId = (a: RecEvidence, b: RecEvidence) => a.id.localeCompare(b.id)

/** The code checks as read: which checks they are, and each one's result in a digit, so a later look can say which
 * changed. What a check printed, and when it ran, are not in it: a rerun with the same results stays read. */
export function checksHash(checks: RecEvidence[]): string {
  const sorted = [...checks].sort(byId).slice(0, MAX_CHECKS)
  return contentHash(sorted.map((e) => e.id)) + sorted.map((e) => RESULT_DIGIT[e.result]).join('')
}

export interface CheckChange {
  name: string
  was: EvidenceResult
  now: EvidenceResult
}

/** Which checks' results changed since the line was read (`read`: the hash it was read at). The same checks only: when
 * the checks themselves changed, the mark says so and nothing more. */
export function checksChanged(read: string | null | undefined, checks: RecEvidence[]): CheckChange[] {
  const sorted = [...checks].sort(byId).slice(0, MAX_CHECKS)
  if (!read || read.slice(0, 8) !== contentHash(sorted.map((e) => e.id)) || read.length !== 8 + sorted.length) return []
  return sorted.flatMap((e, i) => {
    const was = DIGIT_RESULT[read[8 + i]]
    return was && was !== e.result ? [{ name: checkName(e), was, now: e.result }] : []
  })
}

const NOW: Record<EvidenceResult, [string, string]> = { holds: ['passes', 'pass'], fails: ['fails', 'fail'], unsure: ['doesn’t finish', 'don’t finish'] }
const WAS: Record<EvidenceResult, string> = { holds: 'passed', fails: 'failed', unsure: 'didn’t finish' }

/** "Changed since your last round: lint now fails (it passed then)." On a change, since the person read it. When the
 * checks themselves changed (one added or gone), it says so, so a row unread again always says why. */
export function changedLine(changes: CheckChange[], kind: 'build' | 'review'): string {
  const since = kind === 'review' ? 'Changed since your last round' : 'Changed since you read it'
  if (!changes.length) return `${since}: the checks that ran are not the same ones.`
  const what = changes.map((c) => {
    const many = /s$/.test(c.name)
    return `${c.name} now ${NOW[c.now][many ? 1 : 0]} (${many ? 'they' : 'it'} ${WAS[c.was]} then)`
  }).join('; ')
  return `${since}: ${what}.`
}

/**
 * The Evidence list as read, in its order: the code checks' line (`e:checks`), then each behaviour (`e:<id>`). A
 * behaviour's mark holds its proof's results (and its facets' proof shown under it): a rerun with the same results
 * stays read, a result that changes clears it.
 */
export function evidenceReadItems(r: CardRecord, checks: RecEvidence[]): ReadItem[] {
  const items: ReadItem[] = []
  if (checks.length) items.push({ key: 'e:checks', tab: 'evidence', id: 'code-checks', title: 'Code checks', hash: checksHash(checks) })
  const facets = facetEvidence(r)
  for (const g of evidenceModel(r).flatMap((x) => x.groups)) {
    // A screen's words, states and waits are read with it: their results are in its mark.
    const proof = [...new Map([...g.items, ...g.parts.flatMap((p) => p.items), ...facets.filter((f) => f.owner === g.b.id).flatMap((f) => f.items)].map((e) => [e.id, e])).values()]
    items.push({
      key: `e:${g.b.id}`, tab: 'evidence', id: g.b.id, title: behaviourTitle(g.b),
      hash: contentHash([g.b.statement, ...proof.map((e) => `${e.id}:${e.result}`).sort()]),
      // Results only, as the hash: a rerun that only goes out of date is not a change here.
      seen: { words: g.b.statement, proof: proofSeen(proof.map((e) => ({ title: e.title, result: e.result }))) }
    })
  }
  return items
}

/**
 * A Behaviour row's proof, shown under its before and now (design.md section 18): what the Evidence tab shows on the
 * same behaviour's row (its own proof, its screen's parts' and its facets'), each once, the current first. `key` is
 * that Evidence row's read mark (`e:<id>`), null where the behaviour has no row there (one around the change). Null
 * when the record holds no such behaviour.
 */
export function rowEvidence(r: CardRecord, row: RowRef): { b: RecBehaviour; items: RecEvidence[]; key: string | null } | null {
  const b = behaviourFor(r, row)
  if (!b) return null
  const facets = facetEvidence(r).filter((f) => f.owner === b.id).flatMap((f) => f.items)
  const items = [...new Map([...proofFor(r, b), ...facets].map((e) => [e.id, e])).values()]
    .sort((x, y) => Number(y.fresh) - Number(x.fresh) || (y.at ?? '').localeCompare(x.at ?? ''))
  return { b, items, key: countsAsBehaviour(b) ? `e:${b.id}` : null }
}

/**
 * The Behaviour tab's read items, each with the Evidence tab's row for the same behaviour read with it (`also`): the
 * row shows that proof in place, so marking it read marks that row read too (shared/readmarks.ts linkedMarks).
 * `rows[i]` is how `items[i]` names itself to the record.
 */
export function withEvidenceReads(items: ReadItem[], rows: RowRef[], r: CardRecord): ReadItem[] {
  const byKey = new Map(evidenceReadItems(r, []).map((i) => [i.key, i]))
  return items.map((item, i) => {
    const key = rows[i] ? rowEvidence(r, rows[i])?.key : null
    const e = key ? byKey.get(key) : undefined
    return e ? { ...item, also: [{ key: e.key, hash: e.hash, seen: e.seen }] } : item
  })
}

/** The Behaviour tab's rows as read (design.md section 28), in its order: what is folded into a row is part of what is
 * read on it, and its proof, shown in the row, is the Evidence tab's row for it, read with it (withEvidenceReads). */
export function behaviourReadItems(items: Criterion[], folded: Folded, r: CardRecord): ReadItem[] {
  const reads = items.map((c) => behaviourReadItem(c, r, foldPrint(folded.rows.get(rowKey(c))), foldWords(folded.rows.get(rowKey(c)))))
  return withEvidenceReads(reads, items.map(criterionRow), r)
}

/** The Evidence rows read with a Behaviour row (withEvidenceReads), by key: the card's count of what is left to read
 * leaves them out, as reading the behaviour reads them. */
export const readWith = (items: ReadItem[]): Set<string> => new Set(items.flatMap((i) => (i.also ?? []).map((a) => a.key)))

// ------------------------------------------------------------------------------------------------ a screen's parts

/** A screen's parts (record.ts foldOntoScreens) as its row lists them: the words first, then the states, then the waits. */
export const SCREEN_PART_ORDER = ['copy', 'states', 'waits'] as const
export type ScreenPartKind = (typeof SCREEN_PART_ORDER)[number]

/** Each kind of part's heading inside its screen's row. Never the walkthrough's own question ("how it feels"). */
export const SCREEN_PART_LABEL: Record<ScreenPartKind, string> = {
  copy: 'Words on this screen',
  states: 'Loading, empty and error states',
  waits: 'How long it takes'
}

/** A screen's parts by kind, in that order; kinds it has none of are left out. */
export function screenParts<T extends { b: { kind: string | null } }>(parts: T[]): { kind: ScreenPartKind; label: string; parts: T[] }[] {
  return SCREEN_PART_ORDER.map((kind) => ({ kind, label: SCREEN_PART_LABEL[kind], parts: parts.filter((p) => p.b.kind === kind) }))
    .filter((x) => x.parts.length)
}

/**
 * One of a screen's words as its line says it: where it is ("Search button") and the words themselves ("Search"),
 * from the record's label (`where`) and words, or, recorded before the label was its own field, its "<where>: <words>".
 * Anything else, and words that do not split so, read as their title.
 */
export function partWords(b: { statement: string; kind: string | null; after?: string | null; where?: string }): { where: string | null; words: string | null; title: string } {
  const title = behaviourTitle(b)
  if (b.kind !== 'copy') return { where: null, words: null, title }
  const t = plainText(b.statement).trim()
  const after = b.after ? plainText(b.after).trim() : ''
  if (b.where?.trim()) return { where: plainText(b.where.trim()), words: after || t, title }
  if (after && t.endsWith(after) && t.length > after.length) {
    const where = t.slice(0, -after.length).replace(/[\s:]+$/, '')
    if (where) return { where, words: after, title }
  }
  const at = t.indexOf(': ')
  return at > 0 ? { where: t.slice(0, at), words: t.slice(at + 2), title } : { where: null, words: null, title }
}
