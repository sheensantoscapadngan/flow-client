// A sheet over the page keeps the keyboard: Tab goes round inside it, and closing it puts focus back on what opened
// it (the button, mostly), so Esc never leaves the keyboard nowhere.
import { useEffect, type KeyboardEvent, type RefObject } from 'react'

const FOCUSABLE = 'a[href], button, input, textarea, select, [tabindex]:not([tabindex="-1"])'

/** What Tab can reach in `el` now, in order. */
export function tabStops(el: HTMLElement): HTMLElement[] {
  return [...el.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((x) => !x.hasAttribute('disabled') && x.getAttribute('aria-hidden') !== 'true' && x.getClientRects().length > 0)
}

/**
 * Where Tab goes from `at` in a sheet whose stops are `stops`: null when the browser's own next stop is inside it
 * already; else the stop to wrap to (the first after the last, the last before the first, the first from the sheet
 * itself).
 */
export function wrapTab(stops: HTMLElement[], at: Element | null, sheet: HTMLElement, back: boolean): HTMLElement | null {
  if (!stops.length) return null
  const [first, last] = [stops[0], stops[stops.length - 1]]
  if (back) return at === first || at === sheet ? last : null
  return at === last ? first : null
}

/** The sheet's own key handler: Tab stays inside it. Keys from a list it opened elsewhere on the page (a picker's
 * options) are that list's. */
export function keepTab(e: KeyboardEvent<HTMLElement>) {
  if (e.key !== 'Tab') return
  const sheet = e.currentTarget
  const at = document.activeElement
  if (at && !sheet.contains(at)) return
  const to = wrapTab(tabStops(sheet), at, sheet, e.shiftKey)
  if (!to) return
  e.preventDefault()
  to.focus()
}

/** While the sheet `el` is open: it has the keyboard from the start (itself, until one of its fields takes it), and
 * what had it before gets it back when the sheet closes, if it is still on the page. */
export function useSheetFocus(el: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const was = document.activeElement instanceof HTMLElement ? document.activeElement : null
    if (el.current && !el.current.contains(document.activeElement)) el.current.focus({ preventScroll: true })
    return () => void (was?.isConnected && was.focus({ preventScroll: true }))
  }, [el])
}
