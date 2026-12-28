import { describe, expect, it } from 'vitest'
import { baseLine, baseName, lookFirst, lookWords, notUsable, resolvedCount, toBase, updateKept, updateWaiting, waitingWords } from '../../src/shared/base'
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
