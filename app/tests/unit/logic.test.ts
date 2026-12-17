import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  activity,
  needsYouText,
  plainMessage,
  readyText,
  groupDecisions,
  groupReviews,
  planReviewLine,
  primaryAction,
  progressOf,
  settleStops,
  stageGroups,
  phaseStrip,
  phaseOfStage,
  secondaryAction,
  stageName,
  nowDoing,
  staleSince,
  summarize,
  untestedNoStack,
  codeNotRun
} from '@shared/logic'
import { nextView } from '@shared/stages'
import type { FlowEvent, TaskStatus } from '@shared/types'

const FIX = join(__dirname, '..', '..', 'fixtures')
const status = (name: string): TaskStatus => JSON.parse(readFileSync(join(FIX, 'status', `${name}.json`), 'utf8'))
const jsonl = <T>(file: string): T[] =>
  readFileSync(join(FIX, file), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))

describe('board columns', () => {
  it('summarizes a task for its board tile', () => {
    const s = summarize(status('5-needs-you'))!
    expect(s.phase).toBe('needs_you')
    expect(s.needsYou).toBe(1)
    expect(s.running).toBe(false)
    expect(s.progress).toBeGreaterThan(0.5)
    expect(summarize({ task: null })).toBeNull()
  })

  it("counts what the change's record waits on, so its tile says Needs you as its Next panel does", () => {
    const built = status('6-ready-to-test')
    expect(summarize(built)!.needsYou).toBe(0)
    const record = { behaviours: [], decisions: [], evidence: [], summary: { open: 4, conflicts: 1, decisions_followed: { not_followed: 1 } } }
    expect(summarize({ ...built, record } as TaskStatus)!.needsYou).toBe(6)
  })
})

describe('the one primary button', () => {
  const label = (name: string) => primaryAction(status(name)).label
  it('follows the build from plan to PR: the action itself, or none when the page asks or flow works', () => {
    expect(label('1-planning-open-decision')).toBe('')
    expect(label('2-plan-ready')).toBe('Approve plan')
    expect(label('3-approved')).toBe('Start building')
    expect(label('4-building')).toBe('')
    expect(label('5-needs-you')).toBe('')
    expect(label('6-ready-to-test')).toBe('Finish')
    expect(primaryAction(status('7-finished'))).toEqual({ kind: 'wait', label: '' })
  })
  it('offers no Approve plan until a plan is written', () => {
    const s = status('2-plan-ready')
    expect(primaryAction({ ...s, plan: { ...s.plan!, exists: false } }).label).toBe('')
  })
  it('offers Stop beside it while flow builds, with a question first', () => {
    expect(secondaryAction(status('4-building'))).toMatchObject({ label: 'Stop', title: 'Stop building?', body: 'Work done so far stays in the worktree.' })
    expect(secondaryAction(status('2-plan-ready'))).toBeNull()
  })
  it('passes over a stop that does not block (no stack to test in)', () => {
    const s = status('4-building')
    const noStack = { code: 'no_stack', title: "Flow can't run this yet", action: 'stack_init', blocks: false }
    expect(primaryAction({ ...s, running: [], needs_you: [noStack] }).label).toBe('Resume')
    expect(primaryAction({ ...status('5-needs-you'), needs_you: [noStack, ...(status('5-needs-you').needs_you ?? [])] }).label).toBe('')
  })
  it("is not a run while a chat turn holds the lock: the chat shows that turn and stops it itself", () => {
    const chatting = (name: string, command: string) => ({ ...status(name), running: [{ lock: '.lock', command, pid: 1 }] })
    expect(primaryAction(chatting('2-plan-ready', 'plan')).label).toBe('Approve plan')
    expect(primaryAction(chatting('6-ready-to-test', 'discuss')).label).toBe('Finish')
    expect(summarize(chatting('2-plan-ready', 'thread'))!.running).toBe(false)
    // A real run still is one.
    expect(secondaryAction(chatting('2-plan-ready', 'approve'))?.label).toBe('Stop')
    expect(summarize(chatting('2-plan-ready', 'approve'))!.running).toBe(true)
  })
  it('while the plan is sent for review: no button to send it again, and Stop says what stops', () => {
    const approving = { ...status('2-plan-ready'), running: [{ lock: 'run', command: 'approve', pid: 1 }] }
    expect(primaryAction(approving)).toEqual({ kind: 'wait', label: '' })
    expect(secondaryAction(approving)).toMatchObject({ title: 'Stop the plan review?', body: 'The plan stays as it is. Send it for review again when you’re ready.' })
    // Once approved, approve's lock is the run's: Stop building.
    expect(secondaryAction({ ...approving, phase: 'building' })).toMatchObject({ title: 'Stop building?' })
  })
  it('sends an answered plan to review, and shows Finish busy while it runs', () => {
    const s = status('1-planning-open-decision')
    s.needs_you = []
    s.plan = { ...s.plan!, open_decisions: (s.plan!.open_decisions ?? []).map((d) => ({ ...d, answer: 'yes' })), unanswered: [], ready: false }
    expect(primaryAction(s)).toEqual({ kind: 'action', label: 'Send plan for review', action: 'approve' })
    const f = status('7-finished')
    expect(primaryAction({ ...f, phase: 'finishing', pr: null, next: { action: 'pr', why: 'commit the change, then `flow pr`' } }).label).toBe('')
    expect(primaryAction({ ...f, phase: 'finishing', running: [{ lock: '.lock', command: 'finish', pid: 1 }] })).toEqual({ kind: 'wait', label: 'Finish' })
  })
  it('does not ask again about a high finding whose fix you already decided', () => {
    const s = status('5-needs-you')
    const key = s.findings!.open[0].key
    s.findings!.open[0] = { ...s.findings!.open[0], pending_fix: true }
    s.needs_you = [{ code: 'high_findings', title: 'High', detail: key, keys: [key], action: 'discuss' },
      { code: 'fixes_pending', title: 'Fixes', detail: key, action: 'discuss' }]
    expect(settleStops(s).needs_you!.map((n) => n.code)).toEqual(['fixes_pending'])
    expect(nextView(settleStops(s)).primary).toEqual({ kind: 'fix', label: 'Make the fixes' })
  })
  it('offers Try again, which runs the test pass again, when the app did not start', () => {
    const s = { ...status('6-ready-to-test'), needs_you: [{ code: 'app_not_started', title: "The app didn't start", detail: 'compose.yml does not parse', action: 'test' }] }
    expect(nextView(s).primary).toEqual({ kind: 'action', label: 'Try again', action: 'test' })
  })
  it('offers Check the merge for merges from the base branch no check has seen, and it never holds the card', () => {
    const merges = { code: 'merges_unchecked', title: 'The merge from the base branch is not checked', action: 'merge-check',
      action_label: 'Check the merge', blocks: false, merges: ['3f2a9c1d7e05'] }
    expect(nextView({ ...status('6-ready-to-test'), needs_you: [merges] }).notes[0].act).toEqual({ kind: 'action', label: 'Check the merge', action: 'merge-check' })
    expect(primaryAction({ ...status('6-ready-to-test'), needs_you: [merges] }).label).toBe('Finish')
    // While it runs, Stop asks about the merge check, not the build.
    const checking = { ...status('6-ready-to-test'), running: [{ lock: 'merge-check', command: 'merge-check', pid: 1 }] }
    expect(secondaryAction(checking)).toMatchObject({ title: 'Stop the merge check?', body: 'Check the merge runs it again.' })
    expect(stageName('review-merge@3f2a9c1d7e05')).toBe('Merge check')
  })
  it('names a review lane of the person\'s own by what it looks for (design.md section 34)', () => {
    expect(stageName('review-lane-rate-limits')).toBe('Rate limits review')
    expect(nowDoing('review-lane-rate-limits')).toBe('checking rate limits')
    expect(stageName('review-lane-auth-codex')).toBe('Auth codex review')
  })
  it('sends the plan review\'s findings to the conversation with a starting message, without naming Fable', () => {
    const p = nextView({ ...status('2-plan-ready'), needs_you: [{ code: 'plan_revise', title: 'Fable asked for changes', action: 'plan' }] }).primary!
    expect(p.kind === 'tab' && p.tab === 'conversation' && 'message' in p && p.message).toBeTruthy()
    expect(JSON.stringify(p)).not.toContain('Fable')
  })
})

describe('slim strip', () => {
  it('folds the stages into five phases and says the step in words', () => {
    const { phases, detail } = phaseStrip(status('5-needs-you').stages)
    expect(phases.map((p) => p.label)).toEqual(['Plan', 'Build', 'Test', 'Finish', 'PR'].slice(0, phases.length))
    expect(phases[0].status).toBe('done')
    expect(detail).toBe('Test · Your turn to try it')
    expect(phaseStrip(status('7-finished').stages).detail).toBe('')
    expect(phases.find((p) => p.id === 'build')!.steps.map((x) => x.label)).toContain('Simplicity check')
  })
  it('names the review count while the reviews run', () => {
    const s = status('4-building')
    expect(phaseStrip(s.stages, true).detail).toBe('Build · Writing the code')
    const reviewing = s.stages!.map((x) => (x.name === 'implement' || x.name === 'gate' ? { ...x, status: 'done' } : /^review-/.test(x.name) ? { ...x, status: 'running' } : x))
    expect(phaseStrip(reviewing).detail).toMatch(/^Build · Reviews 0 of \d+$/)
    expect(phaseOfStage('review-security')).toEqual({ id: 'build', label: 'Build' })
    expect(phaseOfStage('plan-review')).toEqual({ id: 'plan', label: 'Plan' })
  })
})

describe('stage strip', () => {
  it('folds the ten reviews into one step with counts', () => {
    const groups = stageGroups(status('5-needs-you').stages)
    expect(groups.map((g) => g.id)).toEqual(['plan', 'plan-review', 'approve', 'implement', 'gate', 'reviews', 'autofix',
      'test', 'discuss', 'finish', 'pr'])
    const reviews = groups.find((g) => g.id === 'reviews')!
    expect(reviews.status).toBe('done')
    expect(reviews.detail).toMatch(/of \d+ reviews, \d+ findings?/)
  })
  it('shows a stale review step and a running one', () => {
    const s = status('5-needs-you').stages!.map((x) => (x.name === 'review-security' ? { ...x, status: 'stale' } : x))
    expect(stageGroups(s).find((g) => g.id === 'reviews')!.status).toBe('stale')
    const r = s.map((x) => (x.name === 'implement' ? { ...x, status: 'running' } : x))
    expect(stageGroups(r).find((g) => g.id === 'implement')!.status).toBe('running')
  })
  it('shows the next step running while a run holds the lock', () => {
    const s = status('4-building')
    expect(stageGroups(s.stages).find((g) => g.id === 'implement')!.status).toBe('pending')
    expect(stageGroups(s.stages, true).find((g) => g.id === 'implement')!.status).toBe('running')
  })
  it('counts progress', () => {
    expect(progressOf(status('1-planning-open-decision').stages)).toBeLessThan(progressOf(status('6-ready-to-test').stages))
  })
})

describe('activity', () => {
  it('turns the real event log into readable lines with stops highlighted', () => {
    const items = activity(jsonl<FlowEvent>('task/events.jsonl'))
    // A stage that ended shows once, as its end.
    expect(items.some((i) => i.text === 'Built')).toBe(true)
    expect(items.some((i) => i.text === 'Build started')).toBe(false)
    expect(items.some((i) => i.text === 'Security review done')).toBe(true)
    expect(items.some((i) => i.tone === 'attention' && i.text.startsWith('Needs you'))).toBe(true)
    expect(items.every((i) => i.text)).toBe(true)
  })
  it("a step that ran on another of the person's tools says so plainly; which tools only under Details (design.md section 33)", () => {
    const [row] = activity([{ seq: 1, at: '', type: 'notice', code: 'runner_fallback', message: 'One step ran on another of your tools',
      detail: "Codex can't hold a session in Terminal, so planning ran on Claude Code." } as FlowEvent])
    expect(row.text).toBe('One step ran on another of your tools')
    expect(row.text).not.toMatch(/Codex|Claude/)
    expect(row.detail).toMatch(/Codex can't hold a session in Terminal/)
  })
  it('says the plan review in one line: its points, and whether the plan changed (P1-8)', () => {
    expect(planReviewLine(status('5-needs-you').plan)).toBe('Flow reviewed the plan and changed one thing')
    expect(planReviewLine(status('1-planning-open-decision').plan)).toBeNull()
  })
  it('folds each run of reviews into one row, the next a round 2 (P2-7)', () => {
    const st = (seq: number, stage: string, status: string) => ({ seq, at: '', type: 'stage', stage, status }) as FlowEvent
    const rows = groupReviews(activity([st(1, 'implement', 'done'), st(2, 'review-bugs', 'done'), st(3, 'review-security', 'done'),
      st(4, 'autofix', 'done'), st(5, 'review-bugs', 'done'), st(6, 'review-security', 'running')]))
    expect(rows.map((r) => r.text)).toEqual(['Built', 'Reviews · 2 done', 'Review fixes made', 'Reviews · round 2 · 1 done, 1 running'])
    // A round something came after has ended: never "running" there (QA fresh P7).
    const after = groupReviews(activity([st(1, 'review-bugs', 'done'), st(2, 'review-security', 'running'), st(3, 'autofix', 'done')]))
    expect(after.map((r) => [r.text, r.tone])).toEqual([['Reviews · 1 done', 'good'], ['Review fixes made', 'good']])
    // Flow's own steps say what happened.
    expect(activity([st(1, 'gate', 'done'), st(2, 'test', 'done')]).map((r) => r.text)).toEqual(['Checked it is as simple as it can be', 'Tried it end to end'])
    expect(rows[1].children?.map((c) => c.text)).toEqual(['Bugs review done', 'Security review done'])
    // With the review-fix loop's rounds: what it fixed, and what it left for you.
    const loop = [{ round: 1, scope: 'whole change', raised: 8, screened: 0, applied: 7, deferred: 1, rejected: 0 }]
    expect(groupReviews(rows.flatMap((r) => r.children ?? [r]), loop)[1].text).toBe('Reviews · 2 done, 7 fixed, 1 for you')
  })
  it('shows a review group once: Claude and Codex halves are one row, done when the last half is', () => {
    const st = (seq: number, stage: string, status: string) => ({ seq, at: '', type: 'stage', stage, status }) as FlowEvent
    const items = activity([st(1, 'review-bugs', 'running'), st(2, 'review-bugs-codex', 'running'), st(3, 'review-bugs', 'done'),
      st(4, 'review-bugs-codex', 'done'), st(5, 'autofix', 'running'), st(6, 'review-bugs', 'running')])
    expect(items.map((i) => [i.seq, i.text])).toEqual([[4, 'Bugs review done'], [5, 'Review fixes started'], [6, 'Bugs review started']])
  })
  it('reports a failed command with its error', () => {
    const items = activity([{ seq: 1, at: '', type: 'command', command: 'finish', status: 'exit', code: 1, error: 'settle them' }])
    expect(items[0]).toMatchObject({ tone: 'bad', text: 'Finish stopped: settle them' })
  })
})

describe('decisions', () => {
  it('keeps the newest answer per subject and folds the rest', () => {
    const groups = groupDecisions(status('6-ready-to-test').decisions)
    const finding = groups.find((g) => g.subject.startsWith('BUG-1@'))!
    expect(finding.current.source).toBe('discuss')
    expect(finding.current.answer).toBe('drop')
    expect(finding.history.map((d) => d.answer)).toEqual(['deferred'])
    expect(groups.find((g) => g.subject === 'plan:Q1')!.current.answer).toBe('round half up')
  })
})

describe('ready and needs-you wording', () => {
  const events = jsonl<FlowEvent>('task/events.jsonl')
  it('words the real ready_to_test event without terminal phrasing', () => {
    const e = events.find((x) => x.type === 'ready' && x.code === 'ready_to_test')!
    // As logged since faa5291: what was open then, not a standing ask (qa: Activity said it after it was decided).
    expect(readyText(e)).toBe('Built and tested: 1 left for a decision, 7 fixed by Flow')
  })
  it('words plan_ready and unknown codes', () => {
    expect(readyText({ seq: 1, at: '', type: 'ready', code: 'plan_ready', message: 'the plan is ready to approve' })).toBe('The plan is ready to approve')
    // Approved, it is no longer ready to approve: the row goes (QA fresh P7).
    const plan = [{ seq: 1, at: '', type: 'ready', code: 'plan_ready', message: '' }, { seq: 2, at: '', type: 'stage', stage: 'approve', status: 'done' }] as FlowEvent[]
    expect(activity(plan.slice(0, 1)).map((i) => i.text)).toEqual(['The plan is ready to approve'])
    expect(activity(plan).map((i) => i.text)).toEqual(['You approved the plan'])
    expect(readyText({ seq: 1, at: '', type: 'ready', code: 'something_new', message: 'x ready. Then `flow finish` opens it.' })).toBe('X ready.')
    expect(readyText({ seq: 1, at: '', type: 'ready', code: 'ready_to_test', summary: '2 scenarios passed' })).toBe('Built and tested: 2 scenarios passed')
  })
  it('words needs-you stops from their codes', () => {
    expect(needsYouText(events.find((x) => x.type === 'needs_you' && x.code === 'open_decisions')!)).toBe('Needs you: 1 open question in the plan')
    expect(needsYouText({ seq: 1, at: '', type: 'needs_you', code: 'high_findings', keys: ['A', 'B'] })).toBe('Needs you: 2 serious findings to decide')
  })
  it('strips commands, paths and see-folder notes from any message', () => {
    expect(plainMessage("t ready for you (1 needs your decision; the loop ran 1 round, see autofix/). Read /w/t/walkthrough.html, then `flow discuss` what you'd change."))
      .toBe('T ready for you (1 needs your decision).')
    expect(activity(events).every((i) => !i.text.includes('`'))).toBe(true)
  })
})

describe('why a walkthrough is out of date', () => {
  const at = (name: string, finished: string) => ({ name, status: 'done', finished })
  const written = '2026-12-12T09:00:00Z'
  it('a test pass after it, with no code change since', () => {
    expect(staleSince({ stages: [at('implement', '2026-12-12T08:00:00Z'), at('test', '2026-12-12T10:00:00Z')] }, written)).toBe('the latest test pass')
  })
  it('the code changed after it', () => {
    expect(staleSince({ stages: [at('test', '2026-12-12T10:00:00Z'), at('autofix', '2026-12-12T10:30:00Z')] }, written)).toBe('the latest changes')
    expect(staleSince({ stages: [] }, null)).toBe('the latest changes')
  })
  it('the commits made since, when status counts them, before a test pass', () => {
    const stages = [at('test', '2026-12-12T10:00:00Z')]
    expect(staleSince({ stages, walkthrough: { commits_since: 2 } }, written)).toBe('the 2 newest commits')
    expect(staleSince({ stages, walkthrough: { commits_since: 1 } }, written)).toBe('the newest commit')
    expect(staleSince({ stages, walkthrough: { commits_since: 0 } }, written)).toBe('the latest test pass')
    expect(staleSince({ stages, walkthrough: { commits_since: null } }, written)).toBe('the latest test pass')
  })
  it('names the repository on a card across several when only one moved', () => {
    expect(staleSince({ stages: [], walkthrough: { commits_since: 3, repos_commits_since: { web: 0, api: 3 } } }, written)).toBe('the 3 newest commits in api')
    expect(staleSince({ stages: [], walkthrough: { commits_since: 3, repos_commits_since: { web: 1, api: 2 } } }, written)).toBe('the 3 newest commits')
  })
})

describe("someone else's PR Flow has not run", () => {
  it('says why while Flow waits for Run their code, and nothing once it may run it or the engine does not say', () => {
    const why = "devon isn't a member of this repository, so Flow hasn't run their code."
    expect(codeNotRun({ run_code: { allowed: false, by: null, authors: ['devon'], why } })).toBe(why)
    expect(codeNotRun({ run_code: { allowed: false, by: null, authors: [], why: null } })).toBe("Flow hasn't run this PR's code.")
    expect(codeNotRun({ run_code: { allowed: true, by: 'you', authors: ['devon'], why: null } })).toBeNull()
    expect(codeNotRun({ run_code: { allowed: true, by: 'member', authors: [], why: null } })).toBeNull()
    expect(codeNotRun({})).toBeNull()
    expect(codeNotRun(null)).toBeNull()
  })
})

describe('not tested for want of a way to run the app', () => {
  it('the no_stack stop, or that stop set aside, and nothing else', () => {
    expect(untestedNoStack({ needs_you: [{ code: 'no_stack', title: 'x', action: 'stack_init' }] })).toBe(true)
    expect(untestedNoStack({ needs_you: [], dismissed_stops: ['no_stack'] })).toBe(true)
    expect(untestedNoStack({ needs_you: [{ code: 'verify_failed', title: 'x', action: 'finish' }] })).toBe(false)
    expect(untestedNoStack({})).toBe(false)
  })
})
