import { describe, expect, it } from 'vitest'
import REASONS from '../../../lib/flowreasons.json'
import { runningEntries } from '@shared/intent'
import { workOn } from '@shared/fleet'
import { arrived, isReply, replying, runningCount, runs, runsNow } from '@shared/running'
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

describe('whether a card runs: one answer behind every running mark and count', () => {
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

  it("the sidebar's marks and every machine's page count the same cards, whatever the board holds", () => {
    const machines = [{ id: 'local', host: null, name: 'build-box', this: true }, { id: 'inference-2', host: 'inference-2', name: 'inference-2', this: false }]
    // Every card shape: a change or a review, here or on the other machine, held by a run or not, Flow setting a test up
    // by itself or not, with or without progress (moving, or left by a command that stopped), finished or not.
    const cards: TaskSummary[] = []
    for (const kind of ['build', 'review'] as const)
      for (const machine of [null, 'inference-2'])
        for (const running of [false, true])
          for (const settingUp of [0, 1])
            for (const working of [null, progress('running'), progress('stopped')])
              for (const done of [null, { finished: '2026-12-01' } as TaskSummary['done']])
                cards.push(card(`c${cards.length}`, { kind, machine, running, settingUp, working, done }))
    for (const board of [cards, ...cards.map((c) => [c])]) {
      const pages = machines.map((m) => workOn(m, board))
      // The sidebar's Build and Review marks add up to what the machines' pages say runs on them.
      expect(runningCount(board, 'build') + runningCount(board, 'review')).toBe(pages.reduce((n, p) => n + p.running, 0))
      // And card by card: the sidebar counts it exactly when its machine's page lists it with the running mark.
      for (const c of board) {
        const marked = pages.some((p) => [...p.builds, ...p.reviews].includes(c) && runsNow(c))
        expect(runningCount([c], c.kind)).toBe(marked ? 1 : 0)
      }
    }
  })
})
