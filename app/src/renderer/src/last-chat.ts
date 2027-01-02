// The chat used last, in either window: where the small one over other apps opens (views/Overlay.tsx). Kept in the
// page's storage, which both windows share.
const KEY = 'flow.chats.last'

export function usedChat(id: string) {
  try {
    localStorage.setItem(KEY, id)
  } catch {
    // storage off: the newest chat is opened
  }
}

export function lastChat(): string | null {
  try {
    return localStorage.getItem(KEY)
  } catch {
    return null
  }
}
