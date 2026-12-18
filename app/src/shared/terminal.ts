// Terminals inside the app (design.md, "Terminals"): what the window and the main process agree on, kept free of Node,
// Electron and React so it is unit-tested. The terminals themselves live in the main process (main/terminals.ts), one
// lib/flowpty.py each; the window only shows them (components/Terminal.tsx).

/** Where a terminal opens. The window names a card (the main process finds its folder and machine), the home folder,
 * or one of the repositories the app knows; never a folder or a command line of its own. */
export type TermWhere = { kind: 'card'; card: string } | { kind: 'home' } | { kind: 'repo'; repo: string }

export type TermState = 'starting' | 'running' | 'ended' | 'failed'

/** One terminal, as the window shows it. */
export interface TermInfo {
  id: string
  /** The pane it belongs to: the card's key, or HOME_PANE for the terminals outside any card. */
  pane: string
  /** Its number in the pane: "Terminal" is 1, then "Terminal 2". */
  n: number
  /** Where it runs, for its tooltip and an ended line: the folder (with ~ for the home folder). */
  folder: string
  /** The machine it runs on, for a card on another machine; null on this computer. */
  machine: string | null
  state: TermState
  /** How the shell ended (state ended). */
  code: number | null
  /** Why it did not start or the connection ended, in plain words (state failed). */
  error: string | null
  /** What ssh said, for a Details disclosure. */
  details: string | null
}

/** The pane of the terminals opened outside any card (the bottom panel). */
export const HOME_PANE = 'terminals'

/** How much of each terminal's output the main process keeps for a window that comes back (a reload, another card). */
export const SCROLLBACK_BYTES = 512 * 1024

/** The tab's name: "Terminal", then "Terminal 2", "Terminal 3". */
export function termTitle(n: number): string {
  return n <= 1 ? 'Terminal' : `Terminal ${n}`
}

/** The number for a new terminal in a pane: one after the highest open, so a name is never reused while it shows. */
export function nextNumber(taken: number[]): number {
  return taken.length ? Math.max(...taken) + 1 : 1
}

/** A request from the window, read strictly: anything else is refused. */
export function toWhere(v: unknown): TermWhere | null {
  if (!v || typeof v !== 'object') return null
  const r = v as Record<string, unknown>
  if (r.kind === 'home') return { kind: 'home' }
  if (r.kind === 'card' && typeof r.card === 'string' && r.card.trim() && r.card.length <= 300) return { kind: 'card', card: r.card }
  if (r.kind === 'repo' && typeof r.repo === 'string' && r.repo.trim() && r.repo.length <= 1000) return { kind: 'repo', repo: r.repo }
  return null
}

/** The pane a terminal opened at `where` belongs to. */
export function paneOfWhere(where: TermWhere): string {
  return where.kind === 'card' ? where.card : HOME_PANE
}

/** A folder for showing: the home folder as ~. */
export function tildePath(path: string, home: string): string {
  if (!home) return path
  const h = home.replace(/\/+$/, '')
  return path === h ? '~' : path.startsWith(h + '/') ? `~${path.slice(h.length)}` : path
}

/** The line a terminal shows once its shell is gone, in plain words. */
export function endedLine(t: Pick<TermInfo, 'state' | 'code' | 'machine' | 'error'>): string {
  if (t.state === 'failed') return t.error ?? 'This terminal didn’t start.'
  if (t.machine && t.code === 255) return `The connection to ${t.machine} ended.`
  if (t.code == null || t.code === 0) return 'The shell ended.'
  return `The shell ended with exit code ${t.code}.`
}

/** The question before closing a terminal that is running something besides its shell. */
export function closeQuestion(title: string, program: string | null): string {
  return `${program ? program : 'A program'} is still running in ${title}. Close it anyway?`
}

/** The window's copy of a terminal just opened, from the open call's answer: unless its `term-state` (newer: it
 * started, or failed, at once) came first, which stays. Answers what the window has for it. */
export function keepOpened(known: Map<string, TermInfo>, opened: TermInfo): { info: TermInfo; changed: boolean } {
  const had = known.get(opened.id)
  if (had) return { info: had, changed: false }
  known.set(opened.id, opened)
  return { info: opened, changed: true }
}

/** A terminal list from the main process, read tolerantly. */
export function toTermInfos(v: unknown): TermInfo[] {
  if (!Array.isArray(v)) return []
  return v.filter((t): t is TermInfo => Boolean(t) && typeof t === 'object' && typeof (t as TermInfo).id === 'string' && typeof (t as TermInfo).pane === 'string')
}

// ------------------------------------------------------------------------------------------------ the look

/** The app's CSS tokens a terminal's colours come from (styles.css). */
export interface TermTokens {
  bg: string
  text: string
  muted: string
  selection: string
  dark: boolean
}

/** xterm's theme from the app's tokens: its background and text, and an ANSI palette that reads on it in light and
 * dark (the light one darker, so yellow and cyan are not lost on white). */
export function termTheme(t: TermTokens) {
  const ansi = t.dark
    ? { black: '#3f3f46', red: '#f87171', green: '#4ade80', yellow: '#facc15', blue: '#60a5fa', magenta: '#c084fc', cyan: '#22d3ee', white: '#d4d4d8',
        brightBlack: '#71717a', brightRed: '#fca5a5', brightGreen: '#86efac', brightYellow: '#fde047', brightBlue: '#93c5fd', brightMagenta: '#d8b4fe', brightCyan: '#67e8f9', brightWhite: '#fafafa' }
    : { black: '#18181b', red: '#b91c1c', green: '#15803d', yellow: '#a16207', blue: '#1d4ed8', magenta: '#7e22ce', cyan: '#0e7490', white: '#71717a',
        brightBlack: '#52525b', brightRed: '#dc2626', brightGreen: '#16a34a', brightYellow: '#ca8a04', brightBlue: '#2563eb', brightMagenta: '#9333ea', brightCyan: '#0891b2', brightWhite: '#a1a1aa' }
  return { background: t.bg, foreground: t.text, cursor: t.text, cursorAccent: t.bg, selectionBackground: t.selection, scrollbarSliderBackground: t.muted, ...ansi }
}
