// The evidence-led Behaviour page (0.5.0, issue #85): the record's `page` (lib/flowpage.py, app/docs/shapes-page.md
// `record.page`), read tolerantly. The engine builds every row from what was seen running (a test's case, or what the
// person saw); the model only wrote captions. This file reads that shape, never builds a row of its own: the strip's
// counts are the groups' lengths, so they can never disagree with the page, and the pane reads everything it shows from
// here, so a click opens an item at once with nothing to fetch.
//
// The page tells what the change does, never what the last test pass ran (design.md section 19, "The story of the
// change"): its rows come from the card's record of proof, so a pass that reran some tests changes only the proof under
// their rows. A row whose code changed since it was last seen says so in one quiet line (seenOnLine) and comes before
// the current ones; what the change no longer does is one closed line at the foot (`gone`), out of every count.
//
// Behaviour shows only what was seen (the person's decision, 2026-12-19): seen working, doesn't work, never seen
// running (the change's own parts no test exercised), and one line for the existing behaviour that still works. What
// was only read in the code (security, edge cases, conventions) stays on Findings (reviews) or Decisions (builds); a
// finding that a seen failure also shows is decided on its broken row here, and those tabs leave it out
// (`claimed_findings`), so no item is in two places.
import type { BehaviourRef, RowKind } from './behaviour'
import type { CastCut } from './cast'
import { displayText } from './display'
import { contentHash } from './readmarks'
import { cardRecord, passageKey } from './record'
import type { Exchange, TaskStatus } from './types'

/** The page shapes this app reads. A newer engine's page it cannot read says so on the Behaviour tab (behaviourShows). */
export const PAGE_V = 1

export type ObsResult = 'works' | 'broken' | 'waits' | 'skipped' | 'couldnt'

/** A terminal recording (lib/flowcast.py, `flow rec`): its file, the command's exit code, how long it ran (seconds),
 * and why it stops early when Flow cut it. */
export interface PageCastFile {
  src: string
  exit: number | null
  duration: number | null
  cut: CastCut | null
  /** When the check it shows was seen, as every file of the page carries it (PageFrame `seen`). */
  seen?: string | null
}

/** One picture of what was seen: a screenshot, a request and its answer, a command's output, a terminal recording, or
 * a video's poster. */
export interface PageFrame {
  kind: 'shot' | 'exchange' | 'output' | 'poster' | 'cast'
  /** Task-relative path (test-shots/T1-2-page1.png), for a shot, an output, a poster or a recording. */
  src: string | null
  exchange: Exchange | null
  /** A recording (kind `cast`): its command, and the same command recorded on the base branch, shown beside it as
   * Before and After. */
  cast: (PageCastFile & { command: string; base: PageCastFile | null }) | null
  caption: string
  /** The observation it belongs to. */
  obs: string
  /** The same check seen before the change, shown beside this frame as Before and After. */
  base: PageBefore | null
  /** When the check it shows was seen (its observation's `at`, the result's own time, lib/flowpage.py), on every file
   * of the page whatever its kind (toPage): a rerun writes its files again under the same names, so the address carries
   * it (api.ts fileUrl) and a new result is read again, never shown from what the window kept of the old one. */
  seen?: string | null
}

/** What the same check showed before the change (lib/flowpage.py with_twin): a frame of its own kind (a screenshot, a
 * request and its answer, a recording) with what was seen there as its caption; whether it was seen on a base the
 * change has since moved on from (`stale`); whether the test took the same browser steps (`steps`); and the Before
 * pass's check it is (`before`, null for a command recorded on the base branch). */
export interface PageBefore {
  frame: PageFrame
  stale: boolean
  steps: 'same' | 'changed' | null
  before: string | null
}

/** What a Before is called beside its After: said plainly when it was seen on a base the change has since moved on
 * from, so it is never read as current. */
export const beforeLabel = (b: Pick<PageBefore, 'stale'>): string => (b.stale ? 'Before, on an older base' : 'Before')

/** Whether a frame is drawn as a picture (a screenshot or a video's poster), which opens full size. */
export const isPicture = (f: PageFrame): boolean => Boolean(f.src) && !(f.kind === 'cast' && f.cast) && !(f.kind === 'exchange' && f.exchange)

/** The pictures of some frames in the order they show, a pair's Before before its After, so each side opens itself. */
export const picturesOf = (frames: PageFrame[]): PageFrame[] =>
  frames.flatMap((f) => (f.kind === 'cast' && f.cast ? [] : [...(f.base ? [f.base.frame] : []), { ...f, base: null }])).filter(isPicture)

/** An observation's Before, without its picture (the frame has it). */
export type PageObsBefore = Omit<PageBefore, 'frame'>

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
  /** Whether the same check was seen before the change (its first frame has the picture): the Before pass's check it
   * repeats, or the base branch's recording of its command. */
  before: PageObsBefore | null
  step: { name: string; ms: number | null } | null
  input: string | null
  items: string[]
  parts: string[]
  finding: string | null
  at: string | null
  /** False once code it rests on changed since it was seen (bin/flow seen_on, worked out from the files its test
   * went through). */
  fresh: boolean
  /** The commit it was seen on, once the code is no longer that (bin/flow seen_on). */
  commit: string | null
}

/**
 * The one quiet mark on something not seen since code it rests on changed: "Last seen working on a1b2c3d. Changed
 * since." (`working` false, for what did not work then: "Last seen on …"). Null for what is current: seen on this
 * code, or on older code the changes since do not reach. A test pass that reran other tests, was skipped or failed
 * leaves every earlier result on the page, so this line is what tells them from current ones.
 */
export function seenOnLine(x: { fresh: boolean; commit: string | null }, working = true): string | null {
  if (x.fresh) return null
  const seen = working ? 'Last seen working' : 'Last seen'
  return x.commit ? `${seen} on ${x.commit.slice(0, 7)}. Changed since.` : `${seen} on older code. Changed since.`
}

/** The mark of a row (seenOnLine): one that works says it was last seen working. */
export const rowSeenOn = (row: Pick<PageRow, 'fresh' | 'commit' | 'group'>): string | null => seenOnLine(row, row.group === 'working')

/** The mark of one observation (seenOnLine). */
export const obsSeenOn = (o: Pick<PageObservation, 'fresh' | 'commit' | 'result'>): string | null => seenOnLine(o, o.result === 'works')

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
  /** On a broken row, the decisions what it saw goes against (0.5.1, lib/flowpage.py): said here, "Goes against: …",
   * and nowhere else. */
  against: string[]
  fresh: boolean
  /** The commit its out-of-date observations were seen on (lib/flowpage.py seen_on), read by seenOnLine. */
  commit: string | null
  parts: string[]
  /** The shifts of The change this row shows (its items hold what a shift proves). */
  shifts: string[]
  /** One of the tests it rests on that waits on the person, and what stood in for the real thing in it, if anything. */
  waits: string | null
  standIn: string | null
}

/**
 * One shift of The change (lib/flowpage.py `change`): what someone who knew the product before would notice is
 * different, as the walkthrough said it. `was` is null when the walkthrough gave none a person can read.
 */
export interface PageShift {
  id: string
  was: string | null
  now: string
  /** Where the Was comes from: read in the base branch's code, or seen running before the change. */
  wasFrom: 'code' | 'seen'
  /** The rows that show it, in the page's order. */
  rows: string[]
  /** When the Was was seen: a frame of a row that shows it, with its current Before (`base`), shown under the shift as
   * Before and After. */
  seen: PageFrame | null
}

export type UnseenWhy = 'read_in_code' | 'not_tested' | 'waits_on_you' | 'couldnt_run' | 'skipped' | 'code_not_run'

export interface PageUnseen {
  key: string
  title: string
  why: UnseenWhy
  items: string[]
  refs: string[]
  action: 'show' | 'retest' | 'step' | null
  /** The scenario it waits on (the person's step, a case that couldn't run), where it is one. */
  scenario: string | null
  /** The changed parts it is (a line of changed code no test went through): their places are its `refs`. */
  parts: string[]
  /** What stood in for the real thing in a test that passed with it, its real check still open; null otherwise. */
  standIn: string | null
  /** What held so far of a test that waits on the person: its observations. */
  obs: string[]
}

/** Something the change no longer does (lib/flowpage.py `gone`): off the story and out of every count, with why and
 * what was last seen of it, which stays in the card's record. */
export interface PageGone {
  key: string
  title: string
  why: string
  obs: string[]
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
  /** The caption pass's plain name; null until it gives one (a part is never named by its file). */
  name: string | null
  file: string | null
  function: string | null
  by: string[]
}

export interface Page {
  v: number
  headline: string | null
  /** The change: the shifts at the top of the page, in the headline's place; empty until the walkthrough names them. */
  change: PageShift[]
  action: { row: string; frames: PageFrame[]; video: string | null; broken: boolean } | null
  working: PageRow[]
  broken: PageRow[]
  unseen: PageUnseen[]
  /** What the change no longer does: one closed line at the foot of the page, each with why. */
  gone: PageGone[]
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
  const ms = num(obj(o.http).ms)
  return { kind: o.kind === 'cli' ? 'cli' : 'http', request, response: typeof o.response === 'string' ? o.response : '',
    ...(typeof o.status === 'number' && Number.isInteger(o.status) ? { status: o.status } : {}), ...(ms !== null && ms >= 0 ? { ms } : {}) }
}

const CUTS = ['size', 'time', 'stopped'] as const

/** A recording's file and facts, or null without a path the page may read. */
function toCastFile(v: unknown): PageCastFile | null {
  const o = obj(v)
  const src = safePath(o.src)
  const exit = num(o.exit)
  return src ? { src, exit: exit !== null && Number.isInteger(exit) ? exit : null, duration: num(o.duration),
    cut: CUTS.includes(o.cut as CastCut) ? (o.cut as CastCut) : null } : null
}

/** A frame the page can draw: a picture or a recording with a path, or an exchange with its request. Anything else is
 * dropped, and so is a Before it cannot draw (the frame stays, alone). */
function toFrame(v: unknown, obs = '', twin = true, fallback: PageFrame['kind'] = 'shot'): PageFrame | null {
  const o = obj(v)
  const kind = oneOf(o.kind, ['shot', 'exchange', 'output', 'poster', 'cast'] as const, fallback)
  const exchange = kind === 'exchange' ? toExchange(o.exchange) : null
  const src = kind === 'exchange' ? null : safePath(o.src)
  if (kind === 'exchange' ? !exchange : !src) return null
  const base = twin ? toBefore(o.base, obs, kind) : null
  const file = kind === 'cast' ? toCastFile(o) : null
  // A recording beside a recording plays as one pair (CastPlayer.tsx).
  const cast = file ? { ...file, command: str(o.command), base: base?.frame.kind === 'cast' ? toCastFile(obj(o.base)) : null } : null
  return { kind, src, exchange, cast, caption: str(o.caption), obs: str(o.obs) || obs, base }
}

/** A frame's Before: its own frame (never with a Before of its own), or null when there is none it can draw. One that
 * does not say its kind is the frame's own (a recording's base, as Flow wrote it before 0.5.3). */
function toBefore(v: unknown, obs: string, kind: PageFrame['kind']): PageBefore | null {
  if (!v || typeof v !== 'object') return null
  const o = obj(v)
  const frame = toFrame(o, obs, false, kind)
  return frame ? { frame, ...toObsBefore(o) } : null
}

function toObsBefore(o: Record<string, unknown>): PageObsBefore {
  return { stale: o.stale === true, steps: oneOf(o.steps, ['same', 'changed'] as const, null as never) ?? null, before: strOrNull(o.before) }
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
    before: o.before && typeof o.before === 'object' ? toObsBefore(obj(o.before)) : null,
    step: str(step.name) ? { name: str(step.name), ms: num(step.ms) } : null,
    input: strOrNull(o.input),
    items: strs(o.items),
    parts: strs(o.parts),
    finding: strOrNull(o.finding),
    at: strOrNull(o.at),
    fresh: o.fresh !== false,
    commit: strOrNull(o.commit)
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
    against: group === 'broken' ? strs(o.against) : [],
    fresh: o.fresh !== false,
    commit: strOrNull(o.commit),
    parts: strs(o.parts),
    shifts: strs(o.shifts),
    waits: strOrNull(o.waits),
    standIn: strOrNull(o.stand_in)
  }
}

/** The change's shifts that say what is now; each keeps only the rows the page has, and each row only the shifts kept. */
/** A shift's seen Was: only a frame with a current Before beside it counts, never one seen on an older base. */
const seen = (v: unknown): PageFrame | null => {
  const f = v ? toFrame(v) : null
  return f?.base && !f.base.stale ? f : null
}

function toShifts(v: unknown, rows: PageRow[]): PageShift[] {
  const keys = new Set(rows.map((r) => r.key))
  const out = unique(arr(obj(v).shifts).map(obj).map((s) => ({ key: str(s.id), s }))).flatMap(({ key, s }) => {
    const now = str(s.now)
    return key && now ? [{ id: key, was: strOrNull(s.was), now, wasFrom: s.was_from === 'seen' && seen(s.seen) ? 'seen' as const : 'code' as const, rows: strs(s.rows).filter((k) => keys.has(k)), seen: seen(s.seen) }] : []
  })
  const ids = new Set(out.map((s) => s.id))
  for (const r of rows) r.shifts = r.shifts.filter((id) => ids.has(id))
  return out
}

/** A line of "Never seen running": the change's own items and parts no test went through, and the tests that waited on
 * the person, could not run or were skipped. Never a fault or a finding: what was only read in the code is on Findings
 * (or Decisions), the person's decision of 2026-12-19, and the engine never sends one here (shapes-page.md). */
function toUnseen(v: unknown): PageUnseen | null {
  const o = obj(v)
  const key = str(o.key)
  const title = str(o.title)
  if (!key || !title) return null
  return {
    key, title,
    why: oneOf(o.why, WHYS, 'not_tested'),
    items: strs(o.items),
    refs: strs(o.refs),
    action: oneOf(o.action, ['show', 'retest', 'step'] as const, null as never) ?? null,
    scenario: strOrNull(o.scenario),
    parts: strs(o.parts),
    standIn: strOrNull(o.stand_in),
    obs: strs(o.obs)
  }
}

/** A line of what the change no longer does; one with no key, title or reason is left out. */
function toGone(v: unknown): PageGone | null {
  const o = obj(v)
  const key = str(o.key)
  const title = str(o.title)
  const why = str(o.why)
  return key && title && why ? { key, title, why, obs: strs(o.obs) } : null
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
  // What needs the person's eye comes first: a row whose code changed since it was last seen, before the current ones.
  const unseen = unique(arr(obj(o.unseen).items).map(toUnseen).filter((x): x is PageUnseen => x !== null))
  const lines = new Map(unseen.map((u) => [u.key, u]))
  // A test that waits on the person is one line, among the never seen, with what held so far: an engine before 0.5.12
  // also listed what held as a row of the same key, which read as proven and hid the step.
  const seenWorking = unique(arr(o.working).map((x) => toRow(x, 'working')).filter(seenRow)).filter((r) => {
    const u = lines.get(r.key)
    if (u?.why !== 'waits_on_you') return true
    u.obs = r.obs
    return false
  })
  const working = [...seenWorking.filter((r) => !r.fresh), ...seenWorking.filter((r) => r.fresh)]
  const broken = unique(arr(o.broken).map((x) => toRow(x, 'broken')).filter(seenRow))
  for (const u of unseen) u.obs = u.obs.filter((id) => observations[id])
  // Never a line for something a row still shows: gone is off the story.
  const shown = new Set([...working, ...broken].map((r) => r.key))
  const gone = unique(arr(obj(o.gone).items).map(toGone).filter((x): x is PageGone => x !== null && !shown.has(x.key)))
    .map((g) => ({ ...g, obs: g.obs.filter((id) => observations[id]) }))
  const un = obj(o.unchanged)
  const unchangedItems = strs(un.items).filter((id) => observations[id])
  const act = obj(o.action)
  const rowKeys = new Set([...working, ...broken].map((r) => r.key))
  const action = str(act.row) && rowKeys.has(str(act.row))
    ? { row: str(act.row), frames: arr(act.frames).map((f) => toFrame(f)).filter((f): f is PageFrame => f !== null), video: safePath(act.video),
        broken: broken.some((r) => r.key === str(act.row)) }
    : null
  const parts = obj(o.parts)
  const change = toShifts(o.change, [...working, ...broken])
  const detail: Record<string, PageDetail> = {}
  for (const [id, x] of Object.entries(obj(o.detail))) detail[id] = toDetail(x)
  // Every file a frame shows knows when its check was seen, whatever its kind (PageFrame `seen`).
  const stamp = (f: PageFrame | null | undefined) => {
    const seen = (f && observations[f.obs]?.at) ?? null
    for (const x of [f, f?.base?.frame, f?.cast, f?.cast?.base]) if (x) x.seen = seen
  }
  for (const f of [...Object.values(observations).flatMap((x) => x.frames), ...working.flatMap((r) => r.frames), ...broken.flatMap((r) => r.frames),
    ...(action?.frames ?? []), ...change.map((c) => c.seen)]) stamp(f)
  return {
    v,
    headline: strOrNull(obj(o.headline).text),
    change,
    action,
    working,
    broken,
    unseen,
    gone,
    unchanged: {
      works: unchangedItems.filter((id) => observations[id].result === 'works').length,
      broken: unchangedItems.filter((id) => observations[id].result === 'broken').length,
      items: unchangedItems
    },
    parts: {
      how: oneOf(parts.how, ['ran', 'aimed'] as const, null as never) ?? null,
      total: num(parts.total) ?? 0,
      seen: num(parts.seen) ?? 0,
      items: arr(parts.items).map(obj).filter((p) => str(p.key)).map((p) => ({ key: str(p.key), name: strOrNull(p.name),
        file: strOrNull(p.file), function: strOrNull(p.function), by: strs(p.by) }))
    },
    observations,
    detail,
    claimed: [...new Set([...strs(o.claimed_findings), ...broken.flatMap((r) => r.findings)])]
  }
}

/** The page in a card's record (`status.record.page`), or null. */
export const pageOf = (s: unknown): Page | null => toPage(obj(obj(s).record).page)

/** What the Behaviour tab shows (Behaviour.tsx): the engine's page; a line that a newer Flow wrote a page this app
 * cannot read; a line that Flow could not build one, once something was built (a walkthrough, a test pass, any
 * evidence: the engine builds the page with every status, so only a failure leaves it out); else, before the build,
 * the plan's intended behaviour, or on a review how far Flow's reading has got. Never an older view of the change. */
export type BehaviourShows = 'page' | 'newer' | 'no-page' | 'reading' | 'intended'

export function behaviourShows(s: unknown, o: { walkthrough: boolean; proven: boolean; kind: 'build' | 'review' }): BehaviourShows {
  if (pageOf(s)) return 'page'
  const v = num(obj(obj(obj(s).record).page).v)
  if (v !== null && Math.floor(v) > PAGE_V) return 'newer'
  if (o.walkthrough || o.proven || cardRecord(s as TaskStatus).evidence.length > 0) return 'no-page'
  return o.kind === 'review' ? 'reading' : 'intended'
}

/** The finding keys the card's Behaviour page decides on its broken rows: Findings and Decisions leave them out. */
export const claimedFindings = (s: unknown): Set<string> => new Set(pageOf(s)?.claimed ?? [])

// ------------------------------------------------------------------------------------------------ the strip

export type PageGroup = 'working' | 'broken' | 'unseen' | 'unchanged'

/** The page's groups in the order it draws them, what needs the person first: what doesn't work, what was seen working
 * (the rows whose code changed since first), never seen running, then the one line for what did not change. The line
 * for what the change no longer does comes last, and is no group of the strip. */
export const GROUPS: PageGroup[] = ['broken', 'working', 'unseen', 'unchanged']

/** "3 no longer in this PR": the closed line for what the change no longer does (`pr`: the card has a pull request,
 * else "this change"). */
export const goneLine = (n: number, pr: boolean): string => `${n} no longer in this ${pr ? 'PR' : 'change'}`

export interface StripPart {
  group: PageGroup
  count: number
  text: string
}

const plural = (n: number, one: string, many: string) => (n === 1 ? `1 ${one}` : `${n} ${many}`)

/** "Nothing else changed: 6 checks on existing behaviour, all work": the unchanged line, in words. */
export function unchangedLine(u: Page['unchanged']): string {
  const n = u.items.length
  if (!n) return 'No checks on existing behavior'
  if (!u.broken) return `Nothing else changed: ${plural(n, 'check', 'checks')} on existing behavior, ${n === 1 ? 'it works' : 'all work'}`
  return `${plural(u.broken, 'check', 'checks')} on existing behavior ${u.broken === 1 ? "doesn't" : "don't"} work, ${u.works} ${u.works === 1 ? 'does' : 'do'}`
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
    { group: 'unchanged', count: u, text: !u ? 'no checks on existing behavior' : p.unchanged.broken ? `${p.unchanged.broken} of ${u} existing ${u === 1 ? 'check' : 'checks'} broken` : `nothing else changed (${plural(u, 'check', 'checks')})` }
  ]
}

// ------------------------------------------------------------------------------------------------ the change

/** Where a shift is in The change, counted from 1: how a row's marker names it when there are several. */
export const shiftNumber = (p: Pick<Page, 'change'>, id: string): number => p.change.findIndex((s) => s.id === id) + 1

/**
 * The quiet marker on a row that shows a shift: "Shows the change" when there is one, else which ones by their place
 * in The change ("Shows change 2", "Shows changes 1 and 3"); null on a row that shows none.
 */
export function shiftMark(p: Pick<Page, 'change'>, row: Pick<PageRow, 'shifts'>): string | null {
  const n = row.shifts.map((id) => shiftNumber(p, id)).filter((i) => i > 0).sort((a, b) => a - b)
  if (!n.length) return null
  if (p.change.length === 1) return 'Shows the change'
  return n.length === 1 ? `Shows change ${n[0]}` : `Shows changes ${n.slice(0, -1).join(', ')} and ${n[n.length - 1]}`
}

/** A shift's lines as the page shows them: its Was (and that it was read in the code) and its Now. */
export function shiftLines(s: PageShift): string[] {
  return [...(s.was ? [`Was: ${s.was}${s.wasFrom === 'code' ? ' (from the code)' : ''}`] : []), `Now: ${s.now}`]
}

// ------------------------------------------------------------------------------------------------ the pane's items

/** One thing the pane shows: a row, a line of Never seen running, or a check on existing behaviour. */
export type PageItem =
  | { kind: 'row'; key: string; row: PageRow }
  | { kind: 'unseen'; key: string; unseen: PageUnseen }
  | { kind: 'unchanged'; key: string; obs: PageObservation }
  | { kind: 'gone'; key: string; gone: PageGone }

/** The pane's key for a line of what the change no longer does (its row's key is free again once it comes back). */
export const goneKey = (g: Pick<PageGone, 'key'>) => `gone:${g.key}`

/** Every item the pane can show, in the page's order: what the arrow keys step through. */
export function pageItems(p: Page): PageItem[] {
  return [
    ...p.broken.map((row) => ({ kind: 'row' as const, key: row.key, row })),
    ...p.working.map((row) => ({ kind: 'row' as const, key: row.key, row })),
    ...p.unseen.map((unseen) => ({ kind: 'unseen' as const, key: unseen.key, unseen })),
    ...p.unchanged.items.map((id) => ({ kind: 'unchanged' as const, key: `obs:${id}`, obs: p.observations[id] })),
    ...p.gone.map((gone) => ({ kind: 'gone' as const, key: goneKey(gone), gone }))
  ]
}

/** The item `step` places from `key` (-1 previous, 1 next), staying put at either end. */
/** The page's item that holds the person's step on one of these tests (its "never seen running" line, whose pane has
 * Your step), the first of `ids` that has one: where See what it needs opens. */
export function stepPageKey(p: Page | null, ids: string[]): string | null {
  for (const id of ids) {
    const u = p?.unseen.find((x) => x.scenario === id)
    if (u) return u.key
  }
  return null
}

export function stepItem(items: PageItem[], key: string, step: -1 | 1): string {
  const i = items.findIndex((x) => x.key === key)
  if (i < 0) return items[0]?.key ?? key
  return items[Math.max(0, Math.min(items.length - 1, i + step))].key
}

/** A row's observations, in its order. */
export const rowObservations = (p: Page, row: Pick<PageRow, 'obs'>): PageObservation[] => row.obs.map((id) => p.observations[id]).filter(Boolean)

/** The tests some checks are of, each once: what Test again and Replay are about. */
export const testsOf = (obs: PageObservation[]): string[] => [...new Set(obs.filter((o) => o.source === 'test' && o.scenario).map((o) => o.scenario!))]

/** A row's tests, the one its Replay plays first: the test of what doesn't work, else of the picture it shows. */
export function rowTests(p: Page, row: Pick<PageRow, 'obs' | 'frames'>): string[] {
  const obs = rowObservations(p, row)
  const lead = row.frames[0]?.obs
  return testsOf([...obs.filter((o) => o.result === 'broken'), ...obs.filter((o) => o.id === lead), ...obs])
}

/** The frame a row's cell or line shows: its first. */
export const leadFrame = (row: Pick<PageRow, 'frames'>, p?: Page, obs?: string[]): PageFrame | null =>
  row.frames[0] ?? (p && obs ? obs.flatMap((id) => p.observations[id]?.frames ?? [])[0] ?? null : null)

/** The poster flow keeps beside a video (`T1.jpg` by `T1.mp4`, bin/flow video_poster), as a path or an address. */
export const posterOf = (video: string): string => video.replace(/\.(mp4|webm|mov)(?=$|[?#])/i, '.jpg')

/** A recording that shows a row or a check, the test it is of, and when that was seen (PageFrame `seen`). */
export interface PageVideo {
  src: string
  scenario: string | null
  seen: string | null
}

/** When the check a recording shows was seen (PageFrame `seen`): every check of a test shares its recording. */
export const videoSeen = (p: Page, src: string): string | null =>
  Object.values(p.observations).find((o) => o.video === src)?.at ?? null

/** Frames shown under recordings: less the posters of those recordings (the player shows its poster itself), unless a
 * poster has a Before beside it. */
export const framesBeside = (frames: PageFrame[], videos: string[]): PageFrame[] =>
  frames.filter((f) => !(f.kind === 'poster' && !f.base && f.src && videos.some((v) => posterOf(v) === f.src)))

/** What a row's detail shows of how it ran, recordings first (design.md section 4.9, "Video first"): each recording
 * that shows it once, the action's first when it is the action row, then its checks' in order; then its frames, less a
 * poster of a recording shown above them. */
export function rowMedia(p: Page, row: PageRow): { videos: PageVideo[]; frames: PageFrame[] } {
  const obs = rowObservations(p, row)
  const videos: PageVideo[] = []
  const add = (src: string | null | undefined, scenario: string | null) => {
    if (src && !videos.some((v) => v.src === src)) videos.push({ src, scenario, seen: videoSeen(p, src) })
  }
  if (p.action?.row === row.key) add(p.action.video, obs.find((o) => o.video === p.action!.video)?.scenario ?? null)
  for (const o of obs) add(o.video, o.scenario)
  return { videos, frames: framesBeside(row.frames, videos.map((v) => v.src)) }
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

/** What a test that passed only with a stand-in says, both things together (lib/flowpage.py stand_in_line). */
export const standInLine = (name: string): string => `Passed with the ${name} stand-in; the real check waits for setup`

/** A never-seen line's tag: why it was not seen. */
export const unseenTag = (u: Pick<PageUnseen, 'why'> & { standIn?: string | null }): string => (u.standIn ? standInLine(u.standIn) : UNSEEN_TAG[u.why])

/** Why a line was never seen running, in a sentence, for its detail. */
export const unseenWhy = (u: Pick<PageUnseen, 'why' | 'standIn'>): string =>
  u.standIn ? `What it checked held against a stand-in for ${u.standIn}. The real ${u.standIn} has not been tried yet.` : UNSEEN_WHY[u.why]

/** What a row seen working says when one of the tests it rests on waits on the person; null otherwise. */
export const partWaits = (r: Pick<PageRow, 'waits' | 'standIn'>): string | null =>
  r.standIn ? `Part of it passed with the ${r.standIn} stand-in; the real check waits for setup` : r.waits ? 'Part of it waits on your step' : null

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

// ------------------------------------------------------------------------------------------------ an item's words

/** Each result as the pane says it. */
export const RESULT_WORD: Record<ObsResult, string> = {
  works: 'Works', broken: "Doesn't work", waits: 'Waits on you', skipped: 'Not run', couldnt: "Couldn't run"
}

/** The group an item is in, as the pane's heading says it. */
export const GROUP_LABEL = { working: 'Seen working', broken: "Doesn't work", unseen: 'Never seen running', unchanged: 'Existing behavior, unchanged', gone: 'No longer in this change' } as const

/** Why a line was never seen running, in a sentence, under its tag. */
export const UNSEEN_WHY: Record<UnseenWhy, string> = {
  read_in_code: 'The change says it, and the code was read, but no test or person saw it happen.',
  not_tested: 'No test went through it, so nobody has seen it happen.',
  waits_on_you: 'A test needs a step only you can do before it can show this.',
  couldnt_run: "A test tried, but couldn't run it.",
  skipped: 'You skipped this test, so nobody has seen it happen.',
  code_not_run: 'This part of the code changed, and no test went through it.'
}

/** An item's title: a row's, a line's, or what a check on existing behaviour saw. */
export const itemTitle = (item: PageItem): string =>
  item.kind === 'row' ? item.row.title : item.kind === 'unseen' ? item.unseen.title : item.kind === 'gone' ? item.gone.title : item.obs.caption

/** An item's group heading. */
export const itemGroup = (item: PageItem): string => (item.kind === 'row' ? GROUP_LABEL[item.row.group] : GROUP_LABEL[item.kind])

/** How long a step took, as the pane says it: "3.4 s", "12 s". */
export const seconds = (ms: number) => `${ms < 10_000 ? Number((ms / 1000).toFixed(1)) : Math.round(ms / 1000)} s`

/** A sentence as it reads, for telling whether it was said already: its words, whatever its case, spacing and end. */
const plain = (s: string) => displayText(s).trim().replace(/\s+/g, ' ').replace(/[.!?…]+$/, '').toLowerCase()

/** Whether a sentence was said already, by one of `said`. Each sentence is said once: what was seen is often a row's
 * title, its Saw, its picture's caption and its one check at once, and only the first of them says anything. */
export const isSaid = (s: string | null | undefined, said: (string | null | undefined)[]): boolean =>
  Boolean(s) && said.some((x) => Boolean(x) && plain(x!) === plain(s!))

/** What a broken row says it saw, unless its title is that very sentence. */
export const rowSaw = (row: Pick<PageRow, 'title' | 'seen'>): string | null => (row.seen && !isSaid(row.seen, [row.title]) ? row.seen : null)

/** Everything a row's detail says above its pictures and its checks. */
export const rowSaid = (row: PageRow): string[] => [row.title, row.seen, row.expected, rowSeenOn(row)].filter((s): s is string => Boolean(s))

/** A check's own words, less what was said above it. `alone`: a row's one check, whose words are most often the row's
 * own; one of several always keeps what it saw, so the list reads as one. */
export function checkSays(o: PageObservation, said: string[], alone: boolean): { saw: string | null; what: string | null; seenOn: string | null } {
  const seenOn = obsSeenOn(o)
  return {
    saw: alone && isSaid(o.caption, said) ? null : o.caption,
    what: isSaid(o.what, [o.caption, ...said]) ? null : o.what || null,
    seenOn: alone && isSaid(seenOn, said) ? null : seenOn
  }
}

/** One check as the pane lists it: its result and what was seen, what it checked, its input, its step and how long. */
function checkLines(o: PageObservation): string[] {
  return [
    `${RESULT_WORD[o.result]}: ${o.caption}`,
    ...(o.what && o.what !== o.caption ? [`Checked: ${o.what}`] : []),
    ...(o.input ? [`With: ${o.input}`] : []),
    ...(o.step ? [`${o.step.name}${o.step.ms != null ? ` · ${seconds(o.step.ms)}` : ''}`] : [])
  ]
}

/** What the change says of the items: each one's words, before and now, and why. */
function detailLines(p: Page, ids: string[]): string[] {
  return ids.flatMap((id) => {
    const d = p.detail[id]
    if (!d) return []
    return [d.title, d.before ? `Before: ${d.before}` : '', d.after ? `Now: ${d.after}` : '', d.why ? `Why: ${d.why}` : ''].filter(Boolean)
  })
}

/**
 * Everything the pane shows of an item, as lines of words, after its title: for a row what was seen and expected,
 * each check, and what the change says of its items; for a line never seen running why, and its items; for a check on
 * existing behaviour, the check. What ⌘F finds on the item, and what Ask quotes into its thread so the thread knows
 * what it is about.
 */
export function itemLines(p: Page, item: PageItem): string[] {
  const lines = item.kind === 'row'
    ? [...(item.row.group === 'broken' ? [...(rowSaw(item.row) ? [`Saw: ${item.row.seen}`] : []), ...(item.row.expected ? [`Expected: ${item.row.expected}`] : [])] : []),
        ...rowObservations(p, item.row).flatMap(checkLines), ...detailLines(p, item.row.items)]
    : item.kind === 'unseen'
      ? [`${unseenTag(item.unseen)}. ${unseenWhy(item.unseen)}`, ...detailLines(p, item.unseen.items)]
      : item.kind === 'gone'
        ? [item.gone.why, ...rowObservations(p, item.gone).flatMap(checkLines)]
        : checkLines(item.obs)
  return lines.map((l) => displayText(l)).filter(Boolean)
}

/** The kinds of walkthrough item a page item can be, as a behaviour row names them. */
const ROW_KIND: Record<string, RowKind> = {
  criterion: 'criterion', scenario: 'scenario', journeys: 'journey', screens: 'screen', rules: 'rule', contracts: 'contract',
  existing_users: 'existing', outputs: 'output', copy: 'copy'
}

/**
 * Ask about an item: what its thread quotes (its title and every line the pane shows), and its thread. An item that is
 * one behaviour (`item:<id>`) asks in that behaviour's own thread, the one its row had in the view before this page
 * (Behaviour.tsx Shell: `behaviour <id>`), and a decision recorded from it is about it; any other item has a thread of
 * its own by its key, which stays the same as its words are captioned again.
 */
export function itemAsk(p: Page, item: PageItem): { text: string; where: string; about: BehaviourRef | null; thread: string } {
  const title = displayText(itemTitle(item))
  const id = item.key.startsWith('item:') ? item.key.slice(5) : null
  const d = id ? p.detail[id] : null
  const about: BehaviourRef | null = id ? { id, kind: ROW_KIND[d?.kind ?? ''] ?? 'criterion', question: 'behaves', statement: displayText(d?.title || title) } : null
  return {
    text: [title, ...itemLines(p, item)].join('\n'),
    where: `Behavior · ${itemGroup(item)}`,
    about,
    thread: itemThread(item.key)
  }
}

/** The conversation of one shift of The change, which stays the same as its words are captioned again. */
export const shiftThread = (id: string): string => passageKey(`page shift:${id}`, '')

/** The conversation of an item of the page, by its key (itemAsk). */
export const itemThread = (key: string): string => (key.startsWith('item:') ? passageKey(`behaviour ${key.slice(5)}`, '') : passageKey(`page ${key}`, ''))

/** The find bar's place for an item of the page (`data-entity` on the item and on the pane showing it). */
export const pageEntity = (key: string) => `page:${key}`
