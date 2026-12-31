import { describe, expect, it } from 'vitest'
import { active, commandWords, duration, fraction, furthest, insideList, insideWords, lateLine, progressLine, retestWords, stepList, timeLeft, timing, toWorking, whenWords } from '../../src/shared/progress'
import { primaryAction } from '../../src/shared/logic'
import { toGlance, toInboxPr } from '../../src/shared/inbox'
import { toAppLine } from '../../src/main/preview'
import type { TaskStatus } from '../../src/shared/types'

const local = (ms: number) => {
  const d = new Date(ms)
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`
}
const NOW = new Date(2026, 11, 13, 10, 0, 0).getTime()
const ago = (s: number) => local(NOW - s * 1000)
const raw = (over: Record<string, unknown> = {}) => ({
  command: 'finish', phase: 'verify', step: 2, of: 3, label: 'Check what changed',
  steps: ['Run the tests again', 'Check what changed', 'Write the PR description'], count: null,
  started: ago(60), command_started: ago(400), estimate_s: 300, later_s: 180, took: [340],
  last_output: ago(5), pid: 42, state: 'running', ...over
})
const w = (over: Record<string, unknown> = {}) => toWorking(raw(over))!

describe('reading progress', () => {
  it('reads the engine shape, and nothing else', () => {
    expect(w()).toMatchObject({ command: 'finish', step: 2, of: 3, estimate: 300, later: 180, took: [340], state: 'running' })
    expect(toWorking(null)).toBeNull()
    expect(toWorking({ command: 'finish' })).toBeNull()
    expect(toWorking(raw({ state: 'weird' }))!.state).toBe('running')
    expect(active(w())).toBe(true)
    expect(active(w({ state: 'stalled' }))).toBe(true)
    expect(active(w({ state: 'done' }))).toBe(false)
    expect(active(null)).toBe(false)
  })
})

describe('time left', () => {
  it('counts down between polls from the step estimate and the steps after it', () => {
    expect(timing(w(), NOW)).toMatchObject({ took: 60, left: 240 + 180, over: false, idle: 5 })
    expect(timing(w(), NOW + 120_000).left).toBe(120 + 180)
  })
  it('reads a time from another machine by its offset, and a fraction as the second', () => {
    const utc = (s: number) => `${new Date(NOW - s * 1000).toISOString().slice(0, 19)}+00:00`
    expect(timing(w({ started: utc(60), last_output: utc(5) }), NOW)).toMatchObject({ took: 60, idle: 5 })
    expect(timing(w({ started: `${ago(60)}.123456` }), NOW).took).toBe(60)
  })
  it('a step on a machine at UTC, the app at UTC+8: 13 minutes reads as 13 min, and old naive times as before', () => {
    const zone = process.env.TZ
    process.env.TZ = 'Asia/Singapore'
    try {
      // The engine on the machine writes the offset itself (lib/flowprogress.py stamp): 05:00 there is 13:00 here.
      const now = Date.UTC(2026, 11, 18, 5, 13, 0)
      const there = w({ started: '2026-12-18T05:00:00+00:00', last_output: '2026-12-18T05:12:40+00:00', estimate_s: 900 })
      expect(timing(there, now)).toMatchObject({ took: 780, idle: 20 })
      expect(stepList(there, now)[1].took).toBe(780)
      expect(duration(stepList(there, now)[1].took!)).toBe('13 min')
      // The same moment written here, by an engine on this Mac, with this Mac's offset.
      expect(timing(w({ started: '2026-12-18T13:00:00+08:00' }), now).took).toBe(780)
      // An older engine's naive time is this Mac's local time, as before (13:00 here is 05:00 UTC).
      expect(timing(w({ started: '2026-12-18T13:00:00' }), now).took).toBe(780)
      // What the report showed: a naive time from the UTC machine read as this Mac's, eight hours off.
      expect(duration(timing(w({ started: '2026-12-18T05:00:00' }), now).took)).toBe('8 h 13 min')
    } finally {
      if (zone === undefined) delete process.env.TZ
      else process.env.TZ = zone
    }
  })
  it('says longer than usual once the step runs past its estimate, with no fake precision', () => {
    expect(timing(w({ started: ago(400) }), NOW)).toMatchObject({ over: true, left: 180 })
    expect(whenWords(w({ started: ago(400) }), NOW)).toBe('longer than usual')
    expect(whenWords(w({ estimate_s: null }), NOW)).toBe('')
  })
  it('far past its usual time (the engine\'s late, never guessed): much longer than usual, with a line to stop it', () => {
    const late = w({ started: ago(4 * 3600 + 35 * 60), late: true, usual_s: 300, estimate_known: true })
    expect(whenWords(late, NOW)).toBe('much longer than usual')
    expect(lateLine(late)).toBe('Still running, much longer than usual (usually about 5 min). You can let it finish or stop it.')
    // Three times over, but the engine did not call it late: only longer than usual, and no line.
    expect(whenWords(w({ started: ago(1200) }), NOW)).toBe('longer than usual')
    expect(lateLine(w({ started: ago(1200) }))).toBeNull()
    // Nothing to go by yet (Flow's own default): than expected, not than usual.
    const guessed = w({ started: ago(4 * 3600), late: true, usual_s: 300, estimate_known: false })
    expect(whenWords(guessed, NOW)).toBe('much longer than expected')
    expect(lateLine(guessed)).toBe('Still running, much longer than expected (expected about 5 min). You can let it finish or stop it.')
    expect(whenWords(w({ started: ago(400), estimate_known: false }), NOW)).toBe('longer than expected')
    // Stalled says so itself; an older engine without the field reads as before.
    expect(lateLine(w({ state: 'stalled', late: true, usual_s: 300 }))).toBeNull()
    expect(w({ late: 'yes' }).late).toBeUndefined()
  })
  it('rounds to plain words', () => {
    expect(timeLeft(30)).toBe('less than a minute left')
    expect(timeLeft(4 * 60 + 10)).toBe('about 4 min left')
    expect(timeLeft(80 * 60)).toBe('about 1 h 20 min left')
    expect(timeLeft(120 * 60)).toBe('about 2 h left')
    expect(duration(40)).toBe('40 s')
    expect(duration(0.2)).toBe('under a second')
    expect(duration(6 * 60)).toBe('6 min')
    expect(duration(65 * 60)).toBe('1 h 5 min')
  })
})

describe('stalled and stopped', () => {
  it('says so plainly', () => {
    expect(whenWords(w({ state: 'stalled', last_output: ago(360) }), NOW)).toBe('No output for 6 min, still running')
    expect(whenWords(w({ state: 'stopped' }), NOW)).toBe('Stopped before it finished')
    expect(progressLine(w({ state: 'stalled', last_output: ago(360) }), NOW)).toBe('Final checks · 2 of 3: check what changed · No output for 6 min, still running')
  })
})

describe('the line and the bar', () => {
  it('says the command, the step and the time left in one line', () => {
    expect(progressLine(w(), NOW)).toBe('Final checks · 2 of 3: check what changed · about 7 min left')
    expect(progressLine(w({ command: 'run', phase: 'reviews', step: 3, of: 5, label: 'Review it', count: { done: 6, of: 10, unit: 'reviews' } }), NOW))
      .toBe('Building · 3 of 5: review it (6 of 10 reviews) · about 7 min left')
    expect(progressLine(w({ command: 'machine-update', step: 1, of: 1, label: "Put this app's Flow there", estimate_s: null }), NOW))
      .toBe("Updating Flow · put this app's Flow there")
  })
  it('fills with the steps done, and this one by its count or its time', () => {
    expect(fraction(w(), NOW)).toBeCloseTo((1 + 60 / 300) / 3)
    expect(fraction(w({ count: { done: 5, of: 10, unit: 'reviews' } }), NOW)).toBeCloseTo(1.5 / 3)
    expect(fraction(w({ started: ago(9999) }), NOW)).toBeCloseTo((1 + 0.95) / 3)
    expect(fraction(w({ state: 'done' }), NOW)).toBe(1)
  })
  it('lists the steps with how long each took', () => {
    expect(stepList(w(), NOW)).toEqual([
      { label: 'Run the tests again', state: 'done', took: 340 },
      { label: 'Check what changed', state: 'current', took: 60 },
      { label: 'Write the PR description', state: 'next', took: null }
    ])
  })
  it('a build that lists four steps is drawn and counted as four: a step left out is no row, and never skipped', () => {
    // What the engine sends for a build whose lanes leave a step out (lib/flowprogress.py steps_for): the Quick
    // preset has no simplicity check, and Simplicity as the only lane has no reviews.
    const quick = ['Build it', 'Review it', 'Fix what the reviews found', 'Try it end to end']
    const build = (over: Record<string, unknown> = {}) => w({ command: 'run', phase: 'implement', step: 1, of: 4, label: quick[0], steps: quick,
      estimate_s: 1200, later_s: 600 + 900 + 900, took: [], ...over })
    expect(progressLine(build(), NOW)).toBe('Building · 1 of 4: build it · about 59 min left')
    expect(stepList(build(), NOW).map((s) => [s.label, s.state])).toEqual([
      ['Build it', 'current'], ['Review it', 'next'], ['Fix what the reviews found', 'next'], ['Try it end to end', 'next']])
    expect(stepList(build(), NOW).some((s) => s.state === 'skipped' || s.why)).toBe(false)
    expect(fraction(build(), NOW)).toBeCloseTo((60 / 1200) / 4)
    const reviewing = build({ phase: 'reviews', step: 2, label: quick[1], estimate_s: 600, later_s: 1800, took: [900], count: { done: 1, of: 2, unit: 'reviews' } })
    expect(fraction(reviewing, NOW)).toBeCloseTo(1.5 / 4)
    expect(stepList(reviewing, NOW).map((s) => s.state)).toEqual(['done', 'current', 'next', 'next'])
    const ended = build({ phase: 'test', step: 4, label: quick[3], took: [900, 500, 700], state: 'done' })
    expect(fraction(ended, NOW)).toBe(1)
    expect(stepList(ended, NOW).map((s) => s.state)).toEqual(['done', 'done', 'done', 'done'])
    const simple = ['Build it', 'Check it is as simple as it can be', 'Fix what the reviews found', 'Try it end to end']
    const again = build({ phase: 'simplicity', step: 2, label: simple[1], steps: simple, took: [900],
      round: { kind: 'build', n: 2, of: 3, why: 'simplicity', doing: 'checking', started: ago(30), estimate_s: 300 } })
    expect(stepList(again, NOW).map((s) => s.label)).toEqual(['Build it', 'Check it is as simple as it can be · attempt 2', 'Fix what the reviews found', 'Try it end to end'])
  })
  it('a step the command did not do is skipped with its reason, wherever the command is, and never done', () => {
    const why = 'tester isn’t a member of this repository, so Flow hasn’t run their code.'
    const steps = ['Check your comments', 'Review the new commits', 'Confirm findings', 'Update the walkthrough', 'Try it end to end', 'Check the walkthrough']
    const round = (over: Record<string, unknown> = {}) => w({ command: 'followup', phase: 'doc-check', step: 6, of: 6, label: steps[5], steps, took: [200, 300, 90, 120, 0], skipped: [{ step: 5, why }], ...over })
    expect(stepList(round(), NOW).map((s) => [s.label, s.state])).toEqual([
      ['Check your comments', 'done'], ['Review the new commits', 'done'], ['Confirm findings', 'done'], ['Update the walkthrough', 'done'],
      ['Try it end to end', 'skipped'], ['Check the walkthrough', 'current']])
    expect(stepList(round(), NOW)[4]).toEqual({ label: 'Try it end to end', state: 'skipped', took: null, why })
    expect(stepList(round({ state: 'done' }), NOW)[4].state).toBe('skipped')
    // Skipped before the command gets there: still skipped, never waiting.
    expect(stepList(round({ step: 2, label: steps[1], took: [200] }), NOW).map((s) => s.state)).toEqual(['done', 'current', 'next', 'next', 'skipped', 'next'])
    expect(w().skipped).toEqual([])
    expect(w({ skipped: [{ step: 2 }, 'x', { step: 'a', why: 'b' }] }).skipped).toEqual([])
    expect(commandWords('run-code')).toBe('Trying their code end to end')
  })
  it('gives no time left on a guess: an estimate with no earlier run to go by, here or in a later step', () => {
    expect(whenWords(w(), NOW)).toBe('about 7 min left')
    expect(whenWords(w({ estimate_known: true, later_known: true }), NOW)).toBe('about 7 min left')
    expect(whenWords(w({ estimate_known: false }), NOW)).toBe('')
    expect(whenWords(w({ estimate_known: true, later_known: false }), NOW)).toBe('')
    expect(progressLine(w({ estimate_known: false }), NOW)).toBe('Final checks · 2 of 3: check what changed')
    // Past a guessed estimate it still says so, as "expected", never "usual".
    expect(whenWords(w({ started: ago(400), estimate_known: false }), NOW)).toBe('longer than expected')
  })
  it('the Dock shows the furthest along of the running ones, and nothing when none runs', () => {
    expect(furthest([w(), w({ step: 3 }), w({ step: 3, state: 'stopped' }), null], NOW)).toBeCloseTo((2 + 60 / 300) / 3)
    expect(furthest([w({ state: 'done' }), undefined], NOW)).toBeNull()
  })
})

describe('inside a step', () => {
  const lane = (name: string, state: string, more: Record<string, unknown> = {}) => ({ id: `review-${name.toLowerCase()}`, name, state, ...more })
  const reviews = (items: Record<string, unknown>[]) => w({ command: 'review', phase: 'reviews', step: 1, of: 3, label: 'Review it',
    steps: ['Review it', 'Try it end to end', 'Write the walkthrough'], count: { done: 1, of: 4, unit: 'reviews' }, detail: { unit: 'reviews', items } })
  const scenario = (id: string, name: string | null, state: string) => ({ id, name, state })
  const testing = (now: string, items: Record<string, unknown>[]) => w({ command: 'review', phase: 'test', step: 2, of: 3, label: 'Try it end to end',
    steps: ['Review it', 'Try it end to end', 'Write the walkthrough'], detail: { unit: 'scenarios', now, listed: items.length === 3, items } })

  it('the reviews: how many are done and which are still running, in place of a bare count', () => {
    const r = reviews([lane('Bugs', 'done', { took: 240 }), lane('Security', 'running', { started: ago(150) }), lane('Impact', 'running', { started: ago(30) }), lane('Writing', 'waiting')])
    expect(insideWords(r)).toBe('1 of 4 reviews done · security and impact still running')
    expect(progressLine(r, NOW, false)).toBe('1 of 3: review it · 1 of 4 reviews done · security and impact still running · about 7 min left')
    expect(insideList(r, NOW).map((i) => `${i.name}: ${i.words}`)).toEqual(['Bugs: done in 4 min', 'Security: running, 3 min so far', 'Impact: running, 30 s so far', 'Writing: waiting'])
    const slow = reviews([lane('Bugs', 'done', { took: 240 }), lane('Security', 'running', { started: ago(4 * 3600 + 35 * 60), late: true })])
    expect(insideList(slow, NOW)[1].words).toBe('running, 4 h 35 min so far · usually about 5 min')
    const many = reviews(['Security', 'Impact', 'Usability', 'Robustness', 'Conventions'].map((n) => lane(n, 'running')))
    expect(insideWords(many)).toBe('0 of 5 reviews done · security, impact and 3 more still running')
    expect(insideWords(reviews([lane('GDPR checks', 'running'), lane('Security', 'running')]))).toBe('0 of 2 reviews done · GDPR checks and security still running')
    expect(insideWords(reviews([lane('Bugs', 'done'), lane('Security', 'waiting')]))).toBe('1 of 2 reviews done · 1 waiting to start')
    expect(insideWords(reviews([lane('Bugs', 'done'), lane('Security', 'failed')]))).toBe('All 2 reviews done')
  })
  it('a lane that could not run here is said apart, with why; one on another tool than the rest says which', () => {
    const why = 'it needs a second AI tool, and none is set up here'
    const r = reviews([lane('Bugs', 'done', { took: 240, runner: 'codex' }), lane('Second look at bugs', 'skipped', { why }),
      lane('Security', 'running', { started: ago(150) })])
    expect(insideWords(r)).toBe('1 of 2 reviews done · security still running · second look at bugs not run')
    const list = insideList(r, NOW)
    expect(list[1]).toMatchObject({ name: 'Second look at bugs', state: 'skipped', words: 'not run', why })
    expect(list[0]).toMatchObject({ words: 'done in 4 min', why: null })
    expect(insideWords(reviews([lane('Bugs', 'done'), lane('Second look at bugs', 'skipped', { why })]))).toBe('All 1 review done · second look at bugs not run')
    // Both tools ran: the Second look's lane says it ran on the other one.
    const both = reviews([lane('Bugs', 'done', { took: 240, runner: 'codex' }), lane('Security', 'done', { took: 60, runner: 'codex' }),
      lane('Second look at bugs', 'done', { took: 180, runner: 'claude' })])
    expect(insideList(both, NOW).map((i) => i.words)).toEqual(['done in 4 min', 'done in 1 min', 'done in 3 min on Claude Code'])
  })

  it('a test pass: setting up, then the scenario being tried by name (N of M) and how the others went', () => {
    const plan = (states: string[]) => states.map((s, i) => scenario(`T${i + 1}`, ['Export members as CSV', 'Export with no members', 'Large export for acme'][i], s))
    expect(insideWords(testing('setup', plan(['waiting', 'waiting', 'waiting'])))).toBe('Setting up the app and its data')
    const going = testing('trying', plan(['pass', 'fail', 'trying']))
    expect(insideWords(going)).toBe('Trying “Large export for acme” (3 of 3) · 1 passed, 1 failed')
    expect(progressLine(going, NOW, false)).toBe('2 of 3: try it end to end · trying “Large export for acme” (3 of 3) · 1 passed, 1 failed · about 7 min left')
    expect(insideList(going).map((i) => `${i.name}: ${i.words}`)).toEqual(['Export members as CSV: passed', 'Export with no members: failed', 'Large export for acme: trying now'])
    expect(insideWords(testing('report', plan(['pass', 'needs-you', 'pass'])))).toBe('Writing up what it found · 2 passed, 1 needs you')
    expect(insideWords(testing('done', plan(['pass', 'pass', 'untestable'])))).toBe('Tried 3 scenarios · 2 passed, 1 skipped')
    // A PR's pass picks its scenarios as it goes: no "of", and one with no name goes by its id.
    expect(insideWords(testing('trying', [scenario('T1', 'Sign in', 'pass'), scenario('X1', null, 'trying')]))).toBe('Trying a test · 1 passed')
    expect(insideWords(testing('trying', [scenario('T1', 'Sign in', 'pass')]))).toBe('1 scenario tried so far · 1 passed')
  })

  it('a test pass past its setup that has named no scenario yet: trying them, and how recently it wrote anything', () => {
    const plan = ['Export members as CSV', 'Export with no members', 'Large export for acme'].map((n, i) => scenario(`T${i + 1}`, n, 'waiting'))
    const quiet = testing('trying', plan)
    expect(insideWords(quiet, NOW)).toBe('Trying the scenarios · last output 5 s ago')
    expect(progressLine(quiet, NOW, false)).toBe('2 of 3: try it end to end · trying the scenarios · last output 5 s ago · about 7 min left')
    expect(insideList(quiet).map((i) => i.words)).toEqual(['waiting', 'waiting', 'waiting'])
    // Stalled, the time part says so already; no output time known, the words alone.
    expect(insideWords({ ...quiet, state: 'stalled' }, NOW)).toBe('Trying the scenarios')
    expect(insideWords({ ...quiet, lastOutput: null }, NOW)).toBe('Trying the scenarios')
  })

  it('never shows a path on this machine, and reads nothing it does not know', () => {
    const named = toWorking(raw({ detail: { unit: 'scenarios', now: 'trying', items: [{ id: 'T1', name: 'Upload /Users/tester/shop/a.csv as acme', state: 'trying' }, { name: 'no id' }] } }))!
    expect(named.detail!.items).toEqual([{ id: 'T1', name: 'Upload as acme', state: 'trying', started: null, took: null }])
    expect(toWorking(raw({ detail: { unit: 'other', items: [] } }))!.detail).toBeNull()
    expect(w().detail).toBeNull()
    expect(insideWords(w())).toBeNull()
    expect(progressLine(w({ count: { done: 2, of: 8, unit: 'scenarios' } }), NOW)).toBe('Final checks · 2 of 3: check what changed (2 of 8 scenarios) · about 7 min left')
  })
})

describe('the home server’s own long work', () => {
  it('a clone counts in percent, and each command has its words', () => {
    expect(progressLine(w({ command: 'review-start', step: 1, of: 2, label: 'Get the code', count: { done: 42, of: 100, unit: 'percent' }, estimate_s: null }), NOW))
      .toBe('Starting the review · 1 of 2: get the code (42%)')
    expect(progressLine(w({ command: 'app', step: 1, of: 4, label: 'Get the app image', estimate_s: 240, started: ago(60), later_s: 0 }), NOW))
      .toBe('Starting it · 1 of 4: get the app image · about 3 min left')
    expect(progressLine(w({ command: 'glance', step: 2, of: 2, label: 'Say what it changes', estimate_s: 45, started: ago(5), later_s: 0 }), NOW))
      .toBe('Reading the PR · 2 of 2: say what it changes · less than a minute left')
  })
  it('a starting PR, a glance and an app start carry it', () => {
    const working = raw({ command: 'review-start', step: 2, of: 2, label: 'Make the review card' })
    expect(toInboxPr({ repo: 'acme/app', number: 7, starting: true, working })!.working).toMatchObject({ command: 'review-start', step: 2 })
    expect(toInboxPr({ repo: 'acme/app', number: 7 })!.working).toBeNull()
    expect(toGlance({ state: 'running', working: raw({ command: 'glance' }) }).working?.command).toBe('glance')
    expect(toAppLine({ type: 'flow', event: 'progress', ...raw({ command: 'app' }) })).toMatchObject({ kind: 'progress', working: { command: 'app' } })
  })
  it('a test pass the person started shows in its own button, as Finish does', () => {
    const s = { phase: 'ready_to_test', running: [{ lock: '.lock', command: 'test', pid: 1 }], task: { title: 'x' } } as unknown as TaskStatus
    expect(primaryAction(s)).toEqual({ kind: 'wait', label: 'Run tests' })
  })
})

describe('a test pass after the code changed', () => {
  const retest = (detail: Record<string, unknown>) => w({ command: 'run', phase: 'test', step: 5, of: 5, label: 'Try it end to end', detail })
  const items = (states: string[]) => states.map((state, i) => ({ id: `T${i + 1}`, name: i === 2 ? 'Refund an order' : null, state }))
  it('reads what it reruns, and says it in the progress line', () => {
    const r = retest({ unit: 'scenarios', now: 'trying', listed: true, items: items(['pass', 'fail', 'trying', 'waiting']), retest: { of: 40, rerun: 4 } })
    expect(r.detail?.retest).toEqual({ of: 40, rerun: 4, because: null })
    expect(retestWords(r.detail)).toBe('Retesting 4 of 40 scenarios the changes could affect, 2 done')
    expect(insideWords(r)).toBe('Retesting 4 of 40 scenarios the changes could affect, 2 done · trying “Refund an order”')
    expect(progressLine(r, NOW)).toContain('5 of 5: try it end to end · retesting 4 of 40 scenarios the changes could affect, 2 done')
  })
  it('says when it is still choosing, has nothing to rerun, or reruns every one and why', () => {
    expect(insideWords(retest({ unit: 'scenarios', now: 'setup', listed: false, items: [], retest: { of: 1, rerun: null } })))
      .toBe('Working out which of the 1 scenario the changes could affect')
    expect(insideWords(retest({ unit: 'scenarios', now: 'report', listed: true, items: [], retest: { of: 12, rerun: 0 } })))
      .toBe('Nothing to retest: the changes reach none of the 12 scenarios · writing up what it found')
    expect(insideWords(retest({ unit: 'scenarios', now: 'setup', listed: true, items: items(['waiting']), retest: { of: 12, rerun: 12, because: 'a merge came into the branch since the last pass' } })))
      .toBe('Retesting all 12 scenarios, as a merge came into the branch since the last pass · setting up the app first')
  })
  it('leaves any other pass as it was, and a finished one says what it tried', () => {
    expect(retestWords(toWorking(raw({ detail: { unit: 'scenarios', now: 'trying', listed: true, items: [] } }))!.detail)).toBeNull()
    expect(toWorking(raw({ detail: { unit: 'scenarios', items: [], retest: { of: 0 } } }))!.detail?.retest).toBeUndefined()
    expect(insideWords(retest({ unit: 'scenarios', now: 'done', listed: true, items: items(['pass', 'pass']), retest: { of: 9, rerun: 2 } })))
      .toBe('Tried 2 scenarios · 2 passed')
  })
  it('a follow-up round has words of its own', () => {
    expect(commandWords('followup')).toBe('Checking the new commits')
  })
})
