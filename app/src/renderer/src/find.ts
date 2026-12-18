// ⌘F (design.md section 43). A card publishes what can be found on it and how to go to a place (useCardFind); the
// find bar (components/FindBar.tsx) reads it, and ⌘K's "In cards" asks the bar to open on a card at a place. Going to a
// place, the words are marked where they show with the CSS Custom Highlight API: nothing in the page is rewritten.
import { useSyncExternalStore } from 'react'
import type { FindDoc, FindPlace } from '../../shared/search'

/** What a card offers the find bar: its words, what is still being read ("Searching chats…"), and how to go to a place
 * (the tab, the row opened, the chat picked). `go` answers where the words then show: a selector the marks stay in. */
export interface CardFinder {
  task: string
  docs: FindDoc[]
  loading: string | null
  go: (place: FindPlace) => string | null
}

/** ⌘K's pick: the bar opens on this card with these words, at this place. */
export interface FindWant {
  task: string
  query: string
  place: FindPlace | null
}

interface State {
  open: boolean
  /** Bumped by ⌘F while the bar is open: it takes the keyboard again, its words selected. */
  focus: number
  finder: CardFinder | null
  want: FindWant | null
}

let state: State = { open: false, focus: 0, finder: null, want: null }
const listeners = new Set<() => void>()
const set = (patch: Partial<State>) => {
  state = { ...state, ...patch }
  listeners.forEach((l) => l())
}
const subscribe = (l: () => void) => (listeners.add(l), () => void listeners.delete(l))

export const useFind = (): State => useSyncExternalStore(subscribe, () => state)
export const findOpen = () => state.open

/** ⌘F: opens the bar, or gives it the keyboard again. */
export function openFind() {
  set(state.open ? { focus: state.focus + 1 } : { open: true })
}

export function closeFind() {
  clearMarks()
  set({ open: false, want: null })
}

/** ⌘K's pick of a match inside a card: the card opens, the bar on it with the words, at the match. */
export function findOnCard(want: FindWant) {
  set({ open: true, want, focus: state.focus + 1 })
}

export function doneWant() {
  if (state.want) set({ want: null })
}

/** A card's words for the bar while it is shown; null when it leaves. */
export function publishFinder(f: CardFinder | null, task?: string) {
  if (!f && task && state.finder?.task !== task) return
  set({ finder: f })
}

// ------------------------------------------------------------------------------------------------ marking the words

const ALL = 'flow-find'
const NOW = 'flow-find-current'

type Registry = { set: (k: string, h: unknown) => void; delete: (k: string) => void }
const registry = (): Registry | null => (globalThis.CSS as unknown as { highlights?: Registry } | undefined)?.highlights ?? null
const HighlightOf = (): (new (...r: Range[]) => unknown) | null => (globalThis as unknown as { Highlight?: new (...r: Range[]) => unknown }).Highlight ?? null

export function clearMarks() {
  registry()?.delete(ALL)
  registry()?.delete(NOW)
}

/** Every place the words show in `root`'s text, each within one piece of text (any case). The find bar's own field
 * is left out. */
export function rangesIn(root: Element, query: string): Range[] {
  const q = query.trim().replace(/\s+/g, ' ').toLowerCase()
  if (!q) return []
  const out: Range[] = []
  const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode: (n) => (n.parentElement?.closest('[data-find-bar], script, style') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT)
  })
  for (let n = walk.nextNode(); n; n = walk.nextNode()) {
    const text = (n.nodeValue ?? '').replace(/\s/g, ' ').toLowerCase()
    for (let at = text.indexOf(q); at >= 0; at = text.indexOf(q, at + q.length)) {
      const r = document.createRange()
      r.setStart(n, at)
      r.setEnd(n, at + q.length)
      out.push(r)
    }
  }
  return out
}

/** Marks the ranges, the one at `current` as the one gone to. */
export function mark(ranges: Range[], current = 0) {
  const reg = registry()
  const H = HighlightOf()
  if (!reg || !H || !ranges.length) return
  reg.set(ALL, new H(...ranges))
  reg.set(NOW, new H(ranges[current] ?? ranges[0]))
}

const visible = (el: Element) => (el as HTMLElement).offsetParent !== null || el.getClientRects().length > 0

/** Where a place shows on the page now, inside `scope` when given: its row, its chapter, its chat's turn, or the
 * card's tab; null while it is not drawn yet. */
function placeEl(place: FindPlace, scope: string | null, query: string): Element | null {
  const within = (scope ? document.querySelector(scope) : null) ?? document.querySelector('[data-find-root]') ?? document.body
  if (scope && !document.querySelector(scope)) return null
  if (place.chat != null) return within.querySelector(`[data-turn-index="${place.turn ?? 0}"]`)
  if (place.chapter) return document.getElementById(`b-ch-${place.chapter}`)
  if (place.entity) {
    const all = [...within.querySelectorAll(`[data-entity="${CSS.escape(place.entity)}"]`)].filter((x) => !x.closest('[data-testid="tests-fold"]') && visible(x))
    return all.find((x) => rangesIn(x, query).length) ?? all[0] ?? null
  }
  return within
}

/**
 * After going to a place: once it is drawn (its tab shown, its row opened), the words in it marked and the first
 * brought into view; a place drawn without the words in sight (a part still folded) is brought into view as it is.
 * Tries for about a second and a half while the tab draws. Returns the way to stop trying.
 */
export function reveal(place: FindPlace, scope: string | null, query: string, onShown?: (found: boolean) => void): () => void {
  let frame = 0
  let tries = 90
  let settled = 0
  const look = () => {
    const el = placeEl(place, scope, query)
    const ranges = el ? rangesIn(el, query) : []
    if (ranges.length) {
      mark(ranges)
      const at = ranges[0].startContainer.parentElement
      at?.scrollIntoView({ block: 'center' })
      // A chat keeps its foot in view as it draws: once more after it settles, so the turn stays where it was brought.
      if (place.chat != null && settled++ < 2) return void (frame = requestAnimationFrame(look))
      return onShown?.(true)
    }
    if (tries-- > 0) return void (frame = requestAnimationFrame(look))
    clearMarks()
    if (el) (el as HTMLElement).scrollIntoView({ block: 'center' })
    onShown?.(false)
  }
  frame = requestAnimationFrame(look)
  return () => cancelAnimationFrame(frame)
}
