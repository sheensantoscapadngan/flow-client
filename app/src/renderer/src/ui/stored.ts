// What the person chose about the window itself (how wide a column is, whether a list is hidden), kept across restarts
// in the page's storage and shared by everything that shows it. Storage that can't be used never breaks a control: the
// choice then holds for this window only.
import { useCallback, useSyncExternalStore } from 'react'

/** What is not in storage: a drag still going on, or everything while storage can't be written. */
const here = new Map<string, string | null>()
const readers = new Map<string, Set<() => void>>()

function read(key: string): string | null {
  if (here.has(key)) return here.get(key)!
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}

/** Sets `key` for everything that shows it (null: forgotten). `keep` false: for now only, as while a drag goes on. */
function write(key: string, value: string | null, keep = true) {
  here.set(key, value)
  if (keep) {
    try {
      if (value === null) localStorage.removeItem(key)
      else localStorage.setItem(key, value)
      here.delete(key)
    } catch {
      // storage off, or full: it holds for this window
    }
  }
  readers.get(key)?.forEach((l) => l())
}

/** What is kept under `key`, and a way to change it. */
export function useStored(key: string): [string | null, (value: string | null, keep?: boolean) => void] {
  const value = useSyncExternalStore(
    useCallback((l: () => void) => {
      const all = readers.get(key) ?? new Set()
      readers.set(key, all.add(l))
      return () => void all.delete(l)
    }, [key]),
    () => read(key)
  )
  return [value, useCallback((v: string | null, keep?: boolean) => write(key, v, keep), [key])]
}

/** Something the person hid (`key` says so), and a way to hide it or show it again. */
export function useHidden(key: string): [boolean, () => void] {
  const [value, set] = useStored(key)
  return [value === '1', useCallback(() => set(read(key) === '1' ? null : '1'), [key, set])]
}
