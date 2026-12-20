// Terminal recordings (shared/cast.ts, lib/flowcast.py `flow rec`): an asciicast v2 file read tolerantly, its pauses
// shortened for playing, the terminal its output fills, and a recording's frame on the evidence page (shared/page.ts).
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { castOutput, castSize, castTime, lineWidth, parseCast, shortenPauses } from '../../src/shared/cast'
import { toPage } from '../../src/shared/page'

const header = { version: 2, width: 100, height: 30, duration: 4.5, command: './bin/shop orders export', idle_time_limit: 2,
  flow: { exit: 1, duration: 4.5, cut: null, base: null } }
const cast = (events: unknown[], h: Record<string, unknown> = header) => [JSON.stringify(h), ...events.map((e) => JSON.stringify(e))].join('\n') + '\n'

describe('reading a recording', () => {
  it('reads the header and the output events, in order', () => {
    const c = parseCast(cast([[0.1, 'o', 'Exported 3 orders\r\n'], [0.2, 'i', 'typed'], [3.9, 'o', 'total 42.00\r\n'], 'junk', [1, 'o', 5]]))!
    expect(c).toMatchObject({ width: 100, height: 30, command: './bin/shop orders export', exit: 1, duration: 4.5, cut: null, idle: 1 })
    expect(c.events).toEqual([{ t: 0.1, data: 'Exported 3 orders\r\n' }, { t: 3.9, data: 'total 42.00\r\n' }])
    expect(castOutput(c)).toBe('Exported 3 orders\r\ntotal 42.00\r\n')
  })

  it('is no recording when the file is not one', () => {
    expect(parseCast('')).toBeNull()
    expect(parseCast('not json\n')).toBeNull()
    expect(parseCast(cast([], { version: 1, width: 80, height: 24 } as Record<string, unknown>))).toBeNull()
  })

  it('reads what Flow adds tolerantly: a cut, an exit code that is a number, a size within bounds', () => {
    const c = parseCast(cast([[0.5, 'o', 'x']], { version: 2, width: 9999, height: -3, flow: { exit: 'one', cut: 'size' } }))!
    expect(c).toMatchObject({ width: 500, height: 24, exit: null, cut: 'size', duration: 0.5, command: '' })
    // An event earlier than the one before it is kept in order, at the time of the one before it.
    expect(parseCast(cast([[2, 'o', 'a'], [1, 'o', 'b']]))!.events.map((e) => e.t)).toEqual([2, 2])
  })
})

describe('playing', () => {
  it('shortens every pause longer than the limit, and keeps the shorter ones', () => {
    const out = shortenPauses([{ t: 0.2, data: 'a' }, { t: 0.5, data: 'b' }, { t: 30.5, data: 'c' }, { t: 31, data: 'd' }], 1)
    expect(out.map((e) => +e.t.toFixed(3))).toEqual([0.2, 0.5, 1.5, 2])
    expect(out.map((e) => e.data).join('')).toBe('abcd')
  })

  it('draws a short output in a terminal its size, never wider or taller than it ran in', () => {
    const c = parseCast(cast([[0.1, 'o', '\x1b[32mExported 3 orders\x1b[0m\r\n'], [0.2, 'o', 'total 42.00\r\n']]))!
    expect(castSize(c)).toEqual({ cols: 20, rows: 3 })
    const wide = parseCast(cast([[0.1, 'o', `${'x'.repeat(250)}\r\n`]]))!
    expect(castSize(wide)).toEqual({ cols: 100, rows: 4 })
    const tall = parseCast(cast([[0.1, 'o', 'line\r\n'.repeat(80)]]))!
    expect(castSize(tall).rows).toBe(30)
    // A progress line written over after a carriage return is as wide as its widest write.
    expect(castSize(parseCast(cast([[0.1, 'o', `${'#'.repeat(40)}\rdone\r\n`]]))!)).toEqual({ cols: 40, rows: 2 })
  })

  it('measures a recording of any length without failing', () => {
    // As many blank lines as the recorder keeps at most: one argument per line passed to a call would throw.
    const blank = { width: 80, height: 24, events: [{ t: 0.1, data: '\r\n'.repeat(131072) }] }
    expect(castSize(blank)).toEqual({ cols: 20, rows: 24 })
    const long = { width: 80, height: 24, events: [{ t: 0.1, data: `${'ab\r'.repeat(200000)}\r\n` }] }
    expect(castSize(long)).toEqual({ cols: 20, rows: 2 })
  })

  it('counts columns as a terminal draws them: tabs to the next stop of 8, wide characters as two', () => {
    expect(lineWidth('a\tb')).toBe(9)
    expect(lineWidth('ok  \tshop/orders\t0.4s')).toBe(28)
    expect(lineWidth('\t\t')).toBe(16)
    expect(lineWidth('注文')).toBe(4)
    expect(lineWidth('done ✅')).toBe(6)
    expect(lineWidth('e\u0301')).toBe(1)
    // A line written over keeps the widest write.
    expect(lineWidth('########\rok')).toBe(8)
    // Test output laid out with tabs is wide enough for its last column, so no line wraps.
    const tabs = parseCast(cast([[0.1, 'o', `${'ok\tshop/orders/export\t\t0.412s\r\n'.repeat(3)}`]]))!
    expect(castSize(tabs)).toEqual({ cols: 46, rows: 4 })
  })

  it('draws a program that uses the whole screen at the size it ran in', () => {
    for (const draw of ['\x1b[?1049h', '\x1b[2J', '\x1b[5;1H', '\x1b[3A'])
      expect(castSize(parseCast(cast([[0.1, 'o', `${draw}hi`]]))!)).toEqual({ cols: 100, rows: 30 })
  })

  it('says how long it ran as a person would', () => {
    expect([castTime(0.42), castTime(12.4), castTime(125), castTime(120), castTime(null)]).toEqual(['0.4 s', '12 s', '2 min 5 s', '2 min', ''])
  })
})

describe('a recording on the evidence page', () => {
  const page = (frame: unknown, obs: Record<string, unknown> = {}) => toPage({
    v: 1, headline: null, counts: {}, action: null, broken: [], unseen: { items: [] }, unchanged: { items: [] }, detail: {},
    working: [{ key: 'scenario:T3', title: 'The export says the orders’ total', obs: ['T3/c1'], frames: [frame] }],
    observations: { 'T3/c1': { scenario: 'T3', case: 'c1', result: 'works', what: 'x', caption: 'x', frames: [frame], ...obs } }
  })!

  it('reads a cast frame with its facts and its base branch twin', () => {
    const p = page({ kind: 'cast', src: 'test-casts/T3-export.cast', exit: 0, duration: 1.24, cut: null, command: './bin/shop orders export',
      base: { src: 'test-casts/T3-export.base.cast', exit: 2, duration: 0.3, cut: 'time' }, caption: 'x', obs: 'T3/c1' }, { before: { before: null, stale: false, steps: null } })
    expect(p.working[0].frames[0]).toMatchObject({ kind: 'cast', src: 'test-casts/T3-export.cast', exchange: null,
      cast: { src: 'test-casts/T3-export.cast', exit: 0, duration: 1.24, cut: null, command: './bin/shop orders export',
        base: { src: 'test-casts/T3-export.base.cast', exit: 2, duration: 0.3, cut: 'time' } } })
    expect(p.working[0].frames[0].base).toMatchObject({ frame: { kind: 'cast', src: 'test-casts/T3-export.base.cast' }, stale: false, before: null })
    expect(p.observations['T3/c1'].before).toEqual({ before: null, stale: false, steps: null })
  })

  it('never reads a recording outside the card folder', () => {
    expect(page({ kind: 'cast', src: '../other-card/test-casts/T1.cast' }).working[0].frames).toEqual([])
    expect(page({ kind: 'cast', src: '/etc/x.cast' }).working[0].frames).toEqual([])
    const twin = page({ kind: 'cast', src: 'test-casts/T3.cast', base: { src: '../x.base.cast' } })
    expect(twin.working[0].frames[0].cast?.base).toBeNull()
    expect(twin.working[0].frames[0].base).toBeNull()
  })

  it('still reads a typed exchange as before, with no recording', () => {
    const p = page({ kind: 'exchange', exchange: { kind: 'cli', request: 'shop orders export', response: '3 orders', status: 0 } })
    expect(p.working[0].frames[0]).toMatchObject({ kind: 'exchange', cast: null, exchange: { request: 'shop orders export', status: 0 } })
    expect(p.observations['T3/c1'].before).toBeNull()
  })
})

describe('the demo’s real recordings', () => {
  // Recorded by `flow rec` (scripts/make-demo-casts.py) and put on the page by the engine (scripts/make-demo-pages.py).
  const fixtures = join(import.meta.dirname, '..', '..', 'fixtures')
  const demo = toPage(JSON.parse(readFileSync(join(fixtures, 'record', 'pages', 'shop-cli-export.json'), 'utf8')))!
  const read = (src: string) => parseCast(readFileSync(join(fixtures, 'behaviour', 'shop-cli-export', src), 'utf8'))!

  it('pairs each changed command with its run on the base branch, and reads both', () => {
    const frame = demo.observations['T1/c1'].frames[0]
    expect(frame.cast).toMatchObject({ src: 'test-casts/T1-json.cast', exit: 0, base: { src: 'test-casts/T1-json.base.cast', exit: 2 } })
    expect(demo.observations['T1/c1'].before).toEqual({ before: null, stale: false, steps: null })
    expect(demo.observations['T2/c1'].before).toBeNull()
    expect(castOutput(read(frame.cast!.src))).toContain('"total": ')
    expect(castOutput(read(frame.cast!.base!.src))).toContain("unknown format 'json'")
  })
})
