// Read marks (design.md section 28): the person goes through a change piece by piece, marking each behaviour and each
// decision read, as GitHub marks a file Viewed. A mark holds a short hash of what was read; when the behaviour's words,
// its status or its proof change, or the decision's answer does, the mark no longer matches and the item is unread
// again ("changed since you read it"), but only where its meaning or its result changed: an AI writes the rows again
// each round, so words that were only reworded (a cheap AI check says, lib/flowmeaning.py), a step that got faster or
// only a little slower, or a passing test swapped for another passing one leave it read. Raising the PR (or posting a
// review) with items unread asks once first. How it's built's rows are read the same way (shared/builtread.ts), for
// progress only: they never hold anything up.
import { aboutCode } from './built'
import { behaviourFor, decisionsModel, followedOf, isProcess, proofFor, type CardRecord, type RecDecision, type RecEvidence, type RowRef } from './record'
import type { Criterion } from './behaviour'
import { outcomeOf } from './decided'

/** The person's marks on one card: item key to the hash of what they read. */
export type ReadMarks = Record<string, string>

/** Where an item is read: the Behaviour tab's rows (each behaviour with its proof, the project's own checks and the
 * proof tied to no behaviour, shared/evidence.ts), the Decisions tab's decided ones, or How it's built's rows and
 * choices (shared/builtread.ts). There is no Evidence tab (2026-12-18): its rows are Behaviour's. */
export type ReadTab = 'behaviour' | 'decisions' | 'built'

export interface ReadItem {
  /** `b:<behaviour id>`, `d:<decision id>`, `e:checks` (the project's own checks), `u:<id>` (proof tied to no
   * behaviour) or `h:<part>` (How it's built: `h:db`, `h:route:<id>` …): what the mark is kept under. */
  key: string
  tab: ReadTab
  /** The row's own id on the page (its data-entity or data-behaviour-id). */
  id: string
  /** What it says, in a line. */
  title: string
  /** A short hash of what the person reads on it. */
  hash: string
  /** What it says, kept with the mark, so a changed item can say what changed (whatChanged). */
  seen?: ReadSeen
  /** The mark the same behaviour's row had on the Evidence tab, before that tab joined Behaviour (2026-12-18): its key
   * (`e:<behaviour id>`) and the hash it has when what it showed is unchanged (shared/evidence.ts). A row with no mark
   * of its own whose Evidence mark still matches is read: marks carry over (markOf), and are kept as the row's own the
   * next time the card is open (carryMarks). */
  was?: { key: string; hash: string }
  /** The row's hash as it was before the proof shown under its facets joined it, where that differs: a row marked read
   * before then, whose Evidence mark still matches, is read (markOf). */
  legacy?: string
}

/**
 * What the person saw on an item when they marked it read, in words: kept by the engine with the mark (it never
 * decides read or not; the hash does), so a row that changed since can say what changed instead of only that it did.
 */
export interface ReadSeen {
  words?: string
  status?: string | null
  before?: string | null
  after?: string | null
  answer?: string | null
  why?: string | null
  followed?: string | null
  /** Each piece of proof: its title and result in words, and whether it was out of date. */
  proof?: { title: string; result: string; stale?: boolean }[]
  /** What is folded into the row (its facets), by what each says. */
  folded?: string[]
  /** The walkthrough's share of the row (its rules, contracts and cases for existing users), by what each says now.
   * How it's built's lists (the database's changes, everything people and clients touch) keep their lines here too. */
  rules?: string[]
  /** What a route or another change underneath does, in its line (How it's built). */
  does?: string | null
  /** A short hash of a route's request and response, before and after: that it changed is all a line can say. */
  contract?: string | null
  /** What else was weighed, for a choice made while building ("Rather than …"). */
  instead?: string | null
  /** Where a choice made while building is in the code (`path:line`). */
  code?: string[]
  /** A short hash of the diagrams in a part of How the parts fit together: that one changed is all a line can say. */
  diagram?: string | null
  /** Marked read with another item, by its key: an Evidence row marked with the Behaviour row whose proof it was,
   * before the two were one row (2026-12-18). Kept on such marks; nothing writes it now. */
  by?: string
}

/** The engine keeps a mark's words within a few kilobytes: long text is cut. */
const cut = (t: string | null | undefined, n = 400) => (t == null ? t ?? null : t.length > n ? `${t.slice(0, n - 1)}…` : t)

const STATUS_WORD: Record<string, string> = {
  proven: 'Proven', partly: 'Partly proven', stale: 'Out of date', failed: 'Fails', untested: 'Not proven', planned: 'Not proven'
}
const RESULT_WORD: Record<string, string> = { holds: 'passed', fails: 'failed', unsure: 'not settled' }

export type ReadState = 'unread' | 'read' | 'changed'

/** FNV-1a over the parts, joined so that ["ab", "c"] and ["a", "bc"] differ: 8 hex digits. */
export function contentHash(parts: (string | number | boolean | null | undefined)[]): string {
  const text = parts.map((p) => (p === null || p === undefined ? '' : String(p))).join('␟')
  let h = 0x811c9dc5
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return (h >>> 0).toString(16).padStart(8, '0')
}

/** How a Behaviour row names itself to the record: its id, else its words. */
export const criterionRow = (c: Pick<Criterion, 'id' | 'row' | 'text'>): RowRef => ({ id: c.id ?? '', kind: c.row ?? 'criterion', statement: c.text })

/**
 * A behaviour row as it is read: its words, its status, its before and after, each piece of proof with its result, and
 * what is folded into it (design.md section 18): its facets by their stable ids with what each says, and `fold`, the
 * walkthrough's share of it (fold.ts foldPrint). A facet or rule that changes reopens the row; one only reordered or
 * renumbered on the page does not. A row with nothing folded into it hashes as it always did.
 */
export function behaviourReadItem(c: Criterion, record: Pick<CardRecord, 'behaviours' | 'evidence'> | null, fold: string[] = [], foldWords: string[] = [],
  facetProof: RecEvidence[] = []): ReadItem {
  const rec = record ? behaviourFor(record, criterionRow(c)) : null
  // A screen's words, states and waits are inside its row: their results are its too (proofFor). So is the proof of
  // its facets shown under it (`facetProof`, shared/evidence.ts rowEvidence): one mark covers the row and all its proof.
  const own = rec && record ? proofFor(record, rec) : []
  const shown = [...own, ...facetProof.filter((e) => !own.some((x) => x.id === e.id))]
  const line = (e: RecEvidence) => `${e.id}:${e.result}:${e.fresh ? 1 : 0}`
  const proof = own.map(line).sort()
  const extra = shown.slice(own.length).map(line).sort()
  const id = c.id ?? `text-${contentHash([c.text])}`
  const facets = (c.facets ?? []).map((f) => {
    const x = record?.behaviours.find((b) => b.id === f.ref.id)
    return `${f.ref.id}|${x?.statement ?? f.ref.statement}|${x?.before ?? ''}|${x?.after ?? ''}`
  }).sort()
  const folded = [...facets, ...fold]
  const parts = [c.text, c.status, rec?.before, rec?.after, ...proof, ...[...c.scenarios].sort(), ...(folded.length ? ['folded', contentHash(folded)] : [])]
  // A row with no proof under its facets hashes as it always did, so its mark still matches.
  const hash = contentHash(extra.length ? [...parts, 'facet-proof', ...extra] : parts)
  return {
    key: `b:${id}`,
    tab: 'behaviour',
    id,
    title: c.text,
    hash,
    ...(extra.length ? { legacy: contentHash(parts) } : {}),
    seen: {
      words: cut(c.text)!, status: STATUS_WORD[c.status] ?? c.status, before: cut(rec?.before), after: cut(rec?.after),
      proof: proofSeen(shown),
      folded: (c.facets ?? []).map((f) => cut(record?.behaviours.find((b) => b.id === f.ref.id)?.statement ?? f.ref.statement, 200)!).slice(0, 20),
      ...(foldWords.length ? { rules: foldWords.map((w) => cut(w, 200)!).slice(0, 12) } : {})
    }
  }
}

/** Proof as the person reads it, for a mark: each piece's title and result in words. */
export function proofSeen(items: { title: string; result: string; fresh?: boolean }[]): ReadSeen['proof'] {
  return items.slice(0, 30).map((e) => ({ title: cut(e.title, 200)!, result: RESULT_WORD[e.result] ?? e.result, ...(e.fresh === false ? { stale: true } : {}) }))
}

/** A decided decision as it is read: what was asked, the answer, why, and whether it is followed. */
export function decisionReadItem(d: RecDecision, record: Pick<CardRecord, 'evidence'>): ReadItem {
  const f = followedOf(record, d)
  return {
    key: `d:${d.id}`, tab: 'decisions', id: d.id, title: outcomeOf(d) ? d.title : d.chosen ?? d.title, hash: contentHash([d.title, d.chosen, d.why, f?.state]),
    seen: { words: cut(d.title)!, answer: cut(d.chosen), why: cut(d.why), followed: f?.state ?? null }
  }
}

/** The decided decisions the Decisions tab lists, as read items; `hide` leaves out what the page shows elsewhere (a
 * review's triaged findings). Open ones are not read but answered: their count is the tab's own. Decisions about the
 * code are How it's built's (its choices made while building), read there for progress only, so they are not here. */
export function decisionReadItems(record: CardRecord, hide?: (d: RecDecision) => boolean): ReadItem[] {
  return decisionsModel(record).current.filter((e) => !hide?.(e.d) && (isProcess(e.d) || !aboutCode(e.d))).map((e) => decisionReadItem(e.d, record))
}

/** The marks' words, by item key (GET /api/tasks/<id>/read's `seen`); a mark made before they were kept has none. */
export type ReadSeenMap = Record<string, ReadSeen>

/**
 * Whether a row's words, rewritten since the person read them, still mean the same: a cheap AI check's verdict
 * (lib/flowmeaning.py, skills/same-meaning), kept by the engine under the pair's key (meaningPair). `change` says what
 * changed, in a short phrase, when `same` is false. `failed`: the check could not say, so the row says what changed
 * word by word, as without a verdict.
 */
export interface Meaning {
  same?: boolean
  change?: string | null
  failed?: boolean
  /** A walkthrough choice paired with an earlier answer is another item altogether (kind `choice` only). */
  other?: boolean
}

/** The verdicts kept on a card, by pair key (GET /api/tasks/<id>/read's `meaning`). */
export type MeaningMap = Record<string, Meaning>

/** POST /api/tasks/<id>/read/meaning's answer: the verdicts kept for the pairs asked about, and the keys still waiting
 * for the check the engine started. */
export interface MeaningAnswer {
  meaning: MeaningMap
  pending: string[]
}

export function toMeaningAnswer(raw: unknown): MeaningAnswer {
  const r = objOf(raw)
  return { meaning: toMeaning(r.meaning), pending: Array.isArray(r.pending) ? r.pending.filter((k): k is string => typeof k === 'string') : [] }
}

/** GET and POST /api/tasks/<id>/read's answer: every mark, what was seen with each where it was kept, and the meaning
 * check's verdicts (GET only, and only once there are any). */
export interface MarkSet {
  marks: ReadMarks
  seen: ReadSeenMap
  meaning?: MeaningMap
}

const objOf = (x: unknown) => (x && typeof x === 'object' && !Array.isArray(x) ? (x as Record<string, unknown>) : {})

/** The engine's answer as a MarkSet: an engine from before `seen` answers marks only, one from before the meaning
 * check no verdicts. */
export function toMarkSet(raw: unknown): MarkSet {
  const r = (raw && typeof raw === 'object' ? raw : {}) as { marks?: unknown; seen?: unknown; meaning?: unknown }
  return {
    marks: Object.fromEntries(Object.entries(objOf(r.marks)).filter(([, v]) => typeof v === 'string')) as ReadMarks,
    seen: Object.fromEntries(Object.entries(objOf(r.seen)).filter(([, v]) => v && typeof v === 'object' && !Array.isArray(v))) as ReadSeenMap,
    meaning: toMeaning(r.meaning)
  }
}

/** Verdicts as the engine keeps them, checked: anything that is not one is left out. */
export function toMeaning(raw: unknown): MeaningMap {
  return Object.fromEntries(Object.entries(objOf(raw)).flatMap(([k, v]): [string, Meaning][] => {
    const m = objOf(v)
    if (m.failed === true) return [[k, { failed: true }]]
    if (m.same === true) return [[k, { same: true }]]
    if (m.same === false && m.other === true) return [[k, { same: false, other: true }]]
    if (m.same === false && typeof m.change === 'string' && m.change.trim()) return [[k, { same: false, change: m.change.trim() }]]
    return []
  }))
}

// ------------------------------------------------------------------------------------------------ timings

/** A time in a row's words: "takes 0.3 s", ": 1.2 s" (lib/flowrecord.py writes a wait so), "800 ms", or "(not timed)". */
const TIMING = /(?:\s*\btakes\s+|\s*:\s*)?\b(\d+(?:\.\d+)?)\s?(ms|s|secs?|seconds?)\b|\s*\(?\bnot timed\b\)?/gi

/**
 * A row's words with the time taken out, and the time on its own in seconds (null where none is given, or it is "not
 * timed", which the engine writes as 0.0 s): a step timed again reads differently each round, and only a step that
 * got meaningfully slower is a change (slower).
 */
export function timing(text: string | null | undefined): { text: string; secs: number | null } {
  let secs: number | null = null
  const rest = (text ?? '').replace(TIMING, (_m, n?: string, unit?: string) => {
    if (n !== undefined && secs === null) secs = Number(n) / (unit?.toLowerCase() === 'ms' ? 1000 : 1)
    return ' '
  })
  return { text: rest.replace(/\s+/g, ' ').replace(/\s+([.,;:!?)])/g, '$1').replace(/[\s:,]+$/, '').trim(), secs: secs || null }
}

/**
 * Whether a step got meaningfully slower: it now takes a second or more where it took less, or, above half a second,
 * more than twice as long. Faster never counts, nor a time that comes or goes ("not timed"): a timing that wobbles
 * round to round (0.3 s, then 0.1 s) is not a change in what the step does.
 */
export function slower(then: number | null | undefined, now: number | null | undefined): boolean {
  if (!then || !now || now <= then) return false
  return (then < 1 && now >= 1) || (now > 0.5 && now > 2 * then)
}

const secs = (n: number) => `${n < 10 ? Number(n.toFixed(1)) : Math.round(n)} s`

// ------------------------------------------------------------------------------------------------ meaning

/** The words of a row a meaning check compares (`ReadSeen`'s text, timings taken out): the rest (status, proof, the
 * code's places, a diagram) is compared as it is. */
export interface MeaningWords {
  words?: string
  before?: string
  after?: string
  answer?: string
  why?: string
  does?: string
  instead?: string
  rules?: string[]
  folded?: string[]
}

const TEXT_FIELDS = ['words', 'before', 'after', 'answer', 'why', 'does', 'instead'] as const

/** A list's lines by their words, timings taken out: what each says, then and now, matched across a rewrite. */
const byWords = (xs: string[] | undefined) => new Map((xs ?? []).map((x) => [timing(x).text, x.trim()] as const).filter(([k]) => k))
const wordLines = (xs: string[] | undefined) => [...byWords(xs).keys()].sort()

/** A row's words as a meaning check reads them; `rules` only where the mark kept them (one from before has none). */
function meaningWords(s: ReadSeen, rules: boolean): MeaningWords {
  const out: MeaningWords = {}
  for (const k of TEXT_FIELDS) {
    const t = timing(s[k]).text
    if (t) out[k] = t
  }
  const r = rules ? wordLines(s.rules) : []
  const f = wordLines(s.folded)
  if (r.length) out.rules = r
  if (f.length) out.folded = f
  return out
}

/** One row whose words changed since it was read, as the meaning check is asked about it: its key (a hash of both
 * sides), where it is, and its words then and now. */
export interface MeaningAsk {
  key: string
  /** Where the row is; `choice`: a walkthrough risk or point against the answer the person gave it in other words. */
  kind: ReadTab | 'choice'
  was: MeaningWords
  now: MeaningWords
}

/** A row's words then and now, and the key its verdict is kept under; null when they read the same (timings aside). */
export function meaningPair(was: ReadSeen, now: ReadSeen): Pick<MeaningAsk, 'key' | 'was' | 'now'> | null {
  const a = meaningWords(was, Boolean(was.rules))
  const b = meaningWords(now, Boolean(was.rules))
  const json = JSON.stringify([a, b])
  if (JSON.stringify(a) === JSON.stringify(b)) return null
  return { key: contentHash(['meaning', json]) + contentHash([json, 'meaning']), was: a, now: b }
}

/** The verdict on a row's words, when the check gave one it could stand by. */
function verdictOn(pair: { key: string } | null, meaning: MeaningMap | null | undefined): Meaning | null {
  const v = pair ? meaning?.[pair.key] : undefined
  return v && !v.failed && (v.same === true || (v.same === false && Boolean(v.change))) ? v : null
}

/**
 * The rows whose words changed since the person read them and that no check has a verdict on yet: what the meaning
 * check is asked about (the app asks once per pair; POST /api/tasks/<id>/read/meaning). A row read as it is now, or
 * marked before Flow kept the words, is not asked about.
 */
export function meaningAsks(items: Pick<ReadItem, 'key' | 'hash' | 'seen' | 'tab' | 'was' | 'legacy'>[], marks: ReadMarks | null | undefined, seen: ReadSeenMap | null | undefined,
  meaning: MeaningMap | null | undefined): MeaningAsk[] {
  const out = new Map<string, MeaningAsk>()
  for (const i of items) {
    const m = markOf(marks, i)
    const was = seen?.[i.key]
    if (m === undefined || m === i.hash || !was || !i.seen) continue
    const pair = meaningPair(was, i.seen)
    if (pair && !meaning?.[pair.key] && !out.has(pair.key)) out.set(pair.key, { ...pair, kind: i.tab })
  }
  return [...out.values()]
}

const quote = (t: string) => `“${t.length > 90 ? `${t.slice(0, 89)}…` : t}”`

/**
 * What changed on an item since the person read it, one short line each, from what they saw then (`was`) and what it
 * says now. Only what changes its meaning or its result is said (design.md section 28):
 * - Its words (and before and after, a decision's answer and why, How it's built's lines), timings taken out: where the
 *   meaning check has a verdict (`meaning`), nothing when they mean the same, else its one phrase of what changed;
 *   without one yet (or when it failed), what changed word by word.
 * - A time in its words only when the step got meaningfully slower (slower).
 * - Its proof only by results: one that changed, went out of date, or is new and not passing; proof that failed and
 *   is gone; all of it gone. A passing test swapped or renamed for another passing one says nothing.
 * Empty when nothing they read is kept (`was` missing) or nothing of that differs (it changed underneath, as a test
 * rerun with the same result can, or only in words that mean the same).
 */
export function whatChanged(was: ReadSeen | undefined, now: ReadSeen | undefined, meaning?: MeaningMap | null): string[] {
  if (!was || !now) return []
  const out: string[] = []
  const pair = meaningPair(was, now)
  const verdict = verdictOn(pair, meaning)
  // Word by word only when the check could not say: with a verdict, its phrase says it all (or nothing, when the
  // meaning is the same); while the verdict is still to come, nothing yet, so a row only reworded never reads
  // "Reworded. It said …" first and then goes quiet once the check says it means the same.
  // (`meaning` given with no entry for the pair: asked, not answered yet. No `meaning` at all: a caller without the
  // check, which says it word by word.)
  const pending = Boolean(pair) && meaning != null && !meaning[pair!.key]
  const words = Boolean(pair) && !verdict && !pending
  const same = (a: string | null | undefined, b: string | null | undefined) => (a ?? '').trim() === (b ?? '').trim()
  const sameWords = (a: string | null | undefined, b: string | null | undefined) => timing(a).text === timing(b).text
  if (verdict && !verdict.same) out.push(verdict.change!)
  if (words && !sameWords(was.words, now.words) && was.words) out.push(`Reworded. It said ${quote(was.words)}`)
  // A status is news only when what the row rests on changed (it went out of date: the engine says so only then), or
  // its result did; coming back from out of date to what it was read as is not.
  if (!same(was.status, now.status) && was.status && now.status && was.status !== STATUS_WORD.stale) out.push(`${was.status} then, ${now.status.toLowerCase()} now`)
  if (words && !sameWords(was.before, now.before)) out.push(was.before ? `Before was ${quote(was.before)}` : 'Says what it did before now')
  if (words && !sameWords(was.after, now.after)) out.push(was.after ? `After was ${quote(was.after)}` : 'Says what it does now')
  for (const k of ['words', 'before', 'after'] as const) {
    const a = timing(was[k])
    const b = timing(now[k])
    if (slower(a.secs, b.secs)) out.push(`Slower: ${secs(b.secs!)} now, ${secs(a.secs!)} then`)
  }
  if (words && !sameWords(was.answer, now.answer)) out.push(was.answer ? `The answer was ${quote(was.answer)}` : 'Answered since')
  if (words && !sameWords(was.why, now.why) && was.why) out.push(`Why was ${quote(was.why)}`)
  // Whether the code follows a decision, in words (record.ts FollowedState); one not checked yet says nothing.
  const followedLine: Record<string, string> = {
    followed: 'Now followed in the code', not_followed: 'Now not followed in the code', broken: 'Now not followed in the code',
    stale: 'Not checked against the latest code yet'
  }
  if (!same(was.followed, now.followed) && now.followed && followedLine[now.followed]) out.push(followedLine[now.followed])
  if (words && !sameWords(was.does, now.does) && (was.does || now.does)) out.push(was.does ? `What it does was ${quote(was.does)}` : 'Says what it does now')
  // A contract or a diagram by its normalised text (builtread.ts): a hash kept before Flow normalised it is not
  // compared with one after, so laying it out again never reads as a change.
  if (comparable(was.contract, now.contract) && was.contract !== now.contract) out.push('Its request or response changed')
  if (comparable(was.diagram, now.diagram) && was.diagram !== now.diagram) out.push('The diagram changed')
  if (words && !sameWords(was.instead, now.instead) && was.instead) out.push(`Rather than ${quote(was.instead)} then`)
  // Where a choice is in the code, by what stands there (the engine's key per place): a line that only moved says
  // nothing; code that changed says which file. A mark kept before Flow kept it, or before the keys, has nothing to
  // compare, so it says nothing.
  out.push(...codeChanged(was.code, now.code))
  out.push(...proofChanged(was.proof ?? [], now.proof ?? []))
  const was2 = new Set(wordLines(was.folded))
  const now2 = new Set(wordLines(now.folded))
  const added = [...now2].filter((x) => !was2.has(x)).length
  const gone = [...was2].filter((x) => !now2.has(x)).length
  if (words && (added || gone)) out.push([added && `${added} more under it`, gone && `${gone} no longer under it`].filter(Boolean).join(', '))
  out.push(...slowerLines(was.folded, now.folded))
  // What the walkthrough says under the row, as a later round rewrote it. A mark kept before Flow kept these words has
  // nothing to compare, so it says nothing rather than everything.
  if (was.rules) out.push(...slowerLines(was.rules, now.rules))
  if (was.rules && words) {
    const then3 = byWords(was.rules)
    const now3 = byWords(now.rules)
    const lines = [
      ...[...now3].filter(([k]) => !then3.has(k)).map(([, x]) => `Now: ${x}`),
      ...[...then3].filter(([k]) => !now3.has(k)).map(([, x]) => `No longer: ${x}`)
    ]
    out.push(...lines.slice(0, 4))
    if (lines.length > 4) out.push(`And ${lines.length - 4} more under it`)
  }
  return out
}

/** Two hashes of a contract or a diagram are compared only when both are of normalised text (`n:`) or neither is. */
const comparable = (a: string | null | undefined, b: string | null | undefined): boolean =>
  Boolean(a && b) && a!.startsWith('n:') === b!.startsWith('n:')

/** A code place as kept with a mark: the engine's key (`path#hash`), or, before keys, its `path:line`. */
const keyed = (x: string) => /#[0-9a-f]{8}$|#gone$/.test(x)

/**
 * What changed in the code a choice names, by the engine's keys (lib/flowcarry.py code_ref_key): "The code at
 * api/export.ts changed" for each file whose code there changed, or "No longer points at …" when one went. Nothing for
 * a line that only moved (its key is the same), nor when either side is not keyed (nothing to compare).
 */
function codeChanged(was: string[] | undefined, now: string[] | undefined): string[] {
  if (!was || !now || !was.every(keyed) || !now.every(keyed)) return []
  const file = (x: string) => x.replace(/#[^#]*$/, '')
  const then = new Set(was)
  const thenFiles = new Set(was.map(file))
  const nowFiles = new Set(now.map(file))
  const differs = [...new Set(now.filter((x) => !then.has(x)).map(file))]
  const changed = differs.filter((f) => thenFiles.has(f))
  const added = differs.filter((f) => !thenFiles.has(f))
  const gone = [...thenFiles].filter((f) => !nowFiles.has(f))
  return [...changed.map((f) => `The code at ${f} changed`), ...added.map((f) => `Now points at ${f}`), ...gone.map((f) => `No longer points at ${f}`)]
}

/**
 * What changed in a row's proof, by results only: a piece whose result changed or that went out of date, a new one
 * that is not passing (any new one where there was none), a failing one gone, and all of it gone. A test swapped or
 * renamed for another that also passes says nothing: what the row promises is proven as it was.
 */
function proofChanged(was: NonNullable<ReadSeen['proof']>, now: NonNullable<ReadSeen['proof']>): string[] {
  if (was.length && !now.length) return ['No proof shows it any more']
  const out: string[] = []
  const then = new Map(was.map((p) => [p.title, p]))
  const nowProof = new Map(now.map((p) => [p.title, p]))
  for (const [title, p] of nowProof) {
    const old = then.get(title)
    if (!old) {
      if (!was.length || p.result !== 'passed') out.push(`New proof: ${quote(title)}, ${p.result}`)
      else if (p.stale) out.push(`${quote(title)} is out of date now`)
    } else if (old.result !== p.result) out.push(`${quote(title)} ${old.result} then, ${p.result} now`)
    else if (!old.stale && p.stale) out.push(`${quote(title)} is out of date now`)
  }
  for (const [title, p] of then) if (!nowProof.has(title) && p.result !== 'passed') out.push(`No longer shown by ${quote(title)}, which ${p.result === 'failed' ? 'failed' : 'was not settled'}`)
  return out
}

/** The lines under a row (or folded into it) that got meaningfully slower, matched by their words without the time. */
function slowerLines(was: string[] | undefined, now: string[] | undefined): string[] {
  const then = new Map((was ?? []).map((x) => timing(x)).filter((t) => t.secs).map((t) => [t.text, t.secs!]))
  return (now ?? []).map((x) => timing(x)).flatMap((t) => (slower(then.get(t.text), t.secs) ? [`Slower: ${quote(t.text)} ${secs(t.secs!)} now, ${secs(then.get(t.text)!)} then`] : []))
}

/**
 * Read, unread, or changed since it was read. With the marks' words (`seen`), a row whose mark no longer matches says
 * "changed" only where the person would see a difference (whatChanged): one that differs only underneath stays read,
 * and one marked before Flow kept the words is unread again, as nothing can say what changed, and
 * a line saying so would only be noise (2026-12-14). An item that keeps no words (a code check) is changed as its hash says.
 */
/**
 * The mark an item holds: its own, else, for a behaviour's row, the mark its Evidence row had (`was`), carried over when
 * that still matches what the row showed there (2026-12-18, when the Evidence tab joined Behaviour). A row read only
 * on Evidence is read: there it showed the same claim and the same proof the row shows now. A row of its own mark
 * goes by that mark; one marked before the proof under its facets joined its hash (`legacy`) is read when its Evidence
 * mark, which held that proof, still matches. Read as the row's own hash, so a proof that changes after it un-reads it.
 */
export function markOf(marks: ReadMarks | null | undefined, item: Pick<ReadItem, 'key' | 'hash' | 'was' | 'legacy'>): string | undefined {
  const m = marks?.[item.key]
  const carried = Boolean(item.was) && marks?.[item.was!.key] === item.was!.hash
  return carried && (m === undefined || (item.legacy !== undefined && m === item.legacy)) ? item.hash : m
}

/**
 * The marks to keep for rows read by a mark carried over (markOf): each as the row's own, with what it shows now, so
 * that from then on a change says what changed. Nothing for a row already holding its own mark as it is now.
 */
export function carryMarks(items: Pick<ReadItem, 'key' | 'hash' | 'seen' | 'was' | 'legacy'>[], marks: ReadMarks | null | undefined): MarkChange[] {
  if (!marks) return []
  return items.filter((i) => i.was && marks[i.key] !== i.hash && markOf(marks, i) === i.hash)
    .map((i) => ({ key: i.key, hash: i.hash, seen: i.seen ?? null }))
}

export function readState(marks: ReadMarks | null | undefined, item: Pick<ReadItem, 'key' | 'hash' | 'seen' | 'was' | 'legacy'>, seen?: ReadSeenMap | null,
  meaning?: MeaningMap | null): ReadState {
  const m = markOf(marks, item)
  if (m === undefined) return 'unread'
  if (m === item.hash) return 'read'
  if (!seen || !item.seen) return 'changed'
  const was = seen[item.key]
  if (!was) return 'unread'
  return whatChanged(was, item.seen, meaning).length ? 'changed' : 'read'
}

/** One mark to set (`hash`) or take off (null), with what was seen (ReadItem.seen). */
export interface MarkChange {
  key: string
  hash: string | null
  seen: ReadSeen | null
}

/**
 * The marks a click on an item's Mark read changes: its own. Unmarked, the Evidence mark it carried over (`was`) comes
 * off too, so the row is unread as the person asked, and stays so (markOf would read it as read again).
 */
export function linkedMarks(item: Pick<ReadItem, 'key' | 'hash' | 'seen' | 'was'>, read: boolean, marks: ReadMarks): MarkChange[] {
  const own: MarkChange = { key: item.key, hash: read ? item.hash : null, seen: read ? item.seen ?? null : null }
  const was = !read && item.was && item.was.key !== item.key && marks[item.was.key] !== undefined ? [{ key: item.was.key, hash: null, seen: null }] : []
  return [own, ...was]
}

export interface ReadProgress {
  total: number
  read: number
  /** In page order: what Next unread goes through. Changed ones are unread again. */
  unread: ReadItem[]
  changed: number
}

export function readProgress(items: ReadItem[], marks: ReadMarks | null | undefined, seen?: ReadSeenMap | null, meaning?: MeaningMap | null): ReadProgress {
  const unread = items.filter((i) => readState(marks, i, seen, meaning) !== 'read')
  return { total: items.length, read: items.length - unread.length, unread, changed: unread.filter((i) => readState(marks, i, seen, meaning) === 'changed').length }
}

/** "4 of 9 read", "All 9 read". */
export function progressLine(p: Pick<ReadProgress, 'total' | 'read'>): string {
  return p.total > 0 && p.read === p.total ? `All ${p.total} read` : `${p.read} of ${p.total} read`
}

/** The next unread item after `after` (its key), wrapping round; the first when nothing is given or it is not found. */
export function nextUnread(p: Pick<ReadProgress, 'unread'>, order: ReadItem[], after?: string | null): ReadItem | null {
  if (!p.unread.length) return null
  const unread = new Set(p.unread.map((i) => i.key))
  const at = after ? order.findIndex((i) => i.key === after) : -1
  for (let k = 1; k <= order.length; k++) {
    const i = order[(at + k + order.length) % order.length]
    if (unread.has(i.key)) return i
  }
  return p.unread[0]
}

/** Behaviour's fold of proven rows (design.md section 18): "17 more, proven · 14 unread", "All 20 proven, all read";
 * `unread` null while the read marks are not known, when the label says nothing about reading. */
export function provenFoldLabel(n: number, more: boolean, unread: number | null): string {
  const base = more ? `${n} more, proven` : `All ${n} proven`
  if (unread == null) return base
  return unread > 0 ? `${base} · ${unread} unread` : `${base}, all read`
}

/** The Next panel's quiet line while something is unread, "5 not read yet": null when everything is read. Never a
 * gate: nothing waits on it (design.md section 28). */
export function unreadNote(n: number): string | null {
  return n > 0 ? `${n} not read yet` : null
}
