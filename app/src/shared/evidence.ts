// The proof on the Behaviour tab (design.md sections 18 and 19), where the Evidence tab's list now lives (2026-12-18):
// the project's own checks in one line at its top, each behaviour with what proves it in its row, and, only when there
// is any, the proof tied to no behaviour in a fold of its own. The project's own checks are its lint, formatting,
// types, build and test suite as the test pass ran them (the engine's `check`) and CI's checks; they show once, there.
// Each is read (shared/readmarks.ts): a row's mark keeps a fingerprint of its proof's results, so a new round of a
// review clears only the rows whose results changed, and the code checks' line says which check's result changed since
// the person last read it.
import { behaviourReadItem, contentHash, criterionRow, proofSeen, type ReadItem } from './readmarks'
import { foldPrint, foldWords, rowKey, type Folded } from './fold'
import type { Criterion } from './behaviour'
import { behaviourFor, behaviourTitle, countsAsBehaviour, facetEvidence, looseEvidence, proofFor, type CardRecord, type EvidenceResult, type RecBehaviour, type RecEvidence, type RowRef } from './record'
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

/** The project's own checks' line as read (`e:checks`): which checks, and each one's result. */
export function checksReadItem(checks: RecEvidence[]): ReadItem | null {
  return checks.length ? { key: 'e:checks', tab: 'behaviour', id: 'code-checks', title: 'Code checks', hash: checksHash(checks) } : null
}

/** A behaviour's proof as the Evidence tab showed it on its row: its own, its screen's parts' and its facets'. */
function evidenceRowProof(r: CardRecord, b: RecBehaviour, facets: ReturnType<typeof facetEvidence>): RecEvidence[] {
  return [...new Map([...proofFor(r, b), ...facets.filter((f) => f.owner === b.id).flatMap((f) => f.items)].map((e) => [e.id, e])).values()]
}

/**
 * The hash the Evidence tab's row for a behaviour had (`e:<id>`), as it was read there before the tab joined Behaviour
 * (2026-12-18): the behaviour's words and its proof's results (a rerun that only went out of date did not change it).
 * Kept only so a mark made there carries over to the behaviour's row (readmarks.ts markOf); nothing marks it now.
 */
export function evidenceRowHash(r: CardRecord, b: RecBehaviour, facets = facetEvidence(r)): string {
  return contentHash([b.statement, ...evidenceRowProof(r, b, facets).map((e) => `${e.id}:${e.result}`).sort()])
}

/**
 * A Behaviour row's proof, shown when it opens (design.md section 18): its own proof, its screen's parts' and its
 * facets' (`facets`, the part that is not the behaviour's own), each once, the current first. `key` is the mark its row
 * on the Evidence tab had (`e:<id>`), null where the behaviour had no row there (one around the change). Null when the
 * record holds no such behaviour.
 */
export function rowEvidence(r: CardRecord, row: RowRef): { b: RecBehaviour; items: RecEvidence[]; facets: RecEvidence[]; key: string | null } | null {
  const b = behaviourFor(r, row)
  if (!b) return null
  const own = proofFor(r, b)
  const facets = facetEvidence(r).filter((f) => f.owner === b.id).flatMap((f) => f.items).filter((e) => !own.some((x) => x.id === e.id))
  const items = [...new Map([...own, ...facets].map((e) => [e.id, e])).values()]
    .sort((x, y) => Number(y.fresh) - Number(x.fresh) || (y.at ?? '').localeCompare(x.at ?? ''))
  return { b, items, facets, key: countsAsBehaviour(b) ? `e:${b.id}` : null }
}

/**
 * The Behaviour tab's rows as read (design.md section 28), in its order: one mark per row, covering the row, what is
 * folded into it and all the proof it shows (readmarks.ts behaviourReadItem), so a change to the proof un-reads it.
 * Each carries the mark its Evidence row had (`was`), so a row read there is read here (readmarks.ts markOf).
 */
export function behaviourReadItems(items: Criterion[], folded: Folded, r: CardRecord): ReadItem[] {
  const facets = facetEvidence(r)
  return items.map((c) => {
    const row = criterionRow(c)
    const ev = rowEvidence(r, row)
    const item = behaviourReadItem(c, r, foldPrint(folded.rows.get(rowKey(c))), foldWords(folded.rows.get(rowKey(c))), ev?.facets ?? [])
    return ev?.key ? { ...item, was: { key: ev.key, hash: evidenceRowHash(r, ev.b, facets) } } : item
  })
}

/**
 * The proof tied to no behaviour, as read (design.md section 28): each test or note of the change that fits no
 * behaviour (`u:<evidence id>`), and each facet's proof whose facet belongs to no behaviour (`u:<facet id>`). It had no
 * marks on the Evidence tab; now it is the one part of Behaviour outside a row, so a failure there is read, not missed.
 * The project's own checks are `e:checks` (checksReadItem), never here.
 */
export function untiedReadItems(r: CardRecord, scenarios: Via[] | null | undefined): ReadItem[] {
  const { other } = looseProof(r, scenarios)
  const loose = [...other].sort((a, b) => Number(b.result === 'fails') - Number(a.result === 'fails'))
  const item = (key: string, id: string, title: string, proof: RecEvidence[]): ReadItem => ({
    key, tab: 'behaviour', id, title,
    hash: contentHash([title, ...proof.map((e) => `${e.id}:${e.result}`).sort()]),
    seen: { words: title, proof: proofSeen(proof.map((e) => ({ title: e.title, result: e.result }))) }
  })
  return [
    ...loose.map((e) => item(`u:${e.id}`, e.id, plainText(e.title), [e])),
    ...facetEvidence(r).filter((f) => !f.owner).map((f) => item(`u:${f.facet.id}`, f.facet.id, behaviourTitle(f.facet), f.items))
  ]
}

/** Everything read on the Behaviour tab: the project's own checks' line, each behaviour's row, then each piece of proof
 * tied to no behaviour. */
export function behaviourTabReads(items: Criterion[], folded: Folded, r: CardRecord, scenarios: Via[] | null | undefined): ReadItem[] {
  const checks = checksReadItem(looseProof(r, scenarios).checks)
  return [...(checks ? [checks] : []), ...behaviourReadItems(items, folded, r), ...untiedReadItems(r, scenarios)]
}

/** The items a review leaves out of what stands before posting (design.md sections 28 and 32): the project's own checks
 * and the proof tied to no behaviour, as the Evidence tab's were. A review's failed tests are its findings. */
export const gatesReview = (i: Pick<ReadItem, 'key'>): boolean => i.key.startsWith('b:')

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
