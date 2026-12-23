// A card's end (design.md section 23): Done means merged. The person merges from the app when GitHub says they can
// (`flow merge`), or marks the card done; either way, and when GitHub reports the PR merged by anyone, Flow stops what it
// runs on the card, then cleans up after it (`flow done`, lib/flowdone.py): the stack, test files, the worktree and its
// branch. The record stays. A PR closed without merging ends nothing by itself: the card goes on until it is marked
// done. No Node, no DOM: unit-tested.
import type { PrRef, TaskSummary } from './types'

export interface DoneView {
  state: 'running' | 'done' | 'failed'
  why: 'merged' | 'closed' | 'marked' | null
  /** While it runs: the step, as "Removing the stack… 2 of 4"; `n` 0 while what ran on the card is being stopped, before
   * the first step ("Stopping the review…"). */
  step: { n: number; of: number; label: string } | null
  /** What was removed and the space freed, in one quiet line. */
  line: string | null
  /** Why a worktree stays ("Kept the worktree: 2 commits not pushed"); `canForce`: "Delete anyway" can remove it. */
  kept: string | null
  canForce: boolean
  worktreeRemoved: boolean
  /** The browser pane profiles (by the slot's stack and number) the app still has to clear. */
  browser: { stack: string; slot: number }[]
  /** When the cleanup finished (local time, no zone, as the events have it). */
  finished: string | null
  error: string | null
}

export interface MergePr {
  repo: string | null
  number: number | null
  url: string
  title: string | null
  ready: boolean
  why: string | null
  method: string | null
}

export interface MergeReadiness {
  ready: boolean
  /** What is missing, in one plain line ("It is waiting for an approval"). */
  why: string | null
  /** The person can merge every one of them (a review card offers Merge only then). */
  canMerge: boolean
  method: MergeMethod | null
  methods: MergeMethod[]
  /** In the order they merge: a card's other repositories first, then its own. */
  prs: MergePr[]
}

export type MergeMethod = 'squash' | 'merge' | 'rebase'
export const METHODS: MergeMethod[] = ['squash', 'merge', 'rebase']
export const METHOD_LABEL: Record<MergeMethod, string> = { squash: 'Squash and merge', merge: 'Merge commit', rebase: 'Rebase and merge' }

type Raw = Record<string, unknown>
const str = (v: unknown): string | null => (typeof v === 'string' && v ? v : null)
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null)
const obj = (v: unknown): Raw | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Raw) : null)

/** Status's `done` (lib/flowdone.py view) as the app shows it; null before a cleanup. */
export function toDone(raw: unknown): DoneView | null {
  const r = obj(raw)
  if (!r) return null
  const state = r.state === 'running' || r.state === 'failed' ? r.state : 'done'
  const step = obj(r.step)
  return {
    state,
    why: r.why === 'merged' || r.why === 'closed' || r.why === 'marked' ? r.why : null,
    step: step && num(step.n) !== null && num(step.of) ? { n: num(step.n)!, of: num(step.of)!, label: str(step.label) ?? 'Cleaning up' } : null,
    line: str(r.line),
    kept: str(r.kept),
    canForce: r.can_force === true,
    worktreeRemoved: r.worktree_removed === true,
    browser: (Array.isArray(r.browser) ? r.browser : []).map(obj).filter((b): b is Raw => Boolean(b && str(b.stack) && num(b.slot)))
      .map((b) => ({ stack: str(b.stack)!, slot: num(b.slot)! })),
    finished: str(r.finished),
    error: str(r.error)
  }
}

/** GET /api/tasks/<t>/merge (lib/flowmerge.py readiness) as the app shows it. */
export function toMerge(raw: unknown): MergeReadiness {
  const r = obj(raw) ?? {}
  const methods = (Array.isArray(r.methods) ? r.methods : []).filter((m): m is MergeMethod => METHODS.includes(m as MergeMethod))
  return {
    ready: r.ready === true,
    why: str(r.why),
    canMerge: r.can_merge === true,
    method: methods.includes(r.method as MergeMethod) ? (r.method as MergeMethod) : methods[0] ?? null,
    methods,
    prs: (Array.isArray(r.prs) ? r.prs : []).map(obj).filter((p): p is Raw => Boolean(p && str(p.url))).map((p) => ({
      repo: str(p.repo), number: num(p.number), url: str(p.url)!, title: str(p.title), ready: p.ready === true, why: str(p.why),
      method: str(p.method)
    }))
  }
}

/** Every PR the card has is merged or closed (a card without one never is). */
export function prsClosed(pr: PrRef | null | undefined, repos?: { pr?: PrRef | null }[]): 'merged' | 'closed' | null {
  const all = [pr, ...(repos ?? []).map((r) => r.pr)].filter((p): p is PrRef => Boolean(p?.url))
  const seen = new Map(all.map((p) => [p.url, p.state]))
  if (!seen.size || [...seen.values()].some((s) => s !== 'merged' && s !== 'closed')) return null
  return [...seen.values()].every((s) => s === 'merged') ? 'merged' : 'closed'
}

/** A card is in Done once every PR it has is merged, or the person marked it done (its cleanup has started). One closed
 * without merging is as live as before: it stays on the board, with Mark done offered. */
export function isDone(t: Pick<TaskSummary, 'pr' | 'repos' | 'done'>): boolean {
  return Boolean(t.done) || prsClosed(t.pr, t.repos) === 'merged'
}

/** The card's folder is there to work in: until its cleanup starts, however its PR ended, and after one that kept the
 * worktree (work not pushed). */
export function hasFolder(t: Pick<TaskSummary, 'done'>): boolean {
  return !t.done || (t.done.state !== 'running' && Boolean(t.done.kept))
}

/** What the card offers for its end, in its header strip: merge (when GitHub says it can), mark done, or nothing. */
export type EndOffer =
  | { kind: 'none' }
  /** The PR is open: Merge when ready (and, on a review, when the person can), else the line saying what is missing. */
  | { kind: 'open' }
  /** Merged on GitHub and not cleaned up yet, or closed there without merging: Mark done right away. */
  | { kind: 'closed'; state: 'merged' | 'closed' }
  | { kind: 'done' }

export function endOffer(t: Pick<TaskSummary, 'pr' | 'repos' | 'done'>): EndOffer {
  if (t.done) return { kind: 'done' }
  const closed = prsClosed(t.pr, t.repos)
  if (closed) return { kind: 'closed', state: closed }
  const prs = [t.pr, ...(t.repos ?? []).map((r) => r.pr)].filter((p): p is PrRef => Boolean(p?.url))
  return prs.some((p) => p.state === 'open' || p.state === 'draft') ? { kind: 'open' } : { kind: 'none' }
}

/** What ended the card, for its stage line and tile: "Merged 2h ago", "Closed 3d ago", "Marked done". A PR merged
 * after the card was marked done says Merged; the time is the cleanup's, which runs once GitHub says so. */
export function endWords(t: Pick<TaskSummary, 'pr' | 'repos' | 'done'>, ago: (at: string) => string): string {
  const closed = prsClosed(t.pr, t.repos)
  const why = closed === 'merged' ? 'merged' : t.done?.why ?? closed ?? 'marked'
  if (why === 'marked') return 'Marked done'
  const at = t.done?.state === 'done' && t.done.finished ? ago(t.done.finished) : ''
  return [why === 'merged' ? 'Merged' : 'Closed', at].filter(Boolean).join(' ')
}

/** The running cleanup's words: "Stopping the review…", then "Removing the stack… 2 of 4". */
export function stepWords(done: DoneView | null): string | null {
  if (!done || done.state !== 'running') return null
  if (!done.step) return 'Cleaning up…'
  return done.step.n ? `${done.step.label}… ${done.step.n} of ${done.step.of}` : `${done.step.label}…`
}

/** A Reopen is offered while the work is not merged: a merged card's follow-up is a new card. */
export function canReopen(t: Pick<TaskSummary, 'pr' | 'repos' | 'done'>): boolean {
  return Boolean(t.done && t.done.state !== 'running') && prsClosed(t.pr, t.repos) !== 'merged' && t.done?.why !== 'merged'
}

/** A line of `flow merge`/`flow done --json` as progress for the dialog: a cleanup step {label, n, of}, with what
 * the step counts ("3 of 5 containers", the stack's teardown) as `detail`; what it stops before the first (`n` 0); or a
 * PR merging/merged. */
export function progressOf(line: Raw): { label: string; n: number; of: number; detail: string | null } | { merged: string } | { merging: string } | null {
  if (line.type !== 'flow') return null
  if (line.event === 'progress' && num(line.step) && num(line.of)) {
    const count = obj(line.count)
    const detail = count && num(count.of) ? `${num(count.done) ?? 0} of ${num(count.of)} ${str(count.unit) ?? ''}`.trim() : null
    return { label: str(line.label) ?? 'Cleaning up', n: num(line.step)!, of: num(line.of)!, detail }
  }
  if (line.event === 'stopping') return { label: str(line.label) ?? 'Stopping what runs on it', n: 0, of: 0, detail: null }
  if (line.event === 'merging') return { merging: `${str(line.repo) ?? ''}#${num(line.number) ?? ''}` }
  if (line.event === 'merged') return { merged: `${str(line.repo) ?? ''}#${num(line.number) ?? ''}` }
  return null
}

/** GET /api/tasks/<t>/delete (lib/flowdone.py delete_check): what deleting the card removes, for its confirm. */
export interface DeleteCheck {
  kind: 'build' | 'review'
  /** The worktrees Flow made for it, which go with their local branches. */
  worktrees: { worktree: string; branch: string | null }[]
  /** Checkouts Flow didn't make, which stay as they are. */
  kept: string[]
  /** Worktrees another card on the machine still uses, which stay with their branch and the app's stack: that card's title. */
  shared: string[]
  /** Work deleting loses ("2 commits not pushed"), or null; only then is a second confirm asked. */
  pending: string | null
  /** Its PRs still open on GitHub, which stay open. */
  prs: string[]
  /** The flow commands working on it now, which deleting stops first. */
  running: string[]
}

export function toDeleteCheck(raw: unknown): DeleteCheck {
  const r = obj(raw) ?? {}
  const strs = (v: unknown) => (Array.isArray(v) ? v.map(str).filter((s): s is string => Boolean(s)) : [])
  const repos = (Array.isArray(r.repos) ? r.repos : []).map(obj).filter((x): x is Raw => Boolean(x && str(x.worktree)))
  return {
    kind: r.kind === 'review' ? 'review' : 'build',
    worktrees: repos.filter((x) => x.made === true && !str(x.used_by)).map((x) => ({ worktree: str(x.worktree)!, branch: str(x.branch) })),
    kept: strs(r.kept),
    shared: strs(repos.map((x) => x.used_by)),
    pending: str(r.pending),
    prs: strs(r.prs),
    running: strs(r.running)
  }
}

/** The delete confirm's lines: what goes, what is stopped first, what stays (GitHub never changes), and what is lost. */
export function deleteWords(c: DeleteCheck): { goes: string; running: string | null; stays: string; lost: string | null } {
  const branches = c.worktrees.map((w) => w.branch).filter((b): b is string => Boolean(b))
  const tree = !c.worktrees.length ? null
    : c.worktrees.length > 1 ? `its ${c.worktrees.length} worktrees and their local branches`
      : branches.length ? `its worktree and the local branch ${branches[0]}` : 'its worktree'
  // The app's stack belongs to the worktree it runs from, so it stays with one that stays for another card.
  const stack = c.worktrees.length || !c.shared.length ? `${tree ? `, ${tree},` : ''} and its app’s stack and data` : ''
  const goes = `Deletes the ${c.kind === 'review' ? 'review' : 'card'}, its chats and its record on this machine${stack}.`
  const users = [...new Set(c.shared)].join(', ')
  const shared = !c.shared.length ? null
    : c.shared.length > 1 ? `${c.shared.length} of its worktrees stay, as other cards still use them: ${users}.`
      : `${c.worktrees.length ? 'One of its worktrees' : 'Its worktree'} stays, as another card still uses it: ${users}.`
  const pr = c.prs.length > 1 ? 'its PRs stay open' : c.prs.length ? (c.kind === 'review' ? 'the PR stays open and comes back to Review as waiting' : 'its PR stays open') : null
  const stays = [`Nothing changes on GitHub${pr ? `: ${pr}` : ''}${c.kind === 'build' && branches.length ? `${pr ? ', and' : ':'} any branch you pushed stays there` : ''}.`,
    ...(c.kept.length ? [`Your own checkout${c.kept.length > 1 ? 's stay' : ' stays'} as ${c.kept.length > 1 ? 'they are' : 'it is'}: ${c.kept.join(', ')}.`] : []),
    ...(shared ? [shared] : [])].join(' ')
  const running = c.running.length ? `Flow is working on it (${c.running.map((x) => `flow ${x}`).join(', ')}); deleting stops that first.` : null
  const lost = c.pending ? `Its worktree has ${c.pending}. Deleting loses that work for good.` : null
  return { goes, running, stays, lost }
}
