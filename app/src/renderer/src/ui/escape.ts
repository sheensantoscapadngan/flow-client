// Esc closes the topmost thing open, and only that: a menu before the sheet it sits in, a sheet before the full browser
// pane, a confirmation before its dialog. Each layer registers while it is open; the newest open is the top.
//
// A pane the person types in (a sheet) takes Esc from one of its own fields as leaving the field, never as closing the
// pane (EscapeOptions `fields: 'leave'` with the pane's element): one rule for every field in it, whether or not the
// field handles Esc itself. A field outside the pane (find, a box on the page under it) is not the pane's to leave.
//
// One listener on the window, in the bubble phase and installed first: a field that handles its own Esc (a picker's
// search, a branch name being typed) stops it or prevents its default, and the layers leave it alone. When a layer
// takes Esc, no later window listener sees it. Which panes the key came from inside is read as the key goes down,
// before any field's own Esc can take the field off the page.
import { useEffect, useRef } from 'react'

/** A layer's handler: false when it lets Esc pass to the layer under it (a pane with a field focused). */
type Handler = () => boolean | void

/** `fields: 'leave'`: a pane the person types in (a sheet): Esc from one of its fields only leaves the field, and the
 * next Esc closes the pane. A dialog whose field is the point of it (a palette, a search) closes from its field. */
export interface EscapeOptions {
  fields?: 'leave' | 'close'
  /** The pane's own element: its fields are the ones Esc leaves. */
  el?: { current: Element | null }
}

interface Layer {
  fn: { current: Handler }
  leave: boolean
  el: { current: Element | null } | null
}

const stack: Layer[] = []

/** Whether a key came from where the person types: a text field, a text area, a select, or editable text, and not one
 * that is read-only or disabled (a recording's hidden input, a field shown but not open to typing). Read from the key's
 * own target, which a field's own Esc may already have taken off the page. The one test for "is the person typing"
 * everywhere keys move things (Esc, the arrows between items, a diff's keys). */
export function typingIn(t: EventTarget | null): boolean {
  const el = t as { tagName?: unknown; isContentEditable?: boolean; type?: unknown; readOnly?: boolean; disabled?: boolean } | null
  if (!el || typeof el.tagName !== 'string') return false
  if (el.isContentEditable) return true
  if (el.readOnly || el.disabled) return false
  if (el.tagName === 'TEXTAREA' || el.tagName === 'SELECT') return true
  return el.tagName === 'INPUT' && !/^(button|submit|reset|checkbox|radio|range|color|file|image)$/i.test(String(el.type ?? ''))
}

/** The panes a key came from inside, read as it went down (capture phase), before the page could change under it. */
const from = new WeakMap<Event, Set<Layer>>()
const inside = (e: Event) => new Set(stack.filter((l) => Boolean(e.target && l.el?.current?.contains(e.target as Node))))
function onKeyDown(e: KeyboardEvent) {
  if (e.key === 'Escape' && stack.some((l) => l.leave)) from.set(e, inside(e))
}

function onKey(e: KeyboardEvent) {
  if (e.key !== 'Escape' || e.defaultPrevented || e.isComposing) return
  const holders = from.get(e) ?? inside(e)
  for (let i = stack.length - 1; i >= 0; i--) {
    const layer = stack[i]
    if (layer.leave && holders.has(layer) && typingIn(e.target)) {
      // Leaving the field is all this Esc does: what was typed stays, and focus goes back to the pane.
      const t = e.target as HTMLElement
      if (typeof document !== 'undefined' && document.activeElement === t) t.blur?.()
    } else if (layer.fn.current() === false) continue
    e.preventDefault()
    e.stopImmediatePropagation()
    return
  }
}

let installed = false
/** Installs the one listener; called at start-up so it runs before any window listener added later. */
export function installEscape() {
  if (installed || typeof window === 'undefined') return
  installed = true
  window.addEventListener('keydown', onKeyDown, true)
  window.addEventListener('keydown', onKey)
}

/** While `active`, Esc calls `fn` when this is the topmost layer open. */
export function useEscape(fn: Handler, active = true, o: EscapeOptions = {}) {
  const ref = useRef(fn)
  ref.current = fn
  const leave = o.fields === 'leave'
  const el = o.el
  useEffect(() => {
    if (!active) return
    installEscape()
    return pushEscape(ref, { fields: leave ? 'leave' : 'close', el })
  }, [active, leave, el])
}

/** Opens a layer: the newest is the top. Returns what closes it. */
export function pushEscape(fn: { current: Handler }, o: EscapeOptions = {}): () => void {
  const layer: Layer = { fn, leave: o.fields === 'leave', el: o.el ?? null }
  stack.push(layer)
  return () => {
    const i = stack.indexOf(layer)
    if (i >= 0) stack.splice(i, 1)
  }
}

/**
 * Esc handed to the layers straight away, for a layer that stops its keys from reaching the page (a portal's keys
 * bubble through the page's React tree), which also keeps them from the window.
 */
export const passEscape = (e: KeyboardEvent) => onKey(e)

/** The key going down, as the window's capture phase sees it: for tests. */
export const captureEscape = (e: KeyboardEvent) => onKeyDown(e)

/** How many layers are open, for tests. */
export const escapeDepth = () => stack.length
