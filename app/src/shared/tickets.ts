// Tickets and the connections they come from (design.md section 11). The engine owns the sources (Linear first,
// others later, or none): it says which exist, whether each is connected and as whom, how to connect it, and what a
// pasted ref is. A source is connected with a key the person pastes. The app only reads those shapes; nothing here
// knows any one source.

export interface Connection {
  source: string
  title: string
  connected: boolean
  account: string | null
  /** Where a person finds their key for this source. */
  keyUrl: string | null
  /** The https hosts this source's pages live on: the only ones its links may open. */
  hosts: string[]
}

/** A ticket as a card shows it: its key, and the page it opens. */
export interface TicketRef {
  source: string
  key: string
  title: string | null
  url: string | null
  state: string | null
}

/** A ticket read from its source, for the new-card preview. */
export interface Ticket extends TicketRef {
  team: string | null
  branch: string | null
  assignee: string | null
  /** The assignee's picture (https only). */
  assigneeAvatar: string | null
  /** As the tracker words it ("High", "Urgent"); null when it has none. */
  priority: string | null
  labels: string[]
  /** The tracker's colour for its state, and for each label (`#rrggbb`), when it has them. */
  stateColor: string | null
  labelColors: Record<string, string>
  /** Its description, as the source wrote it (Markdown). */
  description: string | null
}

export type TicketLookup =
  | { kind: 'ticket'; ticket: Ticket }
  | { kind: 'not-connected'; source: string; title: string }
  | { kind: 'none' }
  | { kind: 'error'; message: string }

type Raw = Record<string, unknown>
const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null)
/** A field that may be a string or an object with a name (a state, a team, an account). */
const named = (v: unknown): string | null => str(v) ?? (v && typeof v === 'object' ? str((v as Raw).name) ?? str((v as Raw).display_name) ?? str((v as Raw).email) ?? str((v as Raw).key) : null)
const title = (source: string) => source.replace(/[-_]+/g, ' ').replace(/^./, (c) => c.toUpperCase())

/** The host of an https URL, or null for anything else. */
export function httpsHost(url: unknown): string | null {
  if (typeof url !== 'string') return null
  try {
    const u = new URL(url)
    return u.protocol === 'https:' && u.hostname ? u.hostname.toLowerCase() : null
  } catch {
    return null
  }
}

/** Whether `url` is an https page on one of `hosts` (or a subdomain of one). */
export function onHosts(url: unknown, hosts: string[]): boolean {
  const h = httpsHost(url)
  return Boolean(h && hosts.some((x) => h === x || h.endsWith(`.${x}`)))
}

/** One source from `GET /api/connections`, read tolerantly. */
export function toConnection(r: Raw): Connection | null {
  const source = str(r.source) ?? str(r.name) ?? str(r.id)
  if (!source) return null
  const keyUrl = [r.key_help, r.key_url, r.keyUrl].map(str).find((u) => httpsHost(u)) ?? null
  const host = str(r.web_host) ?? str(r.host)
  const listed = Array.isArray(r.hosts) ? r.hosts.filter((h): h is string => typeof h === 'string') : host ? [host] : []
  const hosts = (listed.length ? listed : [str(r.url), keyUrl].map(httpsHost).filter((h): h is string => Boolean(h)))
    .map((h) => h.toLowerCase())
  return {
    source,
    title: str(r.title) ?? str(r.label) ?? str(r.display_name) ?? title(source),
    connected: Boolean(r.connected),
    account: r.connected ? named(r.account) : null,
    keyUrl: httpsHost(keyUrl) ? keyUrl : null,
    hosts: [...new Set(hosts)]
  }
}

export function toConnections(data: unknown): Connection[] {
  const list = Array.isArray(data) ? data : data && typeof data === 'object' ? (data as Raw).connections : null
  if (!Array.isArray(list)) return []
  return list.map((r) => (r && typeof r === 'object' ? toConnection(r as Raw) : null)).filter((c): c is Connection => Boolean(c))
}

/** The ticket in a task's status (`ticket: {source, key, title, url, state}`), or null for a card started from words. */
export function ticketRef(v: unknown): TicketRef | null {
  if (!v || typeof v !== 'object') return null
  const r = v as Raw
  const key = str(r.key) ?? str(r.identifier) ?? str(r.id)
  const source = str(r.source)
  if (!key || !source) return null
  return { source, key, title: str(r.title), url: httpsHost(r.url) ? str(r.url) : null, state: named(r.state) }
}

/** A ticket from `GET /api/tickets?ref=`, read tolerantly. */
export function toTicket(v: unknown): Ticket | null {
  const ref = ticketRef(v)
  if (!ref) return null
  const r = v as Raw
  const who = r.assignee && typeof r.assignee === 'object' ? (r.assignee as Raw) : {}
  const avatar = str(r.assignee_avatar) ?? str(who.avatar) ?? str(who.avatar_url) ?? str(who.avatarUrl)
  return { ...ref, team: named(r.team), branch: str(r.branch) ?? str(r.branch_name) ?? str(r.branchName), assignee: named(r.assignee),
    assigneeAvatar: httpsHost(avatar) ? avatar : null, priority: priorityOf(r), labels: labelsOf(r.labels),
    stateColor: color(r.state_color), labelColors: colorsOf(r.label_colors, r.labels),
    description: str(r.description) ?? str(r.body) }
}

/** A colour the page may use: `#rgb` or `#rrggbb` only. */
function color(v: unknown): string | null {
  const c = str(v)?.trim()
  if (!c) return null
  const hex = c.startsWith('#') ? c : `#${c}`
  return /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(hex) ? hex : null
}

/** `label_colors` ({label: colour}), or the colours on label objects (`{name, color}`). */
function colorsOf(map: unknown, labels: unknown): Record<string, string> {
  const out: Record<string, string> = {}
  if (map && typeof map === 'object' && !Array.isArray(map))
    for (const [k, v] of Object.entries(map as Raw)) {
      const c = color(v)
      if (c) out[k] = c
    }
  const items = Array.isArray(labels) ? labels : labels && typeof labels === 'object' && Array.isArray((labels as Raw).nodes) ? ((labels as Raw).nodes as unknown[]) : []
  for (const l of items)
    if (l && typeof l === 'object') {
      const name = named(l)
      const c = color((l as Raw).color)
      if (name && c && !out[name]) out[name] = c
    }
  return out
}

// Linear-style numbers, for a source that gives only the number: 0 is none.
const PRIORITY = ['', 'Urgent', 'High', 'Medium', 'Low']
function priorityOf(r: Raw): string | null {
  const p = r.priority
  if (typeof p === 'number') return PRIORITY[p] || null
  const words = named(p) ?? str(r.priority_label) ?? str(r.priorityLabel)
  return words && !/^no priority$/i.test(words) ? words : null
}

function labelsOf(v: unknown): string[] {
  const items = Array.isArray(v) ? v : v && typeof v === 'object' && Array.isArray((v as Raw).nodes) ? ((v as Raw).nodes as unknown[]) : []
  return items.map(named).filter((x): x is string => Boolean(x)).slice(0, 12)
}

/** Whether pasted text could be a ticket ref (an ID or a link: one token, short); only those are looked up. */
export function maybeRef(text: string): boolean {
  const t = text.trim()
  return t.length > 0 && t.length <= 300 && !/\s/.test(t)
}

/**
 * What the engine answered for a ref. A ticket; or the source that would read it, not connected; or no source
 * knows the ref (a description); or a failure, which the new card also treats as a description.
 */
export function toLookup(status: number, body: unknown, connections: Connection[]): TicketLookup {
  const r: Raw = body && typeof body === 'object' ? (body as Raw) : {}
  const ticket = toTicket(r.ticket ?? body)
  // `{ticket, branch}`: the branch Flow will use (free in the repo) beats the source's own name for it.
  if (status >= 200 && status < 300 && ticket) return { kind: 'ticket', ticket: { ...ticket, branch: str(r.branch) ?? ticket.branch } }
  const reason = String(r.reason ?? '')
  // The engine names the source to connect.
  if (reason === 'not_connected') {
    const source = str(r.source) ?? ''
    const c = connections.find((x) => x.source === source)
    return { kind: 'not-connected', source, title: c?.title ?? (source ? title(source) : 'your tracker') }
  }
  if (reason === 'no_source' || (status >= 200 && status < 300)) return { kind: 'none' }
  // An engine from before tickets has no such route.
  if (status === 404 && !reason) return { kind: 'none' }
  return { kind: 'error', message: str(r.error) ?? str(r.message) ?? `The ticket could not be read (${status}).` }
}

/** A tracker state as one of the app's state colours: done green, started blue, cancelled red, the rest grey. */
export function ticketTone(state: string | null | undefined): 'ready' | 'failed' | 'running' | 'neutral' {
  const s = (state ?? '').toLowerCase()
  if (/done|complete|closed|merged|shipped|released/.test(s)) return 'ready'
  if (/cancel|duplicate|won.?t/.test(s)) return 'failed'
  if (/progress|started|review|doing|active|testing/.test(s)) return 'running'
  return 'neutral'
}

