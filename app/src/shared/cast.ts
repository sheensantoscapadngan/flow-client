// A terminal recording of a command-line test (lib/flowcast.py, `flow rec`): an asciicast v2 file read tolerantly, and
// what its player needs (components/behaviour/page/CastPlayer.tsx): its events with long pauses shortened, and the
// size of terminal its output fills, so a short output is not drawn in a big empty box.

export type CastCut = 'size' | 'time' | 'stopped'

export interface CastEvent {
  /** Seconds from the start. */
  t: number
  data: string
}

export interface Cast {
  width: number
  height: number
  command: string
  exit: number | null
  duration: number | null
  cut: CastCut | null
  /** The longest pause it plays as recorded, in seconds; longer ones are shortened to this. */
  idle: number
  events: CastEvent[]
}

/** The longest pause a player keeps when the recording sets none, in seconds. */
export const IDLE_LIMIT = 1
/** The most events read from one recording. */
export const CAST_EVENTS_MAX = 100_000
const SIZE_MAX = 500

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null)
const size = (v: unknown, dflt: number) => {
  const n = num(v)
  return n && n >= 1 ? Math.min(Math.round(n), SIZE_MAX) : dflt
}

/** An asciicast v2 file, or null when it is not one. Only output events are kept, in order of time. */
export function parseCast(text: string): Cast | null {
  const lines = text.split('\n')
  let header: Record<string, unknown>
  try {
    header = JSON.parse(lines[0] ?? '')
  } catch {
    return null
  }
  if (!header || typeof header !== 'object' || Array.isArray(header) || header.version !== 2) return null
  const flow = header.flow && typeof header.flow === 'object' && !Array.isArray(header.flow) ? (header.flow as Record<string, unknown>) : {}
  const events: CastEvent[] = []
  let last = 0
  for (const line of lines.slice(1)) {
    if (!line.trim() || events.length >= CAST_EVENTS_MAX) continue
    let e: unknown
    try {
      e = JSON.parse(line)
    } catch {
      continue
    }
    if (!Array.isArray(e) || e[1] !== 'o' || typeof e[2] !== 'string') continue
    const t = Math.max(last, num(e[0]) ?? last)
    events.push({ t, data: e[2] })
    last = t
  }
  const exit = num(flow.exit)
  const idle = num(header.idle_time_limit)
  return {
    width: size(header.width, 80),
    height: size(header.height, 24),
    command: typeof header.command === 'string' ? header.command : '',
    exit: exit !== null && Number.isInteger(exit) ? exit : null,
    duration: num(flow.duration) ?? num(header.duration) ?? (events.length ? events[events.length - 1].t : null),
    cut: flow.cut === 'size' || flow.cut === 'time' || flow.cut === 'stopped' ? flow.cut : null,
    idle: idle && idle > 0 ? Math.min(idle, IDLE_LIMIT) : IDLE_LIMIT,
    events
  }
}

/** The events as a player plays them: every pause longer than `limit` seconds shortened to `limit`. */
export function shortenPauses(events: CastEvent[], limit: number): CastEvent[] {
  let at = 0
  let prev = 0
  return events.map((e) => {
    at += Math.min(Math.max(0, e.t - prev), limit)
    prev = e.t
    return { t: at, data: e.data }
  })
}

/** Everything the recording printed, at once: its last screen. */
export const castOutput = (cast: Pick<Cast, 'events'>): string => cast.events.map((e) => e.data).join('')

// A program that draws on the whole screen (a full-screen view, a cursor moved up or to a place, the screen cleared)
// is shown at the size it ran in.
const DRAWS = /\x1b\[\?1049h|\x1b\[\d*(?:;\d*)?[Hf]|\x1b\[\d*[AF]|\x1b\[[0-3]?J/
const ESCAPES = /\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b\[[0-9;?<>=!]*[ -/]*[@-~]|\x1b[()][0-9A-Za-z]|\x1b[=>78DEHMNOZc]/g

/** The terminal a recording's output fills: as many columns as its longest line (at least 20) and as many rows as its
 * lines take, each at most what it ran in; the whole size for a program that draws on the whole screen. */
export function castSize(cast: Pick<Cast, 'width' | 'height' | 'events'>): { cols: number; rows: number } {
  const out = castOutput(cast)
  if (DRAWS.test(out)) return { cols: cast.width, rows: cast.height }
  // A line written over after a carriage return is as wide as the widest of its writes.
  const lines = out.replace(ESCAPES, '').replace(/\r\n/g, '\n').split('\n')
    .map((l) => Math.max(0, ...l.split('\r').map((part) => [...part].length)))
  const cols = Math.min(cast.width, Math.max(20, ...lines))
  const rows = lines.reduce((n, len) => n + Math.max(1, Math.ceil(len / cast.width)), 0)
  return { cols, rows: Math.max(1, Math.min(cast.height, rows)) }
}

/** How long it ran, as a person says it: 0.4 s, 12 s, 2 min 5 s. */
export function castTime(seconds: number | null): string {
  if (seconds === null) return ''
  if (seconds < 10) return `${seconds.toFixed(1)} s`
  if (seconds < 60) return `${Math.round(seconds)} s`
  const m = Math.floor(seconds / 60)
  const s = Math.round(seconds % 60)
  return s ? `${m} min ${s} s` : `${m} min`
}

/** What a cut recording says about where it stops. */
export const CUT_WORDS: Record<CastCut, string> = {
  size: 'Flow cut the recording: there was too much output',
  time: 'Flow stopped the command: it ran too long',
  stopped: 'The recording was stopped'
}
