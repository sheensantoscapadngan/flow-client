// New card's pickers (design.md section 14): repositories (on this Mac, or on GitHub to clone), their branches, and
// the tickets assigned to you. The engine owns the lists (`GET /api/repos`, `/api/repos/branches`,
// `/api/tickets/mine`); these read its answers tolerantly and say where each repository is.
import { toConnections, toTicket, type Connection, type Ticket } from './tickets'

export type RepoSection = 'recent' | 'local' | 'remote'

export interface Repo {
  /** What identifies it to flow: its GitHub `owner/name`, or the checkout's path when it has none. */
  key: string
  /** As a person knows it: `owner/name`, or the folder's name. */
  name: string
  github: string | null
  /** The checkout on this Mac, if there is one. */
  path: string | null
  /** Where flow clones it when it is not on this Mac. */
  cloneTo: string | null
  defaultBranch: string | null
  private: boolean
}

/** How much of a list is known (lib/flowkept.py): the engine answers at once with what it kept and asks GitHub behind.
 * An older engine says none of this: its answer is GitHub's, whole. */
export interface Listing {
  /** GitHub is being asked for this list now. */
  refreshing?: boolean
  /** Which answer this is; asking `after` it waits for a newer one. */
  rev?: number
  /** GitHub never gave this list whole: it holds only what this machine knows without it, or its first part. */
  partial?: boolean
}

export interface RepoSearch extends Listing {
  /** Checkouts earlier cards used, newest first. */
  recent: Repo[]
  local: Repo[]
  remote: Repo[]
  /** Organisations whose repositories GitHub hides until single sign-on is authorized for gh. */
  sso: { org: string; url: string | null }[]
  /** What a pasted URL or `owner/name` resolved to. */
  resolved: Repo | null
  /** Why GitHub's list is missing (gh signed out, offline); the local list still shows. */
  error: string | null
  /** Why a pasted link or owner/name did not resolve. */
  resolveError: string | null
}

export interface Branches extends Listing {
  default: string | null
  branches: string[]
  /** Why GitHub could not be asked; the branches listed are the last ones known. */
  error?: string | null
}

export interface MyTickets {
  tickets: Ticket[]
  connections: Connection[]
  error: string | null
}

type Raw = Record<string, unknown>
const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null)
const list = (v: unknown): Raw[] => (Array.isArray(v) ? v.filter((x): x is Raw => Boolean(x) && typeof x === 'object') : [])

/** `owner/name` from a GitHub URL (https, ssh or git@) or `owner/name` itself; null for anything else. */
export function githubName(text: string): string | null {
  const t = text.trim().replace(/\.git$/, '').replace(/\/+$/, '')
  const m =
    t.match(/^(?:https?:\/\/)?(?:www\.)?github\.com\/([\w.-]+)\/([\w.-]+)(?:\/.*)?$/i) ??
    t.match(/^git@github\.com:([\w.-]+)\/([\w.-]+)$/i) ??
    t.match(/^ssh:\/\/git@github\.com\/([\w.-]+)\/([\w.-]+)$/i) ??
    t.match(/^([\w.-]+)\/([\w.-]+)$/)
  return m ? `${m[1]}/${m[2]}` : null
}

const folder = (p: string) => p.replace(/\/+$/, '').split('/').pop() || p

/** One repository row, whatever the engine called its fields. */
export function toRepo(r: Raw): Repo | null {
  const github = str(r.github) ?? str(r.full_name) ?? str(r.nameWithOwner) ?? str(r.name_with_owner) ??
    (str(r.owner) && str(r.name) && !String(r.name).includes('/') ? `${typeof r.owner === 'string' ? r.owner : (r.owner as Raw)?.login}/${r.name}` : null) ??
    (str(r.url) ? githubName(String(r.url)) : null)
  const path = str(r.path) ?? str(r.local)
  if (!github && !path) return null
  return {
    key: github ?? path!,
    name: github ?? folder(path!),
    github,
    path,
    cloneTo: path ? null : (str(r.clone_to) ?? str(r.cloneTo)),
    defaultBranch: str(r.default_branch) ?? str(r.defaultBranch) ?? str((r.defaultBranchRef as Raw | undefined)?.name),
    private: Boolean(r.private ?? r.isPrivate)
  }
}

/** A list's Listing, as the engine says it: nothing from one older than kept lists. */
export function toListing(d: Raw): Listing {
  if (typeof d.refreshing !== 'boolean') return {}
  return { refreshing: d.refreshing, ...(typeof d.rev === 'number' ? { rev: d.rev } : {}), ...(d.at == null ? { partial: true } : {}) }
}

/** `GET /api/repos?q=` (lib/flowrepos.py search()): `{recent, local, remote, sso_required, error, resolved, resolve_error}`. */
export function toRepoSearch(data: unknown): RepoSearch {
  const d: Raw = data && typeof data === 'object' ? (data as Raw) : {}
  const repos = (v: unknown) => list(v).map(toRepo).filter((x): x is Repo => Boolean(x))
  const local = repos(d.local)
  const onMac = new Set(local.map((r) => r.github).filter(Boolean))
  const resolveError = d.resolve_error && typeof d.resolve_error === 'object' ? str((d.resolve_error as Raw).message) : str(d.resolve_error)
  return {
    ...toListing(d),
    recent: repos(d.recent),
    local,
    // A GitHub repository with a checkout here shows once, as on this Mac.
    remote: repos(d.remote ?? d.github).filter((r) => !onMac.has(r.github)),
    sso: list(d.sso_required ?? d.sso).map((x) => ({ org: str(x.org) ?? str(x.login) ?? str(x.name) ?? '', url: str(x.url) ?? str(x.authorize_url) }))
      .filter((x) => x.org),
    resolved: d.resolved && typeof d.resolved === 'object' ? toRepo(d.resolved as Raw) : null,
    error: str(d.error),
    resolveError
  }
}

export function toBranches(data: unknown): Branches {
  const d: Raw = data && typeof data === 'object' && !Array.isArray(data) ? (data as Raw) : { branches: data }
  const names = (Array.isArray(d.branches) ? d.branches : []).map((b) => (typeof b === 'string' ? b : str((b as Raw)?.name))).filter((b): b is string => Boolean(b))
  const def = str(d.default) ?? str(d.default_branch) ?? names[0] ?? null
  return { ...toListing(d), ...(str(d.error) ? { error: str(d.error) } : {}), default: def, branches: def ? [def, ...names.filter((b) => b !== def)] : names }
}

/** `GET /api/tickets/mine`: `{tickets, connected, errors}` (lib/flowtickets.py mine()); `connected` names only, so the
 * connections come from `GET /api/connections` unless the answer lists them. */
export function toMyTickets(data: unknown): MyTickets {
  const d: Raw = data && typeof data === 'object' ? (data as Raw) : {}
  const errors = list(d.errors).map((e) => str(e.message)).filter(Boolean)
  return {
    tickets: list(d.tickets).map(toTicket).filter((t): t is Ticket => Boolean(t)),
    connections: toConnections(d.sources ?? d.connections ?? []),
    error: str(d.error) ?? (errors[0] as string | undefined) ?? null
  }
}

/** Where a repository is, as its row says it. */
export function whereRepo(r: Repo, home?: string): string {
  const short = (p: string) => (home && p.startsWith(`${home}/`) ? `~${p.slice(home.length)}` : p)
  if (r.path) return short(r.path)
  return r.cloneTo ? `Clones to ${short(r.cloneTo)}` : 'Clones when you start'
}

/** The branch flow names after a description (as lib/flowapi.py create_card does). */
export function branchFor(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40).replace(/-+$/, '') || 'change'
}

/** A branch name flow accepts (lib/flowapi.py BRANCH). */
export function okBranch(name: string): boolean {
  return /^(?!-)(?!.*\.\.)(?!.*\/\/)[A-Za-z0-9._/-]{1,100}$/.test(name) && !/[./]$/.test(name)
}

/** The folder a card's worktree goes in: beside the checkout, in `<checkout>-worktrees/<branch>`. */
export function worktreeFor(r: Repo, branch: string, home?: string): string {
  const base = r.path ?? r.cloneTo ?? `~/src/${r.name.split('/').pop()}`
  const p = `${base.replace(/\/+$/, '')}-worktrees/${branch.replace(/\//g, '-')}`
  return home && p.startsWith(`${home}/`) ? `~${p.slice(home.length)}` : p
}

/** Rows matching typed text: every word in the name or the path. */
export function matches(r: Repo, q: string): boolean {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean)
  const hay = `${r.name} ${r.path ?? ''}`.toLowerCase()
  return words.every((w) => hay.includes(w))
}
