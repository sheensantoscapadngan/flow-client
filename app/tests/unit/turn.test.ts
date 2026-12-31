// A card that waits its turn (design.md section 55): a machine works on so many changes at a time, and a build or a
// review asked for beyond that waits in line and starts by itself. Its panel says where it stands and offers the two
// ways out (Build next, Take out of line); its tile says its place, never Running, and never Needs you; what needs the
// person meanwhile still leads. A wait is never a step or a clock.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { savedLine } from '@shared/intent'
import { summarize } from '@shared/logic'
import { placeWords, reasonLine, waitingLine, waitLine } from '@shared/reasons'
import { reviewView } from '@shared/review'
import { underWayCount } from '@shared/running'
import { nextView, reviewNextView, waitsOnYou } from '@shared/stages'
import { turnBadge, turnWait, withTurnFirst } from '@shared/turn'
import type { TaskStatus } from '@shared/types'

const FIX = join(__dirname, '..', '..', 'fixtures')
const status = (name: string): TaskStatus => JSON.parse(readFileSync(join(FIX, 'status', `${name}.json`), 'utf8'))

/** A change whose plan is approved, its build saved by the card's owner and waiting its turn. */
const waiting = (n: number | null, more: Partial<TaskStatus> = {}): TaskStatus => ({
  ...status('3-approved'), next: { action: 'run', why: '', state: 'running' }, line: { asked: 1 }, entries: [],
  intents: [{ id: 'i-1', kind: 'start.run', args: {}, by: 'flow', state: 'saved', waits: { res: 'turn', behind: null, n, of: 3 },
    reason: { code: 'wait.turn', fields: { n, of: 3 } } }],
  ...more
})

describe('a place in line', () => {
  it('is said in words', () => {
    expect([1, 2, 3, 4, 11, 12, 13, 21, 22, 101].map(placeWords)).toEqual(['next in line', '2nd in line', '3rd in line', '4th in line',
      '11th in line', '12th in line', '13th in line', '21st in line', '22nd in line', '101st in line'])
    expect([0, -1, 1.5, null, undefined, '2'].map(placeWords)).toEqual(['', '', '', '', '', ''])
  })

  it('is what a request waiting its turn says, with no time and no work it waits behind', () => {
    expect(reasonLine({ code: 'wait.turn', fields: { n: 2, of: 3 } })).toBe('Waiting its turn, 2nd in line.')
    expect(reasonLine({ code: 'wait.turn', fields: {} })).toBe('Waiting its turn.')
    expect(waitLine({ res: 'turn', n: 1 })).toBe('Waiting its turn, next in line.')
    expect(waitingLine({ res: 'turn', n: 3 })).toBe('Waiting its turn, 3rd in line')
    // A test pass waiting for a slot of its app's stack waits behind no one piece of work either.
    expect(waitingLine({ res: 'slot', what: {}, eta_s: null })).toBe('Waiting for a free slot to start the app')
    expect(savedLine('start.run', { res: 'turn', n: 2 })).toBe('Starting the build · Waiting its turn, 2nd in line.')
  })
})

describe('a change whose build waits its turn', () => {
  it('says where it stands and why, and offers Build next and Take out of line', () => {
    const v = nextView(waiting(2))
    expect(v.state).toBe('running')
    expect(v.says).toBe('Waiting its turn: 2nd in line.')
    expect(v.notes.map((n) => n.text)).toEqual(['Its machine works on 3 changes at a time. The build starts by itself when one of them is done or needs you.'])
    expect(v.primary).toEqual({ kind: 'line', label: 'Build next', go: 'first' })
    expect(v.secondary).toEqual({ kind: 'line', label: 'Take out of line', go: 'leave', intent: 'i-1', entry: null })
    // Nothing runs: no step, no clock, and the request is not listed a second time under the panel.
    expect(v.working).toBeNull()
    expect(v.turn).toMatchObject({ intent: 'i-1', n: 2, of: 3 })
  })

  it('offers no Build next once it is next in line', () => {
    const v = nextView(waiting(1))
    expect(v.says).toBe('Waiting its turn: next in line.')
    expect(v.primary).toBeNull()
    expect(v.secondary).toMatchObject({ go: 'leave' })
  })

  it('is next in line from the click on Build next', () => {
    const s = withTurnFirst(waiting(3))
    expect(nextView(s).says).toBe('Waiting its turn: next in line.')
    // A status that already says so is left as it is: the click's overlay goes once Flow's own read shows it.
    expect(withTurnFirst(s)).toBe(s)
  })

  it('says it waits before its owner has saved the build, with nothing to click yet', () => {
    const v = nextView(waiting(null, { intents: [] }))
    expect(v.says).toBe('Waiting its turn.')
    expect(v.notes.map((n) => n.text)).toEqual(['The build starts by itself when a change ahead of it is done or needs you.'])
    expect(v.primary).toBeNull()
    expect(v.secondary).toBeNull()
  })

  it('lets what needs the person lead, the build keeping its own row', () => {
    const s = waiting(2, { needs_you: [{ code: 'open_decisions', title: 'A decision is open', detail: '', action: 'discuss' }] })
    const v = nextView(s)
    expect(v.state).toBe('needs_you')
    expect(v.says).not.toContain('turn')
    // Its row under the panel then says it waits, with Cancel (components/Next.tsx WorkList).
    expect(v.turn).toBeUndefined()
  })

  it('shows its place on its tile, never Running and never Needs you', () => {
    const t = summarize(waiting(2))!
    expect(t.line).toEqual({ n: 2, of: 3 })
    expect(turnBadge(t.line)).toBe('2nd in line')
    expect(turnBadge(summarize(waiting(1))!.line)).toBe('Next in line')
    expect(turnBadge(summarize(waiting(null, { intents: [] }))!.line)).toBe('In line')
    expect(waitsOnYou(t)).toBe(false)
    // Nor is it counted among the cards at work (the sidebar's working mark): nothing runs for it.
    expect(underWayCount([t, summarize(status('4-building'))!])).toBe(1)
    expect(turnBadge(summarize(status('4-building'))!.line)).toBeNull()
  })

  it('is not what the card says while other work of the card runs', () => {
    const s = waiting(2, { entries: [{ id: 'e-1', what: { code: 'running.test' }, pid: 7, by: 'you' }], running: [{ lock: 'test', command: 'test', pid: 7 }] })
    expect(turnWait(s)).toBeNull()
    expect(nextView(s).turn).toBeUndefined()
  })
})

describe('work that waits its turn where it was started', () => {
  it('is a review’s panel too, with Review next, and stopping it takes it out of the line', () => {
    const s: TaskStatus = { task: { name: 'review-pr-7', kind: 'review', title: 'A pull request', branch: 'b', worktree: '/w/acme' }, phase: 'reviewing',
      next: { action: 'wait', why: '', state: 'running' }, running: [{ lock: 'run', command: 'review', pid: 9 }],
      entries: [{ id: 'e-9', what: { code: 'running.review' }, pid: 9, by: 'you', command: 'review', waits: { res: 'turn', behind: null, n: 2, of: 3 } }] } as TaskStatus
    const v = reviewNextView(s, reviewView(s))
    expect(v.says).toBe('Waiting its turn: 2nd in line.')
    expect(v.notes.map((n) => n.text)).toEqual(['Its machine works on 3 changes at a time. The review starts by itself when one of them is done or needs you.'])
    expect(v.primary).toEqual({ kind: 'line', label: 'Review next', go: 'first' })
    expect(v.secondary).toEqual({ kind: 'line', label: 'Take out of line', go: 'leave', intent: null, entry: 'e-9' })
  })
})
