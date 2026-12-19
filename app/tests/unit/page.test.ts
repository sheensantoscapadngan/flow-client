// The evidence-led Behaviour page (shared/page.ts): the record's `page` read tolerantly, the strip from the groups, the
// pane's items in the page's order, "changed since you looked", and the old view where there is no page.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { changedSinceLook, claimedFindings, lookHash, lookKey, pageItems, pageOf, stepItem, strip, toPage, unchangedLine, unseenTag, type Page } from '../../src/shared/page'
import { findingsModel } from '../../src/shared/findings'
import { buildFindings } from '../../src/shared/rungate'
import type { TaskStatus } from '../../src/shared/types'

const fixture = JSON.parse(readFileSync(join(import.meta.dirname, '..', '..', 'fixtures', 'record', 'review-shop-orders.json'), 'utf8'))
const raw = fixture.page
const page = toPage(raw)!

describe('reading the page', () => {
  it('reads every group, its observations and the claimed findings', () => {
    expect(page.v).toBe(1)
    expect(page.headline).toMatch(/search their own orders/)
    expect(page.working.map((r) => r.key)).toEqual(['T1', 'T2', 'T4', 'obs:1'])
    expect(page.broken.map((r) => r.key)).toEqual(['problem:PAGE-1@3f9a2c'])
    expect(page.broken[0]).toMatchObject({ expected: 'Older is not offered on the last full page', findings: ['PAGE-1@3f9a2c'], obs: ['T2/c2', 'T3/c1'] })
    expect(page.unseen.map((u) => [u.key, u.why])).toEqual([['item:S3', 'not_tested'], ['T5', 'waits_on_you'], ['part:src/orders/search.js::highlightTerm', 'code_not_run']])
    expect(page.unchanged).toEqual({ works: 2, broken: 0, items: ['X1/c1', 'X2/c1'] })
    expect(page.claimed).toEqual(['PAGE-1@3f9a2c'])
    expect(page.action).toMatchObject({ row: 'T1', video: 'test-videos/T1.webm', broken: false })
    // Every row rests on at least one observation, and every frame has something to draw.
    for (const r of [...page.working, ...page.broken]) {
      expect(r.obs.length).toBeGreaterThan(0)
      for (const f of r.frames) expect(f.src ?? f.exchange?.request).toBeTruthy()
    }
  })

  it('checks the version: no page, a newer shape or nonsense is the old view', () => {
    expect(toPage(undefined)).toBeNull()
    expect(toPage(null)).toBeNull()
    expect(toPage([])).toBeNull()
    expect(toPage({ ...raw, v: undefined })).toBeNull()
    expect(toPage({ ...raw, v: 2 })).toBeNull()
    expect(toPage({ ...raw, v: '1' })).toBeNull()
    expect(toPage({ v: 1 })).toMatchObject({ working: [], broken: [], unseen: [], unchanged: { items: [] }, action: null, claimed: [] })
  })

  it('drops what it cannot show: a row with no observation, a frame with nothing to draw, a path out of the task folder', () => {
    const p = toPage({
      ...raw,
      working: [
        { key: 'ghost', title: 'Seen by nobody', obs: ['nope'] },
        { title: 'No key', obs: ['T1/c1'] },
        { ...raw.working[0], frames: [{ kind: 'shot', src: '../../etc/passwd' }, { kind: 'shot', src: '/abs.png' }, { kind: 'exchange' }, ...raw.working[0].frames] },
        raw.working[0]
      ]
    })!
    expect(p.working.map((r) => r.key)).toEqual(['T1'])
    expect(p.working[0].frames.every((f) => f.src?.startsWith('test-shots/'))).toBe(true)
  })

  it('leaves out a finding only read in the code, even when an engine lists it as never seen', () => {
    const p = toPage({ ...raw, unseen: { count: 2, items: [...raw.unseen.items, { key: 'f', title: 'A search for % matches every order', why: 'read_in_code', fault: true, finding: 'SEC-2@7d41b0' }] } })!
    expect(p.unseen.map((u) => u.key)).not.toContain('f')
  })

  it('lists first a line whose own description states a defect, and reads a test you skipped', () => {
    const p = toPage({ ...raw, unseen: { count: 5, items: [...raw.unseen.items,
      { key: 'item:R4', title: 'Older stays on the last page', why: 'read_in_code', fault: true, finding: null },
      { key: 'scenario:T6', title: 'Searching by an order number', why: 'skipped', action: null }] } })!
    expect(p.unseen[0]).toMatchObject({ key: 'item:R4', fault: true })
    expect(unseenTag(p.unseen[0])).toBe('Described as broken')
    const skipped = p.unseen.find((u) => u.key === 'scenario:T6')!
    expect(unseenTag(skipped)).toBe('You skipped it')
    expect(strip(p).find((x) => x.group === 'unseen')?.count).toBe(p.unseen.length)
  })

  it('reads the page from a card status, and none from one without it', () => {
    expect(pageOf({ record: fixture })?.working).toHaveLength(4)
    expect(pageOf({ record: { ...fixture, page: undefined } })).toBeNull()
    expect(pageOf({})).toBeNull()
  })
})

describe('the order and the strip', () => {
  it('draws working, then broken, then never seen, then unchanged; the pane steps through them in that order', () => {
    const items = pageItems(page)
    expect(items.map((x) => x.kind)).toEqual(['row', 'row', 'row', 'row', 'row', 'unseen', 'unseen', 'unseen', 'unchanged', 'unchanged'])
    expect(items.slice(0, 5).map((x) => (x.kind === 'row' ? x.row.group : null))).toEqual(['working', 'working', 'working', 'working', 'broken'])
    expect(stepItem(items, 'T1', -1)).toBe('T1')
    expect(stepItem(items, 'T1', 1)).toBe('T2')
    expect(stepItem(items, 'obs:1', 1)).toBe('problem:PAGE-1@3f9a2c')
    expect(stepItem(items, 'obs:X2/c1', 1)).toBe('obs:X2/c1')
  })

  it('counts each group by its own length, so the strip can never disagree with the page', () => {
    // The engine's own counts say otherwise here: the strip goes by the groups.
    const p = toPage({ ...raw, counts: { working: 99, broken: 0, unseen: 0, unchanged: 0 } })!
    expect(strip(p).map((x) => [x.group, x.count])).toEqual([['working', p.working.length], ['broken', p.broken.length], ['unseen', p.unseen.length], ['unchanged', p.unchanged.items.length]])
    expect(strip(page).map((x) => x.text)).toEqual(['4 seen working', "1 doesn't work", '3 never seen running', 'nothing else changed (2 checks)'])
    expect(strip(toPage({ v: 1 })!).map((x) => x.text)).toEqual(['nothing seen working', 'nothing broken', 'everything seen running', 'no checks on existing behaviour'])
    expect(unchangedLine(page.unchanged)).toBe('Nothing else changed: 2 checks on existing behaviour, all work')
    expect(unchangedLine({ works: 1, broken: 1, items: ['a', 'b'] })).toBe("1 check on existing behaviour doesn't work, 1 does")
  })
})

describe('changed since you looked', () => {
  const row = page.broken[0]

  it('says so only once the person looked and the results changed, never for reworded captions', () => {
    expect(lookKey(row)).toBe('p:problem:PAGE-1@3f9a2c')
    const looked = { [lookKey(row)]: lookHash(page, row) }
    expect(changedSinceLook(null, page, row)).toBe(false)
    expect(changedSinceLook({}, page, row)).toBe(false)
    expect(changedSinceLook(looked, page, row)).toBe(false)
    const reworded: Page = { ...page, observations: { ...page.observations, 'T2/c2': { ...page.observations['T2/c2'], caption: 'Other words' } } }
    expect(changedSinceLook(looked, reworded, row)).toBe(false)
    const fixed: Page = { ...page, observations: { ...page.observations, 'T2/c2': { ...page.observations['T2/c2'], result: 'works' } } }
    expect(changedSinceLook(looked, fixed, row)).toBe(true)
  })
})

describe('one place per finding', () => {
  const s = { record: fixture, findings: { open: [{ key: 'PAGE-1@3f9a2c', title: 'Paging is off by one' }, { key: 'SEC-2@7d41b0', title: 'A search for % matches every order' }] } } as unknown as TaskStatus

  it('leaves a finding the page decides out of a build card’s Decisions', () => {
    expect([...claimedFindings(s)]).toEqual(['PAGE-1@3f9a2c'])
    expect(buildFindings(s).open.map((f) => f.key)).toEqual(['SEC-2@7d41b0'])
    expect(buildFindings({ ...s, record: undefined } as TaskStatus).open.map((f) => f.key)).toEqual(['PAGE-1@3f9a2c', 'SEC-2@7d41b0'])
  })

  it('leaves it out of a review’s Findings and its tally, and keeps it for the row’s pane', () => {
    const f = (key: string, title: string) => ({ key, id: key.split('@')[0], title, kind: 'defect', severity: 'medium' })
    const v = {
      findings: new Map([['PAGE-1@3f9a2c', f('PAGE-1@3f9a2c', 'Paging is off by one')], ['SEC-2@7d41b0', f('SEC-2@7d41b0', 'A search for % matches every order')]]),
      groups: { judgment: [], defect: ['PAGE-1@3f9a2c', 'SEC-2@7d41b0'], cleanup: [], unsure: [] }, decisions: new Map(), drafts: [], posted: []
    } as unknown as Parameters<typeof findingsModel>[0]['v']
    const all = findingsModel({ v })
    expect(all.rows.map((r) => r.key)).toEqual(['PAGE-1@3f9a2c', 'SEC-2@7d41b0'])
    const m = findingsModel({ v, claimed: claimedFindings(s) })
    expect(m.rows.map((r) => r.key)).toEqual(['SEC-2@7d41b0'])
    expect(m.tally.total).toBe(1)
    expect(m.claimed.map((r) => r.key)).toEqual(['PAGE-1@3f9a2c'])
  })
})
