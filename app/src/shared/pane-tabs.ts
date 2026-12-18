// The browser pane's tabs beyond the card's app (design.md section 16): the stack's other pages (a mail inbox, an
// admin, a queue's dashboard), files an agent made in a chat, and any address the person types. This file is the
// contract between the engine (which pages a stack has), the main process (how a file is served) and the renderer
// (how a tab is asked for). Ports and hosts never show for the stack's pages; a typed address shows in full.

/** What a stack page is, for its icon and its words. `app` is a web app of the change itself. */
export type StackPageKind = 'app' | 'mail' | 'tool'

/** One page the running stack serves, from its profile: the engine's slot status lists them as `pages`. */
export interface StackPage {
  /** Stable within the slot: the web app's or the service's name ("admin", "mail"). */
  id: string
  /** Plain words for the tab: "Shop", "Admin", "Mail inbox", "Queue dashboard". */
  name: string
  kind: StackPageKind
  /** The repository it belongs to, on a card across repositories; absent for one. */
  repo?: string
  /** Where it answers; the main process resolves it as it does the app's URL (a remote machine's goes through its
   * proxy). The renderer never shows it. */
  url: string
  /** For `mail`: how many emails it holds, so the tab can show what arrived since the person last looked. */
  count?: number
}

const KINDS: StackPageKind[] = ['app', 'mail', 'tool']

function isPageUrl(url: string): boolean {
  try {
    return /^https?:$/.test(new URL(url).protocol)
  } catch {
    return false
  }
}

/** The engine's `pages` (lib/flowstack.py Stack.pages; lib/flowmulti.py group_pages on a card across repositories),
 * read tolerantly: an entry without an id, a name or an http address is left out, an unknown kind is a tool, and
 * `count` is kept only on a mail page. */
export function toStackPages(v: unknown): StackPage[] {
  if (!Array.isArray(v)) return []
  const seen = new Set<string>()
  const out: StackPage[] = []
  for (const raw of v) {
    if (!raw || typeof raw !== 'object') continue
    const r = raw as Record<string, unknown>
    const id = typeof r.id === 'string' ? r.id.trim() : ''
    const name = typeof r.name === 'string' ? r.name.trim() : ''
    const url = typeof r.url === 'string' ? r.url : ''
    if (!id || !name || !isPageUrl(url) || seen.has(id)) continue
    seen.add(id)
    const kind = KINDS.includes(r.kind as StackPageKind) ? (r.kind as StackPageKind) : 'tool'
    const page: StackPage = { id, name, kind, url }
    if (typeof r.repo === 'string' && r.repo) page.repo = r.repo
    if (kind === 'mail' && typeof r.count === 'number' && Number.isFinite(r.count) && r.count >= 0) page.count = Math.floor(r.count)
    out.push(page)
  }
  return out
}

/** A tab the pane is asked to open. */
export type PaneTarget =
  /** One of the stack's pages, by its `StackPage.id`. */
  | { kind: 'page'; id: string }
  /** A file an agent wrote in a chat's own folder, by its path inside that folder. */
  | { kind: 'file'; chat: string; path: string }
  /** Any address the person typed or a chat linked to. */
  | { kind: 'url'; url: string }
  /** Flow's browser, live: the agent browser a card's chat drives (design.md section 16, "A chat drives the
   * browser"), with Take over. A card's pane only. */
  | { kind: 'live' }
  /** A new terminal in the card's folder, on the card's machine (design.md, "Terminals"). A card's pane only. */
  | { kind: 'terminal' }
  /** A test played again in Flow's browser, in a tab of its own with its steps beside the page (design.md section
   * 41): `scenario` is the test's id (for the engine, never shown), `since` its last replay's start before this one
   * (shared/replay.ts ReplayAsk). A card's pane only; one at a time, as Flow's browser plays one at a time. */
  | { kind: 'replay'; scenario: string; name: string; since: string | null }

/** The live tab's name: what the person sees Flow's chat driving. */
export const LIVE_TAB = 'Flow’s browser'

/** The tools a chat's agent drives that browser with (the Playwright MCP Flow attaches as `browser`). */
export const BROWSER_TOOL = 'mcp__browser__'

/** Whether one line of a chat's stream starts a browser step: a tool call of the Playwright MCP, streamed or whole. */
export function startsBrowserStep(line: unknown): boolean {
  if (!line || typeof line !== 'object') return false
  const l = line as Record<string, any>
  const named = (b: unknown) => Boolean(b && typeof b === 'object' && (b as Record<string, unknown>).type === 'tool_use'
    && String((b as Record<string, unknown>).name ?? '').startsWith(BROWSER_TOOL))
  if (l.type === 'stream_event') return l.event?.type === 'content_block_start' && named(l.event?.content_block)
  if (l.type === 'assistant') return Array.isArray(l.message?.content) && l.message.content.some(named)
  return false
}

/** The scheme files from a chat's folder are served on, only to the `FILES_PARTITION` session. */
export const FILES_SCHEME = 'flow-file'

/** The locked-down profile for agent-made files: no sign-ins, nothing kept, no Flow API, only that chat's folder. */
export const FILES_PARTITION = 'flow-files'

/** The ordinary profile for typed addresses: kept between sessions, apart from the app's test sign-ins. */
export const WEB_PARTITION = 'persist:flow-web'

/**
 * The host that names a chat in a file's address: its key as lowercase hex, in labels of at most 60 characters. A
 * chat's key (`acme/chat:c1`) has characters no host may hold, and Chromium refuses such an address on a standard
 * scheme (ERR_INVALID_URL) and a label much over 63 characters. Each chat is its own origin, so a page from one chat's
 * folder cannot read another's.
 */
export function chatHost(chat: string): string {
  const hex = [...new TextEncoder().encode(chat)].map((b) => b.toString(16).padStart(2, '0')).join('')
  return hex.match(/.{1,60}/g)?.join('.') ?? ''
}

/** The chat a file address's host names, or null for a host that is not one (`task`, `avatar`...). */
export function chatOfHost(host: string): string | null {
  const hex = host.toLowerCase().replace(/\./g, '')
  if (!hex || hex.length % 2 || !/^[0-9a-f]+$/.test(hex)) return null
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(new Uint8Array(hex.match(/../g)!.map((b) => parseInt(b, 16))))
  } catch {
    return null
  }
}

/** A chat's folder id from its session key: a card's chat `<task>/chat:<id>` (the plan's and the discussion's `<task>/chat:main`), a
 * repository chat `repo-chat:<id>`. */
export function fileUrl(chat: string, path: string): string {
  const clean = path.replace(/^\/+/, '').split('/').map(encodeURIComponent).join('/')
  return `${FILES_SCHEME}://${chatHost(chat)}/${clean}`
}

/** File kinds a chat reply offers as tabs; anything else stays a plain path. */
export const OPENABLE = /\.(html?|svg|pdf|md|markdown|png|jpe?g|gif|webp)$/i

/** Images open in the media viewer over the chat, not in a tab. */
export const IMAGE = /\.(png|jpe?g|gif|webp|svg)$/i
