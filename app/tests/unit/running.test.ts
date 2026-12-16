import { describe, expect, it } from 'vitest'
import { arrived, runs } from '@shared/running'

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
})
