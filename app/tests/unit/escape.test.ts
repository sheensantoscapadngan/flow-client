// Esc closes the topmost layer open (renderer/src/ui/escape.ts). A pane the person types in (a sheet: the row's pane on
// Behaviour, a conversation, the code) leaves the field first: Esc while a login is being pasted, or a check written,
// never closes the pane under it. A dialog whose field is the point of it (the palette) still closes from its field.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { passEscape, pushEscape, typingIn } from '../../src/renderer/src/ui/escape'

const field = (tagName: string, more: Record<string, unknown> = {}) => ({ tagName, isContentEditable: false, blur: vi.fn(), ...more })

function esc(target: unknown) {
  const e = { key: 'Escape', defaultPrevented: false, isComposing: false, target, preventDefault: vi.fn(), stopImmediatePropagation: vi.fn() }
  passEscape(e as unknown as KeyboardEvent)
  return e
}

const open: (() => void)[] = []
afterEach(() => open.splice(0).forEach((close) => close()))
const layer = (fields?: 'leave' | 'close') => {
  const fn = vi.fn()
  open.push(pushEscape({ current: fn }, { fields }))
  return fn
}

describe('Esc in a pane the person types in', () => {
  it('leaves the field and keeps the pane open; Esc outside a field closes it', () => {
    const close = layer('leave')
    const e = esc(field('INPUT', { type: 'password' }))
    expect(close).not.toHaveBeenCalled()
    expect(e.preventDefault).toHaveBeenCalled()
    esc(field('DIV'))
    expect(close).toHaveBeenCalledTimes(1)
  })

  it('treats every kind of typing the same: text areas, editable text, selects', () => {
    const close = layer('leave')
    esc(field('TEXTAREA'))
    esc(field('DIV', { isContentEditable: true }))
    esc(field('SELECT'))
    esc(field('INPUT', { type: 'text' }))
    expect(close).not.toHaveBeenCalled()
    // A checkbox or a button is not typing.
    esc(field('INPUT', { type: 'checkbox' }))
    expect(close).toHaveBeenCalledTimes(1)
  })

  it('leaves a dialog whose field is the point of it to close from its field', () => {
    const close = layer()
    esc(field('INPUT', { type: 'text' }))
    expect(close).toHaveBeenCalledTimes(1)
  })

  it('reads typing from the key itself', () => {
    expect(typingIn(field('INPUT') as unknown as EventTarget)).toBe(true)
    expect(typingIn(field('BUTTON') as unknown as EventTarget)).toBe(false)
    expect(typingIn(null)).toBe(false)
  })
})
