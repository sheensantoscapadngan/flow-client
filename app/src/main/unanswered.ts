// A page in the browser pane whose server is not answering yet (2026-12-14: a test pass restarted the app, the
// page loaded while its backend was still coming up, and it sat on its own loading screen for good). A 502, 503 or
// 504 on the page itself or on one of its own requests means the server behind it is down or starting, not that the
// change is wrong: the pane says so, asks again every 2 seconds, and reloads the page once it answers.
import { webContents, type Session, type WebContents } from 'electron'

/** The answers that mean "nothing behind the front door yet": a gateway with no backend, or a server not ready. */
const GATEWAY = new Set([502, 503, 504])

const loopback = (host: string) => host === 'localhost' || host.endsWith('.localhost') || host === '127.0.0.1' || host === '[::1]'

/**
 * Whether a finished request says the page's server is not answering: a gateway error on the page itself or on a
 * request it made (fetch, XHR) to its own server. Another site's errors, and the page's images and scripts, do not.
 */
export function unanswered(d: { statusCode: number; resourceType: string; url: string }, pageUrl: string): boolean {
  if (!GATEWAY.has(d.statusCode) || !['mainFrame', 'xhr'].includes(d.resourceType)) return false
  try {
    const a = new URL(d.url).hostname
    const b = new URL(pageUrl || d.url).hostname
    return a === b || (loopback(a) && loopback(b))
  } catch {
    return false
  }
}

/** At most this many reloads in RELOAD_WINDOW: a page that fails again at once keeps its own error, not a loop. */
export const MAX_RELOADS = 3
export const RELOAD_WINDOW = 5 * 60_000

/** Whether one more reload is allowed after the ones at `times`, now. */
export function mayReload(times: number[], now: number): boolean {
  return times.filter((t) => now - t < RELOAD_WINDOW).length < MAX_RELOADS
}

export interface UnansweredNote {
  /** The webview's id. */
  from: number
  /** True while it waits; false once it reloaded (answered) or gave up (not answered). */
  waiting: boolean
  answered?: boolean
}

const watched = new WeakSet<Session>()
const waiting = new Set<number>()
const reloads = new Map<number, number[]>()
const EVERY = 2000
const GIVE_UP = 3 * 60_000

/** Watches the requests of a webview's session (once per session; a slot's pages share one). */
export function watchUnanswered(contents: WebContents, every = EVERY) {
  const ses = contents.session
  if (watched.has(ses)) return
  watched.add(ses)
  ses.webRequest.onCompleted({ urls: ['http://*/*', 'https://*/*'] }, (d) => {
    const wc = d.webContentsId != null ? webContents.fromId(d.webContentsId) : undefined
    if (!wc || wc.isDestroyed() || wc.getType() !== 'webview') return
    if (unanswered(d, d.resourceType === 'mainFrame' ? d.url : wc.getURL())) void waitFor(wc, d.url, every)
  })
}

async function waitFor(wc: WebContents, url: string, every: number) {
  const id = wc.id
  if (waiting.has(id) || !mayReload(reloads.get(id) ?? [], Date.now())) return
  waiting.add(id)
  const tell = (n: Omit<UnansweredNote, 'from'>) => {
    const host = wc.isDestroyed() ? null : wc.hostWebContents
    if (host && !host.isDestroyed()) host.send('app-unanswered', { from: id, ...n } satisfies UnansweredNote)
  }
  tell({ waiting: true })
  const until = Date.now() + GIVE_UP
  let answered = false
  try {
    while (!wc.isDestroyed() && Date.now() < until) {
      await new Promise((ok) => setTimeout(ok, every))
      if (wc.isDestroyed()) break
      try {
        const r = await wc.session.fetch(url, { cache: 'no-store', redirect: 'manual' })
        if (!GATEWAY.has(r.status)) {
          answered = true
          break
        }
      } catch {
        // not listening at all yet: ask again
      }
    }
  } finally {
    waiting.delete(id)
  }
  if (wc.isDestroyed()) return
  if (answered) {
    reloads.set(id, [...(reloads.get(id) ?? []).filter((t) => Date.now() - t < RELOAD_WINDOW), Date.now()])
    wc.reload()
  }
  tell({ waiting: false, answered })
}
