// Esc closes the topmost thing open, and only that: a menu before the sheet it sits in, a sheet before the full browser
// pane, a confirmation before its dialog. Each layer registers while it is open; the newest open is the top.
//
// One listener on the window, in the bubble phase and installed first: a field that handles its own Esc (a picker's
// search, a branch name being typed) stops it or prevents its default, and the layers leave it alone. When a layer
// takes Esc, no later window listener sees it.
import { useEffect, useRef } from 'react'

/** A layer's handler: false when it lets Esc pass to the layer under it (a pane with a field focused). */
type Handler = () => boolean | void

const stack: { fn: { current: Handler } }[] = []

function onKey(e: KeyboardEvent) {
  if (e.key !== 'Escape' || e.defaultPrevented || e.isComposing) return
  for (let i = stack.length - 1; i >= 0; i--) {
    if (stack[i].fn.current() === false) continue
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
export function useEscape(fn: Handler, active = true) {
  const ref = useRef(fn)
  ref.current = fn
  useEffect(() => {
    if (!active) return
    installEscape()
    const layer = { fn: ref }
    stack.push(layer)
    return () => {
      const i = stack.indexOf(layer)
      if (i >= 0) stack.splice(i, 1)
    }
  }, [active])
}

/**
 * Esc handed to the layers straight away, for a layer that stops its keys from reaching the page (a portal's keys
 * bubble through the page's React tree), which also keeps them from the window.
 */
export const passEscape = (e: KeyboardEvent) => onKey(e)

/** How many layers are open, for tests. */
export const escapeDepth = () => stack.length
