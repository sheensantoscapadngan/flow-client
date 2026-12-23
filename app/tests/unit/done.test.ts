import { describe, expect, it } from 'vitest'
import { canReopen, deleteWords, endOffer, endWords, hasFolder, isDone, prsClosed, progressOf, stepWords, toDeleteCheck, toDone, toMerge } from '../../src/shared/done'
import { summarize } from '../../src/shared/logic'
import { BUILD_STAGES, columnOf } from '../../src/shared/stages'
import type { PrRef, TaskStatus } from '../../src/shared/types'

const pr = (n: number, state: PrRef['state']): PrRef => ({ url: `https://github.com/acme/app/pull/${n}`, number: n, state } as PrRef)

describe("a card's end", () => {
  it('reads the cleanup as flow done reports it, and leaves out what it does not know', () => {
    expect(toDone(null)).toBeNull()
    expect(toDone('done')).toBeNull()
    const d = toDone({ state: 'running', why: 'marked', step: { n: 2, of: 4, label: 'Removing the stack' }, browser: [{ stack: 'acme', slot: 2 }, { stack: 'x' }] })!
    expect(d).toMatchObject({ state: 'running', why: 'marked', step: { n: 2, of: 4, label: 'Removing the stack' }, browser: [{ stack: 'acme', slot: 2 }] })
    expect(stepWords(d)).toBe('Removing the stack… 2 of 4')
    const kept = toDone({ state: 'done', why: 'merged', line: 'Removed its stack and data', kept: 'Kept the worktree: 2 commits not pushed', can_force: true })!
    expect(kept).toMatchObject({ state: 'done', kept: 'Kept the worktree: 2 commits not pushed', canForce: true, worktreeRemoved: false })
    expect(stepWords(kept)).toBeNull()
    expect(toDone({ state: 'odd' })!.state).toBe('done')
  })

  it('reads whether GitHub lets the person merge, keeping only the methods it knows', () => {
    const m = toMerge({ ready: false, why: 'It is waiting for an approval', can_merge: true, method: 'squash', methods: ['squash', 'octopus', 'rebase'],
      prs: [{ repo: 'acme/app', number: 4, url: 'https://github.com/acme/app/pull/4', ready: false, why: 'It is waiting for an approval' }, { repo: 'x' }] })
    expect(m).toMatchObject({ ready: false, why: 'It is waiting for an approval', canMerge: true, method: 'squash', methods: ['squash', 'rebase'] })
    expect(m.prs).toHaveLength(1)
    expect(toMerge({ methods: ['rebase'], method: 'merge' }).method).toBe('rebase')
    expect(toMerge(null)).toMatchObject({ ready: false, canMerge: false, method: null, methods: [], prs: [] })
  })

  it('is done once every PR is merged, or once the person marked it done; never by a PR closed without merging', () => {
    expect(prsClosed(null)).toBeNull()
    expect(prsClosed(pr(1, 'merged'))).toBe('merged')
    expect(prsClosed(pr(1, 'merged'), [{ pr: pr(2, 'closed') }])).toBe('closed')
    expect(prsClosed(pr(1, 'merged'), [{ pr: pr(2, 'open') }])).toBeNull()
    // The card's own PR listed again among its repositories counts once.
    expect(prsClosed(pr(1, 'merged'), [{ pr: pr(1, 'merged') }, { pr: null }])).toBe('merged')
    expect(isDone({ pr: pr(1, 'open'), done: null })).toBe(false)
    expect(isDone({ pr: pr(1, 'open'), done: toDone({ state: 'running' }) })).toBe(true)
    expect(isDone({ pr: pr(1, 'merged'), done: null })).toBe(true)
    expect(isDone({ pr: pr(1, 'closed'), done: null })).toBe(false)
    expect(isDone({ pr: pr(1, 'merged'), repos: [{ pr: pr(2, 'closed') }], done: null } as never)).toBe(false)
    // Closed, then marked done (or cleaned up by a Flow from before): in Done, and it stays there.
    expect(isDone({ pr: pr(1, 'closed'), done: toDone({ state: 'done', why: 'closed' }) })).toBe(true)
  })

  it('has its folder, and its terminals, until a cleanup starts, and after one that kept the worktree', () => {
    expect(hasFolder({ done: null })).toBe(true)
    expect(hasFolder({ done: toDone({ state: 'running' }) })).toBe(false)
    expect(hasFolder({ done: toDone({ state: 'done', worktree_removed: true }) })).toBe(false)
    expect(hasFolder({ done: toDone({ state: 'done', kept: 'Kept the worktree: 2 commits not pushed', can_force: true }) })).toBe(true)
  })

  it('offers Merge or Mark done while a PR is open, Mark done once it is merged, and Reopen only before a merge', () => {
    expect(endOffer({ pr: null })).toEqual({ kind: 'none' })
    expect(endOffer({ pr: pr(1, 'open') })).toEqual({ kind: 'open' })
    expect(endOffer({ pr: pr(1, 'draft') })).toEqual({ kind: 'open' })
    expect(endOffer({ pr: pr(1, 'merged') })).toEqual({ kind: 'closed', state: 'merged' })
    expect(endOffer({ pr: pr(1, 'closed') })).toEqual({ kind: 'closed', state: 'closed' })
    const done = toDone({ state: 'done', why: 'marked' })
    expect(endOffer({ pr: pr(1, 'open'), done })).toEqual({ kind: 'done' })
    expect(canReopen({ pr: pr(1, 'open'), done })).toBe(true)
    expect(canReopen({ pr: pr(1, 'merged'), done })).toBe(false)
    expect(canReopen({ pr: pr(1, 'closed'), done: toDone({ state: 'done', why: 'merged' }) })).toBe(false)
    expect(canReopen({ pr: pr(1, 'open'), done: toDone({ state: 'running' }) })).toBe(false)
  })

  it('says how a done card ended: merged or closed (with when), or marked done', () => {
    const ago = (at: string) => `at ${at}`
    const finished = { state: 'done', why: 'merged', finished: '2026-12-13T02:00:00' }
    expect(endWords({ pr: pr(1, 'merged'), done: toDone(finished) }, ago)).toBe('Merged at 2026-12-13T02:00:00')
    // Merged on GitHub, not cleaned up yet: no time to give.
    expect(endWords({ pr: pr(1, 'merged'), done: null }, ago)).toBe('Merged')
    expect(endWords({ pr: pr(1, 'closed'), done: toDone({ ...finished, why: 'closed' }) }, ago)).toBe('Closed at 2026-12-13T02:00:00')
    expect(endWords({ pr: pr(1, 'open'), done: toDone({ ...finished, why: 'marked' }) }, ago)).toBe('Marked done')
    // Marked done, then merged by someone: it says Merged.
    expect(endWords({ pr: pr(1, 'merged'), done: toDone({ ...finished, why: 'marked' }) }, ago)).toBe('Merged at 2026-12-13T02:00:00')
    // While the cleanup runs there is no time yet.
    expect(endWords({ pr: pr(1, 'merged'), done: toDone({ state: 'running', why: 'merged' }) }, ago)).toBe('Merged')
  })

  it('says what it stops before the first step, with no count', () => {
    const stopping = toDone({ state: 'running', why: 'merged', step: { n: 0, of: 4, label: 'Stopping the review' } })!
    expect(stopping.step).toEqual({ n: 0, of: 4, label: 'Stopping the review' })
    expect(stepWords(stopping)).toBe('Stopping the review…')
    expect(progressOf({ type: 'flow', event: 'stopping', label: "Stopping the review's test pass" })).toEqual({ label: "Stopping the review's test pass", n: 0, of: 0, detail: null })
  })

  it("follows flow merge and flow done's lines as progress", () => {
    expect(progressOf({ type: 'flow', event: 'progress', step: 3, of: 4, label: 'Removing test files' })).toEqual({ label: 'Removing test files', n: 3, of: 4, detail: null })
    expect(progressOf({ type: 'flow', event: 'merging', repo: 'acme/app', number: 4 })).toEqual({ merging: 'acme/app#4' })
    expect(progressOf({ type: 'flow', event: 'merged', repo: 'acme/app', number: 4 })).toEqual({ merged: 'acme/app#4' })
    expect(progressOf({ type: 'assistant', event: 'progress', step: 1, of: 4 })).toBeNull()
    // What the stack's teardown removes, counted inside "Removing the stack".
    expect(progressOf({ type: 'flow', event: 'progress', command: 'done', step: 2, of: 4, label: 'Removing the stack', count: { done: 3, of: 5, unit: 'containers' } }))
      .toEqual({ label: 'Removing the stack', n: 2, of: 4, detail: '3 of 5 containers' })
  })

  it('has no Done column: a merged change leaves the board, and its summary carries the cleanup', () => {
    expect(BUILD_STAGES.map((c) => c.label)).toEqual(['Planning', 'Building', 'Discussion', 'In review'])
    expect(columnOf({ kind: 'build', phase: 'finished', next: null, running: false })).toBe('in_review')
    const s = { task: { name: 'x', title: 'X', branch: 'x', worktree: '/w/app', kind: 'build' }, phase: 'finished', pr: { url: 'https://github.com/acme/app/pull/1', number: 1, state: 'merged' },
      done: { state: 'done', why: 'merged', line: 'Removed the worktree' } } as unknown as TaskStatus
    expect(summarize(s)!.done).toMatchObject({ state: 'done', line: 'Removed the worktree' })
    // A done card waits on no one: its stops do not count.
    const stopped = { ...s, needs_you: [{ code: 'x', title: 'X', blocks: true }] } as unknown as TaskStatus
    expect(summarize(stopped)!.needsYou).toBe(0)
    expect(summarize({ ...stopped, pr: { ...s.pr, state: 'open' }, done: null } as unknown as TaskStatus)!.needsYou).toBe(1)
  })
})

describe('deleting a card', () => {
  const planning = { task: 'abc-1', kind: 'build', pending: null, prs: [], kept: [], running: [], also: [],
    repos: [{ name: 'app', worktree: '~/src/acme-app-worktrees/abc-1', branch: 'abc-1', made: true, here: true }] }

  it('reads what flow delete --check says, keeping only what it knows', () => {
    expect(toDeleteCheck(planning)).toEqual({ kind: 'build', worktrees: [{ worktree: '~/src/acme-app-worktrees/abc-1', branch: 'abc-1' }],
      kept: [], shared: [], pending: null, prs: [], running: [] })
    expect(toDeleteCheck(null)).toEqual({ kind: 'build', worktrees: [], kept: [], shared: [], pending: null, prs: [], running: [] })
    // A checkout Flow didn't make is not one of the worktrees that go.
    expect(toDeleteCheck({ ...planning, kind: 'review', repos: [{ worktree: '/x', made: false }, { name: 'y' }], kept: ['/x', 7] }))
      .toMatchObject({ kind: 'review', worktrees: [], kept: ['/x'] })
  })

  it('says a worktree another card still uses stays, and its stack with it', () => {
    const used = { ...planning.repos[0], used_by: 'Sort the orders list' }
    const only = toDeleteCheck({ ...planning, repos: [used] })
    expect(only).toMatchObject({ worktrees: [], kept: [], shared: ['Sort the orders list'] })
    expect(deleteWords(only).goes).toBe('Deletes the card, its chats and its record on this machine.')
    expect(deleteWords(only).stays).toBe('Nothing changes on GitHub. Its worktree stays, as another card still uses it: Sort the orders list.')
    const lib = { ...used, name: 'lib', worktree: '~/src/lib-worktrees/abc-1' }
    const one = deleteWords(toDeleteCheck({ ...planning, repos: [...planning.repos, lib] }))
    expect(one.goes).toBe('Deletes the card, its chats and its record on this machine, its worktree and the local branch abc-1, and its app’s stack and data.')
    expect(one.stays).toMatch(/One of its worktrees stays, as another card still uses it: Sort the orders list\.$/)
    expect(deleteWords(toDeleteCheck({ ...planning, repos: [used, lib] })).stays).toMatch(/2 of its worktrees stay, as other cards still use them: Sort the orders list\.$/)
  })

  it('says what goes, that GitHub stays as it is, and what would be lost', () => {
    const w = deleteWords(toDeleteCheck(planning))
    expect(w.goes).toBe('Deletes the card, its chats and its record on this machine, its worktree and the local branch abc-1, and its app’s stack and data.')
    expect(w.stays).toBe('Nothing changes on GitHub: any branch you pushed stays there.')
    expect(w.running).toBeNull()
    expect(w.lost).toBeNull()
    const busy = deleteWords(toDeleteCheck({ ...planning, pending: '2 commits not pushed', prs: ['https://github.com/acme/app/pull/4'], running: ['run'] }))
    expect(busy.stays).toBe('Nothing changes on GitHub: its PR stays open, and any branch you pushed stays there.')
    expect(busy.running).toBe('Flow is working on it (flow run); deleting stops that first.')
    expect(busy.lost).toBe('Its worktree has 2 commits not pushed. Deleting loses that work for good.')
    const review = deleteWords(toDeleteCheck({ ...planning, kind: 'review', prs: ['https://github.com/acme/app/pull/7'], kept: ['/src/app'] }))
    expect(review.goes).toMatch(/^Deletes the review, /)
    expect(review.stays).toBe('Nothing changes on GitHub: the PR stays open and comes back to Review as waiting. Your own checkout stays as it is: /src/app.')
  })
})
