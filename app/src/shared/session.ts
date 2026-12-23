// What a command-line test ran, shown as the terminal session it was (components/behaviour/page/CastPlayer.tsx): each
// command after its own prompt, in the order run, its output under it, in one terminal, never one box per command. A
// command recorded by `flow rec` plays its real output with its real timing; one the tester could only write down
// (an exchange of kind cli) prints what they wrote. The facts about the run (how each command ended, how long it took,
// that Flow cut it) are a quiet line outside the terminal, never printed into it.
import { castOutput, castSize, castTime, CUT_WORDS, lineWidth, shortenPauses, type Cast, type CastCut, type CastEvent } from './cast'
import { beforeLabel, type PageCastFile, type PageFrame } from './page'

/** One command of a session. */
export interface RunCommand {
  /** The command line as typed. */
  command: string
  /** Its recording, played; null for a command written down, whose output is `text`. */
  cast: PageCastFile | null
  text: string | null
  exit: number | null
  duration: number | null
  cut: CastCut | null
}

/** The commands one test ran, in order, and the same commands run before the change (on the base branch, or in the
 * Before pass), those that were. */
export interface TerminalRun {
  /** The same for as long as its commands are: a retest that wrote a recording again is another session. */
  key: string
  after: RunCommand[]
  before: RunCommand[] | null
  /** What the Before is called (shared/page.ts beforeLabel): said plainly when it was seen on an older base. */
  beforeLabel: string
  /** What its frames say was seen, each once, in order. */
  captions: string[]
  /** The test that ran them, when its frames say. */
  scenario: string | null
}

/** Whether a frame is a command run: a recording, or a command written down. */
export const isRun = (f: PageFrame): boolean => Boolean((f.kind === 'cast' && f.cast) || (f.kind === 'exchange' && f.exchange?.kind === 'cli'))

/** A frame's command, as it ran after the change. */
function commandOf(f: PageFrame): RunCommand {
  if (f.kind === 'cast' && f.cast) {
    const c = f.cast
    return { command: c.command, cast: { src: c.src, exit: c.exit, duration: c.duration, cut: c.cut, seen: c.seen }, text: null, exit: c.exit, duration: c.duration, cut: c.cut }
  }
  const x = f.exchange!
  return { command: x.request, cast: null, text: x.response, exit: x.status ?? null, duration: null, cut: null }
}

/** The same command before the change, when it was run there: the base branch's recording, or the Before pass's. */
function beforeOf(f: PageFrame): RunCommand | null {
  if (f.kind === 'cast' && f.cast?.base) {
    const b = f.cast.base
    return { command: f.cast.command, cast: b, text: null, exit: b.exit, duration: b.duration, cut: b.cut }
  }
  const b = f.base?.frame
  return b && isRun(b) ? commandOf(b) : null
}

const sameCommand = (a: RunCommand, b: RunCommand) => (a.cast && b.cast ? a.cast.src === b.cast.src : a.command === b.command && a.text === b.text)

/** The session some frames of one test show: each command once (two checks shown by the same run name it twice), in
 * their order. */
export function runOf(frames: PageFrame[]): TerminalRun {
  const after: RunCommand[] = []
  const before: RunCommand[] = []
  for (const f of frames) {
    const c = commandOf(f)
    if (after.some((x) => sameCommand(x, c))) continue
    after.push(c)
    const b = beforeOf(f)
    if (b) before.push(b)
  }
  const based = frames.find((f) => f.base)
  return {
    key: JSON.stringify([after, before].map((cmds) => cmds.map((c) => (c.cast ? [c.cast.src, c.cast.seen ?? null, c.exit, c.duration] : [c.command, c.text, c.exit])))),
    after,
    before: before.length ? before : null,
    beforeLabel: based?.base ? beforeLabel(based.base) : 'Before',
    captions: [...new Set(frames.map((f) => f.caption).filter(Boolean))],
    scenario: frames[0] ? testOf(frames[0]) : null
  }
}

/** The test a frame is of (its observation's scenario), or null when it does not say. */
const testOf = (f: PageFrame): string | null => (f.obs.includes('/') ? f.obs.slice(0, f.obs.indexOf('/')) : null)

export type FrameGroup = { kind: 'run'; key: string; run: TerminalRun } | { kind: 'frame'; key: string; frame: PageFrame }

/** Frames as a detail shows them: the commands one test ran next to each other are one session; every other frame
 * shows on its own. */
export function frameGroups(frames: PageFrame[]): FrameGroup[] {
  const out: FrameGroup[] = []
  let held: PageFrame[] = []
  const flush = () => {
    if (held.length) out.push({ kind: 'run', key: `run:${out.length}`, run: runOf(held) })
    held = []
  }
  for (const f of frames) {
    if (isRun(f) && held.length && testOf(f) !== null && testOf(f) === testOf(held[0])) {
      held.push(f)
      continue
    }
    flush()
    if (isRun(f)) held = [f]
    else out.push({ kind: 'frame', key: `frame:${out.length}`, frame: f })
  }
  flush()
  return out
}

// ------------------------------------------------------------------------------------------------ the facts

/** Whether a command ended with an error. */
export const failedExit = (c: Pick<RunCommand, 'exit'>): boolean => c.exit !== null && c.exit !== 0

/** "a, b and c". */
const list = (xs: string[]) => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`)

/**
 * The facts of a session, in one quiet line: how its commands ended and how long they took ("Exited 0 · 1.0 s"; "2
 * commands · exited 0 and 2 · 1.1 s"), and that Flow cut one, in words.
 */
export function runFacts(cmds: RunCommand[]): string {
  if (!cmds.length) return ''
  const exits = cmds.map((c) => c.exit).filter((e): e is number => e !== null)
  const times = cmds.map((c) => c.duration).filter((d): d is number => d !== null)
  const time = times.length ? castTime(times.reduce((a, b) => a + b, 0)) : ''
  const cut = cmds.find((c) => c.cut)?.cut
  const ended = cmds.length === 1
    ? (exits.length ? `Exited ${exits[0]}` : '')
    : exits.length === cmds.length && new Set(exits).size === 1 ? `each exited ${exits[0]}` : exits.length ? `exited ${list(cmds.map((c) => (c.exit === null ? '?' : String(c.exit))))}` : ''
  return [cmds.length > 1 ? `${cmds.length} commands` : '', ended, time, cut ? CUT_WORDS[cut] : ''].filter(Boolean).join(' · ')
}

// ------------------------------------------------------------------------------------------------ playing

/** The prompt before each command: a dim `$`, the colours of the output before it ended and the cursor shown again; a
 * line that goes on from one ending in a backslash gets a shell's `>`. */
export const PROMPT = '\x1b[0m\x1b[?25h\x1b[90m$\x1b[0m '
const GOES_ON = '\x1b[90m>\x1b[0m '
/** Typing: seconds a character, at most this long for one command, then the pause before Enter. */
export const TYPE_S = 0.03
export const TYPE_MAX_S = 1.2
export const ENTER_S = 0.25
/** The pause between one command's end and the next prompt. */
export const NEXT_S = 0.6

/** A command's lines as a shell shows them typed: each after the prompt `$`, except one that goes on from a line ending
 * in a backslash, after `>`. A command written down on several lines is several commands, as typing it would be. */
export function commandLines(command: string): { prompt: '$' | '>'; text: string }[] {
  const lines = command.replace(/\r\n/g, '\n').split('\n')
  return lines.map((text, i) => ({ prompt: i > 0 && lines[i - 1].endsWith('\\') ? '>' : '$', text }))
}

/** One command as the player plays it: its line, its output from the moment it starts (pauses already shortened), and
 * the size of terminal it ran in. */
export interface Played {
  command: string
  events: CastEvent[]
  width: number
  height: number
}

/** A written-down output's terminal: as wide as recordings are made, and as tall as it is. */
const TEXT_SIZE = { width: 100, height: 500 }

/** A command's output for the player: a recording's events, its long pauses shortened; a written-down output at once,
 * its lines ended as a terminal ends them. */
export function playedOf(c: Pick<RunCommand, 'command' | 'text'>, cast: Cast | null): Played {
  if (cast) return { command: c.command, events: shortenPauses(cast.events, cast.idle), width: cast.width, height: cast.height }
  const text = (c.text ?? '').replace(/\r?\n/g, '\r\n')
  return { command: c.command, events: text ? [{ t: 0.1, data: text.endsWith('\r\n') ? text : `${text}\r\n` }] : [], ...TEXT_SIZE }
}

/**
 * A session as one timeline: for each command its prompt, the command typed out (at once with `typing` off: reduced
 * motion, or a side shown whole), Enter, then its output at its own times; then the next command's prompt; a last
 * prompt at the end, as a terminal waits after the last command. Each output ends its own line, so the next prompt
 * never lands on it.
 */
export function sessionTimeline(parts: Played[], typing = true): CastEvent[] {
  const out: CastEvent[] = []
  const put = (t: number, data: string) => {
    const last = out[out.length - 1]
    if (last && last.t === t) last.data += data
    else out.push({ t, data })
  }
  let at = 0
  parts.forEach((p, i) => {
    if (i > 0) at += NEXT_S
    commandLines(p.command).forEach((l, j) => {
      if (j > 0) put(at, '\r\n')
      put(at, l.prompt === '$' ? PROMPT : GOES_ON)
      const chars = [...l.text]
      if (typing && chars.length) {
        const step = Math.min(TYPE_S, TYPE_MAX_S / chars.length)
        for (const ch of chars) put((at += step), ch)
      } else put(at, l.text)
    })
    if (typing) at += ENTER_S
    put(at, '\r\n')
    const start = at
    let tail = ''
    for (const e of p.events) {
      at = Math.max(at, start + e.t)
      put(at, e.data)
      tail = (tail + e.data).slice(-2)
    }
    if (tail && !tail.endsWith('\n')) put(at, '\r\n')
  })
  put(parts.length ? at + NEXT_S / 2 : 0, PROMPT)
  return out
}

/** Everything a session prints, at once: its last screen. */
export const sessionScreen = (parts: Played[]): string => sessionTimeline(parts, false).map((e) => e.data).join('')

/** The terminal a session fills: as wide as its widest line, its prompts' included, and as tall as its lines with the
 * last prompt, each at most the size its commands ran in and the whole at most `max`; a program that draws on the
 * whole screen at the size it ran in. */
export function sessionSize(parts: Played[], max = { cols: 100, rows: 40 }): { cols: number; rows: number } {
  const widest = Math.min(max.cols, Math.max(20, ...parts.map((p) => p.width)))
  // Each output without the newline it ends on: the line after it is the next prompt's.
  const outs = parts.map((p) => {
    const data = castOutput(p).replace(/\r?\n$/, '')
    return data ? castSize({ width: p.width, height: p.height, events: [{ t: 0, data }] }) : { cols: 0, rows: 0 }
  })
  const prompts = parts.flatMap((p) => commandLines(p.command).map((l) => 2 + lineWidth(l.text)))
  const cols = Math.min(widest, Math.max(20, ...outs.map((o) => o.cols), ...prompts))
  const rows = 1 + prompts.reduce((n, w) => n + Math.max(1, Math.ceil(w / cols)), 0) + outs.reduce((n, o) => n + o.rows, 0)
  return { cols, rows: Math.min(max.rows, rows) }
}
