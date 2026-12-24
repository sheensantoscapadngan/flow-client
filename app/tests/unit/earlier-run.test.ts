// What an earlier run of a test left that its last one didn't make (shared/earlier-run.ts): read tolerantly, dated, and
// said as no proof of the last result.
import { describe, expect, it } from 'vitest'
import { earlierTitle, earlierWhy, replayRunOf, runDay, toEarlier } from '../../src/shared/earlier-run'

const now = new Date('2026-12-18T12:00:00')
const o = { now, locale: 'en-US' }

describe('toEarlier', () => {
  it('reads the engine’s runs, and leaves out one with nothing to show', () => {
    expect(toEarlier([{ at: '2026-12-15T09:00:00', video: 'test-earlier/T1/video-1.mp4', screenshots: ['test-earlier/T1/shot-1.png', 3, ''] },
      { at: '2026-12-14T09:00:00', screenshots: [] }, { video: 'x.mp4' }, null, 'x']))
      .toEqual([{ at: '2026-12-15T09:00:00', video: 'test-earlier/T1/video-1.mp4', shots: ['test-earlier/T1/shot-1.png'] }])
    expect([toEarlier(undefined), toEarlier({}), toEarlier('x')]).toEqual([[], [], []])
  })
})

describe('its words', () => {
  it('say the day it is from: the date, with another year’s, and the time when it was today', () => {
    expect([runDay('2026-12-15T09:00:00', o), runDay('2025-12-15T09:00:00', o), runDay('2026-12-18T09:04:00', o), runDay('nonsense', o)])
      .toEqual(['Dec 15', 'Dec 15, 2025', '9:04 AM', ''])
    expect(replayRunOf('2026-12-15T09:00:00', o)).toBe('Replay the run of Dec 15')
    expect(replayRunOf('nonsense', o)).toBe('Replay the earlier run')
  })

  it('say what the last run took none of, and that this proves nothing of it', () => {
    const run = { at: '2026-12-15T09:00:00', video: 'v.mp4', shots: ['a.png', 'b.png'] }
    expect(earlierTitle(run, o)).toBe('From an earlier run, Dec 15')
    expect(earlierWhy(run)).toBe('The last run took no video or pictures. These are from before, and don’t prove its result.')
    expect(earlierWhy({ ...run, shots: [] })).toBe('The last run took no video. This one is from before, and doesn’t prove its result.')
    expect(earlierWhy({ ...run, video: null })).toBe('The last run took no pictures. These are from before, and don’t prove its result.')
    expect(earlierWhy({ ...run, video: null, shots: ['a.png'] })).toBe('The last run took no pictures. This one is from before, and doesn’t prove its result.')
  })
})
