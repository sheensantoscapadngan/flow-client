// The last attempt that did not finish (shared/attempt.ts), and where it shows: the Next panel's quiet lines on a
// change and on a review, the board's counts, and the progress a stopped command leaves.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { lastLine, resumedLine, resumeLine, toLast } from '@shared/attempt'
import { workingNow } from '@shared/fleet'
import { summarize } from '@shared/logic'
import { active, toWorking } from '@shared/progress'
import { reviewView } from '@shared/review'
import { nextView, reviewNextView } from '@shared/stages'
import type { TaskStatus } from '@shared/types'
import { DemoStopped } from '../../src/main/fixtures-stopped'

const FIX = join(__dirname, '..', '..', 'fixtures')
const status = (name: string, dir = 'status'): TaskStatus => JSON.parse(readFileSync(join(FIX, dir, `${name}.json`), 'utf8'))
const KEPT = { mode: 'carry_on', done: 6, of: 10, unit: 'reviews' }
const last = (over: object = {}) => ({ command: 'review', why: 'you', error: null, at: '2026-12-17T10:27:00+00:00', ran_s: 720, log: 'logs/app-review-20261217-101500.log', resume: KEPT, start_over: '--force', ...over })
/** A command's progress as the engine leaves it once it stopped; `chosen` when the person stopped it. */
const stoppedWork = (command: string, chosen: boolean) => ({ command, phase: 'reviews', step: 1, of: 3, label: 'Review it', state: 'stopped', ...(chosen ? { chosen: { by: 'you', at: '2026-12-17T10:27:00+00:00' } } : {}) })

describe('the last attempt', () => {
  it('reads the engine\'s fact, and nothing that is not one', () => {
    expect(toLast(last())).toEqual({ command: 'review', why: 'you', error: null, ran: 720, log: 'logs/app-review-20261217-101500.log', resume: KEPT, startOver: '--force' })
    expect(toLast(null)).toBeNull()
    expect(toLast({ command: 'review', why: 'guessed' })).toBeNull()
    expect(toLast(last({ resume: { mode: 'carry_on' }, start_over: null, log: null }))).toMatchObject({ resume: { mode: 'carry_on' }, startOver: null, log: null })
  })

  it('says what became of it in one line, by who ended it', () => {
    expect(lastLine(toLast(last())!)).toBe('You stopped the last review after 12 min')
    expect(lastLine(toLast(last({ ran_s: null }))!)).toBe('You stopped the last review')
    expect(lastLine(toLast(last({ command: 'test', why: 'failed', error: 'the tester wrote no report' }))!)).toBe('The last test pass failed: the tester wrote no report')
    expect(lastLine(toLast(last({ command: 'run', why: 'interrupted' }))!)).toBe('The last build stopped before finishing')
    expect(lastLine(toLast(last({ command: 'finish' }))!)).toBe('You stopped the final checks after 12 min')
    // A command the app has no words for is never shown by its key.
    expect(lastLine(toLast(last({ command: 'frobnicate', ran_s: 5 }))!)).toBe('You stopped the last run after 5 s')
  })

  it('says what starting again keeps, before it starts and while it runs', () => {
    expect(resumeLine(KEPT as never)).toBe('6 of 10 reviews were done')
    expect(resumedLine(KEPT as never)).toBe('Carrying on: 6 of 10 reviews were done')
    expect(resumedLine({ mode: 'carry_on', done: 1, of: 1, unit: 'tests' })).toBe('Carrying on: 1 of 1 test was done')
    expect(resumeLine({ mode: 'carry_on' })).toBe('It carries on from where it stopped')
    expect(resumedLine({ mode: 'carry_on' })).toBe('Carrying on from where it stopped')
    expect(resumeLine({ mode: 'again' })).toBe('Starting it again starts from the beginning')
    expect(resumedLine({ mode: 'again' })).toBe('Starting again from the beginning')
  })
})

describe('a stop the person chose, on the card', () => {
  const built = status('6-ready-to-test')
  // The engine's status after the person stopped final checks: no stop, the ordinary step, and the attempt as a fact.
  const chosen = { ...built, running: [], working: stoppedWork('finish', true),
    next: { ...built.next!, state: 'ready', stopped: null, last: last({ command: 'finish', resume: { mode: 'again' }, start_over: null }) } } as TaskStatus
  const ordinary = nextView({ ...built, working: null } as TaskStatus)

  it('the Next panel offers the ordinary next step again, with no alert', () => {
    const v = nextView(chosen)
    expect(v.state).toBe('ready')
    expect({ says: v.says, primary: v.primary, secondary: v.secondary }).toEqual({ says: ordinary.says, primary: ordinary.primary, secondary: ordinary.secondary })
    expect(v.working).toBeNull()
    expect(v.fix).toBeUndefined()
  })

  it('one quiet line says what became of the attempt, opening its log; another says what starting again does', () => {
    const notes = nextView(chosen).notes.slice(ordinary.notes.length)
    expect(notes).toEqual([
      { text: 'You stopped the final checks after 12 min', act: { kind: 'attempt', label: 'See what it did', log: 'logs/app-review-20261217-101500.log' } },
      { text: 'Starting it again starts from the beginning', act: { kind: 'again', label: 'Start again', action: 'finish', args: [] } }
    ])
    expect(notes.some((n) => n.needs)).toBe(false)
    // Where it carries on: Carry on, with Start over beside it.
    const carries = nextView({ ...chosen, next: { ...chosen.next!, last: last({ command: 'test', start_over: '--again', resume: { mode: 'carry_on', done: 3, of: 8, unit: 'tests' }, log: null }) } } as TaskStatus)
    expect(carries.notes.slice(ordinary.notes.length)).toEqual([
      { text: 'You stopped the last test pass after 12 min' },
      { text: '3 of 8 tests were done', act: { kind: 'again', label: 'Carry on', action: 'test', args: [] }, second: { kind: 'again', label: 'Start over', action: 'test', args: ['--again'] } }
    ])
  })

  it('a failed or interrupted attempt the card no longer alerts on has the same line', () => {
    const failed = nextView({ ...chosen, next: { ...chosen.next!, last: last({ command: 'doc', why: 'failed', error: "The walkthrough's outline could not be written.", resume: { mode: 'again' }, start_over: null }) } } as TaskStatus)
    expect(failed.state).toBe('ready')
    expect(failed.notes.at(-2)?.text).toBe("The last update of the walkthrough failed: the walkthrough's outline could not be written")
  })

  it('a stop nobody chose keeps the alert, its reason and Try again, and says it once', () => {
    const s = { ...built, running: [], working: stoppedWork('finish', false),
      next: { ...built.next!, state: 'stopped', stopped: { command: 'finish', why: 'interrupted', error: null, action: 'finish' }, last: null } } as TaskStatus
    expect(nextView(s)).toMatchObject({ state: 'stopped', says: 'Final checks stopped before finishing.', primary: { kind: 'action', label: 'Try again', action: 'finish' }, notes: [] })
    // Even with an earlier attempt of another command on record, the alert stands alone.
    expect(nextView({ ...s, next: { ...s.next!, last: last() } } as TaskStatus).notes).toEqual([])
  })

  it('started again, the run says what it keeps of the attempt before', () => {
    const running = { ...built, running: [{ lock: 'run', command: 'test', pid: 7 }], next: { ...built.next!, state: 'running', stopped: null, last: null },
      working: { command: 'test', phase: 'test', step: 1, of: 1, label: 'Try it end to end', state: 'running', resumed: { mode: 'carry_on', done: 3, of: 8, unit: 'tests' } } } as TaskStatus
    expect(nextView(running)).toMatchObject({ state: 'running', notes: [{ text: 'Carrying on: 3 of 8 tests were done' }] })
    const over = { ...running, working: { ...(running.working as object), resumed: { mode: 'again' } } } as TaskStatus
    expect(nextView(over).notes).toEqual([{ text: 'Starting again from the beginning' }])
    const fresh = { ...running, working: { ...(running.working as object), resumed: undefined } } as TaskStatus
    expect(nextView(fresh).notes).toEqual([])
  })

  it('the card and the board do not count it as needing the person or as working', () => {
    const w = toWorking(chosen.working)!
    expect(w.state).toBe('cancelled')
    expect(active(w)).toBe(false)
    const tile = summarize(chosen)!
    expect(tile.needsYou).toBe(summarize({ ...built, working: null } as TaskStatus)!.needsYou)
    expect(workingNow(tile)).toBe(false)
    // A stop nobody chose still shows as stopped work.
    expect(toWorking(stoppedWork('finish', false))!.state).toBe('stopped')
    expect(active(toWorking(stoppedWork('finish', false)))).toBe(true)
  })
})

describe('a stop the person chose, on a review', () => {
  const demo = () => {
    process.env.FLOW_APP_DEMO_REVIEW_RUNNING = 'review-fix-average'
    try {
      return new DemoStopped()
    } finally {
      delete process.env.FLOW_APP_DEMO_REVIEW_RUNNING
    }
  }
  const base = status('3-triage', 'review/status')
  const view = (s: TaskStatus) => reviewNextView(s, reviewView(s), { canStop: true })

  it('running, stopped by the person, then carried on: the panel at each', () => {
    const d = demo()
    const ordinary = view(base)
    expect(view(d.over('review-fix-average', base))).toMatchObject({ state: 'running', secondary: { kind: 'stop' }, notes: [] })
    expect(d.stop('review-fix-average')).toBe(true)
    const stopped = view(d.over('review-fix-average', base))
    expect({ state: stopped.state, says: stopped.says, primary: stopped.primary }).toEqual({ state: ordinary.state, says: ordinary.says, primary: ordinary.primary })
    expect(stopped.notes.slice(ordinary.notes.length)).toEqual([
      { text: 'You stopped the last review after 12 min', act: { kind: 'attempt', label: 'See what it did', log: 'logs/app-review-20261217-101500.log' } },
      { text: '6 of 10 reviews were done', act: { kind: 'again', label: 'Carry on', action: 'review', args: [] }, second: { kind: 'again', label: 'Start over', action: 'review', args: ['--force'] } }
    ])
    expect(d.again('review-fix-average', false, 10)).toBe(true)
    expect(view(d.over('review-fix-average', base)).notes).toEqual([{ text: 'Carrying on: 6 of 10 reviews were done' }])
  })

  it('stopped on its first run, the review is the ordinary next step: no word of failure, the quiet line under it', () => {
    const first = status('1-reviewing', 'review/status')
    const d = demo()
    d.stop('review-fix-average')
    const stopped = { ...d.over('review-fix-average', first), owes: { reviews: ['security', 'impact', 'usability', 'writing'], reviews_changed: false, test: null, scopes: { all: 0, failing: [], unseen: [] } } } as TaskStatus
    const v = view(stopped)
    if (reviewView(stopped).stage !== 'reviewing') throw new Error('the fixture no longer reads as a review at its first step')
    expect({ state: v.state, says: v.says, primary: v.primary }).toEqual({ state: 'needs_you', says: "Flow's review isn't finished yet.", primary: { kind: 'action', label: 'Review again', action: 'review' } })
    expect(v.says).not.toContain("didn't finish")
    expect(v.notes.map((n) => n.text)).toEqual(['You stopped the last review after 12 min', '6 of 10 reviews were done'])
    // An attempt nobody stopped that the card no longer alerts on did not finish, and says so.
    const failed = { ...stopped, working: null, next: { ...stopped.next!, last: { ...(stopped.next!.last as object), why: 'interrupted' } } } as TaskStatus
    expect(view(failed).says).toBe("Flow's review didn't finish.")
  })

  it('a follow-up round the person stopped says what starting it again keeps, with no Start over of its own', () => {
    const d = demo()
    d.stop('review-fix-average')
    const s = d.over('review-fix-average', base)
    const round = { ...s, next: { ...s.next!, last: { ...(s.next!.last as object), command: 'followup', resume: { mode: 'carry_on', done: 3, of: 4, unit: 'reviews' }, start_over: null } } } as TaskStatus
    expect(view(round).notes.slice(view(base).notes.length)).toEqual([
      { text: 'You stopped the last check of the new commits after 12 min', act: { kind: 'attempt', label: 'See what it did', log: 'logs/app-review-20261217-101500.log' } },
      { text: '3 of 4 reviews were done', act: { kind: 'again', label: 'Carry on', action: 'followup', args: [] } }
    ])
  })

  it('Start over says it starts from the beginning', () => {
    const d = demo()
    d.stop('review-fix-average')
    d.again('review-fix-average', true, 10)
    expect(view(d.over('review-fix-average', base)).notes).toEqual([{ text: 'Starting again from the beginning' }])
  })
})
