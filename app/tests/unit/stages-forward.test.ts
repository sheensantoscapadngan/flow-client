// The stage strip only moves forward (design.md section 24): the card shows the furthest stage it reached, rework is
// said inside it, and long steps say which round they are on, with an estimate per round.
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { BUILD_STAGES, buildStage, columnOf, nextView, shownStage } from '@shared/stages'
import { fraction, progressLine, stepList, toWorking, whenWords } from '@shared/progress'
import { primaryAction, summarize } from '@shared/logic'
import type { Phase, TaskStatus } from '@shared/types'

const T0 = Date.parse('2026-12-18T10:00:00Z')
const iso = (s: number) => new Date(T0 + s * 1000).toISOString().replace(/\.\d+Z$/, '+00:00')

function card(phase: Phase, action: string, reached: string | null, extra: Partial<TaskStatus> = {}): TaskStatus {
  return {
    task: { name: 'ABC-123', folder: '/x', kind: 'build', title: 'Export orders', ticket: null, request: null, branch: 'ABC-123', worktree: '/x' },
    phase, next: { action, why: '' }, needs_you: [], running: [], stages: [],
    ...(reached ? { reached: { stage: reached, back: null } } : {}),
    ...extra
  } as unknown as TaskStatus
}

const order = (id: string) => BUILD_STAGES.findIndex((x) => x.id === id)

describe('the stage strip only moves forward', () => {
  it('stays where the card reached across rework the person did not choose', () => {
    // One change's life as the engine reports it, step by step.
    const seq: TaskStatus[] = [
      card('planning', 'plan', 'planning'),
      // The plan review asked for changes before approval: still Planning, its reason on the Next panel.
      card('needs_you', 'plan', 'planning', { needs_you: [{ code: 'plan_revise', detail: '', action: 'plan' }] as TaskStatus['needs_you'] }),
      card('building', 'run', 'building', { running: [{ lock: 'run', command: 'approve', pid: 1 }] as TaskStatus['running'] }),
      // The simplicity check sent the build back: the engine's next step is run again.
      card('building', 'run', 'building', { running: [{ lock: 'run', command: 'run', pid: 1 }] as TaskStatus['running'] }),
      card('ready_to_test', 'finish', 'discussion'),
      // Edits made while discussing it: the reviews and the test are stale, so the next step is run.
      card('discussing', 'run', 'discussion', { running: [{ lock: 'discuss', command: 'discuss', pid: 2 }] as TaskStatus['running'] }),
      card('building', 'run', 'discussion', { running: [{ lock: 'run', command: 'run', pid: 3 }] as TaskStatus['running'] }),
      // A plan edit on the built change waits for approval (the plan_changed stop) without leaving Discussion.
      card('needs_you', 'run', 'discussion'),
      card('ready_to_test', 'finish', 'discussion'),
      card('finished', 'done', 'in_review')
    ]
    const shown = seq.map((s) => shownStage(s))
    expect(shown).toEqual(['planning', 'planning', 'building', 'building', 'discussion', 'discussion', 'discussion', 'discussion', 'discussion', 'in_review'])
    for (let i = 1; i < shown.length; i++) expect(order(shown[i])).toBeGreaterThanOrEqual(order(shown[i - 1]))
    // Where the work is can go back; the strip cannot.
    expect(buildStage(seq[6])).toBe('building')
  })

  it('is the board column too, and an older engine without `reached` keeps where the work is', () => {
    expect(columnOf({ kind: 'build', phase: 'building', next: { action: 'run', why: '' }, running: true, reached: { stage: 'discussion' } })).toBe('discussion')
    expect(shownStage(card('building', 'run', null))).toBe('building')
    expect(shownStage(card('ready_to_test', 'finish', 'building'))).toBe('discussion')
  })

  it('never moves back, not even when the plan of a built card is reopened', () => {
    // The engine's phase is planning while the plan is open to change; the card stays where it reached.
    const reopened = card('planning', 'plan', 'discussion', { replan: { open: true, at: null, why: null, changed: false } })
    expect(shownStage(reopened)).toBe('discussion')
    expect(columnOf({ kind: 'build', phase: 'planning', next: { action: 'plan', why: '' }, running: false, reached: { stage: 'discussion' } })).toBe('discussion')
    // The new plan approved and built: rework inside Discussion, said as such.
    const w = { command: 'run', phase: 'implement', step: 1, of: 5, label: 'Build it', state: 'running', pid: 1, started: iso(0), estimate_s: 1200, rework: 'plan' }
    const building = card('building', 'run', 'discussion', { running: [{ lock: 'run', command: 'run', pid: 4 }] as TaskStatus['running'], working: w, next: { action: 'run', why: '', state: 'running' } as TaskStatus['next'] })
    expect(shownStage(building)).toBe('discussion')
    expect(nextView(building).says).toBe('Building what the plan change needs. Nothing needed from you.')
  })

  it('says a re-check in Discussion as rework, never Building', () => {
    const w = { command: 'run', phase: 'reviews', step: 3, of: 5, label: 'Review it', state: 'running', pid: 1, started: iso(0), estimate_s: 600, rework: 'edits' }
    const running = card('building', 'run', 'discussion', { running: [{ lock: 'run', command: 'run', pid: 3 }] as TaskStatus['running'], working: w, next: { action: 'run', why: '', state: 'running' } as TaskStatus['next'] })
    expect(nextView(running).says).toBe('Re-checking your edits. Nothing needed from you.')
    expect(progressLine(toWorking(w)!, T0 + 60_000)).toMatch(/^Re-checking your edits · 3 of 5: review it/)
    // Not running: the panel offers the re-check, inside Discussion.
    const waiting = card('ready_to_test', 'run', 'discussion', { next: { action: 'run', why: '', state: 'ready' } as TaskStatus['next'] })
    const v = nextView(waiting)
    expect(v.says).toMatch(/changed after Flow tested it/)
    expect(v.primary).toMatchObject({ kind: 'action', action: 'run', label: 'Re-check it' })
    // An engine that does not mark the run as rework (an older one, or a first event before it did): a run on a card
    // that reached Discussion is still a re-check, on the panel and the board tile, never "Building".
    const bare = { ...w, step: 1, label: 'Build it', rework: undefined }
    const older = card('building', 'run', 'discussion', { running: [{ lock: 'run', command: 'run', pid: 3 }] as TaskStatus['running'], working: bare, next: { action: 'run', why: '', state: 'running' } as TaskStatus['next'] })
    const view = nextView(older)
    expect(view.says).toBe('Re-checking your edits. Nothing needed from you.')
    expect(progressLine(view.working!, T0 + 60_000)).toMatch(/^Re-checking your edits · /)
    expect(progressLine(summarize(older)!.working!, T0 + 60_000)).toMatch(/^Re-checking your edits · /)
    expect(progressLine(summarize(older)!.working!, T0 + 60_000)).not.toMatch(/Building/)
    // A first build still says Building.
    expect(nextView(card('building', 'run', 'building', { phase: 'approved' })).primary).toMatchObject({ label: 'Start building' })
  })

  it('tests out of date after the build: Discussion, never a test pass by itself; finishing tests it again (design.md section 18)', () => {
    const stale = card('ready_to_test', 'finish', 'discussion', { test: { full: { at: '2026-12-18T09:00:00', fresh: false } } as unknown as TaskStatus['test'] })
    expect(shownStage(stale)).toBe('discussion')
    const v = nextView(stale)
    expect(v.says).toBe('The code changed after the last test pass. Opening the pull request tests it again first.')
    expect(v.primary).toMatchObject({ kind: 'action', action: 'finish', label: 'Open the pull request' })
    const fresh = card('ready_to_test', 'finish', 'discussion', { test: { full: { at: '2026-12-18T09:00:00', fresh: true } } as unknown as TaskStatus['test'] })
    expect(nextView(fresh).says).toBe('Built and tested by Flow. Try it, ask about it, then open the pull request.')
  })
})

describe('a change past Planning is never sent back to approve its plan', () => {
  const FIX = join(import.meta.dirname, '..', '..', 'fixtures', 'status')
  const approves = (s: TaskStatus) => {
    const v = nextView(s)
    const p = primaryAction(s)
    return [v.primary, v.secondary, ...v.notes.map((n) => n.act)].some((a) => a?.kind === 'action' && a.action === 'approve')
      || (p.kind === 'action' && p.action === 'approve')
  }

  it('offers no plan approval on any status whose stage line shows Discussion or later', () => {
    // Every fixture status, with each furthest stage it could have reached: where the stage line is past Planning and
    // Building (the change is built) and the plan is not reopened, neither the Next panel nor the top bar asks to
    // approve the plan, whatever the engine's phase and next step say.
    const shapes: TaskStatus[] = []
    for (const f of readdirSync(FIX).filter((x) => x.endsWith('.json'))) {
      const s = JSON.parse(readFileSync(join(FIX, f), 'utf8')) as TaskStatus
      for (const r of BUILD_STAGES) shapes.push({ ...s, reached: { stage: r.id, back: null } } as unknown as TaskStatus)
    }
    const past = shapes.filter((s) => order(shownStage(s)) >= order('discussion'))
    expect(past.some((s) => s.next?.action === 'approve')).toBe(true)
    for (const s of past) expect(approves(s)).toBe(false)
    // Before the build, approving the plan is offered as ever.
    expect(shapes.filter((s) => shownStage(s) === 'planning').some(approves)).toBe(true)
  })

  it('a kept plan on a discussed change never approved: Discussion, and a check of the code inside it', () => {
    const plan = { exists: true, valid: true, ready: true, approved: false, plan_review_enabled: true, open_decisions: [],
      review: { verdict: 'revise', answered: true, findings: [] } } as unknown as TaskStatus['plan']
    // An engine that still says the plan waits: the stage line says Discussion, and so does the Next panel.
    const waiting = card('planning', 'approve', 'discussion', { plan, next: { action: 'approve', why: '', state: 'needs_you' } as TaskStatus['next'] })
    expect(shownStage(waiting)).toBe('discussion')
    expect(approves(waiting)).toBe(false)
    expect(nextView(waiting).says).not.toMatch(/approve/i)
    // The engine settles the plan by the work: what is left is Flow checking code it never built, inside Discussion.
    const settled = card('approved', 'run', 'discussion', { plan: { ...plan, approved: true } as TaskStatus['plan'],
      stages: [{ name: 'implement', status: 'pending' }] as TaskStatus['stages'], next: { action: 'run', why: '', state: 'ready' } as TaskStatus['next'] })
    const v = nextView(settled)
    expect(v.says).toBe("Flow hasn't reviewed or tested this code yet. It checks it before the pull request.")
    expect(v.primary).toMatchObject({ kind: 'action', action: 'run', label: 'Check it' })
    // Reopened on purpose, the plan is changed and approved inside Discussion (its banner's Done changing).
    const reopened = card('planning', 'approve', 'discussion', { plan, replan: { open: true, at: null, why: null, changed: true } })
    expect(primaryAction(reopened)).toMatchObject({ label: 'Done changing', action: 'approve' })
  })
})

describe('rounds: which attempt or round a long step is on, with an estimate per round', () => {
  const run = (round: Record<string, unknown>, extra: Record<string, unknown> = {}) => toWorking({
    command: 'run', phase: 'simplicity', step: 2, of: 5, label: 'Check it is as simple as it can be', state: 'running', pid: 1,
    steps: ['Build it', 'Check it is as simple as it can be', 'Review it', 'Fix what the reviews found', 'Try it end to end'],
    started: iso(0), estimate_s: 300, later_s: 2400, round, ...extra
  })!

  it('names a build attempt and why it was sent back', () => {
    const w = run({ kind: 'build', n: 3, of: 3, why: 'simplicity', doing: 'building', count: null, started: iso(1800), estimate_s: 600 })
    expect(progressLine(w, T0 + 1900_000)).toBe('Building, attempt 3: the simplicity check asked for a simpler change · about 48 min left')
    expect(progressLine(w, T0 + 1900_000, false)).toBe('Attempt 3: the simplicity check asked for a simpler change · about 48 min left')
    const checking = run({ kind: 'build', n: 2, of: 3, why: 'simplicity', doing: 'checking', started: iso(600), estimate_s: 300 })
    expect(progressLine(checking, T0 + 660_000)).toMatch(/^Building, attempt 2: checking it is as simple as it can be · /)
    expect(stepList(checking, T0 + 660_000)[1]).toMatchObject({ label: 'Check it is as simple as it can be · attempt 2', state: 'current', took: 660 })
  })

  it('names a fix round and what it is doing', () => {
    const fix = (doing: string, count: number) => run({ kind: 'fix', n: 2, of: 3, doing, count, started: iso(3000), estimate_s: 600 },
      { phase: 'autofix', step: 4, label: 'Fix what the reviews found', later_s: 900 })
    expect(progressLine(fix('reviewing', 3), T0 + 3060_000)).toBe('Building · Fixing what the reviews found, round 2: re-reviewing 3 fixes · about 24 min left')
    expect(progressLine(fix('fixing', 1), T0 + 3060_000)).toMatch(/round 2: fixing 1 finding · /)
    expect(progressLine({ ...fix('reviewing', 3), rework: 'edits' }, T0 + 3060_000)).toMatch(/^Re-checking your edits · Fixing what the reviews found, round 2/)
  })

  it('says longer than usual only against the round’s estimate, and the bar never goes back for a new round', () => {
    // An hour into the step, but only five minutes into its second round: on time.
    const w = run({ kind: 'fix', n: 2, of: 3, doing: 'fixing', count: 2, started: iso(3300), estimate_s: 600 }, { estimate_s: 900, step: 4, later_s: 0 })
    expect(whenWords(w, T0 + 3600_000)).toBe('about 5 min left')
    expect(whenWords(w, T0 + 4000_000)).toBe('longer than usual')
    const before = fraction({ ...w, round: null }, T0 + 3600_000)
    expect(fraction(w, T0 + 3600_000)).toBe(before)
  })

  it('reads a progress event with no round, from an older engine, as before', () => {
    const w = toWorking({ command: 'run', phase: 'reviews', step: 3, of: 5, label: 'Review it', state: 'running', started: iso(0), estimate_s: 600 })!
    expect(w.round).toBeNull()
    expect(progressLine(w, T0 + 60_000)).toBe('Building · 3 of 5: review it · about 9 min left')
  })
})
