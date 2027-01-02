import { useCallback, useEffect, useRef, useState } from 'react'
import type { FlowApi } from '../../preload'
import { startPoll, windowShown } from '../../shared/poll'
import { chatHost, FILES_SCHEME } from '../../shared/pane-tabs'
import { mediaSource, type CardLink } from '../../shared/record'

declare global {
  interface Window {
    flow: FlowApi
  }
}

export const flow = () => window.flow

/** A pane tab's icon, fetched by the main process through that webview's own session (main/preview.ts, paneFavicon),
 * so the window itself loads no image from a local server. */
export function faviconUrl(webContentsId: number, url: string): string {
  return `flow-file://favicon/${webContentsId}?${new URLSearchParams({ u: url })}`
}

/** Where a file Flow keeps is: a card's folder (the card's name), or a chat's own folder (`{ chat }`, its key), each
 * chat its own origin (shared/pane-tabs.ts chatHost) that only the pane's locked-down profile and the reply's pictures
 * load from (main/chat-files.ts). */
export type FileHome = string | { chat: string }

/** A file Flow keeps, through the main process, which adds the token when there is one: a task file (screenshot, video,
 * report) or a chat's own file. `seen`: which version of the file the address is, so one written again under its name
 * is a new address: when the result that shows it was seen (shared/page.ts PageFrame `seen`), or a chat's file's last
 * step that wrote or named it (shared/chat-files.ts fileStamps). The file is read by its path alone. Every caller says
 * it, or why its file needs none (WRITTEN_ONCE, READ_EACH_TIME). */
export function fileUrl(home: FileHome, path: string, seen: string | null | undefined): string {
  const url = typeof home === 'string'
    ? `${FILES_SCHEME}://task/${encodeURIComponent(home)}/${path.split('/').map(encodeURIComponent).join('/')}`
    : `${FILES_SCHEME}://${chatHost(home.chat)}/${path.replace(/^\/+/, '').split('/').map(encodeURIComponent).join('/')}`
  return seen ? `${url}?seen=${encodeURIComponent(seen)}` : url
}

/** A picture sent in a repository chat, by its attachment's id. */
export const sentUrl = (chat: string, id: string) => `${FILES_SCHEME}://sent/${encodeURIComponent(chat)}/${encodeURIComponent(id)}`

/** Where a piece of evidence's file loads from (a behaviour's history across cards): the record's store once its card
 * is finished, its folder while live; either way with when the evidence was seen (`seen`, as fileUrl). */
export function mediaUrl(card: CardLink | null, path: string, seen: string | null): string | null {
  const at = mediaSource(card, path)
  if (!at) return null
  if ('task' in at) return fileUrl(at.task, path, seen)
  return `flow-file://record/${encodeURIComponent(at.store.card)}/${path.split('/').map(encodeURIComponent).join('/')}?${new URLSearchParams({ repo: at.store.repo, ...(seen ? { seen } : {}) })}`
}

/** fileUrl's `seen` for a file never written again under its name: an attachment, kept by its id. */
export const WRITTEN_ONCE = null
/** fileUrl's `seen` for a file read each time it is wanted, which nothing keeps: a log or a report's text read with
 * fetch, or a chat's file no turn shown wrote or named (a recent file, a page's link to another; main/chat-files.ts
 * serves it `no-store`). */
export const READ_EACH_TIME = null

/** Calls `load` now and again `ms` after each answer while mounted (shared/poll.ts: never two at once, slower while
 * calls fail or are slow, paused while the window is hidden); returns the latest value, a way to refresh at once (the
 * poll started again), the error, and a way to load at once without starting again (a run in flight is followed by
 * one more, never two at once: for a push that can come many times a second).
 * It also loads at once when cards catch up after a sleep, so the board and open cards show what happened meanwhile. */
export function usePoll<T>(load: () => Promise<T>, ms: number, deps: unknown[]): [T | undefined, () => void, string | null, () => void] {
  const [value, setValue] = useState<T>()
  const [error, setError] = useState<string | null>(null)
  const loadRef = useRef(load)
  loadRef.current = load
  const [tick, setTick] = useState(0)
  const pollRef = useRef<{ now(): void } | null>(null)
  const now = useCallback(() => pollRef.current?.now(), [])
  useEffect(() => {
    let alive = true
    const poll = startPoll(() => loadRef.current().then(
      (v) => alive && (setValue(v), setError(null)),
      (e) => {
        if (alive) setError(String(e?.message ?? e))
        throw e
      }
    ), { every: ms, active: windowShown })
    pollRef.current = poll
    const off = flow().onCaughtUp((c) => c.cards.length && poll.now())
    const shown = () => windowShown() && poll.now()
    document.addEventListener('visibilitychange', shown)
    return () => {
      alive = false
      poll.stop()
      if (pollRef.current === poll) pollRef.current = null
      off()
      document.removeEventListener('visibilitychange', shown)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, tick, ms])
  return [value, () => setTick((t) => t + 1), error, now]
}

/** Runs `fn` now (unless `immediate` is false) and again `ms` after each run ends, while mounted and `on`, the way
 * usePoll does (shared/poll.ts). For a poll whose answer the caller keeps itself; `fn` may throw or reject to say
 * the call failed, which makes the next one wait longer. Returns a way to run it at once. */
export function useRepeat(fn: () => Promise<unknown> | unknown, ms: number, deps: unknown[],
  opts: { on?: boolean; immediate?: boolean } = {}): () => void {
  const fnRef = useRef(fn)
  fnRef.current = fn
  const pollRef = useRef<{ now(): void } | null>(null)
  const on = opts.on ?? true
  useEffect(() => {
    if (!on) return
    const poll = startPoll(async () => fnRef.current(), { every: ms, active: windowShown, immediate: opts.immediate })
    pollRef.current = poll
    const shown = () => windowShown() && poll.now()
    document.addEventListener('visibilitychange', shown)
    return () => {
      poll.stop()
      if (pollRef.current === poll) pollRef.current = null
      document.removeEventListener('visibilitychange', shown)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, ms, on])
  return () => pollRef.current?.now()
}

export function timeAgo(at: string | null | undefined): string {
  if (!at) return ''
  const t = new Date(at.includes('T') && !/[Z+]/.test(at.slice(10)) ? at : at).getTime()
  if (Number.isNaN(t)) return ''
  const s = Math.max(0, (Date.now() - t) / 1000)
  // Relative everywhere; the full date is the caller's tooltip.
  if (s < 60) return 'just now'
  if (s < 3600) return `${Math.floor(s / 60)}m ago`
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`
  if (s < 86400 * 60) return `${Math.floor(s / 86400)}d ago`
  return `${Math.floor(s / (86400 * 30))}mo ago`
}

/** Asks flow to look at the card's PR again (design.md section 15): on open, every minute while the card is shown
 * and the window has focus, when the window comes back, and when the card's stage moves (a push, a finish). */
export function usePrRefresh(name: string, hasPr: boolean, stage?: string | null) {
  useEffect(() => {
    if (!hasPr) return
    const ask = () => document.visibilityState === 'visible' && void flow().refreshPr(name)
    ask()
    const timer = setInterval(() => document.hasFocus() && ask(), 60_000)
    window.addEventListener('focus', ask)
    return () => {
      clearInterval(timer)
      window.removeEventListener('focus', ask)
    }
  }, [name, hasPr, stage])
}
