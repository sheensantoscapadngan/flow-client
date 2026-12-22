// Work that waits its turn shows what it waits for and never a step or a clock (design.md section 43, "A wait is not a
// step"), and never hides what is at work on the card: shared/running.ts, intent.ts workRows, stages.ts nextView. The
// card is the demo's (src/main/fixtures-prnow.ts, FLOW_APP_DEMO_PR_NOW=waiting) and made-up statuses.
import { describe, expect, it } from 'vitest'
import { workLine, workRows, type RegistryEntry } from '@shared/intent'
import { batchWords, toWorking } from '@shared/progress'
import { runsInTurn, waitingRun, waitOf, withWaits } from '@shared/running'
import { besideWork } from '@shared/review'
import { nextView } from '@shared/stages'
import { testEntry } from '@shared/browser'
import type { TaskStatus } from '@shared/types'

const AT = '2026-12-23T09:00:00+00:00'
const EDITS = { res: 'code', behind: 'w-edit', what: { code: 'running.discuss' }, eta_s: 240 }
const entry = (id: string, code: string, pid: number, more: Partial<RegistryEntry> = {}): RegistryEntry =>
  ({ id, what: { code }, pid, by: 'you', where: { kind: 'service' }, waits: null, ...more })
const working = (command: string, pid: number, more: object = {}) =>
  ({ command, phase: 'x', step: 1, of: 3, label: 'Write the PR description', steps: ['Write the PR description', 'b', 'c'], count: null, detail: null, started: AT,
    command_started: AT, estimate_s: 90, later_s: 20, last_output: AT, pid, state: 'running', ...more })
const reviews = (pid: number) => working('run', pid, { step: 3, of: 5, label: 'Review it', steps: [],
  detail: { unit: 'reviews', items: Array.from({ length: 10 }, (_, i) => ({ id: `review-${i}`, name: `Lane ${i}`, state: i < 6 ? 'done' : 'running' })) } })
const edit = entry('w-edit', 'running.discuss', 30, { holds: { code: 'write' } })
const run = entry('w-run', 'running.run.reviews', 10, { command: 'run', working: reviews(10) })
const held = (command: string, pid: number) => ({ ...working(command, pid), state: 'waiting', step: null, label: null, started: null, command_started: null, waits: EDITS })
const card = (more: Partial<TaskStatus>): TaskStatus =>
  ({ phase: 'building', stages: [], needs_you: [], next: { action: 'run', why: '', state: 'running' }, pr_now: { left: [], running: [], waiting: 'x', opened: null }, ...more }) as unknown as TaskStatus
const lock = (command: string, pid: number) => ({ lock: command, command, pid })

// A pull request asked for while the run reviews and an edit is made in the chat.
const waiting = card({ running: [lock('pr', 20), lock('run', 10)], working: reviews(10), drafting: held('pr-now', 20),
  entries: [entry('w-pr', 'running.pr', 20, { command: 'pr', holds: { 'conversation:pr': 'turn' }, waits: EDITS, working: held('pr-now', 20) }), run, edit] })

describe('a pull request that waits beside a fix and reviews', () => {
  it('leaves what is at work in sight: the run with its reviews leads, the edit has its row', () => {
    const v = nextView(waiting)
    expect(v.says).toBe('Building. Nothing needed from you.')
    expect(v.working).toMatchObject({ command: 'run', step: 3 })
    expect(batchWords(v.working!)).toBe('6 of 10 reviews done')
    expect(v.leads).toBe('w-run')
    expect(workRows(waiting, v.leads ?? true).entries.map((e) => [e.id, workLine(e)])).toEqual([['w-edit', 'Making edits in the chat'], ['w-pr', 'Opening the pull request']])
  })

  it('has no step, no count and no clock anywhere on the card', () => {
    const pr = waiting.entries!.find((e) => e.id === 'w-pr')!
    expect(waitOf(pr)).toEqual(EDITS)
    expect(toWorking(pr.working)).toBeNull()
    expect(besideWork(waiting)).toBeNull()
    expect(nextView(waiting).notes).toEqual([])
  })

  it('names the fixes being made when nothing else runs, and the wait alone when nothing shows at work', () => {
    const fix = working('fix', 5, { of: 2, label: 'Make the fixes', steps: ['Make the fixes', 'Check them'] })
    const alone = { ...waiting, running: [lock('pr', 20)], working: fix, entries: waiting.entries!.filter((e) => e.id !== 'w-run') }
    const v = nextView(alone)
    expect(v.says).toBe('Making the fixes. Nothing needed from you.')
    expect(v.working?.command).toBe('fix')
    // The sentence is the edit's own; the pull request's row stays.
    expect(workRows(alone, v.leads ?? true).entries.map((e) => e.id)).toEqual(['w-pr'])
    const only = { ...alone, working: null, entries: alone.entries.filter((e) => e.id === 'w-pr') }
    const w = nextView(only)
    expect([w.says, w.working, w.leads, w.secondary]).toEqual(['Opening the pull request. Nothing needed from you.', null, 'w-pr', null])
    expect(workRows(only, w.leads!).entries.map((e) => e.id)).toEqual(['w-pr'])
  })

  it('once the edit ends, shows the pull request’s own steps from their start, and the run keeps its row', () => {
    const now = { ...waiting, drafting: working('pr-now', 20), entries: [entry('w-pr', 'running.pr', 20, { command: 'pr', working: working('pr-now', 20) }), run] }
    const v = nextView(now)
    expect(v.says).toBe('Opening the pull request. Nothing needed from you.')
    expect(v.working).toMatchObject({ command: 'pr-now', step: 1, of: 3, started: AT })
    expect(v.leads).toBe('w-pr')
    expect(workRows(now, v.leads!).entries.map((e) => e.id)).toEqual(['w-run'])
    // Kept only with its own entry, when the card's two progress files are other work's.
    expect(nextView({ ...now, drafting: null }).working).toMatchObject({ command: 'pr-now', step: 1 })
  })

  it('reads the same from an engine that wrote its first step as it was asked for', () => {
    const early = { ...waiting, drafting: working('pr-now', 20), entries: waiting.entries!.map((e) => (e.id === 'w-pr' ? { ...e, working: working('pr-now', 20) } : e)) }
    const s = withWaits(early)
    expect([toWorking(s.drafting), besideWork(s)]).toEqual([null, null])
    expect(toWorking(s.entries![0].working)).toBeNull()
    expect(nextView(s)).toEqual(nextView(waiting))
    // What is at work is left as it is, and a card where nothing waits is the same object.
    expect(toWorking(s.working)).toMatchObject({ command: 'run' })
    const none = { ...waiting, entries: [run] }
    expect(withWaits(none)).toBe(none)
  })
})

describe('every command that waits its turn', () => {
  it.each([['finish', 'running.finish'], ['followup', 'running.followup'], ['run', 'running.run'], ['test', 'running.test']])('%s: named with no step, its row with what it waits for', (command, code) => {
    const s = withWaits(card({ running: [lock(command, 40)], working: working(command, 40), entries: [entry('w-1', code, 40, { command, waits: EDITS }), edit] }))
    const v = nextView(s, { canStop: true })
    expect([v.says, v.working, v.secondary]).toEqual(['Making edits in the chat. Nothing needed from you.', null, null])
    expect(workRows(s, v.leads!).entries.map((e) => e.id)).toEqual(['w-1'])
  })

  it('goes after the ones at work, and is at work itself while any part of it is', () => {
    const s = card({ running: [lock('finish', 40), lock('run', 10)], entries: [entry('w-1', 'running.finish', 40, { waits: EDITS }), run] })
    expect(runsInTurn(s).map((r) => r.command)).toEqual(['run', 'finish'])
    const beside = card({ running: [lock('run', 10)], entries: [run, entry('w-before', 'running.run.before', 10, { waits: EDITS })] })
    expect(waitingRun(beside, { command: 'run', pid: 10 })).toBeNull()
    expect(testEntry({ entries: [entry('w-t', 'running.test', 50, { waits: EDITS })] })).toBeNull()
  })

  it('a reply in a chat is listed only while the card’s own work waits behind it', () => {
    expect(workRows({ entries: [run, edit] }, true).entries).toEqual([])
    expect(workRows({ entries: [run, edit, entry('w-3', 'running.thread', 61, { waits: EDITS })] }, true).entries).toEqual([])
    expect(workRows({ entries: [run, { ...edit, holds: {} }, entry('w-2', 'running.test', 60, { waits: { ...EDITS, res: 'app' } })] }, true).entries.map(workLine)).toEqual(['Answering in the chat', 'Testing it'])
  })
})
