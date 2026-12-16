import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { autoDocOf, besideDocRun, onlyDocRuns, staleMark } from '@shared/autodoc'
import { nextView } from '@shared/stages'
import type { TaskStatus } from '@shared/types'

const FIX = join(__dirname, '..', '..', 'fixtures')
const status = (name: string): TaskStatus => JSON.parse(readFileSync(join(FIX, 'status', `${name}.json`), 'utf8'))
const auto = (state: string, due = '2026-12-14T10:12:00', settle = 1800) => ({ walkthrough: { fresh: false, auto: { state, settle, changed: '2026-12-14T09:42:00', due } } })
const doc = { lock: 'doc', command: 'doc', pid: 9 }

describe('the walkthrough written again by itself', () => {
  it("reads the service's walkthrough.auto, and nothing where the service keeps no automatic update", () => {
    expect(autoDocOf(auto('waiting'))).toEqual({ state: 'waiting', settle: 1800, changed: '2026-12-14T09:42:00', due: '2026-12-14T10:12:00' })
    expect(autoDocOf({ walkthrough: { fresh: false } })).toBeNull()
    expect(autoDocOf({ walkthrough: { auto: { state: 'later' } } })).toBeNull()
    expect(autoDocOf({})).toBeNull()
  })

  it('marks it quietly, never with the window or a countdown (design.md section 30)', () => {
    expect(staleMark(autoDocOf(auto('waiting')))).toEqual({ label: 'Updating soon', busy: false })
    expect(staleMark(autoDocOf(auto('held')))).toEqual({ label: 'Updating soon', busy: false })
    expect(staleMark(autoDocOf(auto('due')))).toEqual({ label: 'Updating…', busy: true })
    expect(staleMark(autoDocOf(auto('writing')))).toEqual({ label: 'Updating…', busy: true })
    expect(staleMark(autoDocOf(auto('failed')))).toEqual({ label: 'Out of date', busy: false })
    // A review, an older engine, a done card: only that it may be out of date (Update now is beside it).
    expect(staleMark(null)).toEqual({ label: 'May be out of date', busy: false })
  })

  it('knows when the walkthrough being written is the only thing running', () => {
    expect(onlyDocRuns({ running: [doc] })).toBe(true)
    expect(onlyDocRuns({ running: [{ lock: 'doc', command: 'flow doc', pid: 1 }] })).toBe(true)
    // A chat turn beside it is the chat's to show.
    expect(onlyDocRuns({ running: [doc, { lock: 'discuss', command: 'discuss', pid: 2 }] })).toBe(true)
    // `flow run` writing it beside the test pass holds the doc lock too: that is a build.
    expect(onlyDocRuns({ running: [{ lock: 'run', command: 'run', pid: 3 }, { lock: 'doc', command: 'run', pid: 3 }] })).toBe(false)
    expect(onlyDocRuns({ running: [] })).toBe(false)
    expect(besideDocRun({ ...status('6-ready-to-test'), running: [doc], next: { action: 'finish', why: '', state: 'running' } }).running).toEqual([])
  })
})

describe('the Next panel while the walkthrough is written', () => {
  it('says what else the person can do, with no note about the writing, when there is something to do', () => {
    const s = { ...status('6-ready-to-test'), running: [doc], next: { action: 'finish', why: '', state: 'running', stopped: null } } as TaskStatus
    const v = nextView(s, { canStop: true })
    expect(v.state).toBe('ready')
    expect(v.primary).toMatchObject({ kind: 'action', action: 'finish', label: 'Open the pull request' })
    expect(v.notes.map((n) => n.text).join(' ')).not.toMatch(/walkthrough/)
    // A stop that needs the person comes first, as without the writing.
    const stop = nextView({ ...status('5-needs-you'), running: [doc], next: { ...status('5-needs-you').next!, state: 'running' } } as TaskStatus)
    expect(stop.state).toBe('needs_you')
    expect(stop.says).toBe('A serious finding needs your decision.')
  })

  it('keeps "Nothing needed from you" when there is nothing else to do, and when a build writes it', () => {
    // In review with no pull request to open from here: nothing to press, so it says what Flow is doing.
    const quiet = nextView({ ...status('7-finished'), pr: null, running: [doc], next: { action: 'done', why: '', state: 'running' } } as TaskStatus, { canStop: true })
    expect(quiet.state).toBe('running')
    expect(quiet.says).toMatch(/^Updating Behaviour and How it’s built.*Nothing needed from you\.$/)
    expect(quiet.secondary).toEqual({ kind: 'stop', label: 'Stop' })
    const build = nextView({ ...status('4-building'), running: [{ lock: 'run', command: 'run', pid: 3 }, { lock: 'doc', command: 'run', pid: 3 }] } as TaskStatus, { canStop: true })
    expect(build.state).toBe('running')
    expect(build.says).toMatch(/Nothing needed from you\.$/)
  })
})
