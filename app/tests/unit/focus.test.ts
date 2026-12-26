// The entity a card's view is opened at, or sent to while open (renderer record/store.ts): one asked for just after a view
// opened reaches it, though the view is, that very frame, done with what it was opened at. Invented demo data only.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { dropFocus, peekFocus, setFocus, watchFocus } from '../../src/renderer/src/components/record/store'

let frames: (() => void)[] = []
const frame = () => {
  const due = frames
  frames = []
  due.forEach((f) => f())
}
beforeEach(() => {
  frames = []
  vi.stubGlobal('requestAnimationFrame', (f: () => void) => frames.push(f))
})
afterEach(() => (setFocus('shop-export', null), vi.unstubAllGlobals()))

/** A view that opens: it hears what it is sent to from here on, and next frame it is done with what it was opened at. */
function opens(task = 'shop-export') {
  const heard: (string | null)[] = []
  const at = peekFocus(task)
  requestAnimationFrame(() => dropFocus(task))
  return { at, heard, stop: watchFocus((t) => t === task && heard.push(peekFocus(task))) }
}

describe('what a view is sent to', () => {
  it('is taken by the view opened at it, and not left for the next one', () => {
    setFocus('shop-export', 'plan:Q1')
    const v = opens()
    expect(v.at).toBe('plan:Q1')
    frame()
    expect(peekFocus('shop-export')).toBeNull()
    v.stop()
  })
  it('reaches a view that opened a moment before it was asked for', () => {
    const v = opens()
    setFocus('shop-export', 'plan:Q2')
    frame()
    expect(v.heard).toEqual(['plan:Q2'])
    v.stop()
  })
  it('reaches a view open for long', () => {
    const v = opens()
    frame()
    setFocus('shop-export', 'plan:Q3')
    frame()
    expect(v.heard).toEqual(['plan:Q3'])
    v.stop()
  })
})
