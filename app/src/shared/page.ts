// The evidence-led Behaviour page (0.5.0, issue #85): the record's `page` (lib/flowpage.py, app/docs/shapes-page.md
// `record.page`), read tolerantly. The engine builds every row from what was seen running (a test's case, or what the
// person saw); the model only wrote captions. This file reads that shape, never builds a row of its own: the strip's
// counts are the groups' lengths, so they can never disagree with the page, and the pane reads everything it shows from
// here, so a click opens an item at once with nothing to fetch.
//
// Behaviour shows only what was seen (the person's decision, 2026-12-19): seen working, doesn't work, never seen
// running (the change's own parts no test exercised), and one line for the existing behaviour that still works. What
// was only read in the code (security, edge cases, conventions) stays on Findings (reviews) or Decisions (builds); a
// finding that a seen failure also shows is decided on its broken row here, and those tabs leave it out
// (`claimed_findings`), so no item is in two places.
import { contentHash } from './readmarks'
import type { Exchange } from './types'

/** The page shapes this app reads. A newer engine's page it cannot read falls back to the old view (Behaviour.tsx). */
export const PAGE_V = 1

export type ObsResult = 'works' | 'broken' | 'waits' | 'skipped' | 'couldnt'

/** One picture of what was seen: a screenshot, a request and its answer, a command's output, or a video's poster. */
export interface PageFrame {
  kind: 'shot' | 'exchange' | 'output' | 'poster'
  /** Task-relative path (test-shots/T1-2-page1.png), for a shot, an output or a poster. */
  src: string | null
  exchange: Exchange | null
  caption: string
  /** The observation it belongs to. */
  obs: string
}

/** What one case of a test, or the person, saw: the unit the page is built from. */
export interface PageObservation {
  id: string
  scenario: string | null
  case: string | null
  source: 'test' | 'you'
  kind: 'change' | 'existing'
  result: ObsResult
  /** What must hold. */
  what: string
  /** What was seen. */
  caption: string
  expected: string | null
  frames: PageFrame[]
  video: string | null
  step: { name: string; ms: number | null } | null
  input: string | null
  items: string[]
  parts: string[]
  finding: string | null
  at: string | null
  fresh: boolean
  older: boolean
}

export interface PageRow {
  key: string
  group: 'working' | 'broken'
  title: string
  seen: string
  expected: string | null
  obs: string[]
  frames: PageFrame[]
  items: string[]
  findings: string[]
  decisions: string[]
  fresh: boolean
  older: boolean
  parts: string[]
}

export type UnseenWhy = 'read_in_code' | 'not_tested' | 'waits_on_you' | 'couldnt_run' | 'skipped' | 'code_not_run'

export interface PageUnseen {
  key: string
  title: string
  why: UnseenWhy
  /** What the change's own description says of it is a defect, and no failure shows it: listed first. */
  fault: boolean
  items: string[]
  refs: string[]
  action: 'show' | 'retest' | 'step' | null
  /** The scenario it waits on (the person's step, a case that couldn't run), where it is one. */
  scenario: string | null
}

export interface PageDetail {
  kind: string | null
  title: string
  before: string | null
  after: string | null
  why: string | null
  refs: string[]
  decisions: string[]
}

export interface PagePart {
  key: string
  name: string
  file: string | null
  function: string | null
  by: string[]
}

export interface Page {
  v: number
  headline: string | null
  action: { row: string; frames: PageFrame[]; video: string | null; broken: boolean } | null
  working: PageRow[]
  broken: PageRow[]
  unseen: PageUnseen[]
  unchanged: { works: number; broken: number; items: string[] }
  parts: { how: 'ran' | 'aimed' | null; total: number; seen: number; items: PagePart[] }
  observations: Record<string, PageObservation>
  detail: Record<string, PageDetail>
  /** The findings a broken row decides: Findings and Decisions leave them out (shared/findings.ts, rungate.ts). */
  claimed: string[]
}

type O = Record<string, unknown>
const obj = (v: unknown): O => (v && typeof v === 'object' && !Array.isArray(v) ? (v as O) : {})
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : [])
const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : typeof v === 'number' ? String(v) : '')
const strOrNull = (v: unknown): string | null => str(v) || null
const strs = (v: unknown): string[] => arr(v).map(str).filter(Boolean)
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null)
const oneOf = <T extends string>(v: unknown, all: readonly T[], fallback: T): T => (all.includes(v as T) ? (v as T) : fallback)

const RESULTS = ['works', 'broken', 'waits', 'skipped', 'couldnt'] as const
const WHYS = ['read_in_code', 'not_tested', 'waits_on_you', 'couldnt_run', 'skipped', 'code_not_run'] as const

function toExchange(v: unknown): Exchange | null {
  const o = obj(v)
  const request = str(o.request)
  if (!request) return null
  return { kind: o.kind === 'cli' ? 'cli' : 'http', request, response: typeof o.response === 'string' ? o.response : '',
    ...(typeof o.status === 'number' && Number.isInteger(o.status) ? { status: o.status } : {}) }
}

/** A frame the page can draw: a picture with a path, or an exchange with its request. Anything else is dropped. */
function toFrame(v: unknown, obs = ''): PageFrame | null {
  const o = obj(v)
  const kind = oneOf(o.kind, ['shot', 'exchange', 'output', 'poster'] as const, 'shot')
  const exchange = kind === 'exchange' ? toExchange(o.exchange) : null
  const src = kind === 'exchange' ? null : safePath(o.src)
  if (kind === 'exchange' ? !exchange : !src) return null
  return { kind, src, exchange, caption: str(o.caption), obs: str(o.obs) || obs }
}

/** A task-relative path, never one that climbs out of the task folder or is absolute. */
function safePath(v: unknown): string | null {
  const p = str(v)
  if (!p || p.startsWith('/') || p.split('/').includes('..') || /^[a-z]+:/i.test(p)) return null
  return p
}

function toObservation(id: string, v: unknown): PageObservation | null {
  const o = obj(v)
  if (!id) return null
  const step = obj(o.step)
  const result = oneOf(o.result, RESULTS, 'couldnt')
  return {
    id,
    scenario: strOrNull(o.scenario),
    case: strOrNull(o.case),
    source: o.source === 'you' ? 'you' : 'test',
    kind: o.kind === 'existing' ? 'existing' : 'change',
    result,
    what: str(o.what),
    caption: str(o.caption) || str(o.what),
    expected: strOrNull(o.expected),
    frames: arr(o.frames).map((f) => toFrame(f, id)).filter((f): f is PageFrame => f !== null),
    video: safePath(o.video),
    step: str(step.name) ? { name: str(step.name), ms: num(step.ms) } : null,
    input: strOrNull(o.input),
    items: strs(o.items),
    parts: strs(o.parts),
    finding: strOrNull(o.finding),
    at: strOrNull(o.at),
    fresh: o.fresh !== false,
    older: o.older === true || o.fresh === false
  }
}

function toRow(v: unknown, group: 'working' | 'broken'): PageRow | null {
  const o = obj(v)
  const key = str(o.key)
  const title = str(o.title)
  if (!key || !title) return null
  return {
    key, group, title,
    seen: str(o.seen),
    expected: group === 'broken' ? strOrNull(o.expected) : null,
    obs: strs(o.obs),
    frames: arr(o.frames).map((f) => toFrame(f)).filter((f): f is PageFrame => f !== null),
    items: strs(o.items),
    findings: strs(o.findings),
    decisions: strs(o.decisions),
    fresh: o.fresh !== false,
    older: o.older === true || o.fresh === false,
    parts: strs(o.parts)
  }
}

/** A line of "Never seen running". One that is a finding read only in the code is not: it is Findings' (or Decisions'),
 * and the page leaves it out even if an engine sends it (the person's decision, 2026-12-19). A walkthrough item whose
 * own words state a defect (`fault`) is, listed first. */
function toUnseen(v: unknown): PageUnseen | null {
  const o = obj(v)
  const key = str(o.key)
  const title = str(o.title)
  if (!key || !title || str(o.finding)) return null
  return {
    key, title,
    why: oneOf(o.why, WHYS, 'not_tested'),
    fault: o.fault === true,
    items: strs(o.items),
    refs: strs(o.refs),
    action: oneOf(o.action, ['show', 'retest', 'step'] as const, null as never) ?? null,
    scenario: strOrNull(o.scenario)
  }
}

function toDetail(v: unknown): PageDetail {
  const o = obj(v)
  return { kind: strOrNull(o.kind), title: str(o.title), before: strOrNull(o.before), after: strOrNull(o.after), why: strOrNull(o.why),
    refs: strs(o.refs), decisions: strs(o.decisions) }
}

const unique = <T extends { key: string }>(xs: T[]): T[] => {
  const seen = new Set<string>()
  return xs.filter((x) => !seen.has(x.key) && Boolean(seen.add(x.key)))
}

/**
 * The record's `page`, or null: absent (an engine before 0.5.0, a stored record from before it), not an object, or a
 * version this app cannot read. Rows with no key or title, frames with nothing to draw and unknown values are dropped;
 * a row's observations that the page does not carry are left out of it, and a row with none left is not a row (a row
 * exists only for something seen).
 */
export function toPage(raw: unknown): Page | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const o = raw as O
  const v = num(o.v)
  if (v === null || v < 1 || Math.floor(v) > PAGE_V) return null
  const observations: Record<string, PageObservation> = {}
  for (const [id, x] of Object.entries(obj(o.observations))) {
    const ob = toObservation(id, x)
    if (ob) observations[id] = ob
  }
  const seenRow = (r: PageRow | null): r is PageRow => {
    if (!r) return false
    r.obs = r.obs.filter((id) => observations[id])
    return r.obs.length > 0
  }
  const working = unique(arr(o.working).map((x) => toRow(x, 'working')).filter(seenRow))
  const broken = unique(arr(o.broken).map((x) => toRow(x, 'broken')).filter(seenRow))
  const unseen = unique(arr(obj(o.unseen).items).map(toUnseen).filter((x): x is PageUnseen => x !== null))
    .sort((a, b) => Number(b.fault) - Number(a.fault))
  const un = obj(o.unchanged)
  const unchangedItems = strs(un.items).filter((id) => observations[id])
  const act = obj(o.action)
  const rowKeys = new Set([...working, ...broken].map((r) => r.key))
  const action = str(act.row) && rowKeys.has(str(act.row))
    ? { row: str(act.row), frames: arr(act.frames).map((f) => toFrame(f)).filter((f): f is PageFrame => f !== null), video: safePath(act.video),
        broken: broken.some((r) => r.key === str(act.row)) }
    : null
  const parts = obj(o.parts)
  const detail: Record<string, PageDetail> = {}
  for (const [id, x] of Object.entries(obj(o.detail))) detail[id] = toDetail(x)
  return {
    v,
    headline: strOrNull(obj(o.headline).text),
    action,
    working,
    broken,
    unseen,
    unchanged: {
      works: unchangedItems.filter((id) => observations[id].result === 'works').length,
      broken: unchangedItems.filter((id) => observations[id].result === 'broken').length,
      items: unchangedItems
    },
    parts: {
      how: oneOf(parts.how, ['ran', 'aimed'] as const, null as never) ?? null,
      total: num(parts.total) ?? 0,
      seen: num(parts.seen) ?? 0,
      items: arr(parts.items).map(obj).filter((p) => str(p.key)).map((p) => ({ key: str(p.key), name: str(p.name) || str(p.function) || str(p.file),
        file: strOrNull(p.file), function: strOrNull(p.function), by: strs(p.by) }))
    },
    observations,
    detail,
    claimed: [...new Set([...strs(o.claimed_findings), ...broken.flatMap((r) => r.findings)])]
  }
}

/** The page in a card's record (`status.record.page`), or null. */
export const pageOf = (s: unknown): Page | null => toPage(obj(obj(s).record).page)

/** The finding keys the card's Behaviour page decides on its broken rows: Findings and Decisions leave them out. */
export const claimedFindings = (s: unknown): Set<string> => new Set(pageOf(s)?.claimed ?? [])

// ------------------------------------------------------------------------------------------------ the strip

export type PageGroup = 'working' | 'broken' | 'unseen' | 'unchanged'

/** The page's groups in the order it draws them: seen working, doesn't work, never seen running, then the one line for
 * what did not change. */
export const GROUPS: PageGroup[] = ['working', 'broken', 'unseen', 'unchanged']

export interface StripPart {
  group: PageGroup
  count: number
  text: string
}

const plural = (n: number, one: string, many: string) => (n === 1 ? `1 ${one}` : `${n} ${many}`)

/** "Nothing else changed: 6 checks on existing behaviour, all work": the unchanged line, in words. */
export function unchangedLine(u: Page['unchanged']): string {
  const n = u.items.length
  if (!n) return 'No checks on existing behaviour'
  if (!u.broken) return `Nothing else changed: ${plural(n, 'check', 'checks')} on existing behaviour, ${n === 1 ? 'it works' : 'all work'}`
  return `${plural(u.broken, 'check', 'checks')} on existing behaviour ${u.broken === 1 ? "doesn't" : "don't"} work, ${u.works} ${u.works === 1 ? 'does' : 'do'}`
}

/**
 * The count strip, from the groups themselves ("8 seen working · 5 don't work · 14 never seen running · nothing else
 * changed (6 checks)"): each count is its group's length, so the strip can never disagree with the page. A group with
 * nothing says so in the strip and draws nothing below.
 */
export function strip(p: Page): StripPart[] {
  const u = p.unchanged.items.length
  return [
    { group: 'working', count: p.working.length, text: p.working.length ? `${p.working.length} seen working` : 'nothing seen working' },
    { group: 'broken', count: p.broken.length, text: p.broken.length ? `${p.broken.length} ${p.broken.length === 1 ? "doesn't" : "don't"} work` : 'nothing broken' },
    { group: 'unseen', count: p.unseen.length, text: p.unseen.length ? `${p.unseen.length} never seen running` : 'everything seen running' },
    { group: 'unchanged', count: u, text: !u ? 'no checks on existing behaviour' : p.unchanged.broken ? `${p.unchanged.broken} of ${u} existing ${u === 1 ? 'check' : 'checks'} broken` : `nothing else changed (${plural(u, 'check', 'checks')})` }
  ]
}

// ------------------------------------------------------------------------------------------------ the pane's items

/** One thing the pane shows: a row, a line of Never seen running, or a check on existing behaviour. */
export type PageItem =
  | { kind: 'row'; key: string; row: PageRow }
  | { kind: 'unseen'; key: string; unseen: PageUnseen }
  | { kind: 'unchanged'; key: string; obs: PageObservation }

/** Every item the pane can show, in the page's order: what the arrow keys step through. */
export function pageItems(p: Page): PageItem[] {
  return [
    ...p.working.map((row) => ({ kind: 'row' as const, key: row.key, row })),
    ...p.broken.map((row) => ({ kind: 'row' as const, key: row.key, row })),
    ...p.unseen.map((unseen) => ({ kind: 'unseen' as const, key: unseen.key, unseen })),
    ...p.unchanged.items.map((id) => ({ kind: 'unchanged' as const, key: `obs:${id}`, obs: p.observations[id] }))
  ]
}

/** The item `step` places from `key` (-1 previous, 1 next), staying put at either end. */
export function stepItem(items: PageItem[], key: string, step: -1 | 1): string {
  const i = items.findIndex((x) => x.key === key)
  if (i < 0) return items[0]?.key ?? key
  return items[Math.max(0, Math.min(items.length - 1, i + step))].key
}

/** A row's observations, in its order. */
export const rowObservations = (p: Page, row: Pick<PageRow, 'obs'>): PageObservation[] => row.obs.map((id) => p.observations[id]).filter(Boolean)

/** The frame a row's cell or line shows: its first. */
export const leadFrame = (row: Pick<PageRow, 'frames'>, p?: Page, obs?: string[]): PageFrame | null =>
  row.frames[0] ?? (p && obs ? obs.flatMap((id) => p.observations[id]?.frames ?? [])[0] ?? null : null)

/** The video that shows a row: the action's when it is the action row, else its first observation's. */
export function rowVideo(p: Page, row: PageRow): string | null {
  if (p.action?.row === row.key && p.action.video) return p.action.video
  return rowObservations(p, row).find((o) => o.video)?.video ?? null
}

// ------------------------------------------------------------------------------------------------ never seen running

/** Each reason a change's part was never seen running, as its tag says it. */
export const UNSEEN_TAG: Record<UnseenWhy, string> = {
  read_in_code: 'Read in the code',
  not_tested: 'No test ran it',
  waits_on_you: 'Waits on your step',
  couldnt_run: "Couldn't run",
  skipped: 'You skipped it',
  code_not_run: 'Changed code no test ran'
}

/** The tag of a never-seen line whose own description states a defect, in place of why it was not seen. */
export const FAULT_TAG = 'Described as broken'

/** A never-seen line's tag. */
export const unseenTag = (u: Pick<PageUnseen, 'why' | 'fault'>): string => (u.fault ? FAULT_TAG : UNSEEN_TAG[u.why])

// ------------------------------------------------------------------------------------------------ changed since you looked

/** The read mark a row's look is kept under (the engine's read marks, `p:<row key>`). */
export const lookKey = (row: Pick<PageRow, 'key'>) => `p:${row.key}`

/**
 * What a row's look rests on: each of its observations' results, so a later round whose results differ says "changed
 * since you looked", and one that only rewrote the captions does not. There is no Mark read and no counter: the mark
 * is made when the pane opens the row (the person's decision, 2026-12-19).
 */
export function lookHash(p: Page, row: PageRow): string {
  return contentHash(rowObservations(p, row).map((o) => `${o.id}:${o.result}`).sort())
}

/** Whether the row's results changed since the person last opened it: only where they did open it, and it differs. */
export const changedSinceLook = (marks: Record<string, string> | null | undefined, p: Page, row: PageRow): boolean => {
  const was = marks?.[lookKey(row)]
  return Boolean(was) && was !== lookHash(p, row)
}
