// What a chat opens beside itself (design.md sections 16 and 37): a file its agent made, or a link in a reply, as a
// tab in the pane. A card's chat opens it in the card's pane; a repository chat in its own pane (ChatPane), keyed by
// the chat. This is the one place the chat asks the pane for a tab.
import { useEffect, useState } from 'react'
import { paneKey } from '../../shared/chat-files'
import type { PaneTarget } from '../../shared/pane-tabs'
import { openInPane } from './components/BrowserPane'

/** Said on the window when a chat opens something, so a page holding that chat's pane shows it (views/Chats.tsx). */
export const CHAT_OPEN_EVENT = 'flow:chat-open'
export type ChatOpenDetail = { chat: string; target: PaneTarget }

const opened = new Set<string>()

export function openFromChat(chat: string, target: PaneTarget) {
  opened.add(chat)
  window.dispatchEvent(new CustomEvent<ChatOpenDetail>(CHAT_OPEN_EVENT, { detail: { chat, target } }))
  // Until the pane takes a PaneTarget (its tabs), its request takes a path; the merge passes `target` as it is.
  openInPane(paneKey(chat), target as never)
}

/** Whether this chat has opened something in its pane since the app started, and the latest time it did. */
export function useChatOpened(chat: string | null): number {
  const [n, setN] = useState(() => (chat && opened.has(chat) ? 1 : 0))
  useEffect(() => {
    setN(chat && opened.has(chat) ? 1 : 0)
    const l = (e: Event) => (e as CustomEvent<ChatOpenDetail>).detail.chat === chat && setN((x) => x + 1)
    window.addEventListener(CHAT_OPEN_EVENT, l)
    return () => window.removeEventListener(CHAT_OPEN_EVENT, l)
  }, [chat])
  return n
}
