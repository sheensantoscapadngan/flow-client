import { describe, expect, it } from 'vitest'
import REASONS from '../../../lib/flowreasons.json'
import { runningEntries } from '@shared/intent'
import { workOn } from '@shared/fleet'
import { arrived, isReply, replying, runs, runsNow, underWay, underWayCount, withNothingRunning } from '@shared/running'
import { columnOf, waitsOnYou, withAsked } from '@shared/stages'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { TaskStatus, TaskSummary } from '@shared/types'

const holding = (...commands: string[]) => ({ running: commands.map((command, i) => ({ lock: '.lock', command, pid: i + 1 })) })

describe('what runs on a card', () => {
  it('leaves chat turns out', () => {
    expect(runs(holding('plan', 'discuss', 'thread', 'chat')).map((r) => r.command)).toEqual([])
    expect(runs(holding('plan', 'approve')).map((r) => r.command)).toEqual(['approve'])
    expect(runs({})).toEqual([])
  })
  it('a started action has arrived once a run holds the lock, or the card moved on', () => {
    expect(arrived('approve', 'planning', holding(), 'planning')).toBe(false)
    // A chat turn holding the lock is not the run arriving.
    expect(arrived('approve', 'planning', holding('plan'), 'planning')).toBe(false)
    expect(arrived('approve', 'planning', holding('approve'), 'planning')).toBe(true)
    // Done before a poll saw it run: the phase moved.
    expect(arrived('approve', 'planning', holding(), 'approved')).toBe(true)
  })
  it('drafting or posting the comments has arrived once `flow comments` runs, not because a test pass does', () => {
    expect(arrived('post', 'comments', holding('test'), 'comments')).toBe(false)
    expect(arrived('draft', 'comments', holding('test', 'comments'), 'comments')).toBe(true)
    expect(arrived('post', 'comments', holding('test'), 'waiting')).toBe(true)
  })
  it('a stop has arrived when no run is left', () => {
    expect(arrived('stop', 'building', holding('run'), 'building')).toBe(false)
    expect(arrived('stop', 'building', holding('plan'), 'building')).toBe(true)
  })
  it('a reply in a conversation is not a run of the card, however the registry names it', () => {
    const replies = Object.keys(REASONS).filter((code) => code.startsWith('running.') && isReply({ what: { code } }))
    expect(replies.sort()).toEqual(['running.chat', 'running.discuss', 'running.plan', 'running.thread'])
    expect(isReply({ what: { code: 'running.review.test' } })).toBe(false)
    expect(isReply({ what: null })).toBe(false)
    expect(isReply({})).toBe(false)
  })
  it('the progress panel lists Flow’s work on the change and never a reply, on a change and a review alike', () => {
    const entry = (id: string, code: string, extra: object = {}) => ({ id, what: { code }, by: 'you', ...extra })
    const work = ['running.review.reviews', 'running.followup', 'running.test', 'running.run.test', 'running.review.writeup', 'running.comments', 'running.address.session']
    const all = Object.keys(REASONS).filter((code) => code.startsWith('running.'))
    for (const kind of ['build', 'review'] as const) {
      const s = { kind, entries: all.map((code, i) => entry(`w-${i}`, code)) } as unknown as TaskStatus
      const listed = runningEntries(s).map((e) => e.what?.code)
      expect(listed).toEqual(all.filter((code) => !['running.chat', 'running.discuss', 'running.plan', 'running.thread'].includes(code)))
      for (const code of work) expect(listed).toContain(code)
    }
    // A click that starts a reply (its own entry, before the engine lists it) and the place kept for one: not rows.
    expect(runningEntries({ entries: [entry('pending-c-1', 'running.chat', { intent: 'c-1', pending: true }), entry('r-c-2', 'running.discuss', { intent: 'c-2', reserve: true }),
      entry('w-1', 'running.test')] } as unknown as TaskStatus).map((e) => e.id)).toEqual(['w-1'])
  })
  it('says which of the card’s conversations Flow is answering in now', () => {
    const s = { entries: [{ id: 'w-1', what: { code: 'running.discuss' } }, { id: 'w-2', what: { code: 'running.test' } }] } as unknown as TaskStatus
    expect(replying(s, 'discuss')).toBe(true)
    expect(replying(s, 'plan')).toBe(false)
    expect(replying({ entries: [{ id: 'w-1', what: { code: 'running.plan' } }] } as unknown as TaskStatus, 'plan')).toBe(true)
    // Not yet: the click's own entry, or the place the owner keeps while it starts.
    expect(replying({ entries: [{ id: 'p', what: { code: 'running.plan' }, pending: true }, { id: 'r', what: { code: 'running.plan' }, reserve: true }] } as unknown as TaskStatus, 'plan')).toBe(false)
    expect(replying(undefined, 'discuss')).toBe(false)
    expect(replying({} as TaskStatus, 'discuss')).toBe(false)
  })
})

describe('whether a card runs: runs now on its machine, or under way on its card', () => {
  const card = (name: string, over: Partial<TaskSummary> = {}): TaskSummary => ({
    name, kind: 'build', pr: null, title: name, branch: name, worktree: '', phase: 'building', needsYou: 0, running: false, progress: 0, ...over
  })
  const progress = (state: string) => ({ state }) as TaskSummary['working']

  it('what holds the card says whether it runs; its progress only says what it is doing', () => {
    // A run holding the card that has written no progress runs; so does Flow setting a blocked test up by itself.
    expect(runsNow(card('a', { running: true }))).toBe(true)
    expect(runsNow(card('b', { settingUp: 1 }))).toBe(true)
    // Progress left by a command, in any state, with nothing holding the card, is not a run.
    for (const state of ['running', 'stalled', 'stopped', 'done', 'failed', 'cancelled'])
      expect(runsNow(card('c', { working: progress(state) }))).toBe(false)
  })

  it('work asked for is under way on its card before it runs on its machine', () => {
    // The engine says so once the card's owner holds the request; the card's own click says so before that.
    const asked = card('a', { next: { action: 'test', why: '', state: 'running' } })
    expect([runsNow(asked), underWay(asked)]).toEqual([false, true])
    const clicked = withAsked(card('b'), [{ command: 'test', intent: 'i1' }])
    expect([runsNow(clicked), underWay(clicked)]).toEqual([false, true])
    // A card whose machine or status can't be read shows nothing running or under way, whatever it last said.
    for (const c of [card('c', { running: true, settingUp: 1 }), asked])
      expect([runsNow(withNothingRunning(c)), underWay(withNothingRunning(c))]).toEqual([false, false])
  })

  // Every card shape: a change or a review (in each of its steps), here or on the other machine, held by a run or not,
  // Flow setting a test up by itself or not, the engine saying work is under way or what the card waits on, a click on
  // it asking for work or not, a stop or none, with or without progress, finished or not.
  const machines = [{ id: 'local', host: null, name: 'build-box', this: true }, { id: 'inference-2', host: 'inference-2', name: 'inference-2', this: false }]
  const cards: TaskSummary[] = []
  for (const kind of ['build', 'review'] as const)
    for (const phase of (kind === 'build' ? ['building', 'ready_to_test'] : ['reviewing', 'round', 'triage', 'comments', 'waiting_on_author']) as TaskSummary['phase'][])
      for (const machine of [null, 'inference-2'])
        for (const running of [false, true])
          for (const settingUp of [0, 1])
            for (const state of [undefined, 'running', 'needs_you', 'ready'])
              for (const click of [false, true])
                for (const needsYou of [0, 1])
                  for (const working of [null, progress('stopped')])
                    for (const done of [null, { finished: '2026-12-01' } as TaskSummary['done']]) {
                      const c = card(`c${cards.length}`, { kind, phase, machine, running, settingUp, needsYou, working, done,
                        next: state ? { action: '', why: '', state } : null })
                      cards.push(click ? withAsked(c, [{ command: 'test', intent: 'i1' }]) : c)
                    }

  it("every machine's page counts what runs now, and the sidebar's mark what is under way, card by card", () => {
    for (const board of [cards, ...cards.map((c) => [c])]) {
      const pages = machines.map((m) => workOn(m, board))
      // A machine's count is the cards listed on its page with the running mark: runsNow, never work only asked for.
      for (const p of pages) expect(p.running).toBe([...p.builds, ...p.reviews].filter(runsNow).length)
      // The sidebar's Build and Review marks count the cards whose tiles say Running: underWay.
      expect(underWayCount(board, 'build') + underWayCount(board, 'review')).toBe(board.filter(underWay).length)
    }
    for (const c of cards) {
      // Anything that runs is under way; work asked for is under way before it runs.
      if (runsNow(c)) expect(underWay(c)).toBe(true)
      // A card under way never waits on the person, on its tile or in the sidebar's counts...
      if (underWay(c)) expect(waitsOnYou(c)).toBe(false)
      // ...and a review's round under way is Reviewing, never Your turn.
      if (c.kind === 'review' && c.phase === 'round' && underWay(c)) expect(columnOf(c)).toBe('reviewing')
      // A card not under way that has a stop waits on the person.
      if (!underWay(c) && c.needsYou > 0) expect(waitsOnYou(c)).toBe(true)
      // So does one whose run stopped, or whose plan is ready to approve: its page asks, with no stop listed.
      for (const [action, state] of [['run', 'stopped'], ['approve', 'needs_you']])
        expect(waitsOnYou({ ...c, next: { action, why: '', state } })).toBe(!runsNow(c))
    }
  })

  it('every place asks the answer it means', () => {
    const src = (f: string) => readFileSync(join(import.meta.dirname, '..', '..', 'src', f), 'utf8')
    // The boards and the sidebar: what is under way, and what waits on the person, never a test of their own.
    const board = src('renderer/src/views/Board.tsx')
    expect(board).toMatch(/const going = underWay\(t\)/)
    expect(board).toMatch(/const needs = waitsOnYou\n/)
    expect(board).toMatch(/\{going && <Badge tone="running"/)
    expect(board).toMatch(/\{needs && <Badge tone="needs"/)
    const app = src('renderer/src/App.tsx')
    expect(app).toMatch(/const working = \(kind: BoardKind\) => underWayCount\(tasks, kind\)/)
    // What needs the person is one computation: the sidebar's, the app icon's number and the notifications'.
    expect(app).toMatch(/const needs = useMemo\(\(\) => whatNeedsYou\(tasks, inbox\.inbox\)/)
    expect(src('shared/needsyou.ts')).toMatch(/!isDone\(t\) && \(waitsOnYou\(t\) \|\| commentsWaiting\(inbox, t\) > 0\)/)
    expect(src('main/notices.ts')).toMatch(/whatNeedsYou\(this\.tasks \?\? undefined, this\.inbox\)\.total/)
    expect(app).not.toMatch(/waitsOnYou|waitingTiles|mineFor/)
    // A machine: what runs there now.
    expect(src('shared/fleet.ts')).toMatch(/running: here\.filter\(runsNow\)\.length/)
    expect(src('renderer/src/components/MachinePage.tsx')).toMatch(/\{runsNow\(t\) && <span [^>]*data-testid="running-mark"/)
    // Nothing else reads a card's `running` or its `next.state` to say whether it runs.
    for (const f of ['renderer/src/views/Board.tsx', 'renderer/src/App.tsx', 'renderer/src/components/MachinePage.tsx', 'shared/fleet.ts'])
      expect(src(f), f).not.toMatch(/\bt\.running\b|next\?\.state === 'running'/)
  })
})
