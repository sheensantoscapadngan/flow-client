// The chat used last, in either window, and what it is about: a new chat in the small one over other apps starts about
// the same repositories (views/Overlay.tsx). And when Flow's own window last showed each chat with its answers there to
// read. Kept in the page's storage, which both windows share.
import { aboutOf, type ChatAbout, type RepoChat } from '../../shared/chats'

const LAST = 'flow.chats.last'
const SEEN = 'flow.chats.seen'

function keep(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value))
  } catch {
    // storage off: the newest chat counts as the one used last
  }
}
function kept(key: string): string | null {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}

/** `about` is null for one kept by an older Flow, which wrote its id alone. */
export interface LastChat { id: string; about: ChatAbout | null }

export const usedChat = (chat: Pick<RepoChat, 'id' | 'repos' | 'machine'>) => keep(LAST, { id: chat.id, about: aboutOf(chat) })

export function lastChat(): LastChat | null {
  const raw = kept(LAST)
  if (!raw) return null
  try {
    return JSON.parse(raw) as LastChat
  } catch {
    return { id: raw, about: null }
  }
}

const seen = (): Record<string, number> => JSON.parse(kept(SEEN) ?? '{}') as Record<string, number>
/** Flow's window has the chat in front of the person, with no answer on its way. Kept for the newest few dozen. */
export function sawChat(id: string) {
  const rest = Object.entries(seen()).filter(([k]) => k !== id).sort((a, b) => b[1] - a[1]).slice(0, 49)
  keep(SEEN, Object.fromEntries([[id, Date.now()], ...rest]))
}
/** When that last was (ms); 0 for one it has not shown. */
export const chatSeen = (id: string): number => seen()[id] ?? 0
