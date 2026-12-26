// Remote access as the window knows it (design.md section 53, docs/shapes-link.md): the one state everything shows,
// kept in the shared store (shared/resource.ts), so every view shows the same and what was last known is there at
// once. The main process sends the state on every change; nothing here polls.
//
// A click shows its result at once, by the store's own way (`overlay`): the expected result is laid over the state,
// the call is made, and the overlay goes as soon as the state from the main process shows the click (`until`), or
// when the call answers: after a yes once a state read after it is held, after a no at once, which is the visible
// rollback, with the reason for whoever asked.
import { useEffect } from 'react'
import { JOIN_ENDED, joinWords, LINK_FAILED, LINK_OFF, workStarts, type JoinMode, type LinkJoinView, type LinkView, type LinkWork } from '../../shared/link'
import { createResource, type Overlay } from '../../shared/resource'
import { flow } from './api'
import { useResource } from './resource'
import { answered } from './settings-data'

const KEY = ''

/** Everything the window shows about remote access. */
export const linkState = createResource<LinkView>({ load: () => answered(flow().link.state()), max: 1 })

let listening = false
/** The main process's own word on every change, from the first view that shows remote access on. */
function listen() {
  if (listening) return
  listening = true
  flow().link.on((v) => linkState.seed(KEY, v))
}

/** The state now: what was last known at once, read again when a view starts. Off until the first answer. */
export function useLink(): LinkView {
  useEffect(listen, [])
  return useResource(linkState, KEY, { every: null, arg: undefined, fresh: true }).value ?? LINK_OFF
}

/** Whether remote access is set up, as last known: for a click elsewhere that then asks it too. */
export const linkOn = (): boolean => Boolean(linkState.base(KEY)?.setUp)

/** Why a click did not go through: the plain sentence, what a program said, for Details, and the program's own name
 * for why when it gave one (`sign-cancelled`: the person said no to the approval). */
export interface Said {
  error: string
  details: string | null
  code: string | null
}

type Answer<T> = { ok: boolean; value?: T; error?: string; details?: string | null; code?: string }

/** The longest a click's own call may take: the first setup waits for the person's approval, a move for a machine. */
const HOLD_MS = 15 * 60_000
let clicks = 0

/**
 * One click. `expect`: what the state shows once it went through, laid over it at once. `until`: the state from the
 * main process shows the click by itself (its own join, its own work), so the overlay has done its part. Answers
 * null when it went through, else why not.
 */
async function act<T>(call: () => Promise<Answer<T>>, expect?: Overlay<LinkView>, until?: (v: LinkView) => boolean): Promise<Said | null> {
  const id = `link-${++clicks}`
  let off = () => {}
  if (expect) {
    linkState.overlay(KEY, id, expect, { holdMs: HOLD_MS })
    if (until) {
      off = linkState.listenBase(KEY, () => {
        const base = linkState.base(KEY)
        if (base && until(base)) (off(), linkState.drop(KEY, id))
      })
    }
  }
  const r = await call().catch((e): Answer<T> => ({ ok: false, error: String((e as Error)?.message ?? e) || LINK_FAILED }))
  off()
  if (r.ok) {
    // The overlay goes with a state read after the answer, so nothing older shows in between.
    await linkState.answered(KEY, id)
    linkState.drop(KEY, id)
    return null
  }
  linkState.drop(KEY, id)
  void linkState.refresh(KEY)
  return { error: r.error || LINK_FAILED, details: r.details ?? null, code: r.code ?? null }
}

/** A join as it stands the moment it is asked for: no line yet. */
const opening = (mode: JoinMode): LinkJoinView => ({
  mode, state: 'waiting', words: joinWords('waiting', mode), candidate: null, host: null, line: null, expiresAt: 0, secondsLeft: 0, detail: null, code: null
})
const live = (j: LinkJoinView | null): j is LinkJoinView => Boolean(j) && !JOIN_ENDED.includes(j!.state)
const working = (kind: LinkWork['kind'], host: string): LinkWork => ({ kind, host, words: workStarts(kind, host), error: null, detail: null, done: false })
const open = (mode: JoinMode, call: () => Promise<Answer<unknown>>) =>
  act(call, (v) => (live(v.join) ? v : { ...v, join: opening(mode) }), (v) => live(v.join))

/** Set up remote access on the server at `address`: the dialog is on its line at once. */
export const setUpRelay = (address: string) => open('relay', () => flow().link.setupRelay(address))

/** A new line for one machine. */
export const addMachine = () => open('machine', () => flow().link.addMachine())

/** "Use it", "Add it": the machine that ran the line is the person's. */
export const confirmJoin = (phrase?: string) => act(() => flow().link.confirm(phrase),
  (v) => (v.join?.state === 'candidate' ? { ...v, join: { ...v.join, state: 'signing', words: joinWords('signing', v.join.mode), line: null } } : v),
  (v) => v.join?.state !== 'candidate')

/** "Not mine", Cancel, and closing a join that ended: the line stops working and the join leaves the state. */
export const cancelJoin = () => act(() => flow().link.cancel(), (v) => ({ ...v, join: null }), (v) => !v.join)

/** Cancel on a move under way: the machine is left as it was, unless it is too late. */
export const cancelMove = () => act(() => flow().link.cancel())

/** Use remote access, on a machine that was added by its address. Answers when the move ended. */
export const moveMachine = (host: string) => act(() => flow().link.move(host),
  (v) => (v.work && !v.work.done ? v : { ...v, work: working('move', host) }),
  (v) => v.work?.kind === 'move' && v.work.host === host)

/** Forget a machine that is on remote access and not on Flow's list: the same Forget machine as every other. */
export const forgetMachine = (host: string) => act(() => flow().link.forget(host),
  (v) => (v.work && !v.work.done ? v : { ...v, work: working('remove', host) }),
  (v) => (v.work?.kind === 'remove' && v.work.host === host) || !v.hosts.some((h) => h.host === host))

/** Remove remote access. */
export const removeRelay = () => act(() => flow().link.removeRelay(),
  (v) => (v.work && !v.work.done ? v : { ...v, work: working('remove-relay', '') }),
  (v) => v.work?.kind === 'remove-relay' || !v.setUp)

/** Check again: every machine asked whether it answers; the state after it. */
export async function checkAgain(): Promise<Said | null> {
  const r = await flow().link.check().catch((e): Answer<LinkView> => ({ ok: false, error: String((e as Error)?.message ?? e) }))
  if (r.ok && r.value) return (linkState.seed(KEY, r.value, { own: true }), null)
  return { error: r.error || LINK_FAILED, details: r.details ?? null, code: r.code ?? null }
}

/** After Forget machine answered: what became of taking `host` off remote access was said where it was asked, so
 * the state need not keep it. Anything else Flow did stays. */
export function dismissRemoval(host: string): void {
  const work = linkState.base(KEY)?.work
  if (work?.kind === 'remove' && work.host === host && work.done) void dismissWork()
}

/** Clears what Flow did by itself once it ended. */
export const dismissWork = () => act(() => flow().link.dismiss(), (v) => (v.work?.done ? { ...v, work: null } : v), (v) => !v.work?.done)
