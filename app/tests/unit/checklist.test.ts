// A behaviour proven by many commands or API calls reads as a checklist (shared/checklist.ts): one line per test, the
// part of the command that differs on it, the tests that need the person first, a few shown and the rest behind "Show N
// more", never one of those that needs the person.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { checklistLines, FIRST_LINES, frameLine, isChecklist, sharedPath, sharedWords, shownFirst, stepLine } from '../../src/shared/checklist'
import { rowMedia, rowObservations, toPage, type PageFrame, type PageObservation } from '../../src/shared/page'

const obs = (id: string, result: PageObservation['result'] = 'works', caption = `saw ${id}`): PageObservation =>
  ({ id, scenario: id.split('/')[0], case: id.split('/')[1], result, caption, what: '', frames: [] }) as unknown as PageObservation
const run = (o: string, command: string, src = `test-casts/${o.replace('/', '-')}.cast`): PageFrame => ({
  kind: 'cast', src, exchange: null, caption: '', obs: o, base: null, cast: { src, exit: 0, duration: 0.5, cut: null, command, base: null }
})
const call = (o: string, request: string, status = 200): PageFrame => ({
  kind: 'exchange', src: null, cast: null, caption: '', obs: o, base: null,
  exchange: { kind: 'http', request, response: `HTTP/1.1 ${status} X\n\n{}`, status }
})
const shot = (o: string): PageFrame => ({ kind: 'shot', src: `test-shots/${o}.png`, exchange: null, cast: null, caption: '', obs: o, base: null })

describe('a behaviour’s tests as lines', () => {
  it('is one line per test, its checks and its frames under it, each frame once', () => {
    const lines = checklistLines(
      [obs('T4/c1'), obs('T4/c2', 'broken'), obs('T5/c1')],
      [run('T4/c1', './bin/shop orders export --status paid', 'test-casts/T4.cast'), run('T4/c2', './bin/shop orders export --status paid', 'test-casts/T4.cast'),
        run('T5/c1', './bin/shop orders export --since 2026-12-05')],
      (id) => (id === 'T4' ? 'The status filter' : '')
    )
    expect(lines.map((l) => [l.key, l.obs.length, l.frames.length, l.result, l.title])).toEqual([
      ['T4', 2, 1, 'broken', 'The status filter'],
      ['T5', 1, 1, 'works', 'saw T5/c1']
    ])
  })

  it('shows what differs between the commands, the whole on hover', () => {
    const lines = checklistLines([obs('T4/c1'), obs('T5/c1')],
      [run('T4/c1', './bin/shop orders export --format json --status paid'), run('T5/c1', './bin/shop orders export --format json --since 2026-12-05')])
    expect(lines.map((l) => l.short)).toEqual(['… --status paid', '… --since 2026-12-05'])
    expect(lines[0].ran).toEqual(['./bin/shop orders export --format json --status paid'])
    expect(sharedWords(['GET /orders/42', 'GET /orders/43'])).toBe('')
    expect(sharedWords(['./bin/shop orders', './bin/shop orders'])).toBe('')
    expect(sharedWords(['one'])).toBe('')
  })

  it('says a call as its one line, and a test of several frames as its first and how many more, every one kept', () => {
    expect(frameLine(call('T1/c1', 'POST /orders/42/refunds\n\n{}', 201))).toBe('POST /orders/42/refunds → 201 X')
    const [line] = checklistLines([obs('T1/c1')], [call('T1/c1', 'GET /orders/42'), call('T1/c1', 'GET /orders/43', 404)])
    expect(line.ran).toEqual(['GET /orders/42 → 200 X', 'GET /orders/43 → 404 X'])
    expect([line.short, line.more]).toEqual(['GET /orders/42', 1])
  })

  it('shows a call by its method and the part of its path that differs between the lines', () => {
    const lines = checklistLines([obs('T1/c1'), obs('T2/c1')],
      [call('T1/c1', 'GET /shop/orders/42'), call('T1/c1', 'DELETE /shop/orders/42'), call('T2/c1', 'POST /shop/orders/43/refunds')])
    expect(lines.map((l) => [l.short, l.more])).toEqual([['GET …/42', 1], ['POST …/43/refunds', 0]])
    expect(sharedPath(['/shop/orders/42', '/shop/orders/43/refunds'])).toBe('/shop/orders/')
    expect(sharedPath(['/orders/42', '/invoices/7'])).toBe('')
    expect(sharedPath(['/orders', '/orders'])).toBe('')
    expect(sharedPath(['/orders/42'])).toBe('')
  })

  it('gives frames no check names a line of their own', () => {
    const lines = checklistLines([obs('T1/c1')], [run('T1/c1', 'ls'), run('X/c9', 'pwd')])
    expect(lines.map((l) => [l.key, l.result])).toEqual([['T1', 'works'], ['X/c9', null]])
  })

  it('is a checklist only when everything shown is a command or a call', () => {
    expect(isChecklist([run('T1/c1', 'ls'), call('T2/c1', 'GET /orders')], 0)).toBe(true)
    expect(isChecklist([run('T1/c1', 'ls'), shot('T2/c1')], 0)).toBe(false)
    expect(isChecklist([run('T1/c1', 'ls')], 1)).toBe(false)
    expect(isChecklist([], 0)).toBe(false)
  })
})

describe('the first lines shown', () => {
  const lines = (results: PageObservation['result'][]) =>
    checklistLines(results.map((r, i) => obs(`T${i + 1}/c1`, r)), results.map((_, i) => run(`T${i + 1}/c1`, `cmd ${i + 1}`)))

  it('shows the first four of many, and the rest behind Show N more', () => {
    const got = shownFirst(lines(Array(8).fill('works')))
    expect(FIRST_LINES).toBe(4)
    expect(got.shown).toBe(4)
    expect(got.lines.map((l) => l.key)).toEqual(['T1', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7', 'T8'])
  })

  it('puts a test that needs the person first, in the order run, and never behind Show more', () => {
    const got = shownFirst(lines(['works', 'works', 'works', 'works', 'works', 'skipped', 'works', 'broken']))
    expect(got.lines.slice(0, 2).map((l) => [l.key, l.result])).toEqual([['T8', 'broken'], ['T6', 'skipped']])
    const many = shownFirst(lines(['broken', 'waits', 'couldnt', 'skipped', 'broken', 'works', 'works', 'works']))
    expect(many.shown).toBe(5)
    expect(many.lines.slice(0, many.shown).every((l) => l.result !== 'works')).toBe(true)
  })

  it('never hides one line alone', () => {
    expect(shownFirst(lines(Array(5).fill('works'))).shown).toBe(5)
    expect(shownFirst(lines(Array(3).fill('works'))).shown).toBe(3)
  })
})

describe('how long a check took', () => {
  const step = { name: 'Run the export', ms: 840 }
  const http = (ms?: number): PageFrame => ({ kind: 'exchange', src: null, caption: '', obs: 'T1/c1', base: null, cast: null,
    exchange: { kind: 'http', request: 'GET /orders/42', response: 'HTTP/1.1 200 OK', status: 200, ...(ms === undefined ? {} : { ms }) } })

  it('is said once: by a recorded run or a timed call, never again on its step line', () => {
    const page = toPage(JSON.parse(readFileSync(join(import.meta.dirname, '..', '..', 'fixtures', 'record', 'pages', 'shop-cli-export.json'), 'utf8')))!
    const ran = page.observations['T5/c1']
    expect(ran.step?.ms).toBe(840)
    expect(stepLine(ran)).toBe('')
    expect(stepLine({ step, frames: [http(84)] })).toBe('')
  })

  it('is on the step line when nothing else says it: a call not timed, a written-down command, a screen', () => {
    expect(stepLine({ step, frames: [http()] })).toBe('Run the export · 0.8 s')
    expect(stepLine({ step, frames: [{ ...http(), exchange: { kind: 'cli', request: './bin/shop orders export', response: 'ok', status: 0 } }] })).toBe('Run the export · 0.8 s')
    expect(stepLine({ step, frames: [] })).toBe('Run the export · 0.8 s')
    expect(stepLine({ step: null, frames: [] })).toBe('')
  })
})

describe('the demo’s test with no checks of its own', () => {
  const page = toPage(JSON.parse(readFileSync(join(import.meta.dirname, '..', '..', 'fixtures', 'record', 'pages', 'members-csv.json'), 'utf8')))!
  const row = page.working.find((r) => r.key === 'scenario:T5')!

  it('is one line holding every call it made, each its own, in the order made', () => {
    const media = rowMedia(page, row)
    const lines = checklistLines(rowObservations(page, row), media.frames)
    expect(lines).toHaveLength(1)
    expect(lines[0].frames.map(frameLine)).toEqual(['POST /api/members/export → 202 Accepted', 'POST /api/members/export → 409 Conflict', 'GET /api/exports/exp_8f2k → 200 OK'])
    // Its column: the first call's method and path, and a count of the rest that is never cut; every call on hover.
    expect([lines[0].short, lines[0].more]).toEqual(['POST /api/members/export', 2])
    expect(lines[0].ran).toEqual(lines[0].frames.map(frameLine))
  })
})

describe('the demo’s behaviour proven by many commands', () => {
  const page = toPage(JSON.parse(readFileSync(join(import.meta.dirname, '..', '..', 'fixtures', 'record', 'pages', 'shop-cli-export.json'), 'utf8')))!
  // One behaviour, one row (lib/flowpage.py absorb): its failing test and every one that passed.
  const row = page.broken.find((r) => r.items.includes('A4'))!

  it('reads as one short line a test, the option each tried, the one that fails first', () => {
    expect(page.working.some((r) => r.items.includes('A4') || r.obs.some((o) => row.obs.includes(o)))).toBe(false)
    const media = rowMedia(page, row)
    expect(isChecklist(media.frames, media.videos.length)).toBe(true)
    const got = shownFirst(checklistLines(rowObservations(page, row), media.frames))
    expect(got.lines.map((l) => l.result)).toEqual(['broken', ...Array(7).fill('works')])
    expect(got.shown).toBe(FIRST_LINES)
    expect(got.lines[1].short).toBe('… --status paid')
  })
})
