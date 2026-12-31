// A sheet over the page keeps the keyboard (renderer/src/ui/sheet-focus.ts): Tab goes round inside it, from its last
// control to its first and back, and never out to the page under it.
import { describe, expect, it, vi } from 'vitest'
import { keepTab, wrapTab } from '../../src/renderer/src/ui/sheet-focus'

const el = (name: string) => ({ name, focus: vi.fn() }) as unknown as HTMLElement

describe('Tab in an open sheet', () => {
  const [sheet, title, notes, cancel, start] = ['sheet', 'title', 'notes', 'cancel', 'start'].map(el)
  const stops = [title, notes, cancel, start]

  it('wraps from the last control to the first, and back from the first to the last', () => {
    expect(wrapTab(stops, start, sheet, false)).toBe(title)
    expect(wrapTab(stops, title, sheet, true)).toBe(start)
  })

  it('leaves the browser to it anywhere between', () => {
    expect(wrapTab(stops, title, sheet, false)).toBeNull()
    expect(wrapTab(stops, notes, sheet, true)).toBeNull()
    expect(wrapTab(stops, start, sheet, true)).toBeNull()
  })

  it('goes into the sheet from the sheet itself, which has the keyboard while it has no field yet', () => {
    expect(wrapTab(stops, sheet, sheet, true)).toBe(start)
    // Forwards, the browser's next stop is the first control already.
    expect(wrapTab(stops, sheet, sheet, false)).toBeNull()
    expect(wrapTab([], sheet, sheet, false)).toBeNull()
  })

  it('ignores every other key', () => {
    const e = { key: 'Enter', preventDefault: vi.fn(), currentTarget: sheet }
    keepTab(e as never)
    expect(e.preventDefault).not.toHaveBeenCalled()
  })
})
