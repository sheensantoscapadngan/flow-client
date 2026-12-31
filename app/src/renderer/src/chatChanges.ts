// A chat's changes answer a click at once (design.md "Clicks answer at once"; section 37, "Several changes from one
// chat"). The rows, their links and the reasons a start failed are the chat's own to say (shared/chatchanges.ts), so
// they are the same after leaving, coming back and a reload. This file holds only what the app shows ahead of the
// chat's word, per chat and outside any component, so it is still there when the page is: a change whose start was
// just sent says Starting, one set aside with Not yet is gone, started rows leave when the person sends a message,
// and a start that never reached Flow says why. Each goes as soon as the chat's own list says the same (`settle`).
// `startChanges` is the one request that starts every picked change: it goes on in Flow whatever the window does, and
// what its stream says of each change is read here.
import { useCallback, useSyncExternalStore } from 'react'
import { alreadyUnderWay, NO_OVER, startEvent, underWayLine, type ChangesOver, type ChatChange, type ChatStart } from '../../shared/chatchanges'
import { plainError } from '../../shared/errors'
import type { StreamLine } from '../../shared/types'
import { flow } from './api'

interface Rec {
  over: ChangesOver
  /** The changes whose start Flow has taken: the chat says how they go from here. */
  landed: Set<string>
  /** The changes whose request is over. */
  ended: Set<string>
}

const recs = new Map<string, Rec>()
const listeners = new Map<string, Set<() => void>>()

const rec = (chat: string): Rec => {
  let r = recs.get(chat)
  if (!r) recs.set(chat, (r = { over: NO_OVER, landed: new Set(), ended: new Set() }))
  return r
}

function change(chat: string, to: (over: ChangesOver) => ChangesOver) {
  const r = rec(chat)
  const next = to(r.over)
  if (JSON.stringify(next) === JSON.stringify(r.over)) return
  r.over = next
  listeners.get(chat)?.forEach((l) => l())
}

const without = <T,>(o: Record<string, T>, ids: string[]): Record<string, T> => Object.fromEntries(Object.entries(o).filter(([k]) => !ids.includes(k)))

/** What the app shows ahead of a chat's own list, now. */
export const changesOver = (chat: string): ChangesOver => rec(chat).over

/** The same, for a component: it draws again when it changes. */
export function useChangesOver(chat: string): ChangesOver {
  return useSyncExternalStore(
    useCallback((l: () => void) => {
      const all = listeners.get(chat) ?? new Set()
      listeners.set(chat, all.add(l))
      return () => void all.delete(l)
    }, [chat]),
    () => changesOver(chat)
  )
}

/** Not yet, shown at once; `back` when Flow refused it. */
export function setAside(chat: string, id: string, back = false) {
  change(chat, (o) => ({ ...o, aside: back ? o.aside.filter((x) => x !== id) : [...o.aside.filter((x) => x !== id), id], refused: back ? o.refused : without(o.refused, [id]) }))
}

/** Started rows put away when the person sends a message, before Flow says so; `back` when Flow never took the
 * message. */
export function putAway(chat: string, ids: string[], back = false) {
  if (ids.length) change(chat, (o) => ({ ...o, hidden: back ? o.hidden.filter((id) => !ids.includes(id)) : [...new Set([...o.hidden, ...ids])] }))
}

/**
 * The chat's own list, just read: everything shown ahead of it that it now says itself goes. A start still on its
 * way keeps saying Starting until the chat does, or says why it made no card.
 */
export function settle(chat: string, list: ChatChange[]) {
  const r = recs.get(chat)
  if (!r) return
  const at = (id: string) => list.find((c) => c.id === id)
  const started = Object.keys(r.over.starting).filter((id) => {
    const c = at(id)
    return !c || c.state === 'starting' || c.state === 'started' || (r.landed.has(id) && c.failed) || r.ended.has(id)
  })
  for (const id of started) (r.landed.delete(id), r.ended.delete(id))
  change(chat, (o) => ({
    starting: without(o.starting, started),
    aside: o.aside.filter((id) => at(id)?.state === 'offered'),
    hidden: o.hidden.filter((id) => at(id)?.row),
    refused: Object.fromEntries(Object.entries(o.refused).filter(([id]) => at(id)?.state === 'offered' && !at(id)!.failed))
  }))
}

/**
 * Starts the picked changes in one request. Each row says Starting in the same frame; the chat is read again as soon
 * as Flow has taken the start, when a card exists and when a change got none, so the row's link and its reason come
 * from the chat. A change that was already started, or is starting elsewhere (another window), is said once. A
 * request that never reached Flow, or that Flow refused whole, puts its rows back with why.
 */
export async function startChanges(chat: string, start: ChatStart, o: { refresh: () => void; toast: (text: string, tone?: 'error' | 'info') => void; onLine?: (l: StreamLine) => void }) {
  const ids = start.changes.map((c) => c.id)
  const title = (id: string) => start.changes.find((c) => c.id === id)?.title ?? ''
  const r0 = rec(chat)
  for (const id of ids) (r0.landed.delete(id), r0.ended.delete(id))
  change(chat, (over) => ({ ...over, starting: { ...over.starting, ...Object.fromEntries(start.changes.map((c) => [c.id, c.title])) },
    aside: over.aside.filter((id) => !ids.includes(id)), refused: without(over.refused, ids) }))
  const said = new Set<string>()
  const r = await flow().repoChats.build(chat, start, (l) => {
    o.onLine?.(l)
    const e = startEvent(l)
    if (!e || e.kind === 'exit' || e.kind === 'ready' || !ids.includes(e.change)) return
    rec(chat).landed.add(e.change)
    if (e.kind !== 'starting') said.add(e.change)
    if (e.kind === 'failed' && alreadyUnderWay(e.reason)) {
      rec(chat).ended.add(e.change)
      o.toast(underWayLine(e.reason, title(e.change)), 'info')
    }
    o.refresh()
  }).catch((err: unknown) => ({ ok: false as const, error: String((err as Error)?.message ?? err), task: undefined }))
  // Never reached Flow, or refused before anything started: nothing is kept on the chat, so the row says why.
  const unsaid = r.ok ? [] : ids.filter((id) => !said.has(id))
  for (const id of ids) rec(chat).ended.add(id)
  if (unsaid.length) {
    const why = plainError(r.error ?? 'Flow did not start it.')
    change(chat, (over) => ({ ...over, starting: without(over.starting, unsaid), refused: { ...over.refused, ...Object.fromEntries(unsaid.map((id) => [id, why])) } }))
  }
  o.refresh()
  return r
}

/** For tests: nothing shown ahead of any chat. */
export function resetChangesOver() {
  recs.clear()
}
