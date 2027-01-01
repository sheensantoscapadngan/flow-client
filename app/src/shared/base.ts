// A change against its base branch (design.md section 36): the quiet line by the PR that says whether the branch is
// up to date with main, behind it, or would conflict, with Update or Resolve; and what Flow did when it brought main
// in, for the sheet that shows each conflict it resolved with Push and Undo, what it deleted or marked for the person
// first. An update that stopped keeps what it had resolved: the same sheet shows it with why it stopped, to use or
// discard. The status's `base` comes from lib/flowupdate.py view(): each repository as last fetched (the service
// fetches on the PR lookup's quiet cadence), and the update running, waiting for the person, or last ended.
import { engineReason } from './display'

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
  /** The base was deleted or renamed: why nothing can be brought in, and what to do, in the engine's words. */
  gone: string | null
}

export interface BaseConflict {
  file: string
  /** What the change did to it, what the base did, and what Flow kept: a sentence each. */
  branch: string
  base: string
  kept: string
  /** Flow's resolution deleted the file. */
  deleted: boolean
  /** The resolved file's diff, for Details. */
  diff: string
}

/** What the person reads first: a file Flow's resolution deleted, or one it marked for them, and why. */
export interface BaseLook {
  file: string
  why: string
  deleted: boolean
}

/** `kept`: the update stopped, and what it had resolved is kept for the person to read, then use or discard. */
export type UpdateState = 'running' | 'stopped' | 'waiting' | 'push_failed' | 'moved' | 'done' | 'current' | 'failed' | 'kept' | 'undone'

export interface BaseUpdate {
  state: UpdateState
  /** When it began, as the engine wrote it: what names this update among the card's (null from an engine without it). */
  started: string | null
  method: 'merge' | 'rebase'
  error: string | null
  /** What the merge check raised on the merge (they are in Decisions). */
  findings: number
  /** Some repository has an open PR: Push sends it there; without one the person keeps it. */
  hasPr: boolean
  /** A stopped update's kept work is all there, and the branch is where that update began: it can be used as it is. */
  usable: boolean
  repos: {
    name: string; base: string | null; commits: number; pushed: boolean; pushError: string | null; conflicts: BaseConflict[]
    look: BaseLook[]
    /** The files a stopped update left with conflict markers. */
    left: string[]
  }[]
}

export interface BaseView {
  repos: BaseRepo[]
  update: BaseUpdate | null
}

type Raw = Record<string, unknown>
const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null)
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null)
const arr = (v: unknown): Raw[] => (Array.isArray(v) ? v.filter((x): x is Raw => Boolean(x) && typeof x === 'object') : [])
const STATES: UpdateState[] = ['running', 'stopped', 'waiting', 'push_failed', 'moved', 'done', 'current', 'failed', 'kept', 'undone']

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
      fetchError: str(r.fetch_error), error: str(r.error), gone: str(r.gone)
    }]
  })
  const u = b.update && typeof b.update === 'object' ? (b.update as Raw) : null
  const state = u && STATES.includes(u.state as UpdateState) ? (u.state as UpdateState) : null
  const update: BaseUpdate | null = u && state ? {
    state,
    started: str(u.started),
    method: u.method === 'rebase' ? 'rebase' : 'merge',
    error: str(u.error),
    findings: num(u.findings) ?? 0,
    hasPr: Boolean(u.has_pr),
    usable: state === 'kept' && Boolean(u.usable),
    repos: arr(u.repos).map((r) => ({
      name: str(r.name) ?? '',
      base: str(r.base),
      commits: num(r.commits) ?? 0,
      pushed: Boolean(r.pushed),
      pushError: str(r.push_error),
      conflicts: arr(r.conflicts).flatMap((c) => {
        const file = str(c.file)
        return file ? [{ file, branch: str(c.branch) ?? '', base: str(c.base) ?? '', kept: str(c.kept) ?? '', deleted: Boolean(c.deleted), diff: typeof c.diff === 'string' ? c.diff : '' }] : []
      }),
      look: arr(r.look).flatMap((x) => {
        const file = str(x.file)
        return file ? [{ file, why: str(x.why) ?? '', deleted: Boolean(x.deleted) }] : []
      }),
      left: Array.isArray(r.left) ? r.left.filter((f): f is string => typeof f === 'string') : []
    }))
  } : null
  return { repos, update }
}

export type BaseLineState = 'current' | 'behind' | 'conflicts' | 'running' | 'waiting' | 'gone'

export interface BaseLine {
  state: BaseLineState
  text: string
  /** Update or Resolve brings the base in; Review opens what Flow did. */
  action: { label: string; does: 'update' | 'review' } | null
  /** The last update stopped and the branch still waits on it (doneSince), or the base is gone: why, in one line under
   * the line. */
  note: string | null
  /** That update kept what it had resolved: the note opens it. */
  kept?: boolean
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

/** What the person reads first in an update, over every repository: what Flow deleted, then what it marked. */
export const lookFirst = (u: BaseUpdate | null): (BaseLook & { repo: string })[] =>
  (u?.repos ?? []).flatMap((r) => r.look.map((x) => ({ ...x, repo: r.name }))).sort((a, b) => Number(b.deleted) - Number(a.deleted))

/** "Flow deleted 2 files and marked 1 other thing to look at", or null with nothing of the kind (bin/flow look_first). */
export function lookWords(u: BaseUpdate | null): string | null {
  const look = lookFirst(u)
  const deleted = look.filter((x) => x.deleted).length
  const marked = look.length - deleted
  const files = deleted === 1 ? '1 file' : `${deleted} files`
  if (deleted && marked) return `Flow deleted ${files} and marked ${marked === 1 ? '1 other thing' : `${marked} other things`} to look at`
  if (deleted) return `Flow deleted ${files}`
  return marked ? `Flow marked ${marked === 1 ? '1 thing' : `${marked} things`} to look at` : null
}

/** The update that stopped with what it resolved kept (bin/flow update_stopped), to read, then use or discard; else null. */
export const updateKept = (v: BaseView | null): BaseUpdate | null => (v?.update?.state === 'kept' ? v.update : null)

/** Why a kept update can't be used as it is, or null when it can: said in the sheet, where Use it would be. */
export function notUsable(u: BaseUpdate): string | null {
  if (u.usable) return null
  const left = u.repos.reduce((n, r) => n + r.left.length, 0)
  if (left) return `${left === 1 ? '1 file still has' : `${left} files still have`} conflict markers, so it can’t be used as it is.`
  return 'It wasn’t finished, or the branch has moved on since, so it can’t be used as it is.'
}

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

/** How an update ends short of bringing the base in: what it then says is about the branch as it left it. */
const SHORT: UpdateState[] = ['failed', 'stopped', 'kept']

/**
 * The update that ended short and was done since, named by when it began; else null. Each repository that update was
 * about (the ones in its record; all of them when it stopped before it reached any) is judged as it stands now: it
 * has everything of its base, or is less behind than when that update began, so the base was brought in after that
 * update stopped, by hand or by a push (another update of Flow's is a record of its own). One repository brought up
 * to date says nothing of another. Once that shows, what the update ended on is over for good: the base moving on
 * again later is new work, not that update's, so the card keeps the answer (renderer/src/base-over.ts) and gives it
 * back to baseLine as `over`.
 */
export function doneSince(v: BaseView | null): string | null {
  const u = v?.update
  if (!v || !u?.started || !SHORT.includes(u.state)) return null
  const rows = v.repos.filter((r) => !r.error && r.base)
  const about = u.repos.length ? u.repos : rows.map((r) => ({ name: r.name, commits: 0 }))
  const brought = (x: { name: string; commits: number }) => {
    const r = rows.find((row) => row.name === x.name)
    if (!r || r.behind === null) return false
    return r.behind < x.commits || (r.behind === 0 && !r.conflicts && !r.github?.behind && !r.github?.conflicts)
  }
  return about.length > 0 && about.every(brought) ? u.started : null
}

/**
 * The quiet line by the PR (design.md section 36), or null when there is nothing to say: no base found, a plan not
 * built yet, a change that has ended. `running`: Flow is bringing the base in now. A multi-repository change names
 * the repository when only some are behind. `over`: the update the card knows was done since (doneSince), which says
 * nothing any more.
 */
export function baseLine(v: BaseView | null, opts: { running?: boolean; multi?: boolean; over?: string | null } = {}): BaseLine | null {
  if (!v) return null
  const base = baseName(v)
  const over = doneSince(v) ?? opts.over
  const u = v.update && over && v.update.started === over && SHORT.includes(v.update.state) ? null : v.update
  if (opts.running || u?.state === 'running') return { state: 'running', text: `Bringing in ${base}…`, action: null, note: null }
  const waiting = updateWaiting(v)
  if (waiting) return { state: 'waiting', text: waitingWords(waiting, base), action: { label: 'Review', does: 'review' }, note: null }
  // Deleted or renamed: nothing can be brought in, and no pull request opened into it, until another is named.
  const gone = v.repos.find((r) => r.error === 'base_gone' && r.base)
  if (gone) return { state: 'gone', text: `${gone.base} isn’t there any more${opts.multi && v.repos.length > 1 ? ` in ${gone.name}` : ''}`, action: null, note: gone.gone }
  const rows = v.repos.filter((r) => !r.error && r.base)
  if (!rows.length) return null
  // The last try ended without bringing it in: said once under the line, until the next try, or until the branch is
  // brought up to date another way (`over`).
  const kept = u?.state === 'kept'
  const why = (u?.state === 'failed' || kept) && u?.error ? engineReason(u.error) : ''
  // An error that was only where its log is leaves the line without its reason.
  const note = why ? `The last update stopped: ${why}.`
    : (u?.state === 'failed' && u.error) || u?.state === 'stopped' || kept ? 'The last update stopped before it finished.' : null
  const where = (xs: BaseRepo[]) => (opts.multi && xs.length < rows.length ? ` in ${names(xs.map((r) => r.name))}` : '')
  const conflicting = rows.filter((r) => r.conflicts || r.github?.conflicts)
  if (conflicting.length)
    return { state: 'conflicts', text: `Conflicts with ${base}${where(conflicting)}`, action: { label: 'Resolve', does: 'update' }, note, kept }
  const behind = rows.filter((r) => (r.behind ?? 0) > 0 || r.github?.behind)
  if (behind.length) {
    const n = behind.reduce((sum, r) => sum + (r.behind ?? 0), 0)
    const text = opts.multi && rows.length > 1
      ? `${n ? `${commits(n)} behind` : 'Behind'} ${base}${where(behind)}`
      : n ? `${commits(n)} behind ${base}` : `Behind ${base}`
    return { state: 'behind', text, action: { label: 'Update', does: 'update' }, note, kept }
  }
  if (rows.every((r) => r.behind === 0)) return { state: 'current', text: `Up to date with ${base}`, action: null, note: null }
  return null
}
