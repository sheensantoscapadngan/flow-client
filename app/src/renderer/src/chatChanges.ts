// A chat's changes answer a click at once (design.md "Clicks answer at once"; section 37, "Several changes from one
// chat"). The rows, their links and the reasons a start failed are the chat's own to say (shared/chatchanges.ts), so
// they are the same after leaving, coming back and a reload. This file holds only what the app shows ahead of the
// chat's word, per chat and outside any component, so it is still there when the page is: a change whose start was
// just sent says Starting, one whose card its start's stream has named links to it, one set aside with Not yet is
// gone, started rows leave when the person sends a message, and a start that made no card says why. Each goes as soon
// as the chat's own list says the same (`settle`), and not before: a list read a moment too early (the app asks for it
// often, and an answer can be on its way while a start ends) never takes a row back to Build this.
// `startChanges` is the one request that starts every picked change: it goes on in Flow whatever the window does, and
// what its stream says of each change is read here.
import { useCallback, useSyncExternalStore } from 'react'
import { alreadyUnderWay, NO_OVER, startEvent, underWayLine, type ChangesOver, type ChatChange, type ChatStart, type StartChange } from '../../shared/chatchanges'
import { plainError } from '../../shared/errors'
import type { StreamLine } from '../../shared/types'
import { flow } from './api'

/** A start that another start holds (another window's) is given this long to show on the chat before its row stops
 * saying Starting; the list is read every few seconds, so by then what it says is newer than the request. */
export const UNDER_WAY_MS = 10_000

interface Rec {
  over: ChangesOver
  /** The changes whose start Flow has taken: the chat says how they go from here. */
  landed: Set<string>
  /** The changes whose request ended with nothing said of them that the rows can show (another start holds them), and
   * when: their Starting goes once the chat has had time to say what became of them. */
  ended: Map<string, number>
  /** The start as the sheet sent it, for each change that never reached Flow: Try again sends exactly that. */
  kept: Map<string, { change: StartChange; bases: Record<string, string> | null; base?: string }>
}

const recs = new Map<string, Rec>()
const listeners = new Map<string, Set<() => void>>()

const rec = (chat: string): Rec => {
  let r = recs.get(chat)
  if (!r) recs.set(chat, (r = { over: NO_OVER, landed: new Set(), ended: new Map(), kept: new Map() }))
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
  if (!back) rec(chat).kept.delete(id)
  change(chat, (o) => ({ ...o, aside: back ? o.aside.filter((x) => x !== id) : [...o.aside.filter((x) => x !== id), id], refused: back ? o.refused : without(o.refused, [id]) }))
}

/** Started rows put away when the person sends a message, before Flow says so; `back` when Flow never took the
 * message. */
export function putAway(chat: string, ids: string[], back = false) {
  if (ids.length) change(chat, (o) => ({ ...o, hidden: back ? o.hidden.filter((id) => !ids.includes(id)) : [...new Set([...o.hidden, ...ids])] }))
}

/**
 * The chat's own list, just read: everything shown ahead of it that it now says itself goes. A start still on its
 * way keeps saying Starting until the chat does; a card its stream named stays linked until the chat links it; a
 * reason its stream gave stays until the chat keeps one.
 */
export function settle(chat: string, list: ChatChange[], now = Date.now()) {
  const r = recs.get(chat)
  if (!r) return
  const at = (id: string) => list.find((c) => c.id === id)
  const started = Object.keys(r.over.starting).filter((id) => {
    const c = at(id)
    const ended = r.ended.get(id)
    return !c || c.state === 'starting' || c.state === 'started' || (r.landed.has(id) && c.failed) || (ended !== undefined && now - ended >= UNDER_WAY_MS)
  })
  for (const id of started) (r.landed.delete(id), r.ended.delete(id))
  for (const id of [...r.kept.keys()]) if (at(id)?.state !== 'offered' || at(id)?.failed) r.kept.delete(id)
  change(chat, (o) => ({
    starting: without(o.starting, started),
    made: Object.fromEntries(Object.entries(o.made).filter(([id]) => at(id) && at(id)!.state !== 'started')),
    aside: o.aside.filter((id) => at(id)?.state === 'offered'),
    hidden: o.hidden.filter((id) => at(id)?.row),
    refused: Object.fromEntries(Object.entries(o.refused).filter(([id]) => at(id)?.state === 'offered' && !at(id)!.failed))
  }))
}

/** What Try again on a row sends: the start exactly as the sheet sent it when it never reached Flow (its edited
 * title and notes, its repositories, the bases picked); else the change's own words, and Flow starts it from the
 * bases its last start named (lib/flowchats.py start_take). */
export function retryOf(chat: string, c: ChatChange): ChatStart {
  const kept = recs.get(chat)?.kept.get(c.id)
  if (kept) return { changes: [kept.change], bases: kept.bases, ...(kept.base ? { base: kept.base } : {}) }
  return { changes: [{ id: c.id, title: c.title, notes: c.notes || c.title, ...(c.repos.length ? { repos: c.repos } : {}) }], bases: null }
}

/** How a start went, beyond the request's own answer: the card of each change that already had one (another window
 * started it). */
export interface StartResult {
  ok: boolean
  error?: string
  task?: string
  /** A change that had already started, with its card: the card to open in place of a new one. */
  already: Record<string, string>
}

/**
 * Starts the picked changes in one request. Each row says Starting in the same frame; what the stream says of a change
 * shows at once (its card, or why it got none), and the chat is read again each time, so the row's link and its reason
 * are the chat's from then on. A change that was already started, or is starting elsewhere (another window), is said
 * once. A request that never reached Flow, or that Flow refused whole, puts its rows back with why, and keeps what
 * was sent for Try again.
 */
export async function startChanges(chat: string, start: ChatStart, o: { refresh: () => void; toast: (text: string, tone?: 'error' | 'info') => void; onLine?: (l: StreamLine) => void }): Promise<StartResult> {
  const ids = start.changes.map((c) => c.id)
  const title = (id: string) => start.changes.find((c) => c.id === id)?.title ?? ''
  const r0 = rec(chat)
  for (const id of ids) (r0.landed.delete(id), r0.ended.delete(id), r0.kept.delete(id))
  change(chat, (over) => ({ ...over, starting: { ...over.starting, ...Object.fromEntries(start.changes.map((c) => [c.id, c.title])) },
    made: without(over.made, ids), aside: over.aside.filter((id) => !ids.includes(id)), refused: without(over.refused, ids) }))
  const said = new Set<string>()
  const already: Record<string, string> = {}
  const r = await flow().repoChats.build(chat, start, (l) => {
    o.onLine?.(l)
    const e = startEvent(l)
    if (!e || e.kind === 'exit' || e.kind === 'ready' || !ids.includes(e.change)) return
    const id = e.change
    rec(chat).landed.add(id)
    if (e.kind !== 'starting') said.add(id)
    if (e.kind === 'card') change(chat, (over) => ({ ...over, starting: without(over.starting, [id]), made: { ...over.made, [id]: { task: e.task, title: e.title } } }))
    if (e.kind === 'failed') {
      if (alreadyUnderWay(e.reason)) {
        o.toast(underWayLine(e.reason, title(id)), 'info')
        // It has its card already: the row links to it. One another start still holds keeps saying Starting until the
        // chat says what became of it.
        const card = e.card
        if (card) (already[id] = card.task, change(chat, (over) => ({ ...over, starting: without(over.starting, [id]), made: { ...over.made, [id]: card } })))
        else rec(chat).ended.set(id, Date.now())
      } else if (e.error) {
        // In the engine's own words, which are the ones the chat keeps: the row reads the same once the chat says it.
        change(chat, (over) => ({ ...over, starting: without(over.starting, [id]), refused: { ...over.refused, [id]: e.error } }))
      }
    }
    o.refresh()
  }).catch((err: unknown) => ({ ok: false as const, error: String((err as Error)?.message ?? err), task: undefined }))
  // Never reached Flow, or refused before anything started: nothing is kept on the chat, so the row says why, and
  // what was sent is kept for Try again.
  const unsaid = r.ok ? [] : ids.filter((id) => !said.has(id))
  if (unsaid.length) {
    const why = plainError(r.error ?? 'Flow did not start it.')
    for (const c of start.changes) if (unsaid.includes(c.id)) rec(chat).kept.set(c.id, { change: c, bases: start.bases, ...(start.base ? { base: start.base } : {}) })
    change(chat, (over) => ({ ...over, starting: without(over.starting, unsaid), refused: { ...over.refused, ...Object.fromEntries(unsaid.map((id) => [id, why])) } }))
  }
  // A change the stream said nothing of though the request ended well: the chat says what became of it.
  for (const id of ids) if (r.ok && !said.has(id) && !rec(chat).ended.has(id)) rec(chat).ended.set(id, Date.now())
  o.refresh()
  return { ok: r.ok, ...(r.error ? { error: r.error } : {}), ...(r.task ? { task: r.task } : {}), already }
}

/** For tests: nothing shown ahead of any chat. */
export function resetChangesOver() {
  recs.clear()
}
