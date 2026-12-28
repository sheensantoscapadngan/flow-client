// The browser pane's tab strip (design.md section 16), kept free of Electron and React so it is tested on its own:
// which pane a request goes to, what a typed address opens, what "+" suggests, the mail tab's count, and which tab is
// shown after one closes. The contract with the engine and the main process is pane-tabs.ts; this is the pane's own.
import { chatOfHost, FILES_SCHEME, type PaneTarget, type StackPage, type StackPageKind } from './pane-tabs'

// ------------------------------------------------------------------------------------------------ requests

/** What a pane is asked to open: a path in the card's app (the older `openInPane(task, path)`), or a PaneTarget. */
export type PaneRequest = { kind: 'path'; path: string } | PaneTarget

/** The open event's detail: `task` names the pane (a card's name, or a repository chat's folder key, see paneOf);
 * `path` is the older form and still works, `target` the newer. */
export interface OpenDetail {
  task: string
  path?: string
  target?: PaneTarget
}

/** The request an open event carries; a detail with neither is the app from its start (Try it). */
export function toRequest(d: OpenDetail): PaneRequest {
  return d.target ?? { kind: 'path', path: d.path ?? '' }
}

/** The pane a chat's files open in, from its folder key: a card's chat (`<task>/chat:<id>`) uses the card's pane, a
 * repository chat (`repo-chat:<id>`) its own ChatPane, keyed by that folder key. */
export function paneOf(chat: string): string {
  const at = chat.indexOf('/chat:')
  return at > 0 ? chat.slice(0, at) : chat
}

/** A repository chat's folder key from its id or its key: "rc-1" and "repo-chat:rc-1" are the same chat. */
export const chatKey = (chat: string): string => (chat.startsWith('repo-chat:') ? chat : `repo-chat:${chat}`)

/** Which pane an `openInPane(where, target)` goes to: a file always to the pane of the chat that made it. */
export function paneFor(where: string, target: PaneRequest): string {
  return target.kind === 'file' ? paneOf(target.chat) : where
}

// ------------------------------------------------------------------------------------------------ addresses

const SCHEME = /^[a-z][a-z0-9+.-]*:/i
const HOSTLIKE = /^(localhost|(\d{1,3}\.){3}\d{1,3}|\[[0-9a-f:]+\]|[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z][a-z0-9-]{1,23}|[a-z0-9-]+(\.[a-z0-9-]+)*\.localhost)(:\d{1,5})?([/?#]|$)/i
const LOCAL = /^(localhost|(\d{1,3}\.){3}\d{1,3}|\[[0-9a-f:]+\]|[^/:]*\.localhost)(:|\/|$)/i

/**
 * The web address for what the person typed, or null when it is not one: a full http(s) URL as it is, or a host
 * ("example.com/docs", "localhost:3000") with https (http for this computer's own names and bare IP addresses). Other schemes are never
 * opened from the address bar, and words with spaces are not addresses (Flow is not a search box).
 */
export function typedUrl(input: string): string | null {
  const text = input.trim()
  if (!text || /\s/.test(text)) return null
  if (SCHEME.test(text) && !/^[a-z0-9.-]+:\d/i.test(text)) {
    try {
      const u = new URL(text)
      return u.protocol === 'http:' || u.protocol === 'https:' ? u.toString() : null
    } catch {
      return null
    }
  }
  if (!HOSTLIKE.test(text)) return null
  try {
    return new URL(`${LOCAL.test(text) ? 'http' : 'https'}://${text}`).toString()
  } catch {
    return null
  }
}

const originOf = (url: string | null | undefined): string | null => {
  try {
    return url ? new URL(url).origin : null
  } catch {
    return null
  }
}

/** The path, query and hash of a URL ("/" for a bare origin). */
export function pathOf(url: string): string {
  try {
    const u = new URL(url)
    return `${u.pathname}${u.search}${u.hash}` || '/'
  } catch {
    return '/'
  }
}

/** The stack page a URL belongs to, by its origin; null for anywhere else. */
export function pageAt(url: string, pages: StackPage[]): StackPage | null {
  const at = originOf(url)
  return (at && pages.find((p) => originOf(p.url) === at)) || null
}

/** Where a typed address goes. */
export type Route =
  /** A path in the tab it was typed in (an app's or a page's). */
  | { to: 'here'; path: string }
  /** The card's app (one of them, by its repository), at a path. */
  | { to: 'app'; repo: string | undefined; path: string }
  /** One of the stack's pages, by id, at a path. */
  | { to: 'page'; id: string; path: string }
  /** Anywhere else on the web. */
  | { to: 'web'; url: string }

/**
 * What a typed address opens. In an app's or a page's tab a bare path ("/settings", "settings") stays in that tab; an
 * address of the card's app or of one of the stack's pages opens that named tab, whatever tab it was typed in; any
 * other web address opens on its own. Null for what is not an address.
 */
export function routeTyped(input: string, ctx: {
  /** The tab it was typed in has paths of its own (the app's, a page's); a new tab or a web tab does not. */
  inApp: boolean
  /** The card's apps as loaded, by repository (undefined for a card of one). */
  apps: { repo: string | undefined; url: string }[]
  pages: StackPage[]
}): Route | null {
  const text = input.trim()
  if (!text) return null
  const url = typedUrl(text)
  if (!url) {
    if (!ctx.inApp || SCHEME.test(text)) return null
    return { to: 'here', path: text.startsWith('/') ? text : `/${text}` }
  }
  const at = originOf(url)
  const app = ctx.apps.find((a) => originOf(a.url) === at)
  if (app) return { to: 'app', repo: app.repo, path: pathOf(url) }
  const page = pageAt(url, ctx.pages)
  if (page) return { to: 'page', id: page.id, path: pathOf(url) }
  return { to: 'web', url }
}

/** What a web tab's address bar shows: the full address, without the trailing slash of a bare origin. */
export function fullAddress(url: string): string {
  try {
    const u = new URL(url)
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return ''
    return u.pathname === '/' && !u.search && !u.hash ? u.origin : u.toString()
  } catch {
    return ''
  }
}

/** A web tab's name: its page's title, or its host while there is none. */
export function webName(title: string, url: string): string {
  if (title.trim()) return title.trim()
  try {
    return new URL(url).hostname || 'New tab'
  } catch {
    return 'New tab'
  }
}

/** A file's name, for its tab: the last part of its path. */
export const fileName = (path: string): string => path.replace(/\/+$/, '').split('/').pop() || path

/** Whether a URL is a chat file's (the pane loads it only in the files profile). */
export const isFileUrl = (url: string): boolean => url.startsWith(`${FILES_SCHEME}://`)

// ------------------------------------------------------------------------------------------------ tabs

/** What a tab shows, for its icon: the app, a page's kind, a chat's file, the web, or Flow's browser live. */
export type TabIcon = StackPageKind | 'file' | 'web' | 'live' | 'replay'

/** One key per thing a tab can show, so asking for it again switches to it. */
export function targetKey(t: PaneTarget): string {
  if (t.kind === 'live') return 'live'
  if (t.kind === 'replay') return 'replay'
  if (t.kind === 'page') return `page:${t.id}`
  if (t.kind === 'file') return `file:${t.chat}\n${t.path.replace(/^\/+/, '')}`
  return `web:${fullAddress(t.url) || t.url}`
}

/** Where Flow's browser's live tab goes when a chat opens it: after the card's own tabs (its apps and the stack's
 * pages), before what else was opened, so it sits beside the app it drives. */
export function placeLive<T extends { kind: string }>(tabs: T[], live: T): T[] {
  const at = tabs.findIndex((t) => t.kind !== 'app' && t.kind !== 'page')
  const i = at < 0 ? tabs.length : at
  return [...tabs.slice(0, i), live, ...tabs.slice(i)]
}

/** Who drives Flow's browser, as its tab says it: Flow (a chat's turn is using it), the person (they took over), or
 * nobody now (the turn ended; the page stays, and the person can take over). */
export function liveDriver(chatDriving: boolean, takenOver: boolean): 'flow' | 'you' | 'idle' {
  if (takenOver) return 'you'
  return chatDriving ? 'flow' : 'idle'
}

/** The tab shown after one closes: the one shown before it (latest first in `shown`), else the one before it in the
 * strip, else the one after it; the shown tab stays when another closes. */
export function afterClose<T extends { id: number }>(tabs: T[], closing: number, active: number | null, shown: number[] = []): number | null {
  if (active !== closing) return active
  const at = tabs.findIndex((t) => t.id === closing)
  const left = tabs.filter((t) => t.id !== closing)
  if (!left.length) return null
  const back = shown.find((id) => id !== closing && left.some((t) => t.id === id))
  if (back != null) return back
  return left[Math.max(0, at - 1)]?.id ?? left[0].id
}

/** The pages shown as tabs: each once, and not the card's own app (its first tab already), matched by its address.
 * While an app's address is not known yet (null), no page of the app kind shows, so the app never shows twice. */
export function pageTabs(pages: StackPage[], appUrls: (string | null)[]): StackPage[] {
  const apps = new Set(appUrls.map(originOf).filter(Boolean))
  const unknown = appUrls.some((u) => u == null)
  const seen = new Set<string>()
  return pages.filter((p) => {
    if (!p.id || !p.name || seen.has(p.id)) return false
    seen.add(p.id)
    return !(p.kind === 'app' && (unknown || apps.has(originOf(p.url))))
  })
}

/**
 * What a page asked for by its id does now (`openInPane(task, { kind: 'page', id })`), which may be before there is
 * anything to show it in: it shows (`page`: its own tab; `app`: the card's app, when that is the page), it waits, or it
 * isn't there. It waits while the app starts, until the stack has said its pages (`listed`, null before that), and,
 * for another of the stack's apps, until the card's own app's address says which of the two this is (pageTabs).
 */
export function pageAsked(id: string, at: { running: boolean; listed: StackPage[] | null; appUrls: (string | null)[] }): 'page' | 'app' | 'wait' | 'none' {
  const page = at.listed?.find((p) => p.id === id)
  if (!page) return at.running && at.listed ? 'none' : 'wait'
  if (pageTabs(at.listed!, at.appUrls).some((p) => p.id === id)) return 'page'
  return at.appUrls.some((u) => u == null) ? 'wait' : 'app'
}

/** How long a page asked for waits for a running stack to say its pages, before the pane says it isn't there: an older
 * flow never says them. */
export const PAGES_WAIT = 10_000

/** What the pane says of a page asked for that the app doesn't have. */
export const pageMissing = (id: string): string => `The app is running, but “${id}” isn’t one of its pages.`

/** The app tab's name: the stack's own name for it when it lists the app among its pages, else the app's label. */
export function appName(label: string | null | undefined, pages: StackPage[], appUrl: string | null): string {
  const at = originOf(appUrl)
  const own = at ? pages.find((p) => p.kind === 'app' && originOf(p.url) === at) : null
  return own?.name || label || 'App'
}

// ------------------------------------------------------------------------------------------------ mail

/** How many emails arrived since the person last looked at the inbox: never below none. */
export const unseenMail = (count: number | undefined, seen: number): number => Math.max(0, (count ?? 0) - seen)

/** What the person has seen of an inbox after it now holds `count`: all of it while they look, and never more than it
 * holds (a restarted stack starts its inbox empty again). */
export function seenMail(count: number | undefined, seen: number, looking: boolean): number {
  const n = count ?? 0
  return looking ? n : Math.min(seen, n)
}

/** The count as the tab shows it: quiet, and never wider than "99+". */
export const mailBadge = (n: number): string | null => (n <= 0 ? null : n > 99 ? '99+' : String(n))

// ------------------------------------------------------------------------------------------------ "+"

/** A chat file opened lately, for "+" to suggest again. */
export interface RecentFile {
  chat: string
  path: string
  at: number
}

export const RECENT_MAX = 12

/** The recent files after opening one: it moves to the top, each once, the oldest dropped past RECENT_MAX. */
export function rememberFile(list: RecentFile[], file: { chat: string; path: string }, at: number): RecentFile[] {
  const same = (r: RecentFile) => r.chat === file.chat && r.path === file.path
  return [{ chat: file.chat, path: file.path, at }, ...list.filter((r) => !same(r))].slice(0, RECENT_MAX)
}

/** Recent files read tolerantly from storage. */
export function readRecent(raw: string | null | undefined): RecentFile[] {
  try {
    const v = JSON.parse(raw ?? '[]')
    return Array.isArray(v)
      ? v.filter((r): r is RecentFile => r && typeof r.chat === 'string' && typeof r.path === 'string' && typeof r.at === 'number').slice(0, RECENT_MAX)
      : []
  } catch {
    return []
  }
}

/** A row "+" offers. */
export type Suggestion =
  | { kind: 'go'; url: string }
  | { kind: 'app'; repo: string | undefined; name: string }
  | { kind: 'page'; id: string; name: string; icon: StackPageKind }
  | { kind: 'file'; chat: string; path: string; name: string }
  /** A new terminal in the card's folder, in the card's terminals panel below the pane (design.md, "Terminals"). */
  | { kind: 'terminal'; name: string }

/**
 * What "+" offers for what has been typed: an address first when it is one, then the card's apps and the stack's
 * pages, then the recent files of this pane's chats, each matching the words typed (all of them before anything is),
 * and in a card's pane New terminal last.
 */
export function suggest(query: string, ctx: {
  apps: { repo: string | undefined; name: string }[]
  pages: StackPage[]
  recent: RecentFile[]
  /** This pane's key: only the files of its own chats are offered. */
  pane: string
  /** The pane opens terminals (a card's): "New terminal" is offered last, whatever else there is. */
  terminal?: boolean
}, max = 8): Suggestion[] {
  const q = query.trim().toLowerCase()
  const hit = (...words: string[]) => !q || words.some((w) => w.toLowerCase().includes(q))
  const url = typedUrl(query)
  const out: Suggestion[] = []
  const pageOwn = url ? pageAt(url, ctx.pages) : null
  if (url && !pageOwn) out.push({ kind: 'go', url })
  for (const a of ctx.apps) if (hit(a.name)) out.push({ kind: 'app', repo: a.repo, name: a.name })
  for (const p of ctx.pages) if (p === pageOwn || hit(p.name)) out.push({ kind: 'page', id: p.id, name: p.name, icon: p.kind })
  for (const r of ctx.recent)
    if (paneOf(r.chat) === ctx.pane && hit(fileName(r.path), r.path)) out.push({ kind: 'file', chat: r.chat, path: r.path, name: fileName(r.path) })
  const shown = out.slice(0, max)
  if (ctx.terminal && !url && hit('New terminal', 'shell', 'console')) shown.push({ kind: 'terminal', name: 'New terminal' })
  return shown
}


/** The chat and the path a chat file's address names (fileUrl's inverse); null for anything else. */
export function fileOf(url: string): { chat: string; path: string } | null {
  if (!isFileUrl(url)) return null
  try {
    const u = new URL(url)
    const chat = chatOfHost(u.host)
    const path = u.pathname.replace(/^\/+/, '').split('/').map(decodeURIComponent).join('/')
    return chat && path ? { chat, path } : null
  } catch {
    return null
  }
}
