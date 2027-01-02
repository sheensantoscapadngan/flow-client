// Ask from anywhere (design.md section 59): a shortcut that works in every app opens a small window over it, holding
// the text highlighted there, and the conversation in it is one of Chat's own. Here: what the window and Settings are
// told, how a shortcut is written and read, and how highlighted text goes into a message. On a Mac only for now.

/** Two keys, easy with one hand. */
export const DEFAULT_SHORTCUT = 'Alt+Space'

/** What was highlighted, and the app it was in. */
export interface Quote {
  app: string
  text: string
  /** It was longer than a message takes; the rest is left out, and the window says so. */
  cut?: boolean
}

/** The longest text taken: pages of it, and still a message. */
export const MAX_QUOTE = 20_000

/** One press of the shortcut. */
export interface OverlayOpen {
  quote: Quote | null
  /** macOS does not let Flow read highlighted text yet. */
  blocked: boolean
  /** The window was hidden: text from an earlier press that nothing was said about is let go. */
  fresh: boolean
}

export interface OverlaySettings {
  on: boolean
  /** As Electron writes one: "Alt+Space". */
  shortcut: string
}

/** What Settings shows. */
export interface OverlayView extends OverlaySettings {
  /** macOS took the shortcut; false when it refused (with it on). */
  working: boolean
  /** macOS lets Flow read highlighted text (Accessibility). */
  allowed: boolean
}

const MODS = ['Control', 'Alt', 'Shift', 'Command'] as const
const SIGNS: Record<string, string> = { Control: '⌃', Alt: '⌥', Shift: '⇧', Command: '⌘' }
const NAMED: Record<string, string> = {
  Space: 'Space', Enter: 'Return', Tab: 'Tab', ArrowUp: 'Up', ArrowDown: 'Down', ArrowLeft: 'Left', ArrowRight: 'Right',
  Backquote: '`', Minus: '-', Equal: '=', BracketLeft: '[', BracketRight: ']', Backslash: '\\', Semicolon: ';', Quote: "'",
  Comma: ',', Period: '.', Slash: '/'
}
const KEYS = new Set(Object.values(NAMED))
const isKey = (k: string) => KEYS.has(k) || /^([A-Z]|\d|F([1-9]|1\d|2[0-4]))$/.test(k)

/** A shortcut as kept, in one order of its keys; null for what can't be one. It is taken from every app, so the ones
 * apps live by are refused: ⇧ alone with a key (capitals), and ⌘ alone with one (⌘C). */
export function cleanShortcut(v: unknown): string | null {
  if (typeof v !== 'string') return null
  const parts = v.split('+')
  const key = parts.pop() ?? ''
  if (!isKey(key) || parts.some((p) => !(MODS as readonly string[]).includes(p))) return null
  const mods = MODS.filter((m) => parts.includes(m))
  if (!/^F\d/.test(key) && !mods.some((m) => m === 'Control' || m === 'Alt') && mods.length < 2) return null
  return [...mods, key].join('+')
}

/** As the keys are marked: "⌥Space", "⌃⌘K". */
export function shortcutLabel(shortcut: string): string {
  const parts = shortcut.split('+')
  const key = parts.pop() ?? ''
  return parts.map((p) => SIGNS[p] ?? p).join('') + key
}

/** The shortcut a key press is, by the key's place (⌥ changes what it types); null while only ⌥, ⌘… are down, or for
 * one that can't be a shortcut. */
export function pressed(e: { code: string; altKey: boolean; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean }): string | null {
  const key = NAMED[e.code] ?? /^Key([A-Z])$/.exec(e.code)?.[1] ?? /^Digit(\d)$/.exec(e.code)?.[1] ?? (/^F\d+$/.test(e.code) ? e.code : null)
  if (!key) return null
  return cleanShortcut([e.ctrlKey && 'Control', e.altKey && 'Alt', e.shiftKey && 'Shift', e.metaKey && 'Command', key].filter(Boolean).join('+'))
}

/** What is kept in the app's settings, whatever is there: on with ⌥Space until the person says otherwise. */
export function overlaySettings(v: unknown): OverlaySettings {
  const o = v && typeof v === 'object' ? (v as Record<string, unknown>) : {}
  return { on: o.on !== false, shortcut: cleanShortcut(o.shortcut) ?? DEFAULT_SHORTCUT }
}

/** The helper's answer (link/select/flow-select.swift); null when nothing was highlighted. */
export function toQuote(out: string): Quote | null {
  let o: unknown
  try {
    o = JSON.parse(out)
  } catch {
    return null
  }
  const { app, text } = (o ?? {}) as Record<string, unknown>
  const words = typeof text === 'string' ? text.replace(/\r\n?/g, '\n').replace(/^\s*\n|\s+$/g, '') : ''
  if (!words.trim()) return null
  return { app: typeof app === 'string' ? app : '', text: words.slice(0, MAX_QUOTE), ...(words.length > MAX_QUOTE ? { cut: true } : {}) }
}

const UNNAMED = 'Highlighted text'

/** The message: what the person wrote, then each quote with where it is from. Their words are first because a chat is
 * titled, and a waiting message shown, by its first line. */
export function withQuotes(quotes: Quote[], text: string): string {
  const quoted = quotes.map((q) => `${q.app ? `From ${q.app}` : UNNAMED}:\n\n${q.text.split('\n').map((l) => `> ${l}`.trimEnd()).join('\n')}`)
  return [text.trim(), ...quoted].filter(Boolean).join('\n\n')
}

const BLOCK = `(?:From [^\\n]+|${UNNAMED}):\\n\\n>[^\\n]*(?:\\n>[^\\n]*)*`
const QUOTED = new RegExp(`(?:^|\\n\\n)(${BLOCK}(?:\\n\\n${BLOCK})*)$`)

/** A message as it was put together: the person's words, and the quotes it ends with. */
export function readQuotes(message: string): { text: string; quotes: Quote[] } {
  const m = QUOTED.exec(message)
  if (!m) return { text: message, quotes: [] }
  const quotes = [...m[1].matchAll(new RegExp(BLOCK, 'g'))].map(([block]) => {
    const [label, ...lines] = block.split('\n')
    const from = label.slice(0, -1)
    return { app: from === UNNAMED ? '' : from.slice('From '.length), text: lines.slice(1).map((l) => l.replace(/^> ?/, '')).join('\n') }
  })
  return { text: message.slice(0, m.index), quotes }
}
