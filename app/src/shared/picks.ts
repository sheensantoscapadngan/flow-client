// What the repository and branch pickers show (design.md section 14, "Shown from what is known"): what Flow last knew at
// once, growing as GitHub answers, never emptier while it is being asked. These are the rules, with no React and no
// Electron, so they are tested in node (picks.test.ts); the store over them is renderer/src/picks.ts.
import { githubName, matches, okBranch, type Branches, type Listing, type Repo, type RepoSearch } from './repos'

/** What the app remembers of what was picked: the last change's repository, and each repository's last base. */
export interface PickedLast {
  /** The repository's key as it was started with: its checkout's path, else owner/name. */
  repo: string | null
  bases: Record<string, string>
}

export function toPickedLast(s: { repos?: string[]; newCard?: { repo?: string; base?: string }; bases?: Record<string, string> } | null | undefined): PickedLast {
  const repo = s?.newCard?.repo ?? s?.repos?.[0] ?? null
  // From an app that kept only the last change's base.
  const last = s?.newCard?.repo && s.newCard.base ? { [s.newCard.repo]: s.newCard.base } : {}
  return { repo, bases: { ...last, ...(s?.bases ?? {}) } }
}

/** The bases to remember once a change starts: the newest last, `max` in all. */
export function rememberBases(was: Record<string, string> | undefined, now: { key: string | undefined; base: string | undefined }[], max = 50): Record<string, string> {
  const next = { ...(was ?? {}) }
  for (const { key, base } of now) {
    if (!key || !base) continue
    delete next[key]
    next[key] = base
  }
  return Object.fromEntries(Object.entries(next).slice(-max))
}

/** What a repository's branches are asked for with: its owner/name, or its checkout where it has none. */
export const refOf = (r: Repo | null | undefined): string => r?.github ?? r?.path ?? ''

/** A list whose answer is not GitHub's whole one yet: what it does not hold may still be there. */
const unsure = (l: Listing & { error?: string | null }) => Boolean(l.refreshing || l.partial || l.error)

/** Names of `next`, then the ones only `prev` has: while GitHub is being asked nothing known goes. */
function union<T>(next: T[], prev: T[], key: (x: T) => string): T[] {
  const have = new Set(next.map(key))
  return [...next, ...prev.filter((x) => !have.has(key(x)))]
}

/** The branches shown, from what was shown and what came in: everything known until GitHub gave its whole list, which
 * then decides (a branch deleted there goes). */
export function settleBranches<T extends Listing & { default: string | null; error?: string | null }, B>(
  prev: (T & { branches: B[] }) | undefined, next: T & { branches: B[] }, key: (b: B) => string): T & { branches: B[] } {
  if (!prev || !(next.refreshing || next.partial)) return next
  return { ...next, default: next.default ?? prev.default, branches: union(next.branches, prev.branches, key),
    ...(next.partial && !prev.partial ? { partial: undefined } : {}) }
}

/** The repositories shown, likewise. The checkouts on this computer are the engine's to say, always whole. */
export function settleRepos<T extends RepoSearch>(prev: T | undefined, next: T): T {
  if (!prev || !next.partial) return next
  const here = new Set(next.local.map((r) => r.key))
  return { ...next, remote: union(next.remote, prev.remote, (r) => r.key).filter((r) => !here.has(r.key)), sso: next.sso.length ? next.sso : prev.sso,
    ...(prev.partial ? {} : { partial: undefined }) }
}

/** The rows of a list already known that match what was typed, shown while the engine looks further. */
export function narrow<T extends RepoSearch>(known: T, query: string): T {
  const q = query.trim()
  if (!q) return known
  const name = githubName(q)?.toLowerCase()
  const hit = (r: Repo) => (name ? r.github?.toLowerCase() === name : matches(r, q))
  return { ...known, recent: known.recent.filter(hit), local: known.local.filter(hit), remote: known.remote.filter(hit), resolved: null, resolveError: null }
}

/** What a typed query lists: the engine's answer once it is there, with every known row that matches. */
export function searched<T extends RepoSearch>(known: T | undefined, answer: T | undefined, query: string): T | null {
  const at = known ? narrow(known, query) : null
  if (!answer) return at
  if (!at) return answer
  const local = union(answer.local, at.local, (r) => r.key)
  const here = new Set(local.map((r) => r.key))
  return { ...answer, local, remote: union(answer.remote, at.remote, (r) => r.key).filter((r) => !here.has(r.key)) }
}

/** Every repository a search holds. */
export const reposOf = (s: RepoSearch | null): Repo[] =>
  (s ? [s.resolved, ...s.recent, ...s.local, ...s.remote].filter((r): r is Repo => Boolean(r)) : [])

/** The repository New change starts with: the last change's, else the most recent one here. */
export function firstRepo(s: RepoSearch | null, last: PickedLast | null | undefined): Repo | null {
  if (!s) return null
  return reposOf(s).find((r) => last?.repo && (r.key === last.repo || r.path === last.repo)) ?? s.recent[0] ?? s.local[0] ?? null
}

export interface Base {
  /** The base branch the change starts from; null: not known yet, and Flow takes the default branch. */
  base: string | null
  /** Said under it: a branch that is not on GitHub any more. */
  note: string | null
}

/** The base branch of `repo`: the one picked, else the one it was last started from, else its default, from whatever
 * is known now. A branch GitHub's whole list lacks is said, and one Flow filled in by itself gives way to the default. */
export function baseOf(repo: Repo | null, picked: string | null, list: Branches | null | undefined, last: PickedLast | null | undefined): Base {
  if (!repo) return { base: null, note: null }
  const sure = Boolean(list && !unsure(list) && list.branches.length)
  const gone = (b: string) => sure && !list!.branches.includes(b)
  const usual = list?.default ?? repo.defaultBranch
  if (picked) {
    if (!gone(picked)) return { base: picked, note: null }
    return { base: picked, note: repo.path ? `GitHub has no ${picked} now. Pick another base, unless it is only on this computer.` : `GitHub has no ${picked} now. Pick another base.` }
  }
  const used = (repo.path && last?.bases[repo.path]) || (repo.github && last?.bases[repo.github]) || null
  if (!used || used === usual) return { base: usual, note: null }
  if (gone(used)) return { base: usual, note: usual ? `GitHub has no ${used} now, the base used last, so this starts from ${usual}.` : `GitHub has no ${used} now, the base used last.` }
  return { base: used, note: null }
}

/** The branches a base picker lists for what was typed: an exact name first, then the list's own order; `typed`, the
 * name itself when nobody listed it, which the person may pick without waiting (it is checked as the work starts). */
export function branchRows(names: string[], query: string): { names: string[]; typed: string | null } {
  const q = query.trim()
  if (!q) return { names, typed: null }
  const lower = q.toLowerCase()
  const hits = names.filter((b) => b.toLowerCase().includes(lower))
  const exact = hits.includes(q)
  return { names: exact ? [q, ...hits.filter((b) => b !== q)] : hits, typed: !exact && okBranch(q) ? q : null }
}

/** What a list says of itself under its rows, when that matters: nothing known yet, or GitHub not answering. */
export function listNote(list: (Listing & { error?: string | null }) | null | undefined, reading: boolean, what: string): string | undefined {
  if (list?.error && !list.refreshing) return `GitHub isn't answering, so these may be out of date.`
  if (reading && (!list || list.partial)) return `Getting ${what} from GitHub…`
  return undefined
}

export interface Row {
  key: string
  /** It left the list while the list was open: shown in its place, not to pick. */
  gone?: boolean
}

/**
 * The rows of an open list as it changes under the person: each row keeps its place, new ones go to the end, and one
 * that left stays where it is until the list is opened again, marked (`mark`) or as it was (`keep`: it is only no
 * longer among the first), so nothing moves under the pointer; else it goes. `shown` is what the list had (null: just
 * opened, or searched anew).
 */
export function steadyRows<R extends Row>(shown: R[] | null, next: R[], max: number, left: 'mark' | 'keep' | 'go'): R[] {
  if (!shown) return next.slice(0, max)
  const now = new Map(next.map((r) => [r.key, r]))
  const kept = shown.flatMap((r) => {
    const row = now.get(r.key)
    return row ? [row] : left === 'mark' ? [{ ...r, gone: true }] : left === 'keep' ? [r] : []
  })
  if (kept.length >= max) return kept
  const have = new Set(shown.map((r) => r.key))
  const more: R[] = []
  for (const r of next) {
    if (kept.length + more.length >= max) break
    if (!have.has(r.key)) more.push(r)
  }
  return [...kept, ...more]
}

/** The storage lists outlive the app in (the window's localStorage). */
export interface Store {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem(key: string): void
}

/**
 * `kept` for a shared resource (shared/resource.ts): each key's last value under `name`, the `max` used last, less how
 * it was being read. A value comes back `refreshing`, since every view that shows it reads it again. `only` names the
 * keys worth keeping. A full or refusing storage keeps nothing and never fails.
 */
export function keptIn<T extends object>(store: () => Store, name: string, max: number, only: (key: string) => boolean = () => true): { read: (key: string) => T | undefined; write: (key: string, value: T) => void } {
  const at = (key: string) => `flow.${name}:${key}`
  const order = (): string[] => {
    try {
      const v: unknown = JSON.parse(store().getItem(`flow.${name}`) ?? '[]')
      return Array.isArray(v) ? v.filter((k): k is string => typeof k === 'string') : []
    } catch {
      return []
    }
  }
  const drop = (keys: string[]) => keys.forEach((k) => store().removeItem(at(k)))
  const read = (key: string): T | undefined => {
    if (!only(key)) return undefined
    try {
      const v: unknown = JSON.parse(store().getItem(at(key)) ?? 'null')
      return v && typeof v === 'object' ? ({ ...v, refreshing: true } as unknown as T) : undefined
    } catch {
      return undefined
    }
  }
  const write = (key: string, value: T) => {
    if (!only(key)) return
    const text = JSON.stringify({ ...value, refreshing: undefined, rev: undefined, error: undefined })
    for (let room = max; room >= 1; room = Math.floor(room / 2)) {
      try {
        const keys = [key, ...order().filter((k) => k !== key)]
        drop(keys.slice(room))
        store().setItem(at(key), text)
        store().setItem(`flow.${name}`, JSON.stringify(keys.slice(0, room)))
        return
      } catch {
        // No room: fewer are kept, then none.
      }
    }
  }
  return { read, write }
}

/** A resource's load that follows a list the engine is still asking GitHub for: `ask(key)` answers with what is known,
 * and while an answer says `refreshing` the next read asks for what is newer than it. The engine holds that request, so
 * nothing polls; it ends with the engine's question. */
export function following<T extends Listing>(ask: (key: string, after?: number) => Promise<T>, again: (key: string) => void): (key: string) => Promise<T> {
  const after = new Map<string, number>()
  return async (key) => {
    const since = after.get(key)
    after.delete(key)
    const v = await ask(key, since)
    if (v.refreshing && typeof v.rev === 'number') {
      after.set(key, v.rev)
      setTimeout(() => again(key), 0)
    }
    return v
  }
}
