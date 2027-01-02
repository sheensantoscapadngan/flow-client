// The chat used last, in either window: a new chat in the small one over other apps starts about the same repositories
// (views/Overlay.tsx). Kept in the page's storage, which both windows share.
const KEY = 'flow.chats.last'

export function usedChat(id: string) {
  try {
    localStorage.setItem(KEY, id)
  } catch {
    // storage off: the newest chat counts as the one used last
  }
}

export function lastChat(): string | null {
  try {
    return localStorage.getItem(KEY)
  } catch {
    return null
  }
}
