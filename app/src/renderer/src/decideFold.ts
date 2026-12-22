// The open rows of a list of things to decide, folded by the person's own decisions (shared/fold.ts): one hook for
// every such list (a card's findings on Decisions or Findings, the plan review's, those a Behaviour row shows, and the
// faults on Decisions), so a decision folds its row the same way everywhere. A decision shows on its row in the frame
// of the click (intent.ts lays it over the card's status), and the fold follows in that same render: the row is never
// seen decided and still open. Which decisions were made here, and which were not saved, is the intent store's: the
// newest request of this window's on the row's key.
import { useCallback, useLayoutEffect, useState, type RefObject } from 'react'
import { foldOf, foldOpen, foldStale, foldStep, type FoldOptions, type FoldRow, type Here } from '../../shared/fold'
import { useIntent, type IntentView } from './intent'

export interface DecideFold {
  /** The rows' keys in the order to show them: a decision never moves a row while the list is up (shared/fold.ts). */
  order: readonly string[]
  isOpen: (key: string) => boolean
  /** Opens (`to` true), closes (false) or toggles a row. */
  toggle: (key: string, to?: boolean) => void
}

export function useDecideFold(task: string, rows: FoldRow[], o: FoldOptions & {
  /** The rows open at first. */
  initial?: () => readonly string[]
  /** The list's element: the row a decision opens takes the keyboard there (its `data-entity`). */
  root: RefObject<HTMLElement | null>
}): DecideFold {
  const { forTarget } = useIntent(task)
  const [fold, setFold] = useState(() => foldOf(rows, o.initial?.() ?? []))
  const { single, next, root } = o
  // Adjusted while rendering, so the frame that shows the decision shows the row folded.
  let now = fold
  if (foldStale(fold, rows)) {
    now = foldStep(fold, rows, (key): Here => {
      // The newest of its requests says what became of the decision: an older one, done, is no answer to a new one.
      const last = forTarget(key).reduce<IntentView | null>((a, v) => (a && a.at >= v.at ? a : v), null)
      return !last ? null : last.phase === 'failed' ? 'failed' : 'made'
    }, { single, next })
    setFold(now)
  }
  useLayoutEffect(() => {
    const key = fold.focus?.key
    const el = key ? root.current?.querySelector<HTMLElement>(`[data-entity="${CSS.escape(key)}"]`) : null
    // Only from inside the list, or from nowhere (the decided row's button gone with it): a decision never takes the
    // keyboard from where the person is typing.
    const at = document.activeElement
    if (!el || (at && at !== document.body && !root.current?.contains(at))) return
    const target = el.hasAttribute('tabindex') ? el : el.querySelector<HTMLElement>('button[aria-expanded]')
    target?.focus({ preventScroll: true })
    el.firstElementChild?.scrollIntoView({ block: 'nearest' })
  }, [fold.focus, root])
  const toggle = useCallback((key: string, to?: boolean) => setFold((f) => foldOpen(f, key, to, { single })), [single])
  const open = now.open
  const isOpen = useCallback((key: string) => open.includes(key), [open])
  return { order: now.seen.map((r) => r.key), isOpen, toggle }
}
