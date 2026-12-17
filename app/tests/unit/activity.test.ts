// Activity's groups use the stage names the board and the page's steps use (design.md section 24).
import { describe, expect, it } from 'vitest'
import { activity, activityGroups, activityStage, foldBackground, type ActivityItem } from '../../src/shared/logic'
import { engineWords } from '../../src/shared/display'
import type { FlowEvent } from '../../src/shared/types'

/** The group labels a run of engine steps lands in, in order, each once. */
function groups(stages: string[], kind: 'build' | 'review'): string[] {
  const out: string[] = []
  let label: string | null = null
  for (const st of stages) {
    label = activityStage(st, kind, label) ?? label
    if (label && out[out.length - 1] !== label) out.push(label)
  }
  return out
}

describe('activityStage', () => {
  it('a change: Planning, Building, Discussion, In review', () => {
    expect(groups(['plan', 'plan-review', 'approve', 'implement', 'gate', 'review-bugs', 'autofix', 'test', 'discuss', 'finish', 'pr'], 'build'))
      .toEqual(['Planning', 'Building', 'Discussion', 'In review'])
  })
  it('a test pass or a merge check after the build stays in the stage it ran in', () => {
    expect(groups(['implement', 'test', 'discuss', 'test', 'review-merge@3f2a9c1d7e05'], 'build')).toEqual(['Building', 'Discussion'])
    expect(groups(['pr', 'test'], 'build')).toEqual(['In review'])
  })
  it('the plan reopened after the build goes back to Planning, then Building', () => {
    expect(groups(['implement', 'test', 'discuss', 'plan', 'approve', 'implement'], 'build')).toEqual(['Building', 'Discussion', 'Planning', 'Building'])
  })
  it('a review: Reviewing, then Your turn; never the build words', () => {
    expect(groups(['review-writing', 'gate', 'review-bugs', 'test', 'triage', 'test'], 'review')).toEqual(['Reviewing', 'Your turn'])
    expect(groups(['triage', 'review-bugs'], 'review')).toEqual(['Your turn', 'Reviewing'])
  })
  it('a step it does not know stays where it is', () => {
    expect(activityStage('something-new', 'build', 'Discussion')).toBeNull()
  })
})

// Activity as a history of outcomes: one row per thing that happened, said as how it went.
describe('activity: one row per outcome', () => {
  const at = (min: number) => `2026-12-12T10:${String(min).padStart(2, '0')}:00`
  let seq = 0
  const ev = (min: number, e: Partial<FlowEvent>) => ({ seq: ++seq, at: at(min), ...e }) as FlowEvent
  const progress = (min: number, command: string, step: number, of: number, started: number, state = 'running', label = 'A step') =>
    ev(min, { type: 'progress', command, step, of, label, command_started: at(started), state } as Partial<FlowEvent>)
  const stage = (min: number, name: string, status: string, more: Partial<FlowEvent> = {}) => ev(min, { type: 'stage', stage: name, status, ...more })
  const notice = (min: number, code: string | undefined, message: string, more: Partial<FlowEvent> = {}) => ev(min, { type: 'notice', ...(code ? { code } : {}), message, ...more })
  const texts = (items: ActivityItem[]) => items.map((i) => i.text)

  it('a test pass is one row: what it ran, with the whole command’s time and no step count, linking to the tests', () => {
    const items = activity([progress(1, 'test', 1, 2, 1), stage(2, 'test', 'running'),
      stage(3, 'test', 'done', { tested: { cases: 1, again: true, pass: 1, fail: 0, untestable: 0, needs_you: 0 } }), progress(3, 'test', 2, 2, 1, 'done')])
    expect(items).toEqual([expect.objectContaining({ text: 'Tested 1 case again: 1 passed', took: 120, link: 'tests' })])
    expect(texts(items).join()).not.toMatch(/steps?\b/)
  })

  it('the plan’s command merges into what it wrote; while it runs, its row leads and says where it is', () => {
    const running = activity([progress(1, 'plan', 1, 2, 1, 'running', 'Write the plan'), stage(1, 'plan', 'running')])
    expect(texts(running)).toEqual(['Planning · 1 of 2: write the plan'])
    const done = activity([progress(1, 'plan', 1, 2, 1), stage(1, 'plan', 'running'), stage(6, 'plan', 'done'), stage(7, 'plan-review', 'done'), progress(8, 'plan', 2, 2, 1, 'done')])
    expect(done.map((i) => [i.text, i.link])).toEqual([['Plan written', 'plan'], ['Plan reviewed', 'decisions']])
    // A build that has started leads the Building group, not the Planning one it began in.
    const building = activityGroups(activity([stage(1, 'approve', 'done'), progress(2, 'run', 1, 5, 2, 'running', 'Build it'), stage(2, 'implement', 'running')]), 'build')
    expect(building.map((g) => [g.label, texts(g.items)])).toEqual([['Building', ['Building · 1 of 5: build it']], ['Planning', ['You approved the plan']]])
  })

  it('sending the plan for review: its row says where it is, then merges into the review and the approval', () => {
    const running = activity([progress(1, 'approve', 1, 2, 1, 'running', "Tidy the plan's wording")])
    expect(texts(running)).toEqual(["Reviewing the plan · 1 of 2: tidy the plan's wording"])
    const done = activity([progress(1, 'approve', 1, 2, 1), progress(4, 'approve', 2, 2, 1, 'running', 'Review the plan'),
      stage(7, 'plan-review', 'done'), stage(7, 'approve', 'done'), progress(7, 'approve', 2, 2, 1, 'done')])
    expect(texts(done)).toEqual(['Plan reviewed', 'You approved the plan'])
  })

  it('the walkthrough is said as the tabs it fills, and a failed one is never quiet', () => {
    const [row] = activity([progress(1, 'doc', 1, 1, 1, 'running', 'Write the walkthrough'), progress(6, 'doc', 1, 1, 1, 'done')])
    expect(row).toMatchObject({ text: 'Updated Behaviour and How it’s built', took: 300, background: 'writeup', link: 'writeup' })
    expect(texts(activity([progress(1, 'doc', 1, 1, 1, 'running', 'Write the walkthrough')]))).toEqual(['Updating Behaviour and How it’s built · write it up'])
    const failed = activity([progress(1, 'doc', 1, 1, 1), progress(2, 'doc', 1, 1, 1, 'failed'), ev(2, { type: 'command', command: 'doc', code: 1, error: 'The agent stopped' })])
    expect(failed).toEqual([expect.objectContaining({ tone: 'bad', text: 'Updating Behaviour and How it’s built stopped: the agent stopped' })])
    expect(failed[0].background).toBeUndefined()
  })

  it('names a test case by its title, never its id', () => {
    const rows = activity([notice(1, undefined, "You said T3 (An empty list averages to zero) can't be proven right now."),
      notice(2, undefined, 'You did the step T2 (Sign in with a magic link) was waiting on: it worked.')])
    expect(rows.map((r) => [r.text, r.link])).toEqual([["You said “An empty list averages to zero” can't be proven right now", 'tests'],
      ['You did the step “Sign in with a magic link” was waiting on: it worked', 'tests']])
    expect(engineWords(texts(rows).join(' '))).toEqual([])
  })

  it('what the person did starts with "You"', () => {
    const rows = activity([stage(1, 'approve', 'done'), notice(2, 'replan_opened', 'The plan is open to change; the build waits until you approve it.'),
      notice(3, 'replan_approved', 'The new plan is approved.'), stage(4, 'triage', 'done'),
      notice(5, 'pr_addition', 'Added a line to the description for the pull request.', { where: 'description' }),
      notice(6, 'base_update_undone', 'Undid the update from main. The branch is back as it was.')])
    expect(texts(rows)).toEqual(['You approved the plan', 'You reopened the plan to change it', 'You approved the new plan',
      'You went through the findings', 'You added a line to the pull request’s description', 'You undid the update from main; the branch is back as it was'])
  })

  it('a discussion’s end says what came of it, never "Discussion done", and never the branch', () => {
    const checked = activity([stage(1, 'discuss', 'running'), stage(9, 'discuss', 'done'), stage(10, 'gate', 'running'), stage(11, 'gate', 'done'),
      notice(12, 'fix_check_clean', 'acme-branch: the check of the fixes came back clean')])
    expect(texts(checked)).toEqual(['Checked what the chat changed: nothing to fix', 'Checked it is as simple as it can be'])
    const found = activity([stage(1, 'discuss', 'done'), notice(5, 'fix_check_findings', 'acme-branch: the check ended with 2 findings to read', { count: 2 })])
    expect(found.map((r) => [r.text, r.link])).toEqual([['Checked what the chat changed: 2 things to read', 'findings']])
    expect(texts(activity([stage(1, 'discuss', 'done'), stage(2, 'gate', 'running')]))).toEqual(['Checking what the chat changed', 'Simplicity check started'])
    expect(texts(activity([stage(1, 'discuss', 'done'), stage(2, 'finish', 'done')]))).toEqual(['The chat changed no code', 'Final checks passed'])
    expect(texts(activity([notice(1, 'fix_check_clean', 'acme-branch: the check of the fixes came back clean')]))).toEqual(['Checked the fixes: nothing to fix'])
  })

  it('background work folds into one quiet line per stage group that opens to it; failures and stops never fold', () => {
    const rows = activity([stage(1, 'implement', 'done'),
      progress(2, 'doc', 1, 1, 2), progress(7, 'doc', 1, 1, 2, 'done'),
      // Opened and kept with nothing changed: the sub-second run merges into "kept", and it is quiet.
      notice(8, 'replan_opened', 'The plan is open to change; the build waits until you approve it.'),
      ev(9, { type: 'progress', command: 'plan', step: 1, of: 2, label: 'Write the plan', command_started: '2026-12-12T10:09:00', state: 'running' } as Partial<FlowEvent>),
      notice(9, 'replan_kept', 'Kept the old plan.'),
      ev(9, { type: 'progress', command: 'plan', step: 1, of: 2, label: 'Write the plan', command_started: '2026-12-12T10:09:00', state: 'done' } as Partial<FlowEvent>),
      // A test drafted in a moment: a run under a second that left nothing.
      ev(10, { type: 'progress', command: 'test', step: 1, of: 2, label: 'Start the app', command_started: '2026-12-12T10:10:00', state: 'done' } as Partial<FlowEvent>),
      progress(11, 'doc', 1, 1, 11), progress(15, 'doc', 1, 1, 11, 'failed'), ev(15, { type: 'command', command: 'doc', code: 1, error: 'out of time' }),
      ev(16, { type: 'needs_you', code: 'high_findings', keys: ['A'] }),
      progress(17, 'doc', 1, 1, 17), progress(21, 'doc', 1, 1, 17, 'done')])
    const [building] = activityGroups(rows, 'build')
    expect(texts(building.items)).toEqual(['Flow kept Behaviour up to date twice; 2 steps changed nothing',
      'Needs you: 1 serious finding to decide', 'Updating Behaviour and How it’s built stopped: out of time', 'You reopened the plan to change it', 'Built'])
    const fold = building.items[0]
    expect(fold).toMatchObject({ folded: true, at: at(21) })
    expect(texts(fold.children!)).toEqual(['Updated Behaviour and How it’s built', 'You kept the plan as it was', 'Testing: nothing to do', 'Updated Behaviour and How it’s built'])
    expect(foldBackground([{ seq: 1, at: '', tone: 'good', text: 'x', background: 'writeup' }])[0].text).toBe('Flow kept Behaviour up to date once')
  })

  it('a round of reviews and a review done link to the findings', () => {
    const rows = activityGroups(activity([stage(1, 'review-bugs', 'done'), ev(2, { type: 'ready', code: 'review_done', message: 'x review done: 1 high.' })]), 'review')
    expect(rows[0].items.map((r) => [r.text.split(':')[0], r.link])).toEqual([['The review is done', 'findings'], ['Reviews · 1 done', 'findings']])
  })
})
