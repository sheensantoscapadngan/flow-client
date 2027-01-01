import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { BUILD_STAGES, buildStage, columnOf, nextState, nextView, reviewNextView as nextReview, reviewReading, reviewStage, steps, stoppedOf } from '@shared/stages'
import { reviewView } from '@shared/review'
import type { FailedReview, TaskStatus } from '@shared/types'
import { failedNames, failedWhy } from '@shared/failed'
import { findingsModel } from '@shared/findings'
import { DemoLater, LATER_KEY } from '../../src/main/fixtures-later'

const FIX = join(__dirname, '..', '..', 'fixtures')
const status = (name: string): TaskStatus => JSON.parse(readFileSync(join(FIX, 'status', `${name}.json`), 'utf8'))

describe('stages', () => {
  it('maps every captured phase onto the four stages', () => {
    expect(['1-planning-open-decision', '2-plan-ready', '3-approved', '4-building', '5-needs-you', '6-ready-to-test', '7-finished']
      .map((n) => buildStage(status(n)))).toEqual(['planning', 'planning', 'building', 'building', 'discussion', 'discussion', 'in_review'])
  })

  it('keeps a change in Discussion while Prove it runs its tests, and when final checks are done but no PR is open', () => {
    expect(buildStage({ phase: 'building', next: { action: 'finish' } })).toBe('discussion')
    // The Acme case: finish done, a local commit, no PR (the board once filed it under In review).
    expect(buildStage({ phase: 'finishing', next: { action: 'pr' } })).toBe('discussion')
    expect(buildStage({ phase: 'finishing' })).toBe('discussion')
    expect(buildStage({ phase: 'needs_you', next: { action: 'run' } })).toBe('building')
    // Changing the plan again steps back to Planning whatever the next step says.
    expect(buildStage({ phase: 'planning', next: { action: 'finish' } })).toBe('planning')
  })

  it('puts a board tile in the same column as its page step', () => {
    expect(columnOf({ kind: 'build', phase: 'finishing', next: { action: 'pr', why: '' }, running: false })).toBe('discussion')
    expect(columnOf({ kind: 'review', phase: 'triage', next: null, running: false })).toBe('your_turn')
    expect(columnOf({ kind: 'review', phase: 'round', next: null, running: true })).toBe('reviewing')
    expect(reviewStage('waiting_on_author')).toBe('waiting_on_author')
    expect(reviewStage('comments')).toBe('your_turn')
  })

  it('names every step, ticks the ones before, and marks the current one when it needs the person', () => {
    expect(steps(BUILD_STAGES, 'discussion', true).map((x) => x.status)).toEqual(['done', 'done', 'needs', 'later'])
    expect(steps(BUILD_STAGES, 'planning', false).map((x) => `${x.label}:${x.status}`)).toEqual(['Planning:now', 'Building:later', 'Discussion:later', 'In review:later'])
    expect(steps(BUILD_STAGES, 'in_review', false, true).every((x) => x.status === 'done')).toBe(true)
  })
})

describe('the Next panel', () => {
  it('takes its state from the engine, and from an older engine works it out the same way', () => {
    expect(nextState({ ...status('6-ready-to-test'), next: { action: 'finish', why: '', state: 'stopped' } })).toBe('stopped')
    expect(nextState(status('4-building'))).toBe('running')
    expect(nextState(status('5-needs-you'))).toBe('needs_you')
    expect(nextState(status('6-ready-to-test'))).toBe('ready')
    expect(nextState(status('2-plan-ready'))).toBe('needs_you')
  })

  it('running: says what Flow is doing and that nothing is needed, with Stop', () => {
    const v = nextView(status('4-building'), { canStop: true })
    expect(v.state).toBe('running')
    // With no progress from the engine, the sentence names the step from the stages (QA fresh P14).
    expect(v.says).toBe('Building: writing the code. Nothing needed from you.')
    // With it, the step and time left are the progress line's, under the sentence.
    const w = { command: 'run', phase: 'reviews', step: 3, of: 5, label: 'Review it', state: 'running' }
    expect(nextView({ ...status('4-building'), working: w } as TaskStatus, { canStop: true })).toMatchObject({ says: 'Building. Nothing needed from you.', working: { step: 3 } })
    expect(v.primary).toBeNull()
    expect(v.secondary).toEqual({ kind: 'stop', label: 'Stop' })
  })

  it('running: says in one quiet line what Flow chose without the person, opening it', () => {
    const chose = [{ id: 'deviation:1', title: 'An empty list shows 0, not an error.' }, { id: 'deviation:2', title: 'Newest first' }]
    expect(nextView(status('4-building'), { chose: chose.slice(0, 1) }).notes).toEqual([
      { text: 'Flow made a choice worth a second look (An empty list shows 0, not an error)', tab: 'decisions', focus: 'deviation:1' }])
    const v = nextView(status('4-building'), { chose })
    expect(v.notes).toEqual([{ text: 'Flow made 2 choices worth a second look', tab: 'decisions', focus: 'deviation:1' }])
    // Nothing waits on it: the panel still says nothing is needed.
    expect(v).toMatchObject({ state: 'running', says: 'Building: writing the code. Nothing needed from you.' })
    expect(nextView(status('4-building'), { chose: [] }).notes).toEqual([])
    // Once it is built they are on Decisions, as every other choice is.
    expect(nextView(status('6-ready-to-test'), { chose }).notes.some((n) => /second look/.test(n.text))).toBe(false)
  })

  it('a stop the app has no words for asks Flow in the chat, with the question ready, never a history tab', () => {
    const s = { ...status('5-needs-you'), needs_you: [{ code: 'something_new', title: 'The shop needs a look', detail: '' }] } as TaskStatus
    const v = nextView(s)
    expect(v.says).toBe('The shop needs a look.')
    expect(v.primary).toEqual({ kind: 'tab', label: 'Ask Flow', tab: 'conversation', message: 'The shop needs a look. What does this need from me?' })
    // One that says to discuss it opens the chat as before.
    const talk = { ...s, needs_you: [{ ...s.needs_you![0], action: 'discuss' }] } as TaskStatus
    expect(nextView(talk).primary).toEqual({ kind: 'tab', label: 'Discuss', tab: 'conversation' })
  })

  it('sending the plan for review: its steps in place of the button, then the run it goes on to as building', () => {
    const approving = { ...status('2-plan-ready'), running: [{ lock: 'run', command: 'approve', pid: 1 }], next: { action: 'approve', why: '' } } as TaskStatus
    const tidy = { command: 'approve', phase: 'writing', step: 1, of: 2, label: "Tidy the plan's wording", steps: ["Tidy the plan's wording", 'Review the plan'], state: 'running' }
    const v = nextView({ ...approving, working: tidy } as TaskStatus, { canStop: true })
    expect(v).toMatchObject({ state: 'running', says: 'Reviewing the plan. Nothing needed from you.', primary: null, working: { step: 1, label: "Tidy the plan's wording" } })
    expect(v.secondary).toEqual({ kind: 'stop', label: 'Stop' })
    // The run approve hands over to holds the same lock: its own steps, named as building.
    const build = { command: 'run', phase: 'implement', step: 1, of: 5, label: 'Build it', state: 'running' }
    expect(nextView({ ...approving, phase: 'building', next: { action: 'run', why: '' }, working: build } as TaskStatus).says).toBe('Building. Nothing needed from you.')
    // Stopped part-way: Try again sends it again.
    const stopped = nextView({ ...status('2-plan-ready'), running: [], working: { ...tidy, state: 'stopped' }, next: { action: 'approve', why: '' } } as TaskStatus)
    expect(stopped).toMatchObject({ state: 'stopped', says: 'Reviewing the plan stopped before finishing.', primary: { kind: 'action', label: 'Try again', action: 'approve' } })
  })

  it('needs you: the stop in a sentence, with the button that settles it', () => {
    const v = nextView(status('5-needs-you'))
    expect(v.state).toBe('needs_you')
    expect(v.says).toBe('A serious finding needs your decision.')
    expect(v.primary).toMatchObject({ kind: 'tab', tab: 'decisions', label: 'Decide' })
    const plan = nextView(status('1-planning-open-decision'))
    expect(plan.says).toMatch(/^Flow needs your answer to 1 question/)
    const approve = nextView(status('2-plan-ready'))
    // One button, Build: nothing asks the person to read the plan or to approve it (design.md section 56).
    expect(approve.says).toBe('The plan is ready to build.')
    expect(approve.primary).toEqual({ kind: 'action', action: 'approve', label: 'Build' })
    expect(approve.secondary ?? null).toBeNull()
  })

  it('ready: opens the pull request, says only what needs the person, and offers Prove it for what is not proven', () => {
    const v = nextView(status('6-ready-to-test'), {
      canProve: true,
      unproven: [{ id: 'A4', title: 'v2 valid submission', why: 'The live route redirects.', fails: false }],
      underneath: { database: true, api: false }
    })
    expect(v.state).toBe('ready')
    expect(v.primary).toMatchObject({ kind: 'action', action: 'finish', label: 'Open the pull request' })
    expect(v.secondary).toEqual({ kind: 'prove', label: 'Prove it', behaviour: 'A4' })
    // One short line, never the test's name or Flow's reason (those are the row's): it opens Behaviour at the row.
    expect(v.notes.map((n) => n.text)).toEqual(["1 behavior isn't proven yet", 'It changes the database'])
    expect(v.notes[0]).toMatchObject({ tab: 'behaviour', focus: 'A4' })
    // Routine counts are not news: nothing proven-and-fine is mentioned.
    expect(nextView(status('6-ready-to-test')).notes).toEqual([])
  })

  it("says a behaviour the person has to try in one short line that leads to it, never Flow's reasons", () => {
    const why = 'Valid name: the test “Valid name creates the owner” holds, and 5 more hold. Flow couldn\'t run the test “v2 signup”: live route redirects to /admin/signup; in preview …'
    const v = nextView(status('6-ready-to-test'), { unproven: [
      { id: 'A4', title: 'v2 valid submission', why, fails: false, yours: true },
      { id: 'A5', title: 'v2 empty name', why, fails: false }
    ] })
    expect(v.notes.map((n) => n.text)).toEqual(['1 behavior needs you to try it', "1 behavior isn't proven yet"])
    expect(v.notes[0]).toMatchObject({ tab: 'behaviour', focus: 'A4', needs: true })
    expect(v.notes.map((n) => n.text).join(' ')).not.toMatch(/“|holds|redirect|preview|Flow couldn't/)
    const two = nextView(status('6-ready-to-test'), { unproven: [{ id: 'A4', title: 'a', why: null, fails: false, yours: true }, { id: 'A5', title: 'b', why: null, fails: false, yours: true }] })
    expect(two.notes[0].text).toBe('2 behaviors need you to try them')
    // The step stop already says it: the sentence, and See what it needs; no second line.
    const stop = { code: 'test_needs_you', title: 'Test scenarios need a step only you can do', action: 'test', scenarios: ['T2'] }
    const s = status('6-ready-to-test')
    const tried = { ...s, phase: 'needs_you', needs_you: [stop],
      test: { ...s.test!, scenarios: [{ id: 'T2', name: 'v2 signup', result: 'untestable', proves: ['A4'], screenshots: [], video: null }] } } as TaskStatus
    const stopped = nextView(tried, { unproven: [{ id: 'A4', title: 'a', why, fails: false, yours: true }] })
    expect(stopped).toMatchObject({ state: 'needs_you', says: 'Flow needs you to try a test yourself.', primary: { kind: 'step', label: 'See what it needs' } })
    expect(stopped.notes.map((n) => n.text)).toEqual([])
  })

  it('ready after final checks with no PR: Open the pull request runs flow pr', () => {
    const s = { ...status('6-ready-to-test'), phase: 'finishing' as const, next: { action: 'pr', why: '' } }
    expect(nextView(s).primary).toMatchObject({ kind: 'action', action: 'pr', label: 'Open the pull request' })
  })

  it('in review: Merge when GitHub says it can, else why it waits, and comments to address first', () => {
    const s = status('7-finished')
    expect(nextView(s, { merge: { ready: true, why: null } }).primary).toEqual({ kind: 'merge', label: 'Merge' })
    const waiting = nextView(s, { merge: { ready: false, why: 'It is waiting for an approval.' } })
    expect(waiting.says).toBe('The pull request is open. It is waiting for an approval.')
    expect(waiting.primary).toMatchObject({ kind: 'link', label: 'Open the pull request' })
    const comments = nextView(s, { comments: 3, merge: { ready: true, why: null } })
    expect(comments.state).toBe('needs_you')
    expect(comments.says).toBe('3 review comments wait on you.')
    expect(comments.primary).toMatchObject({ label: 'Go through them', tab: 'decisions' })
    expect(nextView(s, { comments: 1 }).says).toBe('1 review comment waits on you.')
    // None waits on you: no line about the comments at all (Flow acts on none by itself), the panel goes on as before.
    const none = nextView(s, { comments: 0, merge: { ready: true, why: null } })
    expect(none.primary).toEqual({ kind: 'merge', label: 'Merge' })
    expect(none.notes.some((n) => /comment/i.test(n.text))).toBe(false)
    expect(nextView(s, { closed: 'merged' }).primary).toEqual({ kind: 'clean', label: 'Mark done' })
    // Closed without merging: Mark done leads, and the comments someone left are still one click away.
    expect(nextView(s, { closed: 'closed', comments: 2 })).toMatchObject({ says: 'Its pull request was closed without merging. This change stays here until you mark it done.',
      notes: expect.arrayContaining([{ text: '2 review comments wait on you' }]),
      primary: { kind: 'clean', label: 'Mark done' }, secondary: { kind: 'tab', label: 'Go through them' } })
  })

  it('stopped: final checks interrupted offer them again; ended on an error, say why with Try again and Ask Claude', () => {
    const base = status('6-ready-to-test')
    const interrupted = { ...base, next: { action: 'finish', why: '', state: 'stopped', stopped: { command: 'finish', why: 'interrupted' as const, error: null, action: 'finish' } } }
    const v = nextView(interrupted)
    expect(v.says).toBe('Final checks stopped before finishing.')
    expect(v.primary).toEqual({ kind: 'action', label: 'Try again', action: 'finish' })
    expect(v.secondary).toBeNull()
    const failed = { ...base, next: { action: 'finish', why: '', state: 'stopped', stopped: { command: 'finish', why: 'failed' as const, error: 'the finish agent did not write pr.md', action: 'finish' } } }
    const f = nextView(failed)
    expect(f.says).toBe('Final checks stopped: the finish agent did not write the pull request description.')
    expect(f.secondary).toMatchObject({ kind: 'tab', tab: 'conversation', label: 'Ask Flow' })
    // An error with a traceback, as plainError hands it back: its first line, inside the sentence.
    const traced = { ...base, next: { ...failed.next, stopped: { ...failed.next.stopped, error: 'The finish agent did not write pr.md\nTraceback (most recent call last): …' } } }
    expect(nextView(traced).says).toBe('Final checks stopped: the finish agent did not write the pull request description.')
    // Ask Flow puts the stop in the person's own message: in plain words, never the raw error or its traceback.
    const asked = (nextView(traced).secondary as { message: string }).message
    expect(asked).toMatch(/^Final checks stopped: .+\. What went wrong, and what should we do\?$/)
    expect(asked).not.toContain('Traceback')
    expect(asked).not.toContain('\n')
    // Only one way on: no Finish beside Try again (QA L8).
    expect([f.primary?.label, f.secondary?.label]).not.toContain('Open the pull request')
  })

  it('reads an older engine: a command whose process is gone is stopped, interrupted', () => {
    const s = { ...status('6-ready-to-test'), working: { command: 'test', step: 1, of: 2, label: 'Testing', state: 'stopped' } }
    expect(stoppedOf(s)).toEqual({ command: 'test', why: 'interrupted', error: null, action: 'test' })
  })

  it("a review's reading that was stopped is not shown as reading on (flow#4)", () => {
    const stages = [{ name: 'gather', status: 'done' }, { name: 'simplicity', status: 'running' }, { name: 'security', status: 'pending' }]
    const stopped = { task: { name: 'r', kind: 'review' }, stages, next: { action: 'review', why: '', state: 'stopped', stopped: { command: 'review', why: 'interrupted' as const, error: null, action: 'review' } } } as unknown as TaskStatus
    expect(reviewReading(stopped)).toMatchObject({ running: false, stopped: true, now: undefined, done: 1 })
    const going = { ...stopped, next: { action: 'review', why: '', state: 'working' }, running: [{ command: 'review', pid: 1, lock: 'run' }] } as unknown as TaskStatus
    expect(reviewReading(going)).toMatchObject({ running: true, stopped: false, done: 1, now: { name: 'simplicity' } })
  })

  it('a decision not followed: Fix the code or Change the decision, with what the test saw instead', () => {
    const s = { ...status('6-ready-to-test'), needs_you: [{ code: 'decision_not_followed', title: 'A decision is not followed', action: 'decisions' }] }
    const v = nextView(s, { notFollowed: [{ id: 'discuss:D1', title: 'Refuse it, saying one is already on its way.', instead: 'A second export started too.' }] })
    expect(v.state).toBe('needs_you')
    expect(v.says).toBe("What was built doesn't follow a decision: Refuse it, saying one is already on its way.")
    expect(v.primary).toEqual({ kind: 'follow', label: 'Fix the code', decision: 'discuss:D1' })
    expect(v.secondary).toEqual({ kind: 'change', label: 'Change the decision', decision: 'discuss:D1' })
    expect(v.notes[0]).toMatchObject({ text: 'Seen instead: A second export started too', tab: 'decisions', focus: 'discuss:D1' })
  })

  it('a conflict opens Decisions at the decision it is on', () => {
    const s = { ...status('6-ready-to-test'), needs_you: [{ code: 'decision_conflict', title: 'A decision conflicts with an earlier one', action: 'decisions', items: [{ key: 'plan:Q2#2', label: '24 hours conflicts' }], decisions: ['plan:Q2#2'] }] }
    const v = nextView(s)
    expect(v.says).toBe('A decision goes against one made before.')
    expect(v.primary).toEqual({ kind: 'tab', label: 'See the conflict', tab: 'decisions', focus: 'plan:Q2#2' })
  })

  it('while the approved plan is open again, it says so on every tab, with Done changing and Cancel (QA fresh P10)', () => {
    const ready = status('2-plan-ready')
    const open = { ...ready, replan: { open: true, at: null, why: null } }
    // Just reopened: not "The plan is ready", though the old plan is still valid and reviewed.
    const reopened = nextView({ ...open, next: { action: 'plan', why: '' } })
    expect(reopened.says).toBe("Say what should be different. Flow keeps what's built and redoes only the parts your change touches.")
    expect([reopened.primary, reopened.secondary]).toEqual([null, { kind: 'keep', label: 'Cancel' }])
    // Rewritten and reviewed: Done changing approves it, or Cancel keeps the old.
    const rewritten = nextView({ ...open, next: { action: 'approve', why: '' } })
    expect(rewritten.says).toMatch(/^The new plan is ready\./)
    expect([rewritten.primary, rewritten.secondary?.label]).toEqual([{ kind: 'action', label: 'Done changing', action: 'approve' }, 'Cancel'])
    // Not reopened: the plan is ready as before.
    expect(nextView(ready).says).toBe('The plan is ready to build.')
  })

  it("while the plan is being changed, the old build's stops wait, and a stopped Done changing keeps its banner", () => {
    const built = status('6-ready-to-test')
    const stop = { code: 'test_needs_you', title: 'A test needs you', action: 'test', scenarios: ['T1'] }
    expect(nextView({ ...built, needs_you: [stop] }).says).toBe('Flow needs you to finish a test.')
    const open = { ...built, phase: 'planning' as const, needs_you: [stop], replan: { open: true, at: null, why: null, changed: false }, next: { action: 'plan', why: '' } }
    const v = nextView(open)
    expect(v.says).not.toMatch(/test/)
    expect(v.notes).toEqual([])
    expect(v.secondary).toEqual({ kind: 'keep', label: 'Cancel' })
    const stopped = nextView({ ...open, replan: { ...open.replan, changed: true }, next: { action: 'approve', why: '', state: 'stopped', stopped: { command: 'approve', why: 'failed', error: 'the network went away', action: 'approve' } } })
    expect(stopped.says).toMatch(/stopped: the network went away\.$/)
    expect(stopped.primary?.label).toBe('Done changing')
  })

  it('a stop that does not hold the card is a note with its button', () => {
    const s = { ...status('6-ready-to-test'), needs_you: [{ code: 'merges_unchecked', title: 'The merge from the base branch is not checked', action: 'merge-check', blocks: false, action_label: 'Check the merge' }] }
    const v = nextView(s)
    expect(v.notes[0]).toMatchObject({ text: "A merge from the base branch isn't checked yet", act: { kind: 'action', action: 'merge-check' } })
  })

  it('a replay that broke is a note that opens the test where it broke, and holds nothing (design.md section 41)', () => {
    const stop = { code: 'replay_broke', title: "A replay couldn't do a step", action: 'test', blocks: false, detail: 'T1', scenarios: ['T1'],
      items: [{ key: 'T1', label: 'An admin exports the members' }] }
    const open = { items: [{ kind: 'replay', key: 'replay:T1', id: 'T1', title: 'An admin exports the members', tab: 'evidence', source: 'replay', needs: true, blocks: [], step: 2, of: 5, reason: 'no Export button' }],
      counts: { tabs: { evidence: 1 }, needs: 1, look: 0, kinds: { replay: { needs: 1, look: 0 } }, blocks: {} }, early: [], skipped: false, choices_listed: false }
    const s = { ...status('6-ready-to-test'), needs_you: [stop], open } as TaskStatus
    const v = nextView(s)
    expect(buildStage(s)).toBe('discussion')
    expect(v.state).not.toBe('needs_you')
    expect(v.notes[0]).toMatchObject({ text: 'The replay of “An admin exports the members” broke at step 2', needs: true,
      act: { kind: 'tab', label: 'See where it broke', tab: 'behaviour', focus: 'test:T1' } })
    // Two: counted, never named by id.
    const two = { ...s, needs_you: [{ ...stop, scenarios: ['T1', 'T2'], items: [...stop.items, { key: 'T2', label: 'An export that fails says so' }] }] } as TaskStatus
    expect(nextView(two).notes[0].text).toBe('2 replays broke')
  })

  it('a hand edit of the plan after the build is a note with Make the code match and Undo my edit, and the card stays in its stage', () => {
    // After the build nobody changes the plan (design.md section 25): no Approve the change; the decision is the approval.
    const stop = { code: 'plan_changed', title: 'You edited the plan after the build', action: 'change-match', blocks: false, action_label: 'Make the code match', scope_changed: true }
    const s = { ...status('6-ready-to-test'), needs_you: [{ ...stop, undo: true }] }
    const v = nextView(s)
    expect(buildStage(s)).toBe('discussion')
    expect(v.state).not.toBe('needs_you')
    expect(v.notes[0]).toMatchObject({ text: 'You edited the plan after the build', act: { kind: 'action', label: 'Make the code match', action: 'change-match' },
      second: { kind: 'action', label: 'Undo my edit', action: 'change-undo' } })
    // No copy of the approved plan kept: no Undo, the plan to read instead.
    expect(nextView({ ...s, needs_you: [{ ...stop, undo: false }] }).notes[0].second).toEqual({ kind: 'plan', label: 'Read the plan' })
    // A plan approved by an older Flow, which kept nothing to compare with, is approved as before.
    const old = nextView({ ...s, needs_you: [{ code: 'plan_changed', title: 'The plan changed since you approved it', action: 'approve', blocks: false, action_label: 'Approve the change', scope_changed: null }] })
    expect(old.notes[0]).toMatchObject({ text: 'The plan changed since you approved it', act: { kind: 'action', label: 'Approve the change', action: 'approve' } })
    expect(old.notes[0].second).toBeUndefined()
    expect(old.primary).toEqual(v.primary)
  })

  it('a change decided after the build: its fix waiting is said in its own words, and a change of direction suggests a new card', () => {
    const built = status('6-ready-to-test')
    const points = [...(built.discuss?.points ?? []), { id: 'D7', decision: 'change', status: 'pending', change_of: 'rec:3', summary: 'Leave out archived orders' }]
    // Flow makes it by itself: a quiet note with Make it now, never what the card waits on (as the card's tabs read it),
    // even while the engine's next step is making the fixes.
    for (const next of [built.next, { action: 'discuss', why: 'fixes to make', state: 'needs_you' }]) {
      const pending = nextView({ ...built, next, discuss: { points }, needs_you: [{ code: 'fixes_pending', title: 'Fixes you decided are not made yet', action: 'discuss', points: ['D7'] } as never] } as TaskStatus)
      expect(pending.state).not.toBe('needs_you')
      expect(pending.says).not.toMatch(/Fixes you decided/)
      expect(pending.notes[0]).toEqual({ text: "What you changed after the build isn't made yet", needs: false, act: { kind: 'fix', label: 'Make it now' } })
    }
    // With a finding's fix waiting too, it is the fixes, as ever.
    const mixed = nextView({ ...built, discuss: { points }, needs_you: [{ code: 'fixes_pending', title: 'Fixes you decided are not made yet', action: 'discuss', points: ['D7', 'D1'] } as never] })
    expect(mixed.says).toBe("Fixes you decided on aren't made yet.")
    expect(mixed.state).toBe('needs_you')
    const direction = { code: 'change_of_direction', title: 'This changes what the change is for', action: 'change-here', action_label: 'Make it here anyway', blocks: false,
      decision: 'rec:4', chosen: 'Export invoices instead of orders.' }
    const v = nextView({ ...built, needs_you: [direction] })
    expect(v.state).not.toBe('needs_you')
    expect(v.notes[0]).toMatchObject({ text: '“Export invoices instead of orders” changes what this change is for',
      act: { kind: 'newcard', label: 'Start a new card', text: 'Export invoices instead of orders.' }, second: { kind: 'action', label: 'Make it here anyway', action: 'change-here' } })
  })

  it('a PR that conflicts with main offers Resolve the conflicts first, and the PR beside it', () => {
    const repo = { name: 'app', base: 'main', base_ref: 'origin/main', primary: true, behind: 2, ahead: 3, conflicts: true, files: ['a.ts'] }
    const v = nextView({ ...status('7-finished'), base: { repos: [repo], update: null } }, { merge: { ready: false, why: 'It has conflicts with its base branch' } })
    expect(v.says).toBe('The pull request is open. It has conflicts with its base branch.')
    expect(v.primary).toEqual({ kind: 'action', label: 'Resolve the conflicts', action: 'update-base' })
    expect(v.secondary).toMatchObject({ kind: 'link', label: 'Open the pull request' })
  })

  it('an update from main waiting on the person is a note that opens what Flow kept', () => {
    const s = { ...status('7-finished'), needs_you: [{ code: 'base_update_waiting', title: 'Flow resolved 2 conflicts with main', action: 'update-base', blocks: false, action_label: 'Review the update' }] }
    const v = nextView(s)
    expect(v.notes[0]).toMatchObject({ text: 'Flow resolved 2 conflicts with main', needs: true, act: { kind: 'base', label: 'Review the update' } })
    // What Flow deleted is said in the note itself, before the person opens anything.
    const update = { state: 'waiting', repos: [{ name: 'app', base: 'main', conflicts: [], look: [{ file: 'src/old.ts', why: 'Main removed the old page.', deleted: true }] }] }
    expect(nextView({ ...s, base: { repos: [], update } }).notes[0].text).toBe('Flow resolved 2 conflicts with main. Flow deleted 1 file')
    // An update that stopped with its work kept is the same kind of note, and the conflicts stay one click from resolved.
    const repo = { name: 'app', base: 'main', base_ref: 'origin/main', primary: true, behind: 2, ahead: 3, conflicts: true, files: ['a.ts'] }
    const stopped = nextView({ ...status('7-finished'), base: { repos: [repo], update: { ...update, state: 'kept', usable: true, error: 'it deleted a.ts' } },
      needs_you: [{ code: 'base_update_waiting', title: 'The update from main stopped', action: 'update-base', blocks: false, action_label: 'Review the update' }] })
    expect(stopped.notes[0]).toMatchObject({ text: 'The update from main stopped. Flow deleted 1 file', act: { kind: 'base' } })
    expect(stopped.primary).toEqual({ kind: 'action', label: 'Resolve the conflicts', action: 'update-base' })
  })

  it('while Flow resolves the conflicts, the panel says the update runs and which step it is at', () => {
    const repo = { name: 'app', base: 'main', base_ref: 'origin/main', primary: true, behind: 2, ahead: 3, conflicts: true, files: ['a.ts'] }
    const at = '2026-12-21T10:00:00+00:00'
    const s = { ...status('7-finished'), running: [{ lock: 'run', command: 'update-base', pid: 1 }], next: { action: 'wait', why: 'update-base is running' },
      base: { repos: [repo], update: { state: 'running', method: 'merge', repos: [] } },
      working: { command: 'update-base', phase: 'resolve', step: 2, of: 3, label: 'Resolve the conflicts', steps: ['Bring in the base branch', 'Resolve the conflicts', 'Check the merge'],
        state: 'running', started: at, command_started: at, estimate_s: 300, took: [2] } }
    const v = nextView(s as never, { canStop: true })
    expect(v.state).toBe('running')
    expect(v.says).toMatch(/^Bringing in the base branch\./)
    expect(v.working).toMatchObject({ command: 'update-base', phase: 'resolve', label: 'Resolve the conflicts', step: 2, of: 3 })
    expect(v.primary).toBeNull()
    expect(v.secondary).toEqual({ kind: 'stop', label: 'Stop' })
  })
})

describe('the Next panel on a review', () => {
  const review = (name: string): TaskStatus => JSON.parse(readFileSync(join(FIX, 'review', 'status', `${name}.json`), 'utf8'))
  const next = (name: string, ctx = {}) => {
    const s = review(name)
    return nextReview(s, reviewView(s), ctx)
  }

  it('says what it waits for, or the one thing to do next on the pull request', () => {
    const rows = ['1-reviewing', '2-ready-to-read', '3-triage', '5-comments', '6-waiting', '7-author-pushed'].map((n) => {
      const v = next(n, { canStop: true })
      return [n, v.state, v.primary?.label ?? null]
    })
    expect(rows).toEqual([
      ['1-reviewing', 'running', null],
      ['2-ready-to-read', 'needs_you', 'Go through findings'],
      ['3-triage', 'needs_you', 'Go through findings'],
      ['5-comments', 'needs_you', 'Read them'],
      ['6-waiting', 'ready', 'Open the pull request'],
      ['7-author-pushed', 'needs_you', 'Review what changed']
    ])
    expect(next('1-reviewing', { canStop: true })).toMatchObject({ state: 'running', says: 'Reviewing. Nothing needed from you.', secondary: { kind: 'stop' } })
    expect(next('6-waiting')).toMatchObject({ state: 'ready', primary: { kind: 'link', label: 'Open the pull request' } })
    expect(next('6-waiting').says).toMatch(/^Waiting on \w+\. Flow says when they push or reply\.$/)
  })

  it('never waits on the author over something new to decide since you posted, then leads to it as one more comment', () => {
    const d = new DemoLater()
    const at = () => d.over('review-csv-import', review('6-waiting'))
    const now = () => {
      const s = at()
      const v = reviewView(s)
      return { v, next: nextReview(s, v, { findings: findingsModel({ v }).tally }) }
    }
    expect(now().v.stage).toBe('triage')
    expect(now().next).toMatchObject({ state: 'needs_you', says: '1 new finding since you posted.', primary: { kind: 'tab', label: 'Go through them', tab: 'decisions' } })
    expect(columnOf({ kind: 'review', phase: at().phase!, next: null, running: [] } as never)).toBe('your_turn')
    d.decide('review-csv-import', LATER_KEY, 'comment')
    d.draft('review-csv-import')
    expect(now().next).toMatchObject({ state: 'needs_you', says: '1 more drafted comment to look at.', primary: { kind: 'tab', label: 'Read it', tab: 'comments' } })
    d.post('review-csv-import')
    expect(now().next).toMatchObject({ state: 'ready', primary: { label: 'Open the pull request' } })
    // An older engine says it waits on the author with a finding no one decided: the app does not.
    const fresh = new DemoLater().over('review-csv-import', review('6-waiting'))
    expect(reviewView({ ...fresh, phase: 'waiting_on_author' } as TaskStatus).stage).toBe('triage')
  })

  it('a review GitHub merged offers Mark done; one the person can merge, Merge', () => {
    expect(next('6-waiting', { closed: 'merged' }).primary).toEqual({ kind: 'clean', label: 'Mark done' })
    expect(next('6-waiting', { merge: { ready: true, canMerge: true } }).primary).toEqual({ kind: 'merge', label: 'Merge' })
  })

  it('a PR closed without merging leads with Mark done, whatever else the card would say, and keeps that beside it', () => {
    const idle = next('6-waiting', { closed: 'closed' })
    expect(idle).toMatchObject({ says: 'The pull request was closed without merging. This review stays here until you mark it done.', notes: [], primary: { kind: 'clean', label: 'Mark done' } })
    expect(idle.secondary).toEqual(next('6-waiting', {}).primary)
    // While Flow works on it nothing stops by itself: the panel still says what it does, with Stop beside Mark done.
    const s = review('1-reviewing')
    const going = nextReview(s, reviewView(s), { closed: 'closed', canStop: true })
    expect(going.state).toBe('running')
    expect(going.says).toMatch(/ The pull request was closed without merging\.$/)
    expect(going).toMatchObject({ primary: { kind: 'clean', label: 'Mark done' }, secondary: { kind: 'stop' } })
  })

  it("a review's stops: one that holds it is the sentence, one that does not a note; no way to run it is the page's", () => {
    const s = review('5-comments')
    const at = (needs_you: TaskStatus['needs_you']) => nextReview({ ...s, needs_you }, reviewView({ ...s, needs_you }))
    expect(at([{ code: 'added_test_failed', title: 'A case you added fails', action: 'decide', items: [{ key: 'H1', label: 'Saving an empty order' }] }])).toMatchObject({
      state: 'needs_you', says: expect.stringMatching(/^A case you added fails/), primary: { kind: 'tab', label: 'See the finding', tab: 'decisions' } })
    const quiet = at([{ code: 'app_not_started', title: "It didn't start", action: 'test', blocks: false },
      { code: 'no_stack', title: "Flow can't run this yet", action: 'stack_init', blocks: false }])
    expect(quiet.primary?.label).toBe('Read them')
    expect(quiet.notes).toEqual([{ text: "It didn't start for the tests, so only the code was reviewed", tab: 'behaviour', needs: true }])
    // Every stop's line is a whole sentence, alone or after what is owed first.
    for (const code of ['added_test_failed', 'decision_not_followed'] as const)
      expect(at([{ code, title: 'x', action: 'decide', items: [{ key: 'H1', label: 'Saving an empty order' }] }]).says).toMatch(/[.!?…]$/)
  })

  it("someone else's PR Flow has not run is a note to Behaviour, where Run their code is; it never holds the review", () => {
    const s = review('5-comments')
    const why = "devon isn't a member of this repository, so Flow hasn't run their code."
    const needs_you = [{ code: 'untrusted_author', title: why, action: 'run-code', action_label: 'Run their code', blocks: false }]
    const v = nextReview({ ...s, needs_you }, reviewView({ ...s, needs_you }))
    expect(v.primary?.label).toBe('Read them')
    expect(v.notes).toEqual([{ text: "devon isn't a member of this repository, so Flow hasn't run their code", tab: 'read', needs: true }])
  })

  it('its steps are its own, the same on the board and the page', () => {
    expect(['1-reviewing', '2-ready-to-read', '3-triage', '5-comments', '6-waiting'].map((n) => reviewStage(review(n).phase ?? '')))
      .toEqual(['reviewing', 'your_turn', 'your_turn', 'your_turn', 'waiting_on_author'])
  })
})

describe('a review that did not finish', () => {
  const review = (name: string): TaskStatus => JSON.parse(readFileSync(join(FIX, 'review', 'status', `${name}.json`), 'utf8'))
  const ROOT = "Claude won't run as root, and Flow runs as root on that machine. Update Flow there: newer versions let Claude run on a server as root."
  const failed = (lane: string, name: string, why: Partial<FailedReview> = { cause: 'root', says: ROOT, line: '--dangerously-skip-permissions cannot be used with root/sudo privileges' }): FailedReview =>
    ({ lane, name, log: `/home/tester/work/acme-42/logs/${lane}-20261217-101500.log`, ...why })
  const stop = (reviews: FailedReview[], action = 'review') => ({ code: 'review_failed', title: 'x', action, reviews })
  const onReview = (reviews: FailedReview[]) => {
    const s = { ...review('3-triage'), needs_you: [stop(reviews)] }
    return nextReview(s, reviewView(s))
  }

  it('names the one review that failed and says why, with Try again and Show details', () => {
    expect(onReview([failed('review-security', 'security review')])).toMatchObject({
      state: 'needs_you', says: `The security review didn't finish. ${ROOT}`,
      primary: { kind: 'action', label: 'Try again', action: 'review' }, secondary: { kind: 'details', label: 'Show details' } })
  })

  it('names two, and three, and says a reason they share once', () => {
    expect(onReview([failed('review-security', 'security review'), failed('review-usability', 'usability review')]).says)
      .toBe(`The security and usability reviews didn't finish. ${ROOT}`)
    expect(onReview([failed('review-security', 'security review'), failed('review-usability', 'usability review'), failed('gate', 'simplicity check')]).says)
      .toBe(`The security and usability reviews and the simplicity check didn't finish. ${ROOT}`)
    expect(failedNames([failed('review-bugs', 'bugs review'), failed('review-bugs-codex', 'bugs review'), failed('review-impact', 'impact review'), failed('review-writing', 'writing review')]))
      .toBe('The bugs, impact and writing reviews')
  })

  it('past three, names two and counts the rest', () => {
    const lanes = ['bugs', 'security', 'impact', 'usability', 'writing'].map((x) => failed(`review-${x}`, `${x} review`))
    expect(onReview(lanes).says).toBe(`The bugs, security and 3 other reviews didn't finish. ${ROOT}`)
  })

  it("an unknown cause is the tool's own line; different reasons say the first one's, naming its review", () => {
    expect(onReview([failed('review-impact', 'impact review', { line: 'unexpected token at line 3' })]).says)
      .toBe("The impact review didn't finish. It ended with: unexpected token at line 3.")
    expect(onReview([failed('review-impact', 'impact review', { line: 'unexpected token at line 3' }), failed('review-security', 'security review', { cause: 'limit', says: 'Codex has reached its usage limit. Try again once it resets.' })]).says)
      .toBe("The impact and security reviews didn't finish. The impact review ended with: unexpected token at line 3.")
    expect(onReview([failed('review-security', 'security review', { cause: 'limit', says: 'Codex has reached its usage limit. Try again once it resets.' }), failed('review-impact', 'impact review', { line: 'unexpected token at line 3' })]).says)
      .toBe("The security and impact reviews didn't finish. Security review: Codex has reached its usage limit. Try again once it resets.")
    // Nothing said at all: only who.
    expect(onReview([failed('review-impact', 'impact review', {})]).says).toBe("The impact review didn't finish.")
    expect(failedWhy(failed('review-impact', 'impact review', {}))).toBe('')
  })

  it("an older engine's stop, with only the stages in its detail, still names them", () => {
    const s = { ...review('3-triage'), needs_you: [{ code: 'review_failed', title: 'A review did not finish', detail: 'review-security, gate', action: 'review' }] }
    expect(nextReview(s, reviewView(s)).says).toBe("The security review and the simplicity check didn't finish.")
  })

  it("on a build, it holds the card, and Try again runs the build", () => {
    const s = { ...status('6-ready-to-test'), needs_you: [stop([failed('review-security', 'security review')], 'run')] }
    expect(nextView(s)).toMatchObject({ state: 'needs_you', says: `The security review didn't finish. ${ROOT}`,
      primary: { kind: 'action', label: 'Try again', action: 'run' }, secondary: { kind: 'details', label: 'Show details' } })
  })
})
