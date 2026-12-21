// What the card's views ask Flow for, each one store per card (shared/resource.ts), shared by every view that shows it
// and kept across tab switches and a card opened again (design.md "Never blank"). Keys are the card keys the renderer
// already uses (another machine's cards carry their machine), so nothing crosses cards or machines.
import type { BehaviourRead, BehaviourWant } from '../../shared/behaviour'
import type { AddressView } from '../../shared/address'
import type { AppState } from '../../shared/browser'
import type { Inbox } from '../../shared/inbox'
import type { MarkSet } from '../../shared/readmarks'
import { shownRequests } from '../../shared/intent'
import { createResource, type Resource } from '../../shared/resource'
import { steadyStatus } from '../../shared/steady'
import type { TaskStatus } from '../../shared/types'
import { flow } from './api'

/** How often an open card's status is read. */
export const STATUS_MS = 1500

/** A card's status, as shown: a part the engine could not build this time is carried over (shared/steady.ts). Up to
 * twenty cards kept (a status can be 300 KB). A click's overlay (renderer/src/intent.ts) goes once a status shows its
 * request (the owner lists it, or the status was read after the answer), never on one the engine is still building
 * again, and a status older than the one shown (its owner's `rev`) is ignored. */
export const taskStatus = createResource<TaskStatus>({ load: (name) => flow().task(name), settle: steadyStatus, max: 20,
  confirmed: shownRequests, behind: (s) => Boolean(s.stale), revOf: (s) => (typeof s.rev === 'number' ? s.rev : undefined) })

/** A card's walkthrough and plan files, read again when what makes them worth reading moves (the `version`). */
export const walkthrough = createResource<BehaviourRead, BehaviourWant>({
  load: (task, want) => flow().behaviour(task, want),
  max: 20
})

/** The comments on the card's own PR (Review comments): the engine serves what it saved at once and asks GitHub in
 * the background, at most once a minute. */
export const address = createResource<AddressView | null>({
  load: async (task) => {
    const r = await flow().address(task)
    if (!r.ok) throw new Error(r.error ?? 'Flow did not answer.')
    return r.value ?? null
  },
  // A background read that changed nothing (only when it ran) shows nothing new: no "Updated just now".
  same: (a, b) => JSON.stringify(a && { ...a, refreshing: false, fetchedAt: null }) === JSON.stringify(b && { ...b, refreshing: false, fetchedAt: null }),
  max: 20
})

/** A card's read marks (design.md section 28), with what each saw and the meaning check's verdicts: read when first
 * wanted and when the card's page opens. Stays unread where the engine keeps none (one older than the route). */
export const readMarks = createResource<MarkSet>({
  load: async (task) => {
    const r = await flow().readMarks(task)
    if (!r.ok || !r.value) throw new Error(r.error ?? 'Flow keeps no read marks.')
    return r.value
  },
  max: 20
})

/** The Review board's inbox, one for the machine. Each of its readers (the request that waits for a PR to arrive, the
 * reads while a review starts, Refresh and the check again after a sign-in) gives its answer here, and an answer older
 * than the one shown, by the engine's own count of its answers (`rev`), is ignored: the list never goes back to an
 * earlier one because a slower request answered last. An engine that does not count shows them as they arrive. */
export const INBOX = 'inbox'
export const inbox = createResource<Inbox>({
  load: async () => {
    const r = await flow().inbox({})
    if (!r.ok || !r.value) throw new Error(r.error ?? 'Flow did not answer.')
    return r.value
  },
  revOf: (v) => v.rev,
  // The count alone moving shows nothing new.
  same: (a, b) => JSON.stringify({ ...a, rev: 0 }) === JSON.stringify({ ...b, rev: 0 }),
  max: 1
})

/** The comments as GitHub has them now (after posting), shown wherever the card's comments show. */
export async function readAddressFresh(task: string): Promise<void> {
  const r = await flow().address(task, { fresh: true })
  if (r.ok) address.seed(task, r.value ?? null, { own: true })
  else await address.refresh(task)
}

/** While an app action streams, its own lines say the app's state; a poll in between shows what was shown. */
const streaming = new Set<string>()
export const appStreaming = (task: string, on: boolean) => void (on ? streaming.add(task) : streaming.delete(task))

/** The card's app as the engine has it (Try it, the pane). */
export const appState: Resource<AppState | null> = createResource<AppState | null>({
  load: (task): Promise<AppState | null> => (streaming.has(task) ? Promise.resolve(appState.get(task).value ?? null) : flow().app.state(task)),
  max: 20
})
