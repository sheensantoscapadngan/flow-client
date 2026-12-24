// Which side of its field a list opens at (ui/float.ts), and that everything which opens at a button or a field opens
// through there: placed by hand, a card with its corners cut or a column that scrolls cuts it off.
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'
import { acrossOf, sideOf } from '../../src/renderer/src/ui/float'

describe('a list that floats at its field', () => {
  it('opens under it when it fits there, even with more room above', () => {
    expect(sideOf({ top: 500, bottom: 536 }, 900, 300)).toEqual({ up: false, height: 300 })
  })
  it('opens above when it does not fit under it and there is more room above', () => {
    expect(sideOf({ top: 700, bottom: 736 }, 900, 300)).toEqual({ up: true, height: 300 })
  })
  it('takes the larger side and scrolls when it fits on neither', () => {
    expect(sideOf({ top: 100, bottom: 136 }, 400, 300)).toEqual({ up: false, height: 248 })
    expect(sideOf({ top: 240, bottom: 276 }, 400, 300)).toEqual({ up: true, height: 224 })
  })
  it('opens above when that is asked for, and under it when only that has the room', () => {
    expect(sideOf({ top: 500, bottom: 536 }, 900, 300, { prefer: 'up' })).toEqual({ up: true, height: 300 })
    expect(sideOf({ top: 60, bottom: 96 }, 900, 300, { prefer: 'up' })).toEqual({ up: false, height: 300 })
  })
  it('may grow to the room there is, without changing side', () => {
    expect(sideOf({ top: 500, bottom: 536 }, 900, 120, { most: Infinity })).toEqual({ up: false, height: 348 })
  })
  it('runs from the edge asked for, or from the other when it would leave the window', () => {
    expect(acrossOf({ left: 600, right: 700 }, 1000, 256, 'end')).toEqual({ from: 'end', width: 688 })
    expect(acrossOf({ left: 20, right: 120 }, 1000, 256, 'end')).toEqual({ from: 'start', width: 968 })
    expect(acrossOf({ left: 900, right: 980 }, 1000, 256, 'start')).toEqual({ from: 'end', width: 968 })
  })
})

const src = join(import.meta.dirname, '..', '..', 'src', 'renderer', 'src')
const files = readdirSync(src, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.tsx'))
  .map((f) => ({ name: relative(src, join(src, f)), text: readFileSync(join(src, f), 'utf8') }))
/** Each opening tag, whole: an arrow function's `=>` in it doesn't end it. */
const tags = (text: string) => [...text.matchAll(/<[a-z][\w.]*(?:\s(?:=>|[^>])*)?>/g)].map((m) => m[0])

describe('everything that opens at a button or a field', () => {
  it('is drawn over the page (ui/float.ts), never placed by hand', () => {
    // Part of what they are in, so nothing opens over anything: New card's "Runs on" list under its line, and the rows
    // of the two search windows.
    const inFlow = ['components/RunsOn.tsx', 'components/Palette.tsx', 'components/FindBar.tsx']
    const byHand = files.flatMap((f) => tags(f.text)
      .filter((t) => (/role="(?:menu|listbox)"/.test(t) && !/\{\.\.\.(?:\w+\.)?list\}/.test(t) && !inFlow.includes(f.name))
        // Under or over what it is in, which is how a dropdown is placed by hand. A chat's "scroll to the newest" button
        // sits over its box that way, inside the chat.
        || (/\babsolute\b[^"'`]*\b(?:(?:top|bottom)-full|(?:top|bottom)-\[calc\(100%|top-(?:[6-9]|1\d)\b)/.test(t) && f.name !== 'ai-elements/conversation.tsx'))
      .map((t) => `${f.name}: ${t.slice(0, 120)}`))
    expect(byHand).toEqual([])
  })
  it('a choice from a fixed list is the one select box (ui/select.tsx)', () => {
    expect(files.filter((f) => tags(f.text).some((t) => t.startsWith('<select'))).map((f) => f.name)).toEqual(['ui/select.tsx'])
  })
})
