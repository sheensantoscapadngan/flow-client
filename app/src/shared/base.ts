// A change against its base branch (design.md section 36): the quiet line by the PR that says whether the branch is
// up to date with main, behind it, or would conflict, with Update or Resolve; and what Flow did when it brought main
// in, for the sheet that shows each conflict it resolved with Push and Undo. The status's `base` comes from
// lib/flowupdate.py view(): each repository as last fetched (the service fetches on the PR lookup's quiet cadence),
// and the update running, waiting for the person, or last ended.

export interface BaseRepo {
  name: string
  /** The base branch as people name it (main), or null when Flow can't tell. */
  base: string | null
  primary: boolean
  behind: number | null
  ahead: number | null
  /** Merging the base now would stop on conflicts (null: git can't tell). */
  conflicts: boolean | null
  files: string[]
  /** What GitHub says about the PR, when there is one. */
  github: { conflicts: boolean; behind: boolean } | null
  fetchError: string | null
  error: string | null
}

export interface BaseConflict {
  file: string
  /** What the change did to it, what the base did, and what Flow kept: a sentence each. */
  branch: string
  base: string
  kept: string
  /** The resolved file's diff, for Details. */
  diff: string
}

export type UpdateState = 'running' | 'stopped' | 'waiting' | 'push_failed' | 'moved' | 'done' | 'current' | 'failed' | 'undone'

export interface BaseUpdate {
  state: UpdateState
  method: 'merge' | 'rebase'
  error: string | null
  /** What the merge check raised on the merge (they are in Decisions). */
  findings: number
  /** Some repository has an open PR: Push sends it there; without one the person keeps it. */
  hasPr: boolean
  repos: { name: string; base: string | null; commits: number; pushed: boolean; pushError: string | null; conflicts: BaseConflict[] }[]
}

export interface BaseView {
  repos: BaseRepo[]
  update: BaseUpdate | null
}

type Raw = Record<string, unknown>
const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null)
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null)
const arr = (v: unknown): Raw[] => (Array.isArray(v) ? v.filter((x): x is Raw => Boolean(x) && typeof x === 'object') : [])
const STATES: UpdateState[] = ['running', 'stopped', 'waiting', 'push_failed', 'moved', 'done', 'current', 'failed', 'undone']

/** The status's `base`, read tolerantly: an engine without it gives null, and the line is not shown. */
export function toBase(v: unknown): BaseView | null {
  if (!v || typeof v !== 'object') return null
  const b = v as Raw
  const repos = arr(b.repos).flatMap((r): BaseRepo[] => {
    const name = str(r.name)
    if (!name) return []
    const g = r.github && typeof r.github === 'object' ? (r.github as Raw) : null
    return [{
      name, base: str(r.base), primary: Boolean(r.primary), behind: num(r.behind), ahead: num(r.ahead),
      conflicts: typeof r.conflicts === 'boolean' ? r.conflicts : null,
      files: Array.isArray(r.files) ? r.files.filter((f): f is string => typeof f === 'string') : [],
      github: g ? { conflicts: Boolean(g.conflicts), behind: Boolean(g.behind) } : null,
      fetchError: str(r.fetch_error), error: str(r.error)
    }]
  })
  const u = b.update && typeof b.update === 'object' ? (b.update as Raw) : null
  const state = u && STATES.includes(u.state as UpdateState) ? (u.state as UpdateState) : null
  const update: BaseUpdate | null = u && state ? {
    state,
    method: u.method === 'rebase' ? 'rebase' : 'merge',
    error: str(u.error),
    findings: num(u.findings) ?? 0,
    hasPr: Boolean(u.has_pr),
    repos: arr(u.repos).map((r) => ({
      name: str(r.name) ?? '',
      base: str(r.base),
      commits: num(r.commits) ?? 0,
      pushed: Boolean(r.pushed),
      pushError: str(r.push_error),
      conflicts: arr(r.conflicts).flatMap((c) => {
        const file = str(c.file)
        return file ? [{ file, branch: str(c.branch) ?? '', base: str(c.base) ?? '', kept: str(c.kept) ?? '', diff: typeof c.diff === 'string' ? c.diff : '' }] : []
      })
    }))
  } : null
  return { repos, update }
}

export type BaseLineState = 'current' | 'behind' | 'conflicts' | 'running' | 'waiting'

export interface BaseLine {
  state: BaseLineState
  text: string
  /** Update or Resolve brings the base in; Review opens what Flow did. */
  action: { label: string; does: 'update' | 'review' } | null
  /** The last update stopped: why, in one line under the line. */
  note: string | null
}

/** The base's name for the line: the one base every repository shares, else "the base branch". */
export function baseName(v: BaseView | null): string {
  const names = new Set((v?.repos ?? []).filter((r) => !r.error && r.base).map((r) => r.base as string))
  const fromUpdate = v?.update?.repos.find((r) => r.base)?.base
  return names.size === 1 ? [...names][0] : names.size === 0 && fromUpdate ? fromUpdate : 'the base branch'
}

const commits = (n: number) => (n === 1 ? '1 commit' : `${n} commits`)
const names = (xs: string[]) => (xs.length <= 2 ? xs.join(' and ') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`)

/** The resolved conflicts an update waits on, over every repository. */
export const resolvedCount = (u: BaseUpdate | null) => (u ? u.repos.reduce((n, r) => n + r.conflicts.length, 0) : 0)

/** The last update, while it waits for the person's Push or Undo (bin/flow update_waiting); else null. */
export const updateWaiting = (v: BaseView | null): BaseUpdate | null =>
  v?.update && (v.update.state === 'waiting' || v.update.state === 'push_failed') ? v.update : null

/** What the waiting update says: what Flow did, before the person pushes it or undoes it. */
export function waitingWords(u: BaseUpdate, base: string): string {
  if (u.state === 'push_failed') return `The update from ${base} didn't push`
  const n = resolvedCount(u)
  if (n) return `Flow resolved ${n === 1 ? '1 conflict' : `${n} conflicts`} with ${base}`
  return `The merge from ${base} needs a look`
}

/**
 * The quiet line by the PR (design.md section 36), or null when there is nothing to say: no base found, a plan not
 * built yet, a change that has ended. `running`: Flow is bringing the base in now. A multi-repository change names
 * the repository when only some are behind.
 */
export function baseLine(v: BaseView | null, opts: { running?: boolean; multi?: boolean } = {}): BaseLine | null {
  if (!v) return null
  const base = baseName(v)
  const u = v.update
  if (opts.running || u?.state === 'running') return { state: 'running', text: `Bringing in ${base}…`, action: null, note: null }
  const waiting = updateWaiting(v)
  if (waiting) return { state: 'waiting', text: waitingWords(waiting, base), action: { label: 'Review', does: 'review' }, note: null }
  const rows = v.repos.filter((r) => !r.error && r.base)
  if (!rows.length) return null
  // The last try ended without bringing it in: said once under the line, until the next try.
  const note = u?.state === 'failed' && u.error ? `The last update stopped: ${u.error.replace(/\.$/, '')}.`
    : u?.state === 'stopped' ? 'The last update stopped before it finished.' : null
  const where = (xs: BaseRepo[]) => (opts.multi && xs.length < rows.length ? ` in ${names(xs.map((r) => r.name))}` : '')
  const conflicting = rows.filter((r) => r.conflicts || r.github?.conflicts)
  if (conflicting.length)
    return { state: 'conflicts', text: `Conflicts with ${base}${where(conflicting)}`, action: { label: 'Resolve', does: 'update' }, note }
  const behind = rows.filter((r) => (r.behind ?? 0) > 0 || r.github?.behind)
  if (behind.length) {
    const n = behind.reduce((sum, r) => sum + (r.behind ?? 0), 0)
    const text = opts.multi && rows.length > 1
      ? `${n ? `${commits(n)} behind` : 'Behind'} ${base}${where(behind)}`
      : n ? `${commits(n)} behind ${base}` : `Behind ${base}`
    return { state: 'behind', text, action: { label: 'Update', does: 'update' }, note }
  }
  if (rows.every((r) => r.behind === 0)) return { state: 'current', text: `Up to date with ${base}`, action: null, note: null }
  return null
}
