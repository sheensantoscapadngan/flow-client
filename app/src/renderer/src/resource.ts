// A view's hook onto a shared resource (shared/resource.ts): what was last read for the key at once, read again on the
// view's cadence while it is shown (and when the window shows again, or cards catch up after a sleep), and whether to
// say quietly that the last reads failed.
import { useCallback, useEffect, useRef, useSyncExternalStore } from 'react'
import { staleness, type Resource, type ResourceState } from '../../shared/resource'
import { windowShown } from '../../shared/poll'
import { flow } from './api'

export interface UseResource<T> extends ResourceState<T> {
  refresh: () => void
  /** Reads have failed long enough to say so, quietly (Freshness). One slow or failed read says nothing. */
  note: boolean
}

export function useResource<T, A = void>(res: Resource<T, A>, key: string,
  o: { every: number | null; arg: A; version?: string; on?: boolean; fresh?: boolean }): UseResource<T> {
  const listen = useCallback((l: () => void) => res.listen(key, l), [res, key])
  const state = useSyncExternalStore(listen, () => res.get(key))
  const on = o.on ?? true
  const want = { every: o.every, arg: o.arg, version: o.version, fresh: o.fresh }
  const wantRef = useRef(want)
  wantRef.current = want
  const handle = useRef<ReturnType<Resource<T, A>['want']> | null>(null)
  useEffect(() => {
    if (!on) return
    const h = res.want(key, wantRef.current)
    handle.current = h
    // A polled view catches up at once when the window shows again or cards catch up after a sleep.
    const now = () => wantRef.current.every != null && windowShown() && void res.refresh(key)
    const off = flow().onCaughtUp((c) => c.cards.length > 0 && now())
    document.addEventListener('visibilitychange', now)
    return () => {
      h.release()
      if (handle.current === h) handle.current = null
      off()
      document.removeEventListener('visibilitychange', now)
    }
  }, [res, key, on])
  const argKey = JSON.stringify(o.arg ?? null)
  useEffect(() => handle.current?.update(wantRef.current), [o.every, o.version, argKey])
  const refresh = useCallback(() => void res.refresh(key), [res, key])
  return { ...state, refresh, note: staleness(state, o.every, Date.now()) }
}
