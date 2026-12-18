// The proof on the Behaviour tab (design.md sections 18 and 19), where the Evidence tab's list now lives (2026-12-18):
// each behaviour with what proves it in its row, and, only when there is any, the proof tied to no behaviour in a fold
// of its own. Behaviour shows behaviours only (0.4.3): the project's own checks (its lint, formatting, types, build and
// test suite as the test pass ran them, the engine's `check`) and an older record's CI checks are left out of it, its
// out-of-date line and its read counts. GitHub's checks are in the pull request sheet. Each row is read
// (shared/readmarks.ts): its mark keeps a fingerprint of its proof's results, so a new round of a review clears only
// the rows whose results changed.
import { behaviourReadItem, contentHash, criterionRow, proofSeen, type ReadItem } from './readmarks'
import { foldPrint, foldWords, rowKey, type Folded } from './fold'
import type { Criterion } from './behaviour'
import { behaviourFor, behaviourTitle, countsAsBehaviour, facetEvidence, looseEvidence, proofFor, type CardRecord, type RecBehaviour, type RecEvidence, type RowRef } from './record'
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

/** The proof no behaviour claims that Behaviour shows: a test of the change that fits no behaviour, a note about the
 * whole change. The project's own checks are left out (isCodeCheck): Behaviour shows behaviours only. */
export function looseProof(r: Pick<CardRecord, 'behaviours' | 'decisions' | 'evidence'>, scenarios: Via[] | null | undefined): RecEvidence[] {
  return looseEvidence(r).filter((e) => !isCodeCheck(e, scenarios))
}

/** A row of "All N tests Flow ran" that is one of the project's own checks, by what the engine reads it as
 * (lib/flowrecord.py project_check): run as a suite or a command, and named or run as one. Left out of the list. */
export function isCheckRow(r: { via: string | null; name: string; did?: string | null }): boolean {
  return CHECK_VIA.has(r.via ?? '') && PROJECT_CHECK.test(plainText([r.name, r.did ?? ''].join(' ')))
}

// ------------------------------------------------------------------------------------------------ reading the list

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
 * The project's own checks are not read at all: Behaviour leaves them out.
 */
export function untiedReadItems(r: CardRecord, scenarios: Via[] | null | undefined): ReadItem[] {
  const loose = [...looseProof(r, scenarios)].sort((a, b) => Number(b.result === 'fails') - Number(a.result === 'fails'))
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

/** Everything read on the Behaviour tab: each behaviour's row, then each piece of proof tied to no behaviour. */
export function behaviourTabReads(items: Criterion[], folded: Folded, r: CardRecord, scenarios: Via[] | null | undefined): ReadItem[] {
  return [...behaviourReadItems(items, folded, r), ...untiedReadItems(r, scenarios)]
}

/** The items a review leaves out of what stands before posting (design.md sections 28 and 32): the proof tied to no
 * behaviour, as the Evidence tab's was. A review's failed tests are its findings. */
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
