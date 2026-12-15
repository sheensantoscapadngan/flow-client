// Files offered to a card's chat composer from elsewhere on the card ("Comment on this screen" in the browser pane).
// The chat takes them when it is mounted; an offer made before that waits for it, so switching to the Chat tab and
// attaching happen in either order.
type Listener = (files: File[]) => void

const listeners = new Map<string, Set<Listener>>()
const waiting = new Map<string, File[]>()

/** Puts files in the task's composer, now or as soon as its chat mounts. */
export function offerToComposer(task: string, files: File[]) {
  const ls = listeners.get(task)
  if (ls?.size) for (const l of ls) l(files)
  else waiting.set(task, [...(waiting.get(task) ?? []), ...files])
}

/** The chat's side: receive offered files (any waiting ones at once). Returns the unsubscribe. */
export function onComposerFiles(task: string, l: Listener): () => void {
  let ls = listeners.get(task)
  if (!ls) listeners.set(task, (ls = new Set()))
  ls.add(l)
  const queued = waiting.get(task)
  if (queued?.length) {
    waiting.delete(task)
    l(queued)
  }
  return () => ls!.delete(l)
}
