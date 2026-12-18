// A card's chat driving Flow's browser in the card's pane (design.md section 16, "A chat drives the browser"). The
// chat and the pane meet here: the pane says which page it shows (a turn sends it, so the chat starts there), and a
// turn says when its agent uses the browser, so the pane opens Flow's browser as a tab of its own and shows who drives.
import { useSyncExternalStore } from 'react'
import { startsBrowserStep } from '../../shared/pane-tabs'
import type { StreamLine } from '../../shared/types'
import { openInPane } from './components/BrowserPane'

// ------------------------------------------------------------------------------------------------ the pane's page

const shown = new Map<string, string>()

/** The page a card's pane shows now (an app's or a stack page's own address), or null when it shows none of them. */
export function setPaneAddress(task: string, url: string | null) {
  if (url && /^https?:\/\//.test(url)) shown.set(task, url)
  else shown.delete(task)
}

export const paneAddress = (task: string): string | undefined => shown.get(task)

// ------------------------------------------------------------------------------------------------ who drives

/** The card's chats whose turn is using the browser now, by card. */
const driving = new Map<string, Set<string>>()
const subs = new Set<() => void>()
const tell = () => subs.forEach((l) => l())

function setDriving(task: string, session: string, on: boolean) {
  const set = driving.get(task) ?? new Set<string>()
  if (on === set.has(session)) return
  if (on) set.add(session)
  else set.delete(session)
  if (set.size) driving.set(task, set)
  else driving.delete(task)
  tell()
}

/** Whether one of the card's chats is driving Flow's browser now. */
export function useChatDriving(task: string): boolean {
  return useSyncExternalStore((l) => (subs.add(l), () => subs.delete(l)), () => driving.has(task))
}

/** A card's own chats (Plan, Flow's own discussion and the chats the person opens) may drive the browser; a repository chat or a thread never does. */
export const drivesBrowser = (session: string): boolean => session === 'discuss' || session.startsWith('chat:')

/**
 * Follows one turn of a chat: at its first browser step, the card's pane opens Flow's browser as a tab and shows it,
 * and the chat counts as driving until the turn ends (`end`). Other lines pass through untouched.
 */
export function watchTurn(task: string, session: string, onLine: (l: StreamLine) => void): { onLine: (l: StreamLine) => void; end: () => void } {
  if (!drivesBrowser(session)) return { onLine, end: () => {} }
  let started = false
  return {
    onLine: (l) => {
      if (!started && startsBrowserStep(l)) {
        started = true
        setDriving(task, session, true)
        openInPane(task, { kind: 'live' })
      }
      onLine(l)
    },
    end: () => started && setDriving(task, session, false)
  }
}
