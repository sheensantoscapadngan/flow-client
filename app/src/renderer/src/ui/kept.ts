// What a view looked like when it was left (which groups were open, what was marked, where it was scrolled), kept per
// card and tab while the app runs, so going to another tab or card and back shows it as it was left (design.md section
// 47, "A page of many is light"). Only these few plain values are kept, never the view itself: a view left is
// unmounted, so many cards cost no more memory than one. The views of the last 50 card tabs are kept.
import { useEffect, useState, type Dispatch, type SetStateAction } from 'react'

const MAX = 50
const views = new Map<string, Map<string, unknown>>()

/** What `view` (a card's tab, e.g. `<card>:behaviour`) kept under `name`, if anything. */
export function kept<T>(view: string, name: string): T | undefined {
  return views.get(view)?.get(name) as T | undefined
}

/** Keeps `value` under `name` for `view`; the view kept longest ago goes once more than 50 are kept. */
export function keep(view: string, name: string, value: unknown): void {
  const v = views.get(view) ?? new Map<string, unknown>()
  views.delete(view)
  views.set(view, v.set(name, value))
  if (views.size > MAX) views.delete(views.keys().next().value!)
}

/** What a view shows first: what it kept, as it comes back (`back`), or `initial` when it kept nothing. */
export function keptOr<T>(view: string, name: string, initial: T, back?: (v: T) => T): T {
  const v = views.get(view)
  if (!v?.has(name)) return initial
  const k = v.get(name) as T
  return back ? back(k) : k
}

/** useState, kept for `view` under `name` (a view that shows one card at a time is remounted for another card).
 * `back`: how a kept value comes back (a recording asked to play does not play again by itself). */
export function useKept<T>(view: string, name: string, initial: T, back?: (v: T) => T): [T, Dispatch<SetStateAction<T>>] {
  const [value, set] = useState<T>(() => keptOr(view, name, initial, back))
  useEffect(() => keep(view, name, value), [view, name, value])
  return [value, set]
}

/** For the tests: nothing kept. */
export function forgetAll(): void {
  views.clear()
}
