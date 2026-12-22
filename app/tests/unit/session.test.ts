// A command-line test as the terminal session it was (shared/session.ts): one test's commands in one session, each
// once, in order; the facts about the run in a line of their own, never printed into the terminal; and the timeline
// the player writes, each command typed after its prompt and its output at its own times.
import { describe, expect, it } from 'vitest'
import type { Cast } from '../../src/shared/cast'
import type { PageFrame } from '../../src/shared/page'
import {
  commandLines,
  ENTER_S,
  frameGroups,
  NEXT_S,
  playedOf,
  PROMPT,
  runFacts,
  runOf,
  sessionScreen,
  sessionSize,
  sessionTimeline,
  TYPE_MAX_S,
  TYPE_S,
  type RunCommand
} from '../../src/shared/session'

const castFrame = (obs: string, src: string, command: string, more: Partial<NonNullable<PageFrame['cast']>> = {}, caption = ''): PageFrame => ({
  kind: 'cast', src, exchange: null, caption, obs, base: null,
  cast: { src, exit: 0, duration: 0.4, cut: null, command, base: null, ...more }
})
const written = (obs: string, request: string, response: string, status = 0, caption = ''): PageFrame => ({
  kind: 'exchange', src: null, caption, obs, base: null, cast: null, exchange: { kind: 'cli', request, response, status }
})
const shot = (obs: string): PageFrame => ({ kind: 'shot', src: `test-shots/${obs}.png`, exchange: null, cast: null, caption: '', obs, base: null })
const cmd = (more: Partial<RunCommand> = {}): RunCommand => ({ command: './bin/shop orders export', cast: null, text: null, exit: 0, duration: 1, cut: null, ...more })

describe('a test’s commands as one session', () => {
  it('plays the commands one test ran next to each other as one session, in order; another test, or a picture, apart', () => {
    const frames = [
      castFrame('T1/c1', 'test-casts/T1-export.cast', './bin/shop orders export'),
      castFrame('T1/c2', 'test-casts/T1-count.cast', './bin/shop orders count'),
      shot('T1/c3'),
      castFrame('T2/c1', 'test-casts/T2-csv.cast', './bin/shop orders export --csv'),
      castFrame('T3/c1', 'test-casts/T3-bad.cast', './bin/shop orders export --as xml')
    ]
    const groups = frameGroups(frames)
    expect(groups.map((g) => g.kind)).toEqual(['run', 'frame', 'run', 'run'])
    expect(groups[0].kind === 'run' && groups[0].run.after.map((c) => c.command)).toEqual(['./bin/shop orders export', './bin/shop orders count'])
    expect(new Set(groups.map((g) => g.key)).size).toBe(groups.length)
  })

  it('shows a command two checks name once, with each thing it showed said once', () => {
    const run = runOf([
      castFrame('T1/c1', 'test-casts/T1-export.cast', './bin/shop orders export', {}, 'It said how many orders it wrote'),
      castFrame('T1/c2', 'test-casts/T1-export.cast', './bin/shop orders export', {}, 'It wrote valid JSON'),
      written('T1/c3', './bin/shop orders count', '3 orders', 0, 'It wrote valid JSON')
    ])
    expect(run.after.map((c) => c.command)).toEqual(['./bin/shop orders export', './bin/shop orders count'])
    expect(run.after[1]).toMatchObject({ cast: null, text: '3 orders', exit: 0 })
    expect(run.captions).toEqual(['It said how many orders it wrote', 'It wrote valid JSON'])
    expect(run.before).toBeNull()
    expect(run.beforeLabel).toBe('Before')
  })

  it('takes the Before from the base branch’s recording, or from the Before pass, and says when it is on an older base', () => {
    const base = { src: 'test-casts/T1-export.base.cast', exit: 2, duration: 0.3, cut: null }
    expect(runOf([castFrame('T1/c1', 'test-casts/T1-export.cast', './bin/shop orders export', { base })]).before).toEqual([
      { command: './bin/shop orders export', cast: base, text: null, exit: 2, duration: 0.3, cut: null }
    ])
    const before = written('T1/c1', './bin/shop orders export', 'unknown command: export', 2)
    const run = runOf([{ ...written('T1/c1', './bin/shop orders export', 'Exported 3 orders'), base: { frame: before, stale: true, steps: null, before: null } }])
    expect(run.before).toEqual([{ command: './bin/shop orders export', cast: null, text: 'unknown command: export', exit: 2, duration: null, cut: null }])
    expect(run.beforeLabel).toBe('Before, on an older base')
  })

  it('is the same session while its commands are, and another once a retest records one again', () => {
    const one = (seen: string) => runOf([castFrame('T1/c1', 'test-casts/T1-export.cast', './bin/shop orders export', { seen })])
    expect(one('2026-12-20T10:00:00Z').key).toBe(one('2026-12-20T10:00:00Z').key)
    expect(one('2026-12-20T10:00:00Z').key).not.toBe(one('2026-12-21T09:00:00Z').key)
  })
})

describe('the facts of a run, outside the terminal', () => {
  it('says how one command ended and how long it took', () => {
    expect(runFacts([cmd({ exit: 0, duration: 1.2 })])).toBe('Exited 0 · 1.2 s')
    expect(runFacts([cmd({ exit: null, duration: null })])).toBe('')
  })

  it('says how many commands ran, how each ended and their time together', () => {
    expect(runFacts([cmd({ exit: 0, duration: 0.5 }), cmd({ exit: 0, duration: 0.5 })])).toBe('2 commands · each exited 0 · 1.0 s')
    expect(runFacts([cmd({ exit: 0, duration: 0.5 }), cmd({ exit: 2, duration: 0.6 })])).toBe('2 commands · exited 0 and 2 · 1.1 s')
    expect(runFacts([cmd({ exit: 0 }), cmd({ exit: null }), cmd({ exit: 1 })])).toMatch(/^3 commands · exited 0, \? and 1 · /)
  })

  it('says in words that Flow cut a recording', () => {
    expect(runFacts([cmd({ cut: 'time' })])).toMatch(/^Exited 0 · 1.0 s · .+/)
  })

  it('is nothing for no commands', () => {
    expect(runFacts([])).toBe('')
  })
})

describe('playing a session', () => {
  const recorded: Cast = { width: 80, height: 24, command: './bin/shop orders export', exit: 0, duration: 4, cut: null, idle: 1,
    events: [{ t: 0.1, data: 'Exported 3 orders\r\n' }, { t: 3.9, data: 'total 42.00' }] }

  it('types each command after its prompt, then Enter, then its output at its own times, its long pauses shortened', () => {
    const parts = [playedOf({ command: 'ls', text: null }, recorded)]
    const tl = sessionTimeline(parts)
    expect(tl[0]).toEqual({ t: 0, data: PROMPT })
    expect(tl.slice(1, 3)).toEqual([{ t: TYPE_S, data: 'l' }, { t: 2 * TYPE_S, data: 's' }])
    const enter = 2 * TYPE_S + ENTER_S
    expect(tl[3]).toEqual({ t: enter, data: '\r\n' })
    expect(tl[4]).toEqual({ t: enter + 0.1, data: 'Exported 3 orders\r\n' })
    // The 3.8 s wait is cut to the recording's idle limit, and the output that ends without a newline gets one.
    expect(tl[5]).toEqual({ t: enter + 1.1, data: 'total 42.00\r\n' })
    expect(tl[6]).toEqual({ t: enter + 1.1 + NEXT_S / 2, data: PROMPT })
  })

  it('types a long command in a bounded time', () => {
    const long = 'x'.repeat(400)
    const tl = sessionTimeline([playedOf({ command: long, text: null }, null)])
    const typed = tl.filter((e) => e.data === 'x')
    expect(typed).toHaveLength(400)
    expect(typed[typed.length - 1].t).toBeCloseTo(TYPE_MAX_S, 5)
  })

  it('runs the next command after the last one’s output, after its own prompt', () => {
    const tl = sessionTimeline([playedOf({ command: 'a', text: 'one' }, null), playedOf({ command: 'b', text: 'two' }, null)], false)
    expect(tl.map((e) => e.data).join('')).toBe(`${PROMPT}a\r\none\r\n${PROMPT}b\r\ntwo\r\n${PROMPT}`)
    const second = tl.findIndex((e, i) => i > 0 && e.data.startsWith(PROMPT))
    expect(tl[second].t).toBeCloseTo(0.1 + NEXT_S, 5)
  })

  it('shows the whole session at once, untyped, as its last screen', () => {
    const screen = sessionScreen([playedOf({ command: './bin/shop orders export', text: 'Exported 3 orders\n' }, null)])
    expect(screen).toBe(`${PROMPT}./bin/shop orders export\r\nExported 3 orders\r\n${PROMPT}`)
  })

  it('shows a command that goes on over lines as a shell does, the next line after >', () => {
    expect(commandLines('./bin/shop orders export \\\n  --since 2026-01-01\n./bin/shop orders count')).toEqual([
      { prompt: '$', text: './bin/shop orders export \\' },
      { prompt: '>', text: '  --since 2026-01-01' },
      { prompt: '$', text: './bin/shop orders count' }
    ])
  })

  it('prints a written-down output at once, its lines ended as a terminal ends them', () => {
    expect(playedOf({ command: 'x', text: 'a\nb' }, null).events).toEqual([{ t: 0.1, data: 'a\r\nb\r\n' }])
    expect(playedOf({ command: 'x', text: '' }, null).events).toEqual([])
  })

  it('fills a terminal as wide as its widest line and as tall as its lines, within bounds', () => {
    const narrow = sessionSize([playedOf({ command: 'ls', text: 'a\nb\nc' }, null)])
    expect(narrow).toEqual({ cols: 20, rows: 1 + 1 + 3 })
    const wide = sessionSize([playedOf({ command: 'echo', text: 'y'.repeat(60) }, null)])
    expect(wide.cols).toBe(60)
    const tall = sessionSize([playedOf({ command: 'seq 100', text: Array.from({ length: 100 }, (_, i) => String(i)).join('\n') }, null)])
    expect(tall.rows).toBe(40)
  })
})
