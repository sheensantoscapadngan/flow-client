// A behaviour proven by commands and API calls, as a checklist (components/behaviour/page/Checklist.tsx): one line per
// test, what it saw, how it ended and the command or call it made, its terminal or its calls a click away; never a stack
// of terminals the length of everything they printed. However many tests prove a behaviour, the detail at rest is as
// long as its tests at one line each, the first few shown and the rest behind "Show N more", and a test that needs the
// person (it failed, it waits on them, it did not run) is always among the first shown.
import { callSummary } from './exchange'
import { isPicture, seconds, type PageFrame, type PageObservation } from './page'
import { commandLines, isRun } from './session'

type Result = PageObservation['result']

/** One test of a behaviour, as one line. */
export interface ChecklistLine {
  /** The test's id (its scenario), or its check's when it has none. */
  key: string
  /** Its checks, in order. */
  obs: PageObservation[]
  /** The result that needs the person most among its checks; null for frames no check names. */
  result: Result | null
  /** What it saw: its one check's caption, or with several the test's name when it has one. */
  title: string
  /** What it ran, in order: each command as typed (its first line), each call as its method, path and status. The
   * line says them all on hover; opened, it shows each. */
  ran: string[]
  /** The first of them as the line's column shows it: a command without the words every line's first command begins
   * with (`./bin/shop orders export --format json`), so the part that differs shows ("… --status paid"); a call as
   * its method and its path without the part every line's first path begins with ("GET …/43"). */
  short: string
  /** How many it ran past the first: "+2" beside `short`, never cut. */
  more: number
  /** Its commands and calls, each once. */
  frames: PageFrame[]
}

/** The order a line's result asks for the person's eye: failed, waiting on them, could not run, not run, then works. */
const NEED: Record<Result, number> = { broken: 0, waits: 1, couldnt: 2, skipped: 3, works: 4 }

/** Whether a line needs the person: anything but works. */
export const needsLook = (l: Pick<ChecklistLine, 'result'>): boolean => l.result !== null && l.result !== 'works'

/** Whether a behaviour's frames read as a checklist: commands and calls only. A screen, a picture or a video is looked
 * at, and keeps its own place. */
export const isChecklist = (frames: PageFrame[], videos: number): boolean =>
  videos === 0 && frames.length > 0 && frames.every((f) => !isPicture(f) && (isRun(f) || (f.kind === 'exchange' && Boolean(f.exchange))))

/** Whether a frame says how long it took itself: a recorded run, in the facts line under its window, or a call Flow
 * timed, on its line. */
const timed = (f: PageFrame): boolean =>
  (f.kind === 'cast' && f.cast?.duration != null) || (f.kind === 'exchange' && f.exchange?.kind === 'http' && f.exchange.ms != null)

/** A check's step and how long it took ("Run the export · 0.8 s"), or '' when it has none or one of its frames already
 * says how long: one quiet line of facts per run, never the same time twice. */
export function stepLine(o: Pick<PageObservation, 'step' | 'frames'>): string {
  if (!o.step || o.frames.some(timed)) return ''
  return `${o.step.name}${o.step.ms != null ? ` · ${seconds(o.step.ms)}` : ''}`
}

/** A frame's one line: its command as typed (its first line), or its call's method, path and status. */
export function frameLine(f: PageFrame): string {
  if (f.kind === 'cast' && f.cast) return commandLines(f.cast.command)[0]?.text ?? ''
  const x = f.exchange
  if (!x) return ''
  if (x.kind === 'cli') return commandLines(x.request)[0]?.text ?? ''
  const s = callSummary(x)
  return [s.method, s.path].filter(Boolean).join(' ') + (s.words ? ` → ${s.words}` : '')
}

/** A frame as a line's column starts from: a command as typed (its first line), or a call's method and path. */
function columnOf(f: PageFrame): { method: string | null; text: string } {
  const x = f.kind === 'exchange' ? f.exchange : null
  if (x?.kind !== 'http') return { method: null, text: frameLine(f) }
  const s = callSummary(x)
  return { method: s.method, text: s.path }
}

const sameFrame = (a: PageFrame, b: PageFrame) =>
  a.cast && b.cast ? a.cast.src === b.cast.src : Boolean(a.exchange && b.exchange && a.exchange.request === b.exchange.request && a.exchange.response === b.exchange.response)

/**
 * A behaviour's tests as lines, in the order they ran: its checks grouped by test, each with its frames (a frame shown
 * by two checks of a test once). `names`: a test's name, for a test with several checks. Frames no check of the
 * behaviour names are a line of their own each.
 */
export function checklistLines(obs: PageObservation[], frames: PageFrame[], names: (scenario: string) => string = () => ''): ChecklistLine[] {
  const lines: ChecklistLine[] = []
  const byKey = new Map<string, ChecklistLine>()
  for (const o of obs) {
    const key = o.scenario ?? o.id
    let line = byKey.get(key)
    if (!line) {
      line = { key, obs: [], result: null, title: '', ran: [], short: '', more: 0, frames: [] }
      byKey.set(key, line)
      lines.push(line)
    }
    line.obs.push(o)
  }
  const lineOf = new Map(obs.map((o) => [o.id, byKey.get(o.scenario ?? o.id)!]))
  for (const f of frames) {
    let line = lineOf.get(f.obs)
    if (!line) {
      line = { key: f.obs || `frame:${lines.length}`, obs: [], result: null, title: f.caption, ran: [], short: '', more: 0, frames: [] }
      lines.push(line)
      if (f.obs) lineOf.set(f.obs, line)
    }
    if (!line.frames.some((g) => sameFrame(g, f))) line.frames.push(f)
  }
  for (const l of lines) {
    if (l.obs.length) {
      l.result = l.obs.map((o) => o.result).reduce((a, b) => (NEED[b] < NEED[a] ? b : a))
      l.title = (l.obs.length > 1 && l.obs[0].scenario && names(l.obs[0].scenario)) || l.obs[0].caption
    }
    l.ran = l.frames.map(frameLine).filter(Boolean)
    l.more = Math.max(0, l.ran.length - 1)
  }
  // Each line's first command or call, less what every line's first one begins with.
  const firsts = lines.map((l) => (l.frames[0] ? columnOf(l.frames[0]) : null))
  const words = sharedWords(firsts.filter((c) => c && c.method === null && c.text).map((c) => c!.text))
  const path = sharedPath(firsts.filter((c) => c && c.method !== null).map((c) => c!.text))
  lines.forEach((l, i) => {
    const c = firsts[i]
    if (!c || !c.text) return
    if (c.method === null) l.short = words && c.text.length > words.length ? `… ${c.text.slice(words.length).trimStart()}` : c.text
    else l.short = [c.method, path ? `…/${c.text.slice(path.length)}` : c.text].filter(Boolean).join(' ')
  })
  return lines
}

/** The path every one of some calls' paths begins with, up to a slash, when there are two or more, they share at least
 * one part after the root, and each has more after it; '' otherwise ("/orders/" of "/orders/42" and "/orders/43"). */
export function sharedPath(paths: string[]): string {
  if (paths.length < 2) return ''
  const parts = paths.map((p) => p.split('/'))
  let n = 0
  while (parts.every((x) => x.length > n + 1 && x[n] === parts[0][n])) n++
  return n >= 2 ? `${parts[0].slice(0, n).join('/')}/` : ''
}

/** The words every one of some lines begins with, when there are two lines or more and they share at least two words
 * and each has more after them; '' otherwise. */
export function sharedWords(texts: string[]): string {
  if (texts.length < 2) return ''
  const words = texts.map((t) => t.split(' '))
  let n = 0
  while (words.every((w) => w.length > n + 1 && w[n] === words[0][n])) n++
  return n >= 2 ? words[0].slice(0, n).join(' ') : ''
}

/** How many lines show before "Show N more": four read at a glance as a set, under the detail's head, with room for
 * what the change says below them on one screen. */
export const FIRST_LINES = 4

/**
 * The lines in the order shown, those that need the person first (each class in the order run), and how many show
 * before "Show N more": the first FIRST_LINES, or every line that needs the person when there are more of those; a
 * list only one longer shows whole, so "Show 1 more" never hides a line.
 */
export function shownFirst(lines: ChecklistLine[], first = FIRST_LINES): { lines: ChecklistLine[]; shown: number } {
  const rank = (l: ChecklistLine) => (l.result === null ? NEED.works : NEED[l.result])
  const ordered = lines.map((l, i) => ({ l, i })).sort((a, b) => rank(a.l) - rank(b.l) || a.i - b.i).map((x) => x.l)
  const shown = Math.max(first, ordered.filter(needsLook).length)
  return { lines: ordered, shown: ordered.length <= shown + 1 ? ordered.length : shown }
}
