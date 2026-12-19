// Esc closes the topmost thing open, and only that: a menu before the sheet it sits in, a sheet before the full browser
// pane, a confirmation before its dialog. Each layer registers while it is open; the newest open is the top.
//
// A pane the person types in (a sheet) takes Esc from one of its fields as leaving the field, never as closing the pane
// (EscapeOptions `fields: 'leave'`): one rule for every field in it, whether or not the field handles Esc itself.
//
// One listener on the window, in the bubble phase and installed first: a field that handles its own Esc (a picker's
// search, a branch name being typed) stops it or prevents its default, and the layers leave it alone. When a layer
// takes Esc, no later window listener sees it.
import { useEffect, useRef } from 'react'

/** A layer's handler: false when it lets Esc pass to the layer under it (a pane with a field focused). */
type Handler = () => boolean | void

/** `fields: 'leave'`: a pane the person types in (a sheet): Esc from one of its fields only leaves the field, and the
 * next Esc closes the pane. A dialog whose field is the point of it (a palette, a search) closes from its field. */
export interface EscapeOptions {
  fields?: 'leave' | 'close'
}

interface Layer {
  fn: { current: Handler }
  leave: boolean
}

const stack: Layer[] = []

/** Whether the key came from where the person types: a text field, a text area, a select, or editable text. Read from
 * the key's own target, which a field's own Esc may already have taken off the page. */
export function typingIn(t: EventTarget | null): boolean {
  const el = t as { tagName?: unknown; isContentEditable?: boolean; type?: unknown } | null
  if (!el || typeof el.tagName !== 'string') return false
  if (el.isContentEditable || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT') return true
  return el.tagName === 'INPUT' && !/^(button|submit|reset|checkbox|radio|range|color|file|image)$/i.test(String(el.type ?? ''))
}

function onKey(e: KeyboardEvent) {
  if (e.key !== 'Escape' || e.defaultPrevented || e.isComposing) return
  for (let i = stack.length - 1; i >= 0; i--) {
    const layer = stack[i]
    if (layer.leave && typingIn(e.target)) {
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
  window.addEventListener('keydown', onKey)
}

/** While `active`, Esc calls `fn` when this is the topmost layer open. */
export function useEscape(fn: Handler, active = true, o: EscapeOptions = {}) {
  const ref = useRef(fn)
  ref.current = fn
  const leave = o.fields === 'leave'
  useEffect(() => {
    if (!active) return
    installEscape()
    return pushEscape(ref, { fields: leave ? 'leave' : 'close' })
  }, [active, leave])
}

/** Opens a layer: the newest is the top. Returns what closes it. */
export function pushEscape(fn: { current: Handler }, o: EscapeOptions = {}): () => void {
  const layer: Layer = { fn, leave: o.fields === 'leave' }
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

/** How many layers are open, for tests. */
export const escapeDepth = () => stack.length
