// Opened from a notification (design.md "Notifications"): the card goes on to where its Next panel's button goes, as the
// button would, once it has read its status anew (a window that was hidden still holds what the card was before).
import { useEffect, useRef, type RefObject } from 'react'
import { placeOfNext } from '../../shared/notice'
import type { NextAct, NextNote, ReviewAct } from '../../shared/stages'

/** `want`: the way the card was opened, a new object each time, or null when it was opened just to be there. The page
 * sets the returned ref to its way there on every render (`way`). */
export function useToNext(want: object | null, loaded: boolean, refresh: () => unknown): RefObject<(() => void) | null> {
  const go = useRef<(() => void) | null>(null)
  const went = useRef<object | null>(null)
  useEffect(() => {
    if (!want || !loaded || went.current === want) return
    went.current = want
    void Promise.resolve(refresh()).catch(() => {}).then(() => setTimeout(() => went.current === want && go.current?.(), 0))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [want, loaded])
  // The card left meanwhile: nowhere to go.
  useEffect(() => () => void (go.current = null), [])
  return go
}

/** The page's way to where its Next panel leads: its own button's or line's, never one that does something. */
export const wayToNext = <A extends NextAct | ReviewAct>(next: { state: 'running' | 'needs_you' | 'ready' | 'stopped'; primary: A | null; notes: NextNote[] },
  onAct: (a: A) => void, onNote: (n: NextNote) => void) => () => {
  const at = placeOfNext(next)
  if (at) 'act' in at ? onAct(at.act) : onNote(at.note)
}
