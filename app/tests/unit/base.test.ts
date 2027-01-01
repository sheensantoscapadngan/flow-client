import { describe, expect, it } from 'vitest'
import { baseLine, baseName, doneSince, lookFirst, lookWords, notUsable, resolvedCount, toBase, updateKept, updateWaiting, waitingWords } from '../../src/shared/base'
import { KEPT_OVER, updateOver } from '../../src/renderer/src/base-over'
import { isChatProposal, proposalLine, toProposal } from '../../src/shared/draft'
import { commandWords } from '../../src/shared/progress'

type Raw = Record<string, unknown>
const repo = (over: Raw = {}): Raw => ({ name: 'app', base: 'main', base_ref: 'origin/main', primary: true, behind: 0, ahead: 2,
  conflicts: false, files: [], github: null, fetched_at: 1, fetch_error: null, error: null, ...over })
const view = (repos: Raw[], update: Raw | null = null) => toBase({ repos, update })
const conflict = { file: 'src/format.ts', branch: 'Formats in the viewer’s timezone.', base: 'Main added the week number.', kept: 'Both.', deleted: false, diff: 'diff --cc src/format.ts' }

describe('the base line by the PR', () => {
  it('says up to date, behind with Update, or conflicts with Resolve', () => {
    expect(baseLine(view([repo()]))).toEqual({ state: 'current', text: 'Up to date with main', action: null, note: null })
    expect(baseLine(view([repo({ behind: 3 })]))).toMatchObject({ state: 'behind', text: '3 commits behind main', action: { label: 'Update', does: 'update' } })
    expect(baseLine(view([repo({ behind: 1 })]))?.text).toBe('1 commit behind main')
    expect(baseLine(view([repo({ behind: 2, conflicts: true, files: ['a.ts'] })]))).toMatchObject({ state: 'conflicts', text: 'Conflicts with main', action: { label: 'Resolve', does: 'update' } })
  })

  it('takes GitHub’s word when the base has not been fetched yet', () => {
    expect(baseLine(view([repo({ github: { conflicts: true, behind: false } })]))?.state).toBe('conflicts')
    expect(baseLine(view([repo({ github: { conflicts: false, behind: true } })]))).toMatchObject({ state: 'behind', text: 'Behind main' })
  })

  it('says nothing without a base, or from an engine that has none', () => {
    expect(baseLine(view([repo({ base: null, base_ref: null, behind: null, error: 'no_base' })]))).toBeNull()
    expect(baseLine(toBase(undefined))).toBeNull()
    expect(toBase({ repos: 'nope' })).toEqual({ repos: [], update: null })
  })

  it('says a base that was deleted or renamed is gone, and why under it, before anything else about it', () => {
    const why = 'release/4.2, the branch this change was made on, isn’t there any more: it was deleted or renamed.'
    const lost = { base: 'release/4.2', base_ref: 'origin/release/4.2', behind: null, error: 'base_gone', gone: why }
    expect(baseLine(view([repo(lost)]))).toEqual({ state: 'gone', text: 'release/4.2 isn’t there any more', action: null, note: why })
    expect(baseLine(view([repo({ behind: 2 }), repo({ ...lost, name: 'sdk', primary: false })]), { multi: true })?.text).toBe('release/4.2 isn’t there any more in sdk')
  })

  it('names the repositories behind on a change across several', () => {
    const v = view([repo(), repo({ name: 'sdk', primary: false, behind: 2 })])
    expect(baseLine(v, { multi: true })?.text).toBe('2 commits behind main in sdk')
    expect(baseLine(view([repo({ behind: 1 }), repo({ name: 'sdk', behind: 2, conflicts: true })]), { multi: true })?.text).toBe('Conflicts with main in sdk')
    expect(baseLine(view([repo({ behind: 1 }), repo({ name: 'sdk', behind: 2 })]), { multi: true })?.text).toBe('3 commits behind main')
    expect(baseName(view([repo(), repo({ name: 'cli', base: 'release' })]))).toBe('the base branch')
  })

  it('shows the update running, then what waits for Push or Undo', () => {
    expect(baseLine(view([repo({ behind: 2 })]), { running: true })).toEqual({ state: 'running', text: 'Bringing in main…', action: null, note: null })
    const waiting = view([repo()], { state: 'waiting', method: 'merge', has_pr: true, findings: 0,
      repos: [{ name: 'app', base: 'main', commits: 2, pushed: false, conflicts: [conflict, { ...conflict, file: 'b.ts' }] }] })
    expect(baseLine(waiting)).toMatchObject({ state: 'waiting', text: 'Flow resolved 2 conflicts with main', action: { label: 'Review', does: 'review' } })
    expect(resolvedCount(waiting!.update)).toBe(2)
    expect(waiting!.update!.repos[0].conflicts[0]).toEqual(conflict)
    const checked = view([repo()], { state: 'waiting', findings: 1, repos: [{ name: 'app', base: 'main', conflicts: [] }] })
    expect(waitingWords(checked!.update!, 'main')).toBe('The merge from main needs a look')
    const failed = view([repo()], { state: 'push_failed', repos: [{ name: 'app', base: 'main', push_error: 'rejected' }] })
    expect(baseLine(failed)?.text).toBe("The update from main didn't push")
  })

  it('says once why the last update stopped, beside the way to try again', () => {
    const v = view([repo({ behind: 2, conflicts: true })], { state: 'failed', error: 'the resolution still has conflict markers in a.ts.', repos: [] })
    expect(baseLine(v)).toMatchObject({ state: 'conflicts', note: 'The last update stopped: the resolution still has conflict markers in a.ts.' })
    expect(baseLine(view([repo({ behind: 2 })], { state: 'stopped', repos: [] }))?.note).toBe('The last update stopped before it finished.')
    // A branch that moved on since: neither Push nor Undo, just where it stands now.
    expect(baseLine(view([repo({ behind: 1 })], { state: 'moved', repos: [] }))?.state).toBe('behind')
  })

  it('says so only while that update is the last word on the branch: brought up to date since, by whatever did it, it is over for good', () => {
    const STARTED = '2026-01-02T10:00:00'
    const WHY = 'The last update stopped: the resolution still has conflict markers in a.ts.'
    const stopped = (over: Raw = {}): Raw => ({ state: 'failed', started: STARTED, error: 'the resolution still has conflict markers in a.ts.',
      repos: [{ name: 'app', base: 'main', commits: 4 }], ...over })
    const behind = view([repo({ behind: 4, conflicts: true })], stopped())
    expect(doneSince(behind)).toBeNull()
    expect(baseLine(behind)?.note).toBe(WHY)
    // The base moved on and nothing was brought in: it is still that update the branch waits on.
    expect(baseLine(view([repo({ behind: 6, conflicts: true })], stopped()))?.note).toBe(WHY)
    // Merged by hand, or pushed from another computer: up to date, with that update still the last one Flow made.
    const current = view([repo()], stopped())
    expect(baseLine(current)).toEqual({ state: 'current', text: 'Up to date with main', action: null, note: null })
    const over = doneSince(current)
    expect(over).toBe(STARTED)
    // Main moves on again: that is new work, and the old update's end says nothing about it.
    const again = view([repo({ behind: 6 })], stopped())
    expect(baseLine(again, { over })).toEqual({ state: 'behind', text: '6 commits behind main', action: { label: 'Update', does: 'update' }, note: null, kept: false })
    // The same for one that kept what it resolved: nothing points at work made for a branch that has moved past it.
    expect(baseLine(view([repo({ behind: 6 })], stopped({ state: 'kept', usable: false })), { over })).toMatchObject({ note: null, kept: false })
    // Never seen up to date, and less behind than when that update began: the base was brought in since all the same.
    const less = view([repo({ behind: 1 })], stopped())
    expect(doneSince(less)).toBe(STARTED)
    expect(baseLine(less)?.note).toBeNull()
    // Across several repositories it is every one that update was about: one of them brought up to date, or less behind,
    // says nothing of the other, which is where it may have stopped.
    const two = (app: Raw, sdk: Raw, repos: Raw[] = [{ name: 'app', base: 'main', commits: 4 }, { name: 'sdk', base: 'main', commits: 3 }]) =>
      view([repo(app), repo({ name: 'sdk', primary: false, ...sdk })], stopped({ repos }))
    expect(doneSince(two({ behind: 4, conflicts: true }, { behind: 1 }))).toBeNull()
    expect(doneSince(two({ behind: 4, conflicts: true }, { behind: 0 }))).toBeNull()
    expect(baseLine(two({ behind: 4, conflicts: true }, { behind: 0 }), { multi: true })?.note).toBe(WHY)
    expect(doneSince(two({ behind: 2 }, { behind: 0 }))).toBe(STARTED)
    expect(doneSince(two({ behind: 0 }, { behind: 0 }))).toBe(STARTED)
    // It stopped in the first and never reached the second: that one being behind is not its doing.
    expect(doneSince(two({ behind: 0 }, { behind: 5 }, [{ name: 'app', base: 'main', commits: 4 }]))).toBe(STARTED)
    // One that stopped before it reached any (the base could not be fetched) was about them all.
    expect(doneSince(two({ behind: 0 }, { behind: 5 }, []))).toBeNull()
    expect(doneSince(two({ behind: 0 }, { behind: 0 }, []))).toBe(STARTED)
    // GitHub still says behind: not up to date yet, whatever was fetched here.
    expect(doneSince(view([repo({ github: { conflicts: false, behind: true } })], stopped({ repos: [] })))).toBeNull()
    // An update that stops after it is its own: said as before.
    const next = view([repo({ behind: 6 })], stopped({ started: '2026-01-03T09:00:00' }))
    expect(baseLine(next, { over })?.note).toBe(WHY)
    // One that waits for Push or Undo, or runs, is never taken for over.
    expect(doneSince(view([repo()], stopped({ state: 'waiting' })))).toBeNull()
    expect(baseLine(view([repo()], stopped({ state: 'running' })), { over })?.state).toBe('running')
    // An engine that does not say when an update began: as before.
    expect(doneSince(view([repo()], stopped({ started: undefined })))).toBeNull()
  })

  it('the card keeps that an update is over, so its reason never comes back when the base moves on', () => {
    const stopped = { state: 'failed', started: '2026-01-02T10:00:00', error: 'the resolution still has conflict markers in a.ts.', repos: [{ name: 'app', base: 'main', commits: 1 }] }
    const at = (behind: number, update: Raw = stopped) => view([repo({ behind })], update)
    const note = (card: string, v: ReturnType<typeof view>) => baseLine(v, { over: updateOver(card, v) })?.note ?? null
    expect(note('shop', at(1))).toBe('The last update stopped: the resolution still has conflict markers in a.ts.')
    expect(note('shop', at(0))).toBeNull()
    expect(note('shop', at(3))).toBeNull()
    // Another card with the same story has not been up to date since.
    expect(note('cart', at(3))).not.toBeNull()
    // The next update of this card that stops says why.
    expect(note('shop', at(3, { ...stopped, started: '2026-01-03T09:00:00' }))).not.toBeNull()
    // Kept for the cards seen last, never without end: the oldest go first (a card deleted since is among them).
    for (let i = 0; i < KEPT_OVER + 1; i++) expect(note(`change-${i}`, at(0))).toBeNull()
    expect(note('change-0', at(3))).not.toBeNull()
    expect(note(`change-${KEPT_OVER}`, at(3))).toBeNull()
  })

  it('lists what Flow deleted or marked for the person first, in plain words', () => {
    const gone = { ...conflict, file: 'src/old.ts', kept: 'Deleted: main removed the old page.', deleted: true }
    const v = view([repo()], { state: 'waiting', method: 'merge', has_pr: true, findings: 0, repos: [{ name: 'app', base: 'main', commits: 2,
      conflicts: [conflict, gone], look: [{ file: 'src/format.ts', why: 'The two formats could not both hold.', deleted: false },
        { file: 'src/old.ts', why: 'Deleted with the old page main removed.', deleted: true }] }] })
    expect(lookFirst(v!.update).map((x) => [x.file, x.deleted])).toEqual([['src/old.ts', true], ['src/format.ts', false]])
    expect(lookWords(v!.update)).toBe('Flow deleted 1 file and marked 1 other thing to look at')
    expect(v!.update!.repos[0].conflicts[1].deleted).toBe(true)
    expect(lookWords(toBase({ repos: [], update: { state: 'waiting', repos: [{ name: 'app', look: [{ file: 'a.ts', why: 'x', deleted: true }, { file: 'b.ts', why: 'y', deleted: true }] }] } })!.update)).toBe('Flow deleted 2 files')
    expect(lookWords(view([repo()], { state: 'waiting', repos: [{ name: 'app', conflicts: [conflict] }] })!.update)).toBeNull()
  })

  it('an update that stopped with its work kept says why, opens what it resolved, and Resolve stays one click away', () => {
    const kept = (over: Raw = {}, r: Raw = {}) => view([repo({ behind: 2, conflicts: true })], { state: 'kept', usable: true, method: 'merge', has_pr: true,
      error: 'Flow’s resolution deleted a.ts, which the change and main both still have.', ...over,
      repos: [{ name: 'app', base: 'main', conflicts: [{ ...conflict, deleted: true }], look: [{ file: 'src/format.ts', why: '', deleted: true }], left: [], ...r }] })
    const v = kept()
    expect(baseLine(v)).toMatchObject({ state: 'conflicts', action: { label: 'Resolve', does: 'update' }, kept: true,
      note: 'The last update stopped: Flow’s resolution deleted a.ts, which the change and main both still have.' })
    expect(updateKept(v)?.usable).toBe(true)
    expect(updateWaiting(v)).toBeNull()
    expect(notUsable(v!.update!)).toBeNull()
    // Work that is not all there is kept to read, never offered for use.
    expect(notUsable(kept({ usable: false }, { left: ['a.ts', 'b.ts'] })!.update!)).toBe('2 files still have conflict markers, so it can’t be used as it is.')
    expect(notUsable(kept({ usable: false })!.update!)).toBe('It wasn’t finished, or the branch has moved on since, so it can’t be used as it is.')
    // Only a kept update is usable, whatever an engine says.
    expect(view([repo()], { state: 'failed', usable: true, repos: [] })!.update!.usable).toBe(false)
    expect(baseLine(view([repo({ behind: 2 })], { state: 'failed', error: 'no network', repos: [] }))?.kept).toBe(false)
  })

  it('calls the run what it is', () => {
    expect(commandWords('update-base')).toBe('Bringing in the base branch')
  })
})

describe('the chat’s one-click update', () => {
  it('is a chat proposal in the person’s own words', () => {
    const p = toProposal({ kind: 'update_base', quote: 'update this against main', turn: 3 })
    expect(p).toEqual({ id: 'p1', kind: 'update_base', quote: 'update this against main' })
    expect(isChatProposal(p!)).toBe(true)
    expect(proposalLine(p!).ask).toBe('Bring this change up to date with its base branch?')
  })
})
