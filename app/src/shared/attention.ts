// What of a card's decisions needs the person (design.md section 19, 0.5.1; app/docs/shapes-decisions.md). Every
// decision is kept, but only what needs the person is listed: a made choice is shown again only when the change does
// not follow it, it conflicts with another, or it was made without the person and a different answer would change
// what someone sees or be costly to undo. Each decision is in one place: a finding's call with its finding, a fault
// phrased as a choice nowhere (it is its finding or broken row), a decision the running app breaks on that Doesn't work
// row, a note under Notes. The engine sorts them (`record.attention`, lib/flowattention.py); for a record without it
// (an older engine, a stored card, the app's own derived record) the same rules run here, minus what needs the engine:
// no faults, no folding, no model verdicts. No Node, no DOM: unit-tested.
import { decisionsModel, followedOf, isBuild, isProcess, searchWords, whoLabel, type CardRecord, type DecisionEntry, type RecDecision, type Role } from './record'
import type { Restated, TaskStatus } from './types'
import { toRestated } from './also'
import { openOf, withoutOpen } from './open'

/** Why a made choice is worth a second look: not followed (W1), a live conflict (W2), made without the person and it
 * matters (W3), or Flow set aside a serious finding in its fix rounds (W3'). */
export type LookWhy = 'not_followed' | 'conflict' | 'unasked' | 'set_aside'
const WHYS: LookWhy[] = ['not_followed', 'conflict', 'unasked', 'set_aside']

/** One item of Worth a second look, as the engine gives it. */
export interface LookItem {
  id: string
  why: LookWhy
  /** The decisions it conflicts with. */
  with: string[]
  /** What a different answer would change, in the person's words (the second look's `effect`). */
  effect: string | null
  /** False while the second look has not judged it yet: shown, leaning towards showing. */
  judged: boolean
  /** Where it applies: the Behaviour page's rows, and the code (`path:line`). */
  rows: string[]
  code: string[]
}

/** `record.attention`, read. */
export interface Attention {
  look: LookItem[]
  rest: string[]
  notes: string[]
  faults: string[]
}

type O = Record<string, unknown>
const obj = (v: unknown): O => (v && typeof v === 'object' && !Array.isArray(v) ? (v as O) : {})
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : [])
const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : '')
const strs = (v: unknown): string[] => arr(v).map(str).filter(Boolean)

/** The engine's `record.attention` (version 1), or null when it gave none or a shape this app does not know. */
export function toAttention(v: unknown): Attention | null {
  const o = obj(v)
  if (o.v !== 1) return null
  const look = arr(o.look).map(obj).flatMap((x): LookItem[] => {
    const id = str(x.id)
    if (!id || !WHYS.includes(x.why as LookWhy)) return []
    const where = obj(x.where)
    return [{ id, why: x.why as LookWhy, with: strs(x.with), effect: str(x.effect) || null, judged: x.judged !== false, rows: strs(where.rows), code: strs(where.code) }]
  })
  return { look, rest: strs(obj(o.rest).ids), notes: strs(o.notes), faults: arr(o.faults).map((f) => str(obj(f).id)).filter(Boolean) }
}

/** A Worth-a-second-look row: the decision, and why it is there. */
export interface LookEntry extends Omit<LookItem, 'id'> {
  e: DecisionEntry
}

export interface AttentionView {
  /** Needs your answer, of the record's own: open decisions, without a finding's (it is a Findings row). */
  open: DecisionEntry[]
  /** Needs your answer too: each decision in a live conflict, settled there (never also worth a second look). */
  conflicts: LookEntry[]
  /** Worth a second look. */
  look: LookEntry[]
  /** The rest of the made choices, newest first: the one line's record. */
  rest: DecisionEntry[]
  /** Notes (about the work, or about Flow itself): only under Notes, never counted. */
  notes: DecisionEntry[]
  /** How many of the rest nothing has shown running yet (or the code outran). */
  unseen: number
  /** Sorted here, without the engine's roles and verdicts. */
  derived: boolean
}

/** What the record holds about the card that the rules read, from its status. */
export interface AttentionContext {
  /** The card's finding keys: a decision about one is that finding's call. */
  findings: ReadonlySet<string>
  /** Each finding's severity, by key. */
  severity: ReadonlyMap<string, string>
  /** The decisions a Doesn't work row shows (`row.against`): there, not in Worth a second look. */
  against: ReadonlySet<string>
  /** The findings still listed to decide (the Findings rows, the open list's): a call on one is shown with it. */
  open: ReadonlySet<string>
  /** The decisions the open list says are in a conflict that waits on the person: under Needs your answer. */
  conflicts: ReadonlySet<string>
}

/** The context from a card's status: its findings, its fix rounds' ledger, its review's triage, and the Behaviour
 * page's broken rows. */
export function attentionContext(s: Partial<Pick<TaskStatus, 'findings' | 'run' | 'triage' | 'open'>> & { record?: unknown } | null | undefined): AttentionContext {
  const findings = new Set<string>()
  const severity = new Map<string, string>()
  const add = (key: unknown, sev?: unknown) => {
    const k = str(key)
    if (!k) return
    findings.add(k)
    if (str(sev) && !severity.has(k)) severity.set(k, str(sev).toLowerCase())
  }
  for (const f of s?.findings?.open ?? []) add(f.key, f.severity)
  for (const f of arr(s?.findings?.folded)) add(obj(f).key, obj(f).severity)
  for (const l of s?.run?.loop?.ledger ?? []) add(l.key, l.severity)
  for (const k of s?.triage?.undecided ?? []) add(k)
  for (const d of s?.triage?.decisions ?? []) add(d.key)
  const page = obj(obj(s?.record).page)
  const against = new Set(arr(page.broken).flatMap((r) => strs(obj(r).against)))
  const listed = (openOf(s)?.items ?? []).filter((i) => i.kind === 'finding').map((i) => i.key)
  const open = new Set([...(s?.findings?.open ?? []).map((f) => f.key), ...(s?.triage?.undecided ?? []), ...listed])
  const conflicts = new Set((openOf(s)?.items ?? []).filter((i) => i.kind === 'conflict' && i.needs).map((i) => i.decision ?? i.key.split('|')[0]))
  return { findings, severity, against, open, conflicts }
}

const REVIEW_CALLS = new Set(['triage', 'review_fix_loop', 'followup'])
const SET_ASIDE = /\b(defer|deferred|reject|rejected|out[ _-]of[ _-]scope)\b/i

/**
 * What a decision is: the engine's `role`, or for a record without one, the rules lib/flowattention.py applies that
 * need nothing but the record. A finding's call (triage, the fix rounds, a follow-up, the plan's review, a discussion
 * point on a finding) lives with its finding; an answer to a walkthrough risk or point with that risk or point; a
 * note (about the work, a discussion's "note", a remark about Flow itself) under Notes.
 */
export function roleOf(d: RecDecision, findings: ReadonlySet<string>): Role {
  if (d.role) return d.role
  if (REVIEW_CALLS.has(d.source ?? '') || d.source === 'plan_review') return 'finding'
  if (d.subject && findings.has(d.subject)) return 'finding'
  if (/^(risk|raise|fault):/.test(d.subject ?? '') || /^(Risk|Raise|Fault): /.test(d.title)) return 'answer'
  if (isProcess(d) || (d.source === 'discuss' && /^note$/i.test(d.chosen ?? ''))) return 'note'
  // A remark about Flow itself, kept before notes were: nothing it is about, nothing it expects, and Flow named.
  if (d.source === 'recorded' && !d.about.length && !d.expect?.length && /\bFlow\b/.test(d.title)) return 'note'
  return 'choice'
}

/** Kept as it is by the person (Keep it, Fine as is), while it still says what it said then. */
export const isAccepted = (d: Pick<RecDecision, 'accepted' | 'key'>): boolean =>
  Boolean(d.accepted) && (!d.accepted!.key || !d.key || d.accepted!.key === d.key)

/** Whether a choice, made without the person, is one they may keep or change (not a conflict or a failure). */
export const answerable = (why: LookWhy): boolean => why === 'unasked' || why === 'set_aside'

const newest = (a: DecisionEntry, b: DecisionEntry) => (b.d.at ?? '').localeCompare(a.d.at ?? '')
const notSeen = (r: Pick<CardRecord, 'evidence'>, d: RecDecision) => {
  const st = followedOf(r, d)?.state
  return st === 'unseen' || st === 'stale'
}

/** The groups for the Decisions view (build) or the Findings tab (review). */
export function attentionOf(record: CardRecord, ctx: AttentionContext, kind: 'build' | 'review'): AttentionView {
  const m = decisionsModel(record)
  const byId = new Map(m.current.map((e) => [e.d.id, e]))
  const given = toAttention(record.attention)
  const role = (d: RecDecision) => roleOf(d, ctx.findings)
  const open = m.open.filter((e) => role(e.d) !== 'finding' && role(e.d) !== 'fault')
  const look: LookEntry[] = []
  const conflicts: LookEntry[] = []
  const rest: DecisionEntry[] = []
  const notes: DecisionEntry[] = []
  const placed = new Set<string>()
  const toLook = (e: DecisionEntry, item: Omit<LookItem, 'id'>) => {
    placed.add(e.d.id)
    // A conflict waits on the person's answer: only under Needs your answer, never also worth a second look.
    if (item.why === 'conflict') conflicts.push({ ...item, e })
    // Kept as it is: an answer, so it leaves the second look for the record.
    else if (answerable(item.why) && isAccepted(e.d)) rest.push(e)
    else look.push({ ...item, e })
  }
  // A decision on a Doesn't work row (`row.against`) is said there, once: never in the record's line as well.
  const toRest = (e: DecisionEntry) => {
    placed.add(e.d.id)
    if (!ctx.against.has(e.d.id)) rest.push(e)
  }
  // What the open list says is a conflict waiting on the person is one, whatever the record placed it as.
  for (const e of m.current) if (ctx.conflicts.has(e.d.id) && !placed.has(e.d.id))
    toLook(e, { why: 'conflict', with: e.conflicts.map((c) => (typeof c === 'string' ? c : c.id)), effect: null, judged: true, rows: [], code: e.d.code ?? [] })
  if (given) {
    const faults = new Set(given.faults)
    for (const x of given.look) {
      const e = byId.get(x.id)
      // A failure a Doesn't work row shows is said there, once (`row.against`); a finding set aside that is listed to
      // decide again is its Findings row.
      if (!e || placed.has(x.id) || (x.why === 'not_followed' && ctx.against.has(x.id)) || faults.has(x.id)) continue
      if (x.why === 'set_aside' && ctx.open.has(e.d.subject ?? e.d.id)) placed.add(x.id)
      else toLook(e, x)
    }
    for (const id of given.rest) {
      const e = byId.get(id)
      if (e && !placed.has(id)) toRest(e)
    }
    for (const id of given.notes) {
      const e = byId.get(id)
      if (e && !placed.has(id)) (placed.add(id), notes.push(e))
    }
    for (const id of faults) placed.add(id)
  }
  // What the engine did not place (a record without attention, or a decision recorded since it was built): the rules
  // that need nothing but the record.
  for (const e of m.current) {
    if (placed.has(e.d.id)) continue
    const why = derivedWhy(record, e, ctx, kind)
    const r = role(e.d)
    if (why) toLook(e, { why, with: why === 'conflict' ? e.conflicts.map((c) => (typeof c === 'string' ? c : c.id)) : [], effect: e.d.judged?.effect ?? null,
      judged: why !== 'unasked' || Boolean(e.d.judged), rows: [], code: e.d.code ?? [] })
    else if (r === 'note') notes.push(e)
    else if (r === 'choice' || r === 'answer' || (kind === 'build' && settledCall(e.d, ctx))) toRest(e)
  }
  rest.sort(newest)
  notes.sort(newest)
  return { open, conflicts, look, rest, notes, unseen: rest.filter((e) => notSeen(record, e.d)).length, derived: !given }
}

/** A finding the person settled on their own change (Fix it, Won’t fix, a note): no Findings row lists it any more,
 * so their call is on the record to look up. The fix rounds' own calls stay in their ledger, the plan review's with
 * the plan, and a review's triage on its Findings tab. */
const settledCall = (d: RecDecision, ctx: AttentionContext): boolean =>
  roleOf(d, ctx.findings) === 'finding' && d.who !== 'claude' && !['review_fix_loop', 'followup', 'plan_review', 'triage'].includes(d.source ?? '') && !ctx.open.has(d.subject ?? d.id)

/** Why a decision the engine did not sort is worth a second look, by the rules that need only the record (section 6
 * of the design): a failure only where it rests on what the decision itself said would show (never a walkthrough's or
 * a deviation's borrowed state), a live conflict, a serious finding set aside, and a deviation (a choice Flow made
 * while building that changes what people see), not judged. */
function derivedWhy(record: CardRecord, e: DecisionEntry, ctx: AttentionContext, kind: 'build' | 'review'): LookWhy | null {
  const d = e.d
  const r = roleOf(d, ctx.findings)
  if (r === 'choice' && !ctx.against.has(d.id) && d.source !== 'walkthrough' && d.source !== 'deviation' && followedOf(record, d)?.state === 'not_followed') return 'not_followed'
  if ((r === 'choice' || r === 'answer') && e.conflicts.length) return 'conflict'
  if (kind === 'build' && d.source === 'review_fix_loop' && SET_ASIDE.test(d.chosen ?? '') && ctx.severity.get(d.subject ?? d.id) === 'high' && !ctx.open.has(d.subject ?? d.id)) return 'set_aside'
  if (r === 'choice' && d.who === 'claude' && d.source === 'deviation' && !isBuild(d)) return 'unasked'
  return null
}

/** Whether a choice was the PR author's (a review's walkthrough infers them), not Flow's. */
export const byAuthor = (d: Pick<RecDecision, 'chosenBy' | 'who' | 'source'>, kind: 'build' | 'review'): boolean =>
  d.chosenBy === 'author' || (kind === 'review' && d.who === 'claude' && d.source === 'walkthrough')

/** The one chip a Worth-a-second-look row carries: why it is there. */
export function reasonLabel(l: Pick<LookEntry, 'why' | 'e'>, kind: 'build' | 'review'): string {
  switch (l.why) {
    case 'not_followed':
      return 'Not followed'
    case 'conflict':
      return 'Conflicts with another decision'
    case 'set_aside':
      return 'Flow set this aside'
    default:
      return byAuthor(l.e.d, kind) ? 'The author chose this' : 'Flow chose this'
  }
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

/** The one line for the rest: "9 choices on record · 4 not seen running yet"; null when there is nothing in it. */
export function recordLine(v: Pick<AttentionView, 'rest' | 'notes' | 'unseen'>): string | null {
  if (!v.rest.length && !v.notes.length) return null
  const lead = v.rest.length ? `${plural(v.rest.length, 'choice')} on record` : 'Notes on record'
  return v.unseen ? `${lead} · ${v.unseen} not seen running yet` : lead
}

/** Every kind of row on Decisions that shows a decision where it is, apart from the record's one line: the decisions
 * made after the build (under their own label), a fault's answer (its folded row, FaultRow.tsx), the walkthrough's
 * choices answered on the page (kept where they were while the list is up, behaviour/ToDecide.tsx) and the plan's
 * questions answered on the card while it plans (PlanAnswerRow.tsx, shared/planquestions.ts). A new kind of row that
 * shows an answer in place is added here, and the view must then say which decisions it shows: the type asks for every
 * kind, and the guard test covers each (tests/unit/attention.test.ts). */
export const IN_PLACE = ['changes', 'faults', 'choices', 'questions'] as const
/** The ids of the decisions each kind of row shows in place. */
export type InPlace = Record<(typeof IN_PLACE)[number], readonly string[]>

/** The record's line without the decisions shown in place (IN_PLACE): each shows once, so none is in the line as well
 * while its row shows it. */
export function recordApart(v: AttentionView, record: Pick<CardRecord, 'evidence'>, shown: InPlace): AttentionView {
  const ids = new Set(IN_PLACE.flatMap((k) => shown[k]))
  const rest = v.rest.filter((e) => !ids.has(e.d.id))
  return rest.length === v.rest.length ? v : { ...v, rest, unseen: rest.filter((e) => notSeen(record, e.d)).length }
}

/** The record's filters, as its buttons say them. */
export type RecordFilter = 'all' | 'flow' | 'yours' | 'unseen' | 'notes'
export const RECORD_FILTERS: { id: RecordFilter; label: string }[] = [
  { id: 'all', label: 'All' }, { id: 'flow', label: 'Flow’s' }, { id: 'yours', label: 'Yours' }, { id: 'unseen', label: 'Not seen yet' }, { id: 'notes', label: 'Notes' }
]

/** The record as the one line opens it: by filter, then every word of the search in what was asked, chosen, why, who
 * chose it, or a decision folded into it (searchRecord's matching). */
export function recordEntries(record: Pick<CardRecord, 'evidence'>, v: Pick<AttentionView, 'rest' | 'notes'>, filter: RecordFilter, query: string): DecisionEntry[] {
  const pool = filter === 'notes' ? v.notes
    : filter === 'flow' ? v.rest.filter((e) => e.d.who === 'claude')
      : filter === 'yours' ? v.rest.filter((e) => e.d.who === 'user' || e.d.who === 'claude-recommended')
        : filter === 'unseen' ? v.rest.filter((e) => notSeen(record, e.d)) : v.rest
  const words = searchWords(query)
  if (!words.length) return pool
  return pool.filter((e) => {
    const d = e.d
    const text = [d.title, d.chosen, d.why, whoLabel(d), ...(d.also ?? []).flatMap((a) => [a.question, a.chosen, a.why])].filter(Boolean).join(' ').toLowerCase()
    return words.every((w) => text.includes(w))
  })
}

/** Every decision id the view shows, with the decisions folded into each: the guard that none is in two places. */
export function shownIds(v: AttentionView): string[] {
  const ids = (e: DecisionEntry) => [e.d.id, ...(e.d.also ?? []).map((a) => a.id)]
  return [...v.open, ...v.conflicts.map((l) => l.e), ...v.look.map((l) => l.e), ...v.rest].flatMap(ids)
}

/** The card's status with a choice kept as it is (Keep it, Fine as is), as the engine will show it: laid over at the
 * click, so the row moves out of Worth a second look in the same frame. Unchanged once the decision is kept. */
export function withKept(s: TaskStatus, id: string, key: string | null, at = new Date().toISOString()): TaskStatus {
  const rec = obj((s as { record?: unknown }).record)
  const ds = arr(rec.decisions)
  const i = ds.findIndex((d) => obj(d).id === id)
  if (i < 0 || obj(ds[i]).accepted) return s
  const decisions = ds.map((d, j) => (j === i ? { ...obj(d), accepted: { at, key } } : d))
  return { ...s, record: { ...rec, decisions } } as TaskStatus
}

// ------------------------------------------------------------------------------------------------ faults to answer

/** A fault the walkthrough marked that no failure showed and no point worth raising is at (the open list's `fault`
 * items, 0.5.1): under Needs your answer, answered as a decision on a build or a finding on a review. */
export interface FaultItem {
  key: string
  /** What goes wrong, in a user's words. */
  title: string
  /** More of what goes wrong, when the title alone does not say it; null when it does. */
  detail: string | null
  /** Where it is in the code (`path:line`). */
  refs: string[]
  ask: 'decision' | 'finding'
  /** What the walkthrough raises that is the same problem (another fault, a risk, a point), folded under it by the
   * engine: the row says so, and one answer settles them all. Absent when nothing is. */
  choices?: Restated[]
}

/** The answers a fault takes: on a build, a fix Flow makes, or nothing; on a review, a comment for the author, or
 * nothing (lib/flowrecord.py CHANGE_CHOICES "Fault"). The first acts. */
export const FAULT_ANSWERS: Record<FaultItem['ask'], [string, string]> = { decision: ['Raise it', 'Drop it'], finding: ['Comment on it', 'Drop it'] }

/** The off-page faults the engine placed (`record.attention.off_page`), by key. */
function offPage(record: unknown): Map<string, { title: string; detail: string | null; refs: string[]; of: string | null; covers: { choices?: Restated[] } }> {
  const att = obj(obj(record).attention)
  return new Map(arr(att.off_page).map(obj).filter((o) => str(o.key)).map((o) => [str(o.key), { title: str(o.title), detail: str(o.detail) || null, refs: strs(o.refs), of: str(o.fault_of) || null, covers: withRestated(o.choices) }]))
}

/** The items a row of the record says it covers, as `{choices}`, or nothing when it covers none. */
function withRestated(v: unknown): { choices?: Restated[] } {
  const choices = toRestated(v)
  return choices.length ? { choices } : {}
}

/** Every item an answer on the record answers: the one it was given on, and those its row said it also covers. */
const answeredBy = (d: O): string[] => [str(d.subject), ...toRestated(d.covers).map((c) => c.id)].filter(Boolean)

/** The current answers on the record, by each item they answer, the newest winning. */
const currentAnswers = (record: unknown): Map<string, O> =>
  new Map(arr(obj(record).decisions).map(obj).filter((d) => d.chosen != null && !d.superseded_by).flatMap((d) => answeredBy(d).map((k): [string, O] => [k, d])))

/** The faults that need the person's answer now: the open list's `fault` items; without an open list (an older
 * engine's status, the demo data), the engine's own `record.attention` (an off-page fault with nothing at its place,
 * that `needs` lists and no current decision answers). */
export function faultsOf(s: Partial<Pick<TaskStatus, 'open'>> & { record?: unknown } | null | undefined, kind: 'build' | 'review'): FaultItem[] {
  const off = offPage(s?.record)
  const o = openOf(s)
  if (o) return o.items.filter((i) => i.kind === 'fault' && i.needs && i.tab === 'decisions').map((i) => {
    const p = off.get(i.key)
    return { key: i.key, title: i.title, detail: i.detail ?? p?.detail ?? null, refs: i.refs ?? p?.refs ?? [], ask: i.ask ?? (kind === 'review' ? 'finding' : 'decision'), ...p?.covers }
  })
  const needs = new Set(strs(obj(obj(s?.record).attention).needs))
  const answered = currentAnswers(s?.record)
  return [...off].filter(([k, p]) => p.of === null && needs.has(k) && !answered.has(k))
    .map(([key, p]) => ({ key, title: p.title, detail: p.detail, refs: p.refs, ask: kind === 'review' ? 'finding' : 'decision', ...p.covers }))
}

/** The faults already answered, each with its answer (the record's current decision under its key): their rows stay
 * where they were, folded, saying it, with Change (renderer/src/decideFold.ts). The engine's off-page faults
 * (`record.attention.off_page`), as faultsOf reads them, less those that need an answer now. `also`: the answers its
 * folded items were given on their own, which its row stands for too. */
export function faultsAnswered(s: Partial<Pick<TaskStatus, 'open'>> & { record?: unknown } | null | undefined, kind: 'build' | 'review'): (FaultItem & { chosen: string; answer: string; also?: string[] })[] {
  const current = currentAnswers(s?.record)
  const needs = new Set(faultsOf(s, kind).map((f) => f.key))
  return [...offPage(s?.record)].filter(([k, p]) => p.of === null && current.has(k) && !needs.has(k))
    .map(([key, p]) => {
      const answer = str(current.get(key)!.id)
      const also = [...new Set((p.covers.choices ?? []).map((c) => str(current.get(c.id)?.id)).filter((id) => id && id !== answer))]
      return { key, title: p.title, detail: p.detail, refs: p.refs, ask: kind === 'review' ? 'finding' : 'decision', ...p.covers, chosen: str(current.get(key)!.chosen),
        answer, ...(also.length ? { also } : {}) }
    })
}

/** What a fault's folded row says it was answered (FAULT_ANSWERS), as a finding's row says its decision. */
export const FAULT_ANSWERED: Record<string, string> = { 'Raise it': 'Raised', 'Comment on it': 'Your comment', 'Drop it': 'Dropped' }

/** What needs the person on Decisions that only the record says, for a status with no open list (the open list counts
 * them itself): the faults to answer and the decisions in a conflict, each one row. */
export function recordOnlyNeeds(record: CardRecord | null | undefined, s: Partial<Pick<TaskStatus, 'findings' | 'run' | 'triage' | 'open'>> & { record?: unknown } | null | undefined,
  kind: 'build' | 'review'): { faults: number; conflicts: number } {
  if (!record || openOf(s)) return { faults: 0, conflicts: 0 }
  return { faults: faultsOf(s, kind).length, conflicts: attentionOf(record, attentionContext(s), kind).conflicts.length }
}

/** What answering a fault records (POST /api/decisions, intent `record.decision`): "Fault: <title>" under its key, with
 * what its row said it also covers. */
export function faultRequest(task: string, f: FaultItem, chosen: string): { task: string; question: string; options: string[]; chosen: string; subject: string; covers?: Restated[] } {
  return { task, question: `Fault: ${f.title}`, options: [...FAULT_ANSWERS[f.ask]], chosen, subject: f.key, ...(f.choices?.length ? { covers: f.choices } : {}) }
}

/** The card's status with a fault answered, as the engine will show it: laid over at the click, so the row folds to
 * its answer in the same frame and the tab's count drops with it; answered again (Change), the new answer takes the
 * place of the one before, on what its row covers (`covers`) too. Unchanged once the engine shows it. */
export function withFaultAnswered(s: TaskStatus, key: string, chosen: string, title: string, at = new Date().toISOString(), covers: Restated[] = []): TaskStatus {
  let out = withoutOpen(s, (i) => i.kind === 'fault' && i.key === key)
  const rec = obj((out as { record?: unknown }).record)
  const ds = arr(rec.decisions)
  const was = currentAnswers(rec).get(key)
  if (Object.keys(rec).length && was?.chosen !== chosen) {
    const items = new Set([key, ...covers.map((c) => c.id)])
    // On the record at once: the answer the engine is recording, so the view that derives its faults has it too.
    const id = was ? `fault-answer:${key}@${at}` : `fault-answer:${key}`
    const d = { id, subject: key, question: `Fault: ${title}`, chosen, options: [], who: 'user', at, source: 'recorded', role: 'answer', kind: 'process',
      about: [], conflicts: [], status: 'current', ...(was ? { supersedes: was.id } : {}), ...(covers.length ? { covers } : {}) }
    // Replaced once every item it answered has the newer answer (lib/flowrecord.py build_decisions).
    const replaced = (x: O) => x.chosen != null && !x.superseded_by && answeredBy(x).length > 0 && answeredBy(x).every((k) => items.has(k))
    const kept = ds.map((x) => (replaced(obj(x)) ? { ...obj(x), superseded_by: id } : x))
    out = { ...out, record: { ...rec, decisions: [...kept, d] } } as TaskStatus
  }
  return out
}

// ------------------------------------------------------------------------------------------------ where a choice applies

/** The current decisions about a Behaviour row, a broken row's `against` first; a finding's call, a fault and a note
 * are not choices, so they are left out (the finding shows on the row as itself). */
export function rowChoices(record: Pick<CardRecord, 'decisions'>, row: { items: string[]; findings: string[]; decisions: string[]; against: string[] }): { d: RecDecision; against: boolean }[] {
  const items = new Set(row.items)
  const against = new Set(row.against)
  const findings = new Set(row.findings)
  const current = record.decisions.filter((d) => !d.superseded_by && d.chosen !== null && ['choice', 'answer'].includes(roleOf(d, findings)))
  const about = current.filter((d) => against.has(d.id) || row.decisions.includes(d.id) || d.about.some((a) => items.has(a)))
  return about.map((d) => ({ d, against: against.has(d.id) })).sort((a, b) => Number(b.against) - Number(a.against))
}

const NONE = new Set<string>()

/** The current choices whose code is at a place in a file: within the lines open, or near them. */
export function codeChoices(decisions: RecDecision[], path: string, line: number | null, end: number | null): RecDecision[] {
  const near = 15
  return decisions.filter((d) => !d.superseded_by && d.chosen !== null && roleOf(d, NONE) === 'choice' && (d.code ?? []).some((ref) => {
    const m = /^(?:[\w.-]+:)?([^:\s]+):(\d+)(?:-(\d+))?$/.exec(ref.trim())
    if (!m || !(m[1] === path || m[1].endsWith(`/${path}`) || path.endsWith(`/${m[1]}`))) return false
    if (line == null) return true
    const from = Number(m[2])
    const to = m[3] ? Number(m[3]) : from
    return to >= line - near && from <= (end ?? line) + near
  }))
}
