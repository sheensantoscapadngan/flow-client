// The keys a terminal can't otherwise tell apart (design.md, "Terminals"). A terminal sends the same byte for Enter and
// Shift+Enter, so a program that gives them different meanings (a new line in Claude Code or Codex, an editor's own
// keys) never sees the second. Programs that can use more ask for it with the kitty keyboard protocol
// (https://sw.kovidgoyal.net/kitty/keyboard-protocol/), over ssh too: this is its first level, "disambiguate escape
// codes", the one they need. xterm.js 6 has none of it.
//
// Two halves. KeyModes reads what a program asks for out of the terminal's output, and answers it: the main process
// keeps one per terminal, so it holds while no window shows the terminal and after one comes back. encodeKey is what
// the window sends for a key while a program has asked. Until one does, and in every program that never does (a plain
// shell), every key is what it always was.

/** The levels supported, as the protocol's flags: 1, disambiguate escape codes. A program that asks for more is told. */
export const KEYS_DISAMBIGUATE = 1

/** The most levels kept for one screen: past it the oldest goes, as the protocol says to. */
const STACK_MAX = 32

interface Screen {
  flags: number
  stack: number[]
}

const ESC = '\x1b'
// eslint-disable-next-line no-control-regex
const ASKS = /\x1bc|\x1b\[(?:([>=<?])([\d;:]*)u|\?([\d;]*)([hl]))/g
/** A piece of one of these at the end of what has arrived: kept until the rest comes. */
// eslint-disable-next-line no-control-regex
const PART = /\x1b(?:\[(?:[>=<?][\d;:]{0,32})?)?$/

/** What the programs in one terminal have asked its keys to be, read from their output. */
export class KeyModes {
  // A full-screen program's screen has its own, so its leaving puts back what was there before it.
  private main: Screen = { flags: 0, stack: [] }
  private alt: Screen = { flags: 0, stack: [] }
  private inAlt = false
  private part = ''

  /** The level in force now, for encodeKey. */
  get flags(): number {
    return this.screen.flags
  }

  private get screen(): Screen {
    return this.inAlt ? this.alt : this.main
  }

  /** The output as it arrives; what to answer the program with, or an empty string. */
  read(output: Uint8Array): string {
    // Most output is plain text: nothing to look for in it.
    if (!this.part && !output.includes(0x1b)) return ''
    let text = this.part
    for (let i = 0; i < output.length; i += 0x2000) text += String.fromCharCode(...output.subarray(i, i + 0x2000))
    this.part = PART.exec(text)?.[0] ?? ''
    let answer = ''
    for (const [all, kind, params, modes, onOff] of text.matchAll(ASKS)) {
      if (all === `${ESC}c`) {
        this.reset()
      } else if (onOff) {
        if (modes.split(';').some((m) => m === '1049' || m === '1047' || m === '47')) this.inAlt = onOff === 'h'
      } else if (kind === '?') {
        answer += `${ESC}[?${this.flags}u`
      } else this.ask(kind, params.split(';').map((n) => Number.parseInt(n, 10)))
    }
    return answer
  }

  private ask(kind: string, [first, second]: number[]) {
    const s = this.screen
    const flags = (first || 0) & KEYS_DISAMBIGUATE
    if (kind === '>') {
      s.stack.push(s.flags)
      if (s.stack.length > STACK_MAX) s.stack.shift()
      s.flags = flags
    } else if (kind === '<') {
      for (let n = Math.min(first || 1, STACK_MAX + 1); n > 0; n--) s.flags = s.stack.pop() ?? 0
    } else s.flags = second === 2 ? s.flags | flags : second === 3 ? s.flags & ~flags : flags
  }

  /** A new shell, or a program that reset the terminal: nothing is asked for. */
  reset() {
    this.main = { flags: 0, stack: [] }
    this.alt = { flags: 0, stack: [] }
    this.inAlt = false
    this.part = ''
  }
}

/** The parts of a key press encodeKey reads (a KeyboardEvent has them all). */
export interface KeyPress {
  key: string
  code: string
  shiftKey: boolean
  altKey: boolean
  ctrlKey: boolean
  metaKey: boolean
  isComposing?: boolean
  getModifierState?: (key: string) => boolean
}

const NAMED: Record<string, number> = { Escape: 27, Enter: 13, Tab: 9, Backspace: 127 }

/** The key's own character without its modifiers: the letter or digit on the key when what it types is another
 * alphabet's or a shifted sign, so Ctrl+C is Ctrl+C whatever the layout. */
function plain(e: KeyPress): number | null {
  const letter = /^Key([A-Z])$/.exec(e.code)?.[1]
  const typed = [...e.key].length === 1 ? e.key.toLowerCase() : null
  if (typed && /^[a-z]$/.test(typed)) return typed.charCodeAt(0)
  if (letter) return letter.toLowerCase().charCodeAt(0)
  const digit = /^Digit(\d)$/.exec(e.code)?.[1]
  if (digit && e.shiftKey) return digit.charCodeAt(0)
  return typed ? typed.codePointAt(0)! : null
}

/**
 * What the terminal sends for a key while its program has asked for `flags`, or null for what it always sends. Only
 * the keys that are otherwise ambiguous change: Esc, and Enter, Tab, Backspace and characters with a modifier (a
 * character with Shift alone is that character). On a Mac, Option with a character types that character, as in every
 * Mac app, so it stays text.
 */
export function encodeKey(e: KeyPress, flags: number, mac: boolean): string | null {
  if (!(flags & KEYS_DISAMBIGUATE) || e.isComposing || e.metaKey) return null
  const mods = (e.shiftKey ? 1 : 0) + (e.altKey ? 2 : 0) + (e.ctrlKey ? 4 : 0)
  const named = Object.hasOwn(NAMED, e.key) ? NAMED[e.key] : null
  if (named !== null) {
    if (!mods) return named === 27 ? `${ESC}[27u` : null
    return `${ESC}[${named};${mods + 1}u`
  }
  if (!e.ctrlKey && !e.altKey) return null
  // The key right of the space bar on many layouts types a character of its own (@ or €): text, not Ctrl+Alt.
  if (e.getModifierState?.('AltGraph') || (mac && e.altKey && !e.ctrlKey)) return null
  const code = plain(e)
  return code === null ? null : `${ESC}[${code};${mods + 1}u`
}

/** Whether this is the terminal answering its program (what it is, where the cursor is, a setting, a colour), not
 * something typed or pasted. */
// eslint-disable-next-line no-control-regex
export const isAnswer = (sent: string) => /^\x1b(?:\[[?>]?[\d;]*(?:\$y|[cnR])$|[P\]])/.test(sent)
