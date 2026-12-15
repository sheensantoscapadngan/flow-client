import { describe, expect, it } from 'vitest'
import { baseLine, baseName, resolvedCount, toBase, waitingWords } from '../../src/shared/base'
import { isChatProposal, proposalLine, toProposal } from '../../src/shared/draft'
import { commandWords } from '../../src/shared/progress'

type Raw = Record<string, unknown>
const repo = (over: Raw = {}): Raw => ({ name: 'app', base: 'main', base_ref: 'origin/main', primary: true, behind: 0, ahead: 2,
  conflicts: false, files: [], github: null, fetched_at: 1, fetch_error: null, error: null, ...over })
const view = (repos: Raw[], update: Raw | null = null) => toBase({ repos, update })
const conflict = { file: 'src/format.ts', branch: 'Formats in the viewer’s timezone.', base: 'Main added the week number.', kept: 'Both.', diff: 'diff --cc src/format.ts' }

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
