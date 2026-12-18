// What the step's agents are doing (shared/progress.ts, 0.4.1): reading `activity`, `actions`, `last_activity` and a
// review's or scenario's own `activity`; the live line's words and ages; the stall line; an older engine's fallback;
// and what a click says while it starts (shared/starting.ts).
import { describe, expect, it } from 'vitest'
import { activityLine, actionAge, ago, clock, commandWords, insideList, latestAction, progressLine, recentActions, stallLine, tellsActivity, toActivity, toWorking, whenWords } from '../../src/shared/progress'
import { GAVE_UP_MS, STILL_MS, startingPhase, startingWords, startsRun } from '../../src/shared/starting'
import { runGoing, withItemNames } from '../../src/shared/running'
import { proofRun, runLine, thisPass } from '../../src/shared/autoprove'
import { besideWork, draftWork } from '../../src/shared/review'

const NOW = Date.UTC(2026, 11, 18, 10, 0, 0)
const iso = (s: number) => new Date(NOW - s * 1000).toISOString().replace(/\.\d+Z$/, '+00:00')
const raw = (over: Record<string, unknown> = {}) => ({
  command: 'run', phase: 'implement', step: 1, of: 5, label: 'Build it', steps: ['Build it', 'Check', 'Review it', 'Fix', 'Try it'],
  count: null, started: iso(252), command_started: iso(252), estimate_s: 1200, later_s: 0, took: [], last_output: iso(400), pid: 1,
  state: 'running', ...over
})
const w = (over: Record<string, unknown> = {}) => toWorking(raw(over))!
const act = (text: string, s: number, more: Record<string, unknown> = {}) => ({ text, at: iso(s), kind: 'edit', ...more })

describe('reading what the agents do', () => {
  it('reads the latest action, the last several and when they last did anything', () => {
    const x = w({ activity: { ...act('Editing orders.ts', 12), open: false, since: null }, actions: [act('Reading orders.ts', 60), act('Editing orders.ts', 12)], last_activity: iso(12) })
    expect(x.activity).toEqual({ text: 'Editing orders.ts', at: iso(12), kind: 'edit', open: false, since: null })
    expect(x.actions).toHaveLength(2)
    expect(x.lastActivity).toBe(iso(12))
    expect(tellsActivity(x)).toBe(true)
  })

  it('folds an action repeated right after itself, keeps at most 12, and drops what is not an action', () => {
    const many = Array.from({ length: 20 }, (_, i) => act(`Reading file${i}.ts`, 100 - i))
    expect(w({ actions: many }).actions).toHaveLength(12)
    const x = w({ actions: [act('Running the tests', 30), act('Running the tests', 20), act('Editing a.ts', 10), { text: 'no time' }, 'junk', null] })
    expect(x.actions!.map((a) => [a.text, a.at])).toEqual([['Running the tests', iso(20)], ['Editing a.ts', iso(10)]])
  })

  it('never shows anything raw: no paths, no JSON or command lines, one line, kept short', () => {
    expect(toActivity(act('Editing /Users/someone/shop/orders.ts', 1))!.text).toBe('Editing')
    expect(toActivity(act('{"type":"tool_use"}', 1))).toBeNull()
    expect(toActivity(act('$ npm test', 1))).toBeNull()
    expect(toActivity(act('Reading\n  orders.ts', 1))!.text).toBe('Reading orders.ts')
    expect(toActivity(act('x'.repeat(300), 1))!.text).toHaveLength(120)
    expect(toActivity({ text: 'Editing a.ts', at: 'yesterday' })).toBeNull()
  })

  it('a review or a scenario under way carries its own latest action', () => {
    const x = w({ phase: 'reviews', detail: { unit: 'reviews', items: [
      { id: 'r1', name: 'Security', state: 'running', started: iso(120), activity: { ...act('Reading login.ts', 12), open: false } },
      { id: 'r2', name: 'Impact', state: 'done', took: 90, activity: { ...act('Finished', 30), open: false } },
      { id: 'r3', name: 'Bugs', state: 'running', started: iso(120) }
    ] } })
    const list = insideList(x, NOW)
    expect(list[0].doing).toBe('Reading login.ts · 12 s ago')
    // Done: its last action is not news; and one with none says nothing.
    expect(list[1].doing).toBeNull()
    expect(list[2].doing).toBeNull()
  })
})

describe('the live line', () => {
  it('ages count up every second, floored, in plain words', () => {
    expect(ago(0)).toBe('just now')
    expect(ago(4.9)).toBe('just now')
    expect(ago(12)).toBe('12 s ago')
    expect(ago(12.9)).toBe('12 s ago')
    expect(ago(59)).toBe('59 s ago')
    expect(ago(60)).toBe('1 min ago')
    expect(ago(6 * 60 + 59)).toBe('6 min ago')
    expect(ago(3900)).toBe('1 h 5 min ago')
    expect(ago(-3)).toBe('just now')
  })

  it('an action still going says how long it has been going', () => {
    const open = toActivity({ ...act('Running the tests', 125), open: true, since: iso(125) })!
    expect(actionAge(open, NOW)).toBe('for 2 min')
    expect(activityLine(open, NOW)).toBe('Running the tests · for 2 min')
    expect(actionAge({ ...open, since: iso(2) }, NOW)).toBe('just now')
    expect(actionAge({ ...open, since: iso(40) }, NOW)).toBe('for 40 s')
    expect(activityLine(toActivity(act('Editing orders.ts', 12))!, NOW)).toBe('Editing orders.ts · 12 s ago')
  })

  it('the step clock ticks in minutes and seconds, hours when it gets there', () => {
    expect(clock(7)).toBe('0:07')
    expect(clock(252)).toBe('4:12')
    expect(clock(3852)).toBe('1:04:12')
  })

  it('the latest action is the engine’s, else the newest of the list', () => {
    expect(latestAction(w({ actions: [act('Reading a.ts', 30), act('Editing a.ts', 5)] }))!.text).toBe('Editing a.ts')
    expect(latestAction(w())).toBeNull()
  })

  it('the open list: newest first, each with its age, the latest one marked while it goes', () => {
    const x = w({ actions: [act('Reading a.ts', 90), act('Editing a.ts', 30), act('Running the tests', 20)],
      activity: { ...act('Running the tests', 20), open: true, since: iso(20) } })
    expect(recentActions(x, NOW)).toEqual([
      { text: 'Running the tests', age: 'for 20 s', at: iso(20), open: true },
      { text: 'Editing a.ts', age: '30 s ago', at: iso(30), open: false },
      { text: 'Reading a.ts', age: '1 min ago', at: iso(90), open: false }
    ])
    // The latest action not yet in the list comes first.
    expect(recentActions(w({ actions: [act('Reading a.ts', 90)], activity: { ...act('Editing a.ts', 3) } }), NOW).map((a) => a.text)).toEqual(['Editing a.ts', 'Reading a.ts'])
    expect(recentActions(w({ actions: Array.from({ length: 12 }, (_, i) => act(`Reading f${i}.ts`, 100 - i)) }), NOW)).toHaveLength(8)
  })
})

describe('stalled', () => {
  it('names the last action and how long it has been quiet, from when the agents last did anything', () => {
    const x = w({ state: 'stalled', activity: act('Running the tests', 360), actions: [act('Running the tests', 360)], last_activity: iso(360) })
    expect(stallLine(x, NOW)).toBe('Nothing new for 6 min · last: Running the tests')
    // The line above it says nothing of it: the stall line under it does.
    expect(whenWords(x, NOW)).toBe('')
    expect(stallLine(w({ state: 'stalled', last_activity: iso(420) }), NOW)).toBe('Nothing new for 7 min')
  })

  it('an older engine (no activity) says what it said before', () => {
    const x = w({ state: 'stalled', last_output: iso(360) })
    expect(tellsActivity(x)).toBe(false)
    expect(whenWords(x, NOW)).toBe('No output for 6 min, still running')
    expect(progressLine(x, NOW, false)).toBe('1 of 5: build it · No output for 6 min, still running')
    expect(latestAction(x)).toBeNull()
    expect(recentActions(x, NOW)).toEqual([])
  })
})

describe('a click while it starts', () => {
  it('says the action’s own words at once, that it is still starting past 15 s, and that it didn’t start past a minute', () => {
    expect(startingPhase(0)).toBe('starting')
    expect(startingPhase(STILL_MS - 1)).toBe('starting')
    expect(startingPhase(STILL_MS)).toBe('slow')
    expect(startingPhase(GAVE_UP_MS)).toBe('late')
    expect(startingWords('run', 'starting')).toBe('Starting the build…')
    expect(startingWords('pr-now', 'starting')).toBe('Opening the pull request…')
    expect(startingWords('post', 'starting')).toBe('Posting your review…')
    expect(startingWords('run', 'slow')).toBe('Still starting the build · Flow hasn’t picked it up yet')
    expect(startingWords('approve', 'slow')).toBe('Still starting the plan review · Flow hasn’t picked it up yet')
    expect(startingWords('run', 'late')).toBe('The build didn’t start within a minute.')
    expect(startingWords('stop', 'late')).toBe('It hasn’t stopped after a minute.')
  })

  it('only an action that starts a run gets a line; any other is done when it answers', () => {
    expect(startsRun('finish')).toBe(true)
    expect(startsRun('keep-plan')).toBe(false)
    expect(startingWords('keep-plan', 'starting')).toBeNull()
  })
})

describe('the light progress poll', () => {
  it('follows a card while a run holds it or its progress or drafting is under way, and stops once nothing runs', () => {
    expect(runGoing({ running: [{ command: 'run', pid: 1 }] } as never)).toBe(true)
    // A chat turn holds the lock too, but is not a run of the card.
    expect(runGoing({ running: [{ command: 'discuss', pid: 1 }] } as never)).toBe(false)
    expect(runGoing({ working: raw() })).toBe(true)
    expect(runGoing({ drafting: raw({ command: 'draft-comments' }) })).toBe(true)
    expect(runGoing({ working: raw({ state: 'done' }) })).toBe(false)
    expect(runGoing({})).toBe(false)
  })
})

describe('never a bare id in the progress', () => {
  const pass = (items: Record<string, unknown>[], now = 'trying') => raw({ phase: 'test', detail: { unit: 'scenarios', now, listed: true, items } })

  it('a scenario the engine sent without a name takes the card’s own title for it; else “a test”, never the id', () => {
    const s = { test: { scenarios: [{ id: 'T2', name: 'A locked account says how long to wait' }] }, working: pass([{ id: 'T2', state: 'waiting' }, { id: 'T7', state: 'trying' }]) }
    const named = withItemNames(s as never)
    const list = insideList(toWorking(named.working)!, NOW)
    expect(list.map((x) => x.name)).toEqual(['A locked account says how long to wait', 'A test'])
    expect(progressLine(toWorking(named.working)!, NOW, false)).toContain('trying a test (2 of 2)')
    // A named one shows its name alone, without the id before it.
    expect(insideList(w({ phase: 'test', detail: { unit: 'scenarios', now: 'trying', listed: true, items: [{ id: 'T1', name: 'Export as CSV', state: 'pass' }] } }), NOW)[0].name).toBe('Export as CSV')
    for (const x of insideList(toWorking(pass([{ id: 'T2', state: 'waiting' }, { id: 'R4', state: 'pass' }]))!, NOW)) expect(x.name).not.toMatch(/\b[A-Z]{1,3}\d+\b/)
    // Nothing to name: the status as it was.
    expect(withItemNames({ working: pass([{ id: 'T2', state: 'waiting' }]) } as never).working).toEqual(pass([{ id: 'T2', state: 'waiting' }]))
  })

  it('a review without a name: its id when that is a plain word, else “A review”', () => {
    const x = w({ phase: 'reviews', detail: { unit: 'reviews', items: [{ id: 'second-look', state: 'running' }, { id: 'R2', state: 'running' }] } })
    expect(insideList(x, NOW).map((i) => i.name)).toEqual(['Second look', 'A review'])
  })
})

describe('a pass that is still setting up has nothing done', () => {
  const working = (now: string, items: Record<string, unknown>[]) => raw({ command: 'test', phase: 'test', detail: { unit: 'scenarios', now, listed: true, items } })
  // The test file still holds the last pass's results.
  const file = { T1: 'pass', T2: 'pass', T3: 'fail', T4: 'pass' }

  it('reads this pass’s results from its progress, not the earlier pass’s left in the file', () => {
    expect(thisPass(file, working('setup', [{ id: 'T1', state: 'waiting' }, { id: 'T2', state: 'waiting' }]))).toEqual({})
    expect(thisPass(file, working('trying', [{ id: 'T1', state: 'pass' }, { id: 'T2', state: 'trying' }, { id: 'T3', state: 'waiting' }]))).toEqual({ T1: 'pass', T2: 'running' })
    // An older engine, or no pass under a command's progress: the file's, as before.
    expect(thisPass(file, null)).toEqual(file)
    expect(thisPass(file, raw({ state: 'done', detail: { unit: 'scenarios', now: 'setup', items: [] } }))).toEqual(file)
  })

  it('so the Behaviour line says 0 of 4 done while it sets up, and counts as results come in', () => {
    const rows = [1, 2, 3, 4].map((n) => ({ id: `b${n}`, scenarios: [`T${n}`] }))
    const items = (states: string[]) => states.map((state, i) => ({ id: `T${i + 1}`, state }))
    const setup = proofRun({ only: ['T1', 'T2', 'T3', 'T4'], progress: file }, null, null, working('setup', items(['waiting', 'waiting', 'waiting', 'waiting'])))
    expect(runLine(setup, rows)).toBe('Testing 4 behaviours again (0 of 4 done).')
    const half = proofRun({ only: ['T1', 'T2', 'T3', 'T4'], progress: file }, null, null, working('trying', items(['pass', 'fail', 'trying', 'waiting'])))
    expect(runLine(half, rows)).toBe('Testing 4 behaviours again (2 of 4 done).')
  })
})

describe('work beside a test pass', () => {
  const step = (command: string, n: number, of: number) => raw({ command, phase: 'x', step: n, of, label: 'Post the comments', steps: Array.from({ length: of }, (_, i) => `Step ${i + 1}`) })

  it('drafting the comments is drafting; posting them, opening the PR or posting replies is its own progress', () => {
    expect(draftWork({ drafting: step('draft-comments', 1, 1) } as never)?.command).toBe('draft-comments')
    expect(draftWork({ drafting: step('comments', 1, 2) } as never)?.command).toBe('comments')
    expect(besideWork({ drafting: step('comments', 1, 2) } as never)).toBeNull()
    // Posting them (step 2), Open the PR now, replies: not drafting.
    expect(draftWork({ drafting: step('comments', 2, 2) } as never)).toBeNull()
    expect(besideWork({ drafting: step('comments', 2, 2) } as never)?.command).toBe('comments')
    expect(besideWork({ drafting: step('pr-now', 1, 3) } as never)?.command).toBe('pr-now')
    expect(besideWork({ drafting: step('replies', 1, 2) } as never)?.command).toBe('replies')
    expect(besideWork({ drafting: { ...step('replies', 2, 2), state: 'done' } } as never)).toBeNull()
    expect(commandWords('comments')).toBe('Posting the comments')
    expect(commandWords('pr-now')).toBe('Opening the pull request')
  })
})

describe('every command in plain words', () => {
  it('names each command Flow runs with progress, and never shows a key it does not know', () => {
    for (const c of ['plan', 'approve', 'revise-plan', 'run', 'test', 'finish', 'doc', 'update-base', 'review', 'followup', 'draft-comments', 'comments', 'pr', 'pr-now',
      'replies', 'replies-push', 'stack-init', 'stack-teardown', 'machine-add', 'machine-update', 'fix', 'app', 'glance', 'review-start', 'done', 'delete', 'merge-check'])
      expect(commandWords(c)).not.toMatch(/-|^[a-z]/)
    expect(commandWords('merge-check')).toBe('Checking the merge')
    expect(commandWords('something-new')).toBe('Working on it')
  })
})
