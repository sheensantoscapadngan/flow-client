// The notifications' one state in this window (design.md "Notifications"): the bar at the top and Settings' section
// both read it, as the main process says it (main/noticeask.ts). A click moves it at once; what the main process made
// of the click follows. Null until it is known, so nothing flashes as a window opens.
import { useSyncExternalStore } from 'react'
import { noticeClicked, type NoticeHeld, type NoticeSettings, type NoticeView } from '../../shared/notice'
import { flow } from './api'
import { OS } from './os'

let view: NoticeView | null = null
/** Clicks the main process has not answered yet: what it said before them is old. */
let clicks = 0
let heard = false
const listeners = new Set<() => void>()
const show = (v: NoticeView) => {
  view = v
  listeners.forEach((l) => l())
}

function subscribe(l: () => void) {
  listeners.add(l)
  if (!heard) {
    heard = true
    flow().notices.on((v) => void (clicks || show(v)))
    flow().notices.state().then((v) => void (clicks || show(v)), () => {})
  }
  return () => void listeners.delete(l)
}

export const useNotices = (): NoticeView | null => useSyncExternalStore(subscribe, () => view)

export function setNotices(patch: Partial<NoticeSettings>) {
  const before = view
  if (before) show(noticeClicked(before, patch, OS === 'mac'))
  clicks++
  const done = (v: NoticeView | null) => {
    if (!--clicks && v) show(v)
  }
  flow().notices.set(patch).then(done, () => done(before))
}

/** Sends a test; whether it was sent at all. */
export async function testNotices(): Promise<boolean> {
  const v = await flow().notices.test().catch(() => null)
  if (v && !clicks) show(v)
  return Boolean(v)
}

/** What keeps the notifications back, and what the person can do: the same words in the bar and in Settings. */
export const HELD: Record<NoticeHeld, { says: string; todo: string }> = {
  asking: { says: 'macOS is asking whether Flow can notify you', todo: 'Choose Allow, at the top right of your screen.' },
  blocked: { says: 'Notifications are off for Flow in macOS', todo: 'Allow them in System Settings.' }
}
