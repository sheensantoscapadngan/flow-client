// The app's one dock of minimized conversations (shared/askdock.ts, design.md section 19), shared by every Ask host
// (InlineAsk) and drawn once by the shell (AskDock.tsx): the chips, kept across launches; the chip clicked, waiting for
// its page's host to take it; what closing a thread minimized this session does; and which host has its panel open,
// since one panel is open at a time in the whole app.
import { useSyncExternalStore } from 'react'
import { askSession, dock, pruned, readDock, sameHost, seen, undock, writeDock, type AskPlace, type DockThread } from '../../../shared/askdock'
import { flow } from '../api'

const KEY = 'flow.askDock'
/** How long a clicked chip waits for its page to show its host (the page opens at once; its card may take a moment). */
const WAIT_MS = 5000

function stored(): DockThread[] {
  try {
    return readDock(localStorage.getItem(KEY))
  } catch {
    return []
  }
}

let threads = stored()
/** Kept from the last launch and not yet read again: a thread with nothing said in it goes (verify). */
const unchecked = new Set(threads.map((t) => t.ask.key))
let pending: { thread: DockThread; at: number } | null = null
/** What closing does, for the threads minimized this session that have more to do than leave the dock (Repair). */
const closers = new Map<string, () => void>()
let front: object | null = null
const listeners = new Set<() => void>()
const emit = () => listeners.forEach((l) => l())
const subscribe = (l: () => void) => (listeners.add(l), () => void listeners.delete(l))

function set(next: DockThread[]) {
  if (next === threads) return
  threads = next
  for (const k of [...closers.keys()]) if (!threads.some((t) => t.ask.key === k)) closers.delete(k)
  try {
    localStorage.setItem(KEY, writeDock(threads))
  } catch {
    // Not kept: the dock still holds them until the app quits.
  }
  emit()
}

const find = (key: string) => threads.find((t) => t.ask.key === key) ?? null

export const askDock = {
  /** Minimized, or open when its page was left: first on the dock, with what closing it does. */
  minimize(t: DockThread, onClose?: () => void) {
    set(dock(threads, t))
    if (onClose) closers.set(t.ask.key, onClose)
    else closers.delete(t.ask.key)
  },
  /** Open again in a panel, or closed where it was open: off the dock. */
  take(key: string) {
    if (pending?.thread.ask.key === key) pending = null
    set(undock(threads, key))
  },
  /** × on its chip: off the dock, and what closing it does runs (Repair checks the machine again). */
  close(key: string) {
    const then = closers.get(key)
    set(undock(threads, key))
    then?.()
  },
  /** A chip clicked, or ⌘.: it waits for its page's host to take it (claim). The thread, for the app to go there. */
  reopen(key: string): DockThread | null {
    const t = find(key)
    if (!t) return null
    pending = { thread: t, at: Date.now() }
    emit()
    return t
  },
  /** The thread waiting for the host at `place`, taken by it; null when there is none, or it waited too long. */
  claim(place: AskPlace): DockThread | null {
    if (!pending || !sameHost(pending.thread.place, place)) return null
    const { thread, at } = pending
    pending = null
    return Date.now() - at < WAIT_MS ? find(thread.ask.key) : null
  },
  /** A chip has read its thread: how many answers it had then, when that was not known yet. */
  seen(key: string, answers: number) {
    set(seen(threads, key, answers))
  },
  /** Chips whose card or machine is gone leave (shared/askdock.ts pruned). */
  prune(live: Parameters<typeof pruned>[1]) {
    set(pruned(threads, live))
  },
  /** Once a launch: a chip kept from before whose thread has nothing said in it now goes; one Flow can't read stays. */
  verify() {
    for (const key of unchecked) {
      const t = find(key)
      if (t) flow().transcript(t.ask.task, askSession(t.ask)).then((lines) => void (!lines.length && set(undock(threads, key))), () => {})
    }
    unchecked.clear()
  },
  /** `host` opened its panel: any other host's open panel is minimized. */
  front(host: object) {
    if (front === host) return
    front = host
    emit()
  },
  /** `host` has no panel open now. */
  back(host: object) {
    if (front !== host) return
    front = null
    emit()
  }
}

/** The dock's chips, newest first. */
export const useDocked = () => useSyncExternalStore(subscribe, () => threads)
/** The chip clicked and waiting for its host, if any. */
export const usePendingAsk = () => useSyncExternalStore(subscribe, () => pending?.thread ?? null)
/** The host with a panel open, if any. */
export const useFrontHost = () => useSyncExternalStore(subscribe, () => front)
