// Read marks (design.md section 28): the person goes through a change piece by piece, marking each behaviour and each
// decision read, as GitHub marks a file Viewed. A mark holds a short hash of what was read; when the behaviour's words,
// its status or its proof change, or the decision's answer does, the mark no longer matches and the item is unread
// again ("changed since you read it"). Raising the PR (or posting a review) with items unread asks once first. How
// it's built's rows are read the same way (shared/builtread.ts), for progress only: they never hold anything up.
import { aboutCode } from './built'
import { behaviourFor, decisionsModel, followedOf, isProcess, proofFor, type CardRecord, type RecDecision, type RowRef } from './record'
import type { Criterion } from './behaviour'
import { outcomeOf } from './decided'

/** The person's marks on one card: item key to the hash of what they read. */
export type ReadMarks = Record<string, string>

/** Where an item is read: the Behaviour tab's rows, the Decisions tab's decided ones, the Evidence tab's rows
 * (shared/evidence.ts), or How it's built's rows and choices (shared/builtread.ts). */
export type ReadTab = 'behaviour' | 'decisions' | 'evidence' | 'built'

export interface ReadItem {
  /** `b:<behaviour id>`, `d:<decision id>`, `e:<behaviour id>` (`e:checks`) or `h:<part>` (How it's built: `h:db`,
   * `h:route:<id>` …): what the mark is kept under. */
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
  /** What is read with it: a Behaviour row's proof, shown in the row, is the Evidence tab's row for the same behaviour
   * (shared/evidence.ts withEvidenceReads). Marking it read marks those read too (linkedMarks). */
  also?: Pick<ReadItem, 'key' | 'hash' | 'seen'>[]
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
  /** Marked read with another item, by its key (a Behaviour row whose proof it is): taking that one's mark off takes
   * this one's off too. Absent on a mark the person made on the item itself. */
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
export function behaviourReadItem(c: Criterion, record: Pick<CardRecord, 'behaviours' | 'evidence'> | null, fold: string[] = [], foldWords: string[] = []): ReadItem {
  const rec = record ? behaviourFor(record, criterionRow(c)) : null
  // A screen's words, states and waits are inside its row: their results are its too (proofFor).
  const shown = rec && record ? proofFor(record, rec) : []
  const proof = shown.map((e) => `${e.id}:${e.result}:${e.fresh ? 1 : 0}`).sort()
  const id = c.id ?? `text-${contentHash([c.text])}`
  const facets = (c.facets ?? []).map((f) => {
    const x = record?.behaviours.find((b) => b.id === f.ref.id)
    return `${f.ref.id}|${x?.statement ?? f.ref.statement}|${x?.before ?? ''}|${x?.after ?? ''}`
  }).sort()
  const folded = [...facets, ...fold]
  return {
    key: `b:${id}`,
    tab: 'behaviour',
    id,
    title: c.text,
    hash: contentHash([c.text, c.status, rec?.before, rec?.after, ...proof, ...[...c.scenarios].sort(), ...(folded.length ? ['folded', contentHash(folded)] : [])]),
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

/** GET and POST /api/tasks/<id>/read's answer: every mark, and what was seen with each where it was kept. */
export interface MarkSet {
  marks: ReadMarks
  seen: ReadSeenMap
}

/** The engine's answer as a MarkSet: an engine from before `seen` answers marks only. */
export function toMarkSet(raw: unknown): MarkSet {
  const r = (raw && typeof raw === 'object' ? raw : {}) as { marks?: unknown; seen?: unknown }
  const obj = (x: unknown) => (x && typeof x === 'object' && !Array.isArray(x) ? (x as Record<string, unknown>) : {})
  return {
    marks: Object.fromEntries(Object.entries(obj(r.marks)).filter(([, v]) => typeof v === 'string')) as ReadMarks,
    seen: Object.fromEntries(Object.entries(obj(r.seen)).filter(([, v]) => v && typeof v === 'object' && !Array.isArray(v))) as ReadSeenMap
  }
}

const quote = (t: string) => `“${t.length > 90 ? `${t.slice(0, 89)}…` : t}”`

/**
 * What changed on an item since the person read it, one short line each, from what they saw then (`was`) and what it
 * says now. Empty when nothing they read is kept (`was` missing) or nothing in words differs (it changed underneath,
 * as a test rerun with the same result can).
 */
export function whatChanged(was: ReadSeen | undefined, now: ReadSeen | undefined): string[] {
  if (!was || !now) return []
  const out: string[] = []
  const same = (a: string | null | undefined, b: string | null | undefined) => (a ?? '').trim() === (b ?? '').trim()
  if (!same(was.words, now.words) && was.words) out.push(`Reworded. It said ${quote(was.words)}`)
  if (!same(was.status, now.status) && was.status && now.status) out.push(`${was.status} then, ${now.status.toLowerCase()} now`)
  if (!same(was.before, now.before)) out.push(was.before ? `Before was ${quote(was.before)}` : 'Says what it did before now')
  if (!same(was.after, now.after)) out.push(was.after ? `After was ${quote(was.after)}` : 'Says what it does now')
  if (!same(was.answer, now.answer)) out.push(was.answer ? `The answer was ${quote(was.answer)}` : 'Answered since')
  if (!same(was.why, now.why) && was.why) out.push(`Why was ${quote(was.why)}`)
  if (!same(was.followed, now.followed) && now.followed) out.push(`Now ${now.followed === 'followed' ? 'followed in the code' : now.followed === 'broken' ? 'not followed in the code' : now.followed}`)
  if (!same(was.does, now.does) && (was.does || now.does)) out.push(was.does ? `What it does was ${quote(was.does)}` : 'Says what it does now')
  if (was.contract && now.contract && was.contract !== now.contract) out.push('Its request or response changed')
  if (was.diagram && now.diagram && was.diagram !== now.diagram) out.push('The diagram changed')
  if (!same(was.instead, now.instead) && was.instead) out.push(`Rather than ${quote(was.instead)} then`)
  // Where a choice is in the code: a mark kept before Flow kept it has nothing to compare, so it says nothing.
  if (was.code && now.code && was.code.join(', ') !== now.code.join(', '))
    out.push(`The code moved: ${was.code.join(', ') || 'nowhere'} → ${now.code.join(', ') || 'nowhere'}`)
  const then = new Map((was.proof ?? []).map((p) => [p.title, p]))
  const nowProof = new Map((now.proof ?? []).map((p) => [p.title, p]))
  for (const [title, p] of nowProof) {
    const old = then.get(title)
    if (!old) out.push(`New proof: ${quote(title)}, ${p.result}`)
    else if (old.result !== p.result) out.push(`${quote(title)} ${old.result} then, ${p.result} now`)
    else if (!old.stale && p.stale) out.push(`${quote(title)} is out of date now`)
  }
  for (const title of then.keys()) if (!nowProof.has(title)) out.push(`No longer shown by ${quote(title)}`)
  const was2 = new Set(was.folded ?? [])
  const now2 = new Set(now.folded ?? [])
  const added = [...now2].filter((x) => !was2.has(x)).length
  const gone = [...was2].filter((x) => !now2.has(x)).length
  if (added || gone) out.push([added && `${added} more under it`, gone && `${gone} no longer under it`].filter(Boolean).join(', '))
  // What the walkthrough says under the row, as a later round rewrote it. A mark kept before Flow kept these words has
  // nothing to compare, so it says nothing rather than everything.
  if (was.rules) {
    const then3 = new Set(was.rules.map((x) => x.trim()))
    const now3 = new Set((now.rules ?? []).map((x) => x.trim()))
    const lines = [
      ...[...now3].filter((x) => !then3.has(x)).map((x) => `Now: ${x}`),
      ...[...then3].filter((x) => !now3.has(x)).map((x) => `No longer: ${x}`)
    ]
    out.push(...lines.slice(0, 4))
    if (lines.length > 4) out.push(`And ${lines.length - 4} more under it`)
  }
  return out
}

/**
 * Read, unread, or changed since it was read. With the marks' words (`seen`), a row whose mark no longer matches says
 * "changed" only where the person would see a difference (whatChanged): one that differs only underneath stays read,
 * and one marked before Flow kept the words is unread again, as nothing can say what changed, and
 * a line saying so would only be noise (2026-12-14). An item that keeps no words (a code check) is changed as its hash says.
 */
export function readState(marks: ReadMarks | null | undefined, item: Pick<ReadItem, 'key' | 'hash' | 'seen'>, seen?: ReadSeenMap | null): ReadState {
  const m = marks?.[item.key]
  if (m === undefined) return 'unread'
  if (m === item.hash) return 'read'
  if (!seen || !item.seen) return 'changed'
  const was = seen[item.key]
  if (!was) return 'unread'
  return whatChanged(was, item.seen).length ? 'changed' : 'read'
}

/** One mark to set (`hash`) or take off (null), with what was seen (ReadItem.seen). */
export interface MarkChange {
  key: string
  hash: string | null
  seen: ReadSeen | null
}

/**
 * The marks a click on an item's Mark read changes: its own, and those of what is read with it (`also`). Marked read,
 * each of those not read yet is marked too, saying by what (`seen.by`); one already read stays as the person left it.
 * Unmarked, only those its own mark put there come off: proof the person marked read on its own stays read.
 */
export function linkedMarks(item: Pick<ReadItem, 'key' | 'hash' | 'seen' | 'also'>, read: boolean, marks: ReadMarks, seen?: ReadSeenMap | null): MarkChange[] {
  const own: MarkChange = { key: item.key, hash: read ? item.hash : null, seen: read ? item.seen ?? null : null }
  const also = (item.also ?? []).filter((x) => x.key !== item.key && (read ? readState(marks, x, seen) !== 'read' : seen?.[x.key]?.by === item.key))
  return [own, ...also.map((x) => ({ key: x.key, hash: read ? x.hash : null, seen: read ? { ...(x.seen ?? {}), by: item.key } : null }))]
}

export interface ReadProgress {
  total: number
  read: number
  /** In page order: what Next unread goes through. Changed ones are unread again. */
  unread: ReadItem[]
  changed: number
}

export function readProgress(items: ReadItem[], marks: ReadMarks | null | undefined, seen?: ReadSeenMap | null): ReadProgress {
  const unread = items.filter((i) => readState(marks, i, seen) !== 'read')
  return { total: items.length, read: items.length - unread.length, unread, changed: unread.filter((i) => readState(marks, i, seen) === 'changed').length }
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

/** What the Next panel says before the PR is raised, or a review posted: null when everything is read. */
export function unreadNote(n: number, before: 'pr' | 'post'): string | null {
  if (n <= 0) return null
  return `Read through ${n} more before ${before === 'pr' ? 'opening the pull request' : 'posting your review'}`
}

/** The soft gate's question: null when nothing is left to read. */
export function unreadAsk(n: number, before: 'pr' | 'post'): { title: string; action: string } | null {
  if (n <= 0) return null
  return { title: `${n === 1 ? '1 item' : `${n} items`} not read yet`, action: before === 'pr' ? 'Open it anyway' : 'Post anyway' }
}
