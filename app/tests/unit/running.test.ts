import { describe, expect, it } from 'vitest'
import REASONS from '../../../lib/flowreasons.json'
import { runningEntries } from '@shared/intent'
import { arrived, isReply, replying, runs } from '@shared/running'
import type { TaskStatus } from '@shared/types'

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
