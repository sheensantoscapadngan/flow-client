// The widths of the app's columns (shared/columns.ts), and the guard for the principle behind them: a person can size
// any column, and any pane can fill the window. A bordered column at a fixed width, a pane without Fill the window, or a
// second resize handle beside the one everything uses, for a width or a height, fails here, by reading the code;
// tests/e2e/columns.spec.mts looks at the same on the screen.
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { COLUMN_STEP, columnMax, COLUMNS, columnWidth, draggedSize, readWidth, steppedSize, TERMINALS_HEIGHT, type ColumnRule } from '../../src/shared/columns'

const all = Object.entries(COLUMNS) as [string, ColumnRule][]

describe('a column', () => {
  it('starts where it always did', () => {
    expect(columnWidth(null, 1440, COLUMNS.sidebar)).toBe(220)
    expect(columnWidth(null, 1134, COLUMNS.sidebar)).toBe(220)
    // The window at its smallest, and that with the page zoomed in.
    expect(columnWidth(null, 980, COLUMNS.sidebar)).toBe(220)
    expect(columnWidth(null, 754, COLUMNS.sidebar)).toBe(220)
    expect(columnWidth(null, 760, COLUMNS.chats)).toBe(220)
    expect(columnWidth(null, 914, COLUMNS.chats)).toBe(238)
    expect(columnWidth(null, 1220, COLUMNS.chats)).toBe(280)
    expect(columnWidth(null, 1440, COLUMNS['changes-files'])).toBe(300)
    expect(columnWidth(null, 754, COLUMNS['changes-files'])).toBe(220)
    expect(columnWidth(null, 1220, COLUMNS['ask-pin'])).toBe(448)
    expect(columnWidth(null, 880, COLUMNS['ask-pin'])).toBe(360)
  })

  it('goes from its least to its most, leaving what is beside it the room that needs', () => {
    for (const [id, r] of all) {
      expect(columnWidth(1, 1440, r), id).toBe(r.min)
      expect(columnWidth(9999, 5000, r), id).toBe(r.max)
      expect(columnWidth(9999, r.rest + r.min + 50, r), id).toBe(r.min + 50)
    }
  })

  it('keeps its least in a room too small for both, never less and never nothing', () => {
    for (const [id, r] of all) for (const room of [0, 100, r.rest]) {
      expect(columnWidth(null, room, r), id).toBe(r.min)
      expect(columnMax(room, r), id).toBe(r.min)
    }
  })

  it('shows narrower in a smaller window, and as wide as it was chosen again in a wide one', () => {
    expect(columnWidth(390, 980, COLUMNS.chats)).toBe(390)
    expect(columnWidth(390, 760, COLUMNS.chats)).toBe(320)
    expect(columnWidth(390, 1220, COLUMNS.chats)).toBe(390)
  })

  it('reads back a width, or nothing for what is not one', () => {
    expect(readWidth('312')).toBe(312)
    for (const raw of [null, undefined, '', 'wide', '0', '-20', 'NaN', 'Infinity', '99999']) expect(readWidth(raw)).toBeNull()
  })

  it('follows the pointer and the arrow keys on whichever edge its handle is', () => {
    expect(draggedSize(220, 40, 'right')).toBe(260)
    expect(draggedSize(500, 40, 'left')).toBe(460)
    expect(steppedSize(220, 'ArrowRight', 'right')).toBe(220 + COLUMN_STEP)
    expect(steppedSize(220, 'ArrowLeft', 'right')).toBe(220 - COLUMN_STEP)
    expect(steppedSize(500, 'ArrowLeft', 'left')).toBe(500 + COLUMN_STEP)
    expect(steppedSize(500, 'ArrowRight', 'left')).toBe(500 - COLUMN_STEP)
    for (const key of ['ArrowUp', 'ArrowDown', 'Enter', 'Escape', 'Tab', 'a']) expect(steppedSize(500, key, 'left')).toBeNull()
  })
})

describe('the terminals panel', () => {
  it('is sized by its top edge: up makes it taller, down shorter', () => {
    expect(draggedSize(300, -120, 'top')).toBe(420)
    expect(draggedSize(300, 40, 'top')).toBe(260)
    expect(steppedSize(300, 'ArrowUp', 'top')).toBe(300 + COLUMN_STEP)
    expect(steppedSize(300, 'ArrowDown', 'top')).toBe(300 - COLUMN_STEP)
    for (const key of ['ArrowLeft', 'ArrowRight', 'Enter', 'Escape', 'Tab', 'a']) expect(steppedSize(300, key, 'top')).toBeNull()
  })

  it('starts at 300 px, and always leaves the page above it some room, whatever the window’s height', () => {
    expect(columnWidth(null, 900, TERMINALS_HEIGHT)).toBe(300)
    expect(columnWidth(9999, 900, TERMINALS_HEIGHT)).toBe(740)
    expect(columnWidth(9999, 2400, TERMINALS_HEIGHT)).toBe(2240)
    expect(columnWidth(1, 900, TERMINALS_HEIGHT)).toBe(140)
    expect(columnWidth(500, 600, TERMINALS_HEIGHT)).toBe(440)
    // Zoomed far in, it keeps a few lines.
    expect(columnWidth(500, 250, TERMINALS_HEIGHT)).toBe(140)
  })
})

// ------------------------------------------------------------------------------------------------ the guard

const renderer = join(import.meta.dirname, '..', '..', 'src', 'renderer', 'src')
const code = (readdirSync(renderer, { recursive: true }) as string[]).filter((f) => /\.tsx?$/.test(f))
  .map((file) => ({ file, src: readFileSync(join(renderer, file), 'utf8') }))

/** The class lists that make a column at a width nobody can change: a line down one side, and a width of its own (in px,
 * a share, or Tailwind's steps from 96 px up; less is a strip or a mark, not a column). */
function fixedColumns(src: string): string[] {
  return [...src.matchAll(/(['"`])((?:(?!\1)[^\n])*)\1/g)].map((m) => m[2]).filter((classes) => {
    const words = classes.split(/\s+/)
    return words.some((w) => /^border-[rl]$/.test(w)) && words.some((w) => /^w-(\[|\d+\/)/.test(w) || Number(/^w-(\d+)$/.exec(w)?.[1]) >= 24)
  })
}

/** Whether the code makes a resize handle: a resize cursor of any kind, a drag followed on the window, or a separator that
 * takes the keyboard. */
const handles = (src: string) => /cursor-(col|row|[ns]|[ew]|ns|ew|nesw|nwse|[ns][ew])-resize|cursor: *['"]?[a-z]+-resize|addEventListener\('(pointer|mouse)move'|role="separator"[^>]*\btabIndex=\{0\}/.test(src)

/** The components shown as a pane beside a card or a chat, and the toolbars of a file without the pane's own buttons. */
const panesIn = (src: string) => [...src.matchAll(/<BrowserSplit\b[^>]*?\bpane=\{\s*<(\w+)/g)].map((m) => m[1])
const toolbars = (src: string) => (src.match(/data-testid="[\w-]*toolbar"/g) ?? []).length
const tools = (src: string) => (src.match(/<PaneTools\b/g) ?? []).length

describe('every column and every pane is the person’s to size', () => {
  it('reads the app’s code', () => {
    expect(code.length).toBeGreaterThan(100)
  })

  it('no bordered column has a fixed width: it is a Column (ui/column.tsx)', () => {
    expect(code.flatMap(({ file, src }) => fixedColumns(src).map((c) => `${file}: ${c}`))).toEqual([])
    // What it would catch, in the shapes such columns had, and what it leaves alone.
    expect(fixedColumns(`<aside className="flex w-[300px] flex-none border-r border-border">`)).toHaveLength(1)
    expect(fixedColumns(`<ol className="m-0 flex w-52 flex-none border-r p-2">`)).toHaveLength(1)
    expect(fixedColumns(`cn('w-[clamp(220px,26%,280px)] border-l', on && 'x')`)).toHaveLength(1)
    expect(fixedColumns(`<Column id="chats" className="flex flex-col border-r border-border">`)).toEqual([])
    expect(fixedColumns(`<div className="w-full border-l pl-3">`)).toEqual([])
    expect(fixedColumns(`<div className="w-3 border-l">`)).toEqual([])
  })

  it('there is one handle: nothing else in the app is dragged sideways, or up and down, to size it', () => {
    expect(code.filter(({ src }) => handles(src)).map((c) => c.file)).toEqual([join('ui', 'column.tsx')])
    // What it would catch, in the shapes a handle of its own had or could have, and what it leaves alone.
    expect(handles(`<div className="absolute -top-1 h-2 cursor-row-resize" onPointerDown={drag} />`)).toBe(true)
    expect(handles(`<div style={{ cursor: 'ns-resize' }} />`)).toBe(true)
    expect(handles(`window.addEventListener('pointermove', move)`)).toBe(true)
    expect(handles(`<div role="separator" aria-label="Resize" tabIndex={0} />`)).toBe(true)
    expect(handles(`<textarea className="resize-y rounded-md" />`)).toBe(false)
    expect(handles(`<div role="separator" data-testid="divider">Today</div>`)).toBe(false)
  })

  it('every pane beside a card or a chat has Fill the window, on each of its toolbars', () => {
    const shown = code.flatMap(({ src }) => panesIn(src))
    expect(new Set(shown)).toEqual(new Set(['BrowserPane', 'ChatPane']))
    expect(code.filter(({ src }) => src.includes('<BrowserSplit')).length).toBe(shown.length)
    for (const name of new Set(shown)) {
      const home = code.find(({ src }) => src.includes(`export function ${name}(`))
      expect(home && tools(home.src), name).toBeGreaterThan(0)
    }
    expect(code.filter(({ src }) => toolbars(src) !== tools(src)).map((c) => c.file)).toEqual([])
    expect(toolbars(`<div className="h-9" data-testid="log-toolbar"><span>Log</span></div>`)).toBe(1)
  })
})
