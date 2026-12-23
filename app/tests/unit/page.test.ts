// The evidence-led Behaviour page (shared/page.ts): the record's `page` read tolerantly, the strip from the groups, the
// pane's items in the page's order, "changed since you looked", and what the tab says where there is no page. The page is
// the engine's own (fixtures/record/shop-orders-page.json, written by `python3 tests/page_test.py --write-app-fixture`
// from tests/fixtures/page/shop-orders), so the app is tested on what lib/flowpage.py makes.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { behaviourShows, changedSinceLook, claimedFindings, framesBeside, goneLine, isPicture, itemAsk, itemGroup, itemLines, itemTitle, lookHash, lookKey, obsSeenOn, pageItems, pageOf, picturesOf, posterOf, rowMedia, rowSeenOn, seenOnLine, shiftLines, shiftMark, stepItem, stepPageKey, strip, toPage, unchangedLine, unseenTag, type Page, type PageFrame, checkSays, isSaid, rowSaid, rowSaw, rowTests } from '../../src/shared/page'
import { pageDocs } from '../../src/shared/search'
import { passageKey } from '../../src/shared/record'
import { findingsModel } from '../../src/shared/findings'
import { buildFindings } from '../../src/shared/rungate'
import type { TaskStatus } from '../../src/shared/types'

const raw = JSON.parse(readFileSync(join(import.meta.dirname, '..', '..', 'fixtures', 'record', 'shop-orders-page.json'), 'utf8'))
const fixture = { page: raw }
const page = toPage(raw)!
const BUG = 'BUG-1@a1b2c3'

describe('results the code has moved past', () => {
  // A skipped or failed test pass leaves the last results on the page (lib/flowpage.py): the app says which commit
  // each was seen on, and keeps its pictures.
  const stale = toPage({ ...raw,
    observations: Object.fromEntries(Object.entries(raw.observations as Record<string, object>).map(([id, o]) => [id, id.startsWith('T1/') ? { ...o, fresh: false, commit: 'a1b2c3d4e5f6' } : o])),
    working: (raw.working as { key: string }[]).map((r) => (r.key === 'scenario:T1' ? { ...r, fresh: false, commit: 'a1b2c3d4e5f6' } : r)) })!

  it('marks what was not seen since its code changed with one quiet line, and nothing on a current one', () => {
    const t1 = stale.working.find((r) => r.key === 'scenario:T1')!
    expect(t1).toMatchObject({ fresh: false, commit: 'a1b2c3d4e5f6' })
    expect(rowSeenOn(t1)).toBe('Last seen working on a1b2c3d. Changed since.')
    expect(obsSeenOn(stale.observations[t1.obs[0]])).toBe('Last seen working on a1b2c3d. Changed since.')
    expect(rowSeenOn(stale.working.find((r) => r.key === 'scenario:T2')!)).toBeNull()
    expect(page.working.every((r) => r.commit === null && rowSeenOn(r) === null)).toBe(true)
  })

  it('keeps the screenshots and the recording of a result that is out of date', () => {
    const [now, then] = [page, stale].map((p) => p.working.find((r) => r.key === 'scenario:T1')!)
    expect(then.frames).toEqual(now.frames)
    expect(then.frames.length).toBeGreaterThan(0)
    expect(stale.action).toEqual(page.action)
  })

  it('never says "working" of what did not work then, and names no commit an older engine did not give', () => {
    expect(seenOnLine({ fresh: false, commit: 'a1b2c3d4e5f6' }, false)).toBe('Last seen on a1b2c3d. Changed since.')
    expect(rowSeenOn({ fresh: false, commit: 'a1b2c3d4e5f6', group: 'broken' })).toBe('Last seen on a1b2c3d. Changed since.')
    expect(seenOnLine({ fresh: false, commit: null })).toBe('Last seen working on older code. Changed since.')
  })

  it('carries no mark for a result on older code that the changes since do not reach', () => {
    expect(seenOnLine({ fresh: true, commit: 'a1b2c3d4e5f6' })).toBeNull()
  })

  it('puts the rows whose code changed since before the current ones, and what does not work before both', () => {
    const marked = toPage({ ...raw,
      working: (raw.working as { key: string }[]).map((r) => (['scenario:T3', 'scenario:T5'].includes(r.key) ? { ...r, fresh: false, commit: 'a1b2c3d4e5f6' } : r)) })!
    expect(marked.working.map((r) => r.key)).toEqual(['scenario:T3', 'scenario:T5', 'scenario:T1', 'scenario:T2', 'copy:FC6', 'you:obs:1'])
    expect(pageItems(marked).slice(0, 3).map((i) => i.key)).toEqual([`problem:${BUG}`, 'scenario:T3', 'scenario:T5'])
    // The same rows as before the code changed, in every group, and the same counts.
    expect(marked.working.map((r) => r.key).sort()).toEqual(page.working.map((r) => r.key).sort())
    expect(strip(marked).map((x) => x.text)).toEqual(strip(page).map((x) => x.text))
  })
})

describe('what the change no longer does', () => {
  const WHY = 'The code it went through is no longer part of this change.'
  const t5 = (raw.working as { key: string; title: string; obs: string[] }[]).find((r) => r.key === 'scenario:T5')!
  const left = toPage({ ...raw, working: (raw.working as { key: string }[]).filter((r) => r.key !== 'scenario:T5'),
    gone: { count: 1, items: [{ key: t5.key, title: t5.title, why: WHY, obs: t5.obs }] } })!

  it('is one closed line, off the rows and out of every count', () => {
    expect(page.gone).toEqual([])
    expect(left.gone).toEqual([{ key: 'scenario:T5', title: t5.title, why: WHY, obs: t5.obs }])
    expect(left.working.map((r) => r.key)).not.toContain('scenario:T5')
    expect(strip(left).map((x) => x.text)).toEqual(['5 seen working', "1 doesn't work", '5 never seen running', 'nothing else changed (5 checks)'])
    expect(goneLine(1, true)).toBe('1 no longer in this PR')
    expect(goneLine(3, false)).toBe('3 no longer in this change')
  })

  it('opens to each with why and what was last seen of it, after everything else', () => {
    const last = pageItems(left).at(-1)!
    expect(last).toMatchObject({ kind: 'gone', key: 'gone:scenario:T5' })
    expect(itemTitle(last)).toBe(t5.title)
    expect(itemGroup(last)).toBe('No longer in this change')
    expect(itemLines(left, last)[0]).toBe(WHY)
    expect(itemLines(left, last).length).toBeGreaterThan(1)
  })

  it('never lists a row the page still shows, or a line with no reason', () => {
    const both = toPage({ ...raw, gone: { count: 2, items: [{ key: t5.key, title: t5.title, why: WHY, obs: t5.obs }, { key: 'scenario:T9', title: 'Old export', why: '', obs: [] }] } })!
    expect(both.gone).toEqual([])
    expect(both.working.map((r) => r.key)).toContain('scenario:T5')
  })
})

describe('reading the page', () => {
  it('reads every group, its observations and the claimed findings', () => {
    expect(page.v).toBe(1)
    expect(page.headline).toBe('Lets a shopper search their own orders by a word, ten at a time, newest first')
    expect(page.working.map((r) => r.key)).toEqual(['scenario:T1', 'scenario:T2', 'scenario:T3', 'scenario:T5', 'copy:FC6', 'you:obs:1'])
    expect(page.broken.map((r) => r.key)).toEqual([`problem:${BUG}`])
    expect(page.broken[0]).toMatchObject({ expected: 'Older is hidden on the last full page', findings: [BUG, 'TEST-1@0d1e2f', 'TEST-2@3a4b5c'], obs: ['T4/c2', 'T6/c2', 'T4/c1', 'T6/c1'] })
    expect(page.unseen.map((u) => [u.key, u.why, u.scenario])).toEqual([['scenario:H1', 'waits_on_you', 'H1'], ['item:R2', 'read_in_code', null], ['item:R7', 'read_in_code', null],
      ['item:R8', 'read_in_code', null], ['part:src/orders/OrdersPage.jsx::EmptyResults', 'code_not_run', null]])
    expect(page.unchanged).toEqual({ works: 5, broken: 0, items: ['X1/c1', 'X1/c2', 'X2/c1', 'X2/c2', 'X2/c3'] })
    expect(page.claimed).toEqual([BUG, 'TEST-1@0d1e2f', 'TEST-2@3a4b5c'])
    expect(page.action).toMatchObject({ row: 'scenario:T1', video: 'test-videos/T1.webm', broken: false })
    // A changed contract's detail is how it was called and answered, then and now.
    expect(page.detail.C2).toMatchObject({ kind: 'contracts', before: expect.stringMatching(/^usage: shop orders search/), after: expect.stringContaining('--page <n>  # only when there are more than ten results') })
    // Every row rests on at least one observation, and every frame has something to draw.
    for (const r of [...page.working, ...page.broken]) {
      expect(r.obs.length).toBeGreaterThan(0)
      for (const f of r.frames) expect(f.src ?? f.exchange?.request).toBeTruthy()
    }
  })

  it('checks the version: no page, a newer shape or nonsense is no page', () => {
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
    expect(p.working.map((r) => r.key)).toEqual(['scenario:T1'])
    expect(p.working[0].frames.every((f) => f.src?.startsWith('test-shots/'))).toBe(true)
  })

  it('reads a test you skipped, and tags every line by why it was never seen', () => {
    const p = toPage({ ...raw, unseen: { count: 6, items: [...raw.unseen.items, { key: 'scenario:T7', title: 'Searching by an order number', why: 'skipped', action: null, scenario: 'T7' }] } })!
    const skipped = p.unseen.find((u) => u.key === 'scenario:T7')!
    expect(unseenTag(skipped)).toBe('You skipped it')
    expect(p.unseen.map(unseenTag).slice(0, 2)).toEqual(['Waits on your step', 'Read in the code'])
    expect(strip(p).find((x) => x.group === 'unseen')?.count).toBe(p.unseen.length)
  })

  it('reads the page from a card status, and none from one without it', () => {
    expect(pageOf({ record: fixture })?.working).toHaveLength(6)
    expect(pageOf({ record: { ...fixture, page: undefined } })).toBeNull()
    expect(pageOf({})).toBeNull()
  })
})

describe('the change', () => {
  const rows = () => [...page.working, ...page.broken]

  it('reads the shifts at the top, each pointing at the rows that show it, and each row marked with the shifts it shows', () => {
    expect(page.change.map((s) => [s.id, s.wasFrom, s.rows])).toEqual([
      ['SH1', 'code', ['scenario:T1', 'scenario:T2', `problem:${BUG}`]], ['SH2', 'code', ['scenario:T2']], ['SH3', 'code', ['scenario:T1', 'copy:FC6']]])
    expect(page.change[0].now).toMatch(/word from the order's note/)
    // The two directions agree: a row is marked with a shift exactly when the shift points at it.
    for (const r of rows()) expect(r.shifts).toEqual(page.change.filter((s) => s.rows.includes(r.key)).map((s) => s.id))
    // The rows stay evidence: nothing of a before or an after on a row.
    for (const r of rows()) expect(Object.keys(r).filter((k) => /before|after|was|now/i.test(k))).toEqual([])
  })

  it('falls back to the headline with no shifts, and keeps only what it can show', () => {
    const none = toPage({ ...raw, change: null })!
    expect(none.change).toEqual([])
    expect(none.headline).toBe(page.headline)
    expect([...none.working, ...none.broken].every((r) => r.shifts.length === 0 || r.shifts.every((id) => !none.change.some((s) => s.id === id)))).toBe(true)
    expect(rows().length).toBe([...none.working, ...none.broken].length)
    const p = toPage({ ...raw, change: { shifts: [{ id: 'SH1', was: '', now: 'Shoppers search their orders', was_from: 'seen', rows: ['scenario:T1', 'gone'] },
      { id: 'SH2', was: 'Before', now: '  ' }, { id: 'SH1', now: 'Twice' }, { now: 'No id' }] } })!
    // "Seen" needs the recording that saw it: without one the Was is read in the code.
    expect(p.change).toEqual([{ id: 'SH1', was: null, now: 'Shoppers search their orders', wasFrom: 'code', rows: ['scenario:T1'], seen: null }])
    // A row keeps only the shifts the page shows.
    expect(p.working.find((r) => r.key === 'scenario:T2')!.shifts).toEqual(['SH1'])
    expect(p.broken[0].shifts).toEqual(['SH1'])
  })

  it('takes a Was as seen only with a current Before beside the change, of any kind', () => {
    const cast = { kind: 'cast', src: 'test-casts/T1-run.cast', exit: 0, duration: 1, command: 'shop orders export',
      base: { src: 'test-casts/T1-run.base.cast', exit: 2, duration: 0.3 } }
    const shot = { kind: 'shot', src: 'test-shots/T1-1-total.png', base: { kind: 'shot', src: 'before-shots/B1-1-total.png', caption: 'The total had no tax line', stale: false, before: 'B1', steps: 'same' } }
    const api = { kind: 'exchange', exchange: { kind: 'http', request: 'GET /api/orders?page=2', response: 'HTTP/1.1 200 OK', status: 200 },
      base: { kind: 'exchange', src: 'test-http/B2-page2.http', exchange: { kind: 'http', request: 'GET /api/orders?page=2', response: 'HTTP/1.1 200 OK', status: 200 }, stale: false, before: 'B2', steps: null } }
    const shift = (seen: unknown) => toPage({ ...raw, change: { shifts: [{ id: 'SH1', was: 'Refused', now: 'Exports JSON', was_from: 'seen', seen, rows: ['scenario:T1'] }] } })!.change[0]
    const both = shift(cast)
    expect(both.wasFrom).toBe('seen')
    expect(both.seen?.cast?.base?.src).toBe('test-casts/T1-run.base.cast')
    expect(shift(shot)).toMatchObject({ wasFrom: 'seen', seen: { kind: 'shot', base: { frame: { kind: 'shot', src: 'before-shots/B1-1-total.png' }, before: 'B1', steps: 'same' } } })
    expect(shift(api)).toMatchObject({ wasFrom: 'seen', seen: { kind: 'exchange', base: { frame: { kind: 'exchange', src: null }, before: 'B2' } } })
    // Seen on a base the change has moved on from, or a Before Flow can't draw, is never a seen Was.
    for (const bad of [{ ...cast, base: null }, { ...shot, base: { ...shot.base, stale: true } }, { ...shot, base: { ...shot.base, src: '../x.png' } },
      { ...cast, base: { src: '../elsewhere.cast' } }, null]) {
      expect(shift(bad)).toMatchObject({ wasFrom: 'code', seen: null })
    }
  })

  it('marks a row quietly, by place when there are several, and says where the Was comes from', () => {
    expect(shiftMark(page, { shifts: [] })).toBeNull()
    expect(shiftMark(page, { shifts: ['SH2'] })).toBe('Shows change 2')
    expect(shiftMark(page, { shifts: ['SH3', 'SH1'] })).toBe('Shows changes 1 and 3')
    expect(shiftMark({ change: [page.change[0]] }, { shifts: ['SH1'] })).toBe('Shows the change')
    expect(shiftLines(page.change[1])).toEqual(['Was: On the command line, a search printed every match in one list. (from the code)',
      'Now: It prints ten matches at a time and says how to ask for the next page.'])
    expect(shiftLines({ ...page.change[1], wasFrom: 'seen' })[0]).not.toMatch(/from the code/)
  })

  it('is what ⌘F finds at the top, in the headline’s place', () => {
    const docs = pageDocs(page, 'Behaviour')
    expect(docs[0]).toMatchObject({ key: 'page:change', label: 'The change' })
    expect(docs.some((d) => d.key === 'page:headline')).toBe(false)
    expect(pageDocs(toPage({ ...raw, change: null })!, 'Behaviour')[0]).toMatchObject({ key: 'page:headline' })
  })
})

describe('the order and the strip', () => {
  it('draws what does not work, then seen working, then never seen, then unchanged; the pane steps through them in that order', () => {
    const items = pageItems(page)
    expect(items.map((x) => x.kind)).toEqual([...Array(7).fill('row'), ...Array(5).fill('unseen'), ...Array(5).fill('unchanged')])
    expect(items.slice(0, 7).map((x) => (x.kind === 'row' ? x.row.group : null))).toEqual(['broken', ...Array(6).fill('working')])
    expect(stepItem(items, `problem:${BUG}`, -1)).toBe(`problem:${BUG}`)
    expect(stepItem(items, `problem:${BUG}`, 1)).toBe('scenario:T1')
    expect(stepItem(items, 'scenario:T1', 1)).toBe('scenario:T2')
    expect(stepItem(items, 'you:obs:1', 1)).toBe('scenario:H1')
    expect(stepItem(items, 'obs:X2/c3', 1)).toBe('obs:X2/c3')
  })

  it('counts each group by its own length, so the strip can never disagree with the page', () => {
    // The engine's own counts say otherwise here: the strip goes by the groups.
    const p = toPage({ ...raw, counts: { working: 99, broken: 0, unseen: 0, unchanged: 0 } })!
    expect(strip(p).map((x) => [x.group, x.count])).toEqual([['working', p.working.length], ['broken', p.broken.length], ['unseen', p.unseen.length], ['unchanged', p.unchanged.items.length]])
    expect(strip(page).map((x) => x.text)).toEqual(['6 seen working', "1 doesn't work", '5 never seen running', 'nothing else changed (5 checks)'])
    expect(strip(toPage({ v: 1 })!).map((x) => x.text)).toEqual(['nothing seen working', 'nothing broken', 'everything seen running', 'no checks on existing behaviour'])
    expect(unchangedLine(page.unchanged)).toBe('Nothing else changed: 5 checks on existing behaviour, all work')
    expect(unchangedLine({ works: 1, broken: 1, items: ['a', 'b'] })).toBe("1 check on existing behaviour doesn't work, 1 does")
  })
})

describe('changed since you looked', () => {
  const row = page.broken[0]

  it('says so only once the person looked and the results changed, never for reworded captions', () => {
    expect(lookKey(row)).toBe(`p:problem:${BUG}`)
    const looked = { [lookKey(row)]: lookHash(page, row) }
    expect(changedSinceLook(null, page, row)).toBe(false)
    expect(changedSinceLook({}, page, row)).toBe(false)
    expect(changedSinceLook(looked, page, row)).toBe(false)
    const reworded: Page = { ...page, observations: { ...page.observations, 'T4/c2': { ...page.observations['T4/c2'], caption: 'Other words' } } }
    expect(changedSinceLook(looked, reworded, row)).toBe(false)
    const fixed: Page = { ...page, observations: { ...page.observations, 'T4/c2': { ...page.observations['T4/c2'], result: 'works' } } }
    expect(changedSinceLook(looked, fixed, row)).toBe(true)
  })
})

describe('one place per finding', () => {
  const SEC = 'SEC-1@9f8e7d'
  const s = { record: fixture, findings: { open: [{ key: BUG, title: 'The last full page of results offers Older' }, { key: SEC, title: "A search without a shop id reads every shop's orders" }] } } as unknown as TaskStatus

  it('leaves a finding the page decides out of a build card’s Decisions', () => {
    expect([...claimedFindings(s)]).toEqual([BUG, 'TEST-1@0d1e2f', 'TEST-2@3a4b5c'])
    expect(buildFindings(s).open.map((f) => f.key)).toEqual([SEC])
    expect(buildFindings({ ...s, record: undefined } as TaskStatus).open.map((f) => f.key)).toEqual([BUG, SEC])
  })

  it('leaves it out of a review’s Findings lists, keeps it for the row’s pane, and counts it with what is left', () => {
    const f = (key: string, title: string) => ({ key, id: key.split('@')[0], title, kind: 'defect', severity: 'medium' })
    const v = {
      findings: new Map([[BUG, f(BUG, 'The last full page of results offers Older')], [SEC, f(SEC, "A search without a shop id reads every shop's orders")]]),
      groups: { judgment: [], defect: [BUG, SEC], cleanup: [], unsure: [] }, decisions: new Map(), drafts: [], posted: []
    } as unknown as Parameters<typeof findingsModel>[0]['v']
    const all = findingsModel({ v })
    expect(all.rows.map((r) => r.key)).toEqual([BUG, SEC])
    const m = findingsModel({ v, page: pageOf(s) })
    expect(m.rows.map((r) => r.key)).toEqual([SEC])
    expect(m.claimed.map((r) => r.key)).toEqual([BUG])
    // Your review is both of them: one to decide here, one on its Doesn't work row.
    expect(m.tally).toMatchObject({ total: 2, left: 2 })
    expect(m.left).toEqual({ total: 2, findings: 1, tidy: 0, behaviour: 1, rows: [{ key: `problem:${BUG}`, title: page.broken[0].title, left: 1 }] })
  })
})

describe('asking about an item', () => {
  const items = pageItems(page)
  const at = (key: string) => items.find((x) => x.key === key)!

  it('quotes everything the pane shows of it, so its thread knows what it is about', () => {
    const q = itemAsk(page, at(`problem:${BUG}`))
    expect(q.where).toBe("Behaviour · Doesn't work")
    expect(q.text.split('\n')[0]).toBe(page.broken[0].title)
    expect(q.text).toContain('Saw: Older was still there on page 2 and opened an empty page 3')
    expect(q.text).toContain('Expected: Older is hidden on the last full page')
    // Each check with its result, and what the change says of the items the row shows.
    expect(q.text).toContain("Doesn't work: ")
    for (const id of page.broken[0].items) if (page.detail[id]?.title) expect(q.text).toContain(page.detail[id].title)
    // A never-seen line says why, and a check on existing behaviour says what it saw.
    expect(itemLines(page, at('scenario:H1'))[0]).toBe('Waits on your step. A test needs a step only you can do before it can show this.')
    expect(itemLines(page, at('obs:X1/c1'))[0]).toMatch(/^Works: /)
  })

  it('asks a behaviour in its own thread, as its row did before the page; anything else in a thread of its own', () => {
    const rule = itemAsk(page, at('item:R7'))
    expect(rule.about).toMatchObject({ id: 'R7', kind: 'rule' })
    expect(rule.thread).toBe(passageKey('behaviour R7', ''))
    const row = itemAsk(page, at('scenario:T2'))
    expect(row.about).toBeNull()
    expect(row.thread).toMatch(/^ask:[0-9a-z]{6,24}$/)
    // The thread stays the same when the item's words are captioned again.
    const recaptioned = toPage({ ...raw, working: raw.working.map((r: { key: string }) => (r.key === 'scenario:T2' ? { ...r, title: 'Paging shows ten at a time' } : r)) })!
    const again = itemAsk(recaptioned, pageItems(recaptioned).find((x) => x.key === 'scenario:T2')!)
    expect(again.text).not.toBe(row.text)
    expect(again.thread).toBe(row.thread)
    // Each item its own: no two share a thread.
    expect(new Set(items.map((x) => itemAsk(page, x).thread)).size).toBe(items.length)
  })

  it('quotes nothing raw: no test id, finding key or file path', () => {
    for (const x of items) expect(itemAsk(page, x).text).not.toMatch(/\b(T\d|X\d|H\d|BUG-1|TEST-\d|SEC-1)\b|src\/|\.jsx?\b|::/)
  })
})

// 0.5.3: the old Behaviour view is gone. A card with something built and no page says plainly that Flow could not build
// it, never an older view of the same change.
describe('the Behaviour tab without a page', () => {
  const members = JSON.parse(readFileSync(join(import.meta.dirname, '..', '..', 'fixtures', 'behaviour', 'members-csv', 'status.json'), 'utf8'))
  const record = JSON.parse(readFileSync(join(import.meta.dirname, '..', '..', 'fixtures', 'record', 'members-csv.json'), 'utf8'))

  it('shows the page whenever the status has one', () => {
    expect(behaviourShows({ record: { page: raw } }, { walkthrough: true, proven: true, kind: 'build' })).toBe('page')
  })

  it('says Flow could not build it once there is a walkthrough, a test pass or evidence, and no page', () => {
    expect(behaviourShows(members, { walkthrough: true, proven: false, kind: 'build' })).toBe('no-page')
    expect(behaviourShows(members, { walkthrough: true, proven: false, kind: 'review' })).toBe('no-page')
    expect(behaviourShows(members, { walkthrough: false, proven: true, kind: 'build' })).toBe('no-page')
    expect(behaviourShows({ ...members, record }, { walkthrough: false, proven: false, kind: 'build' })).toBe('no-page')
    // A page the engine could not build is no page.
    expect(behaviourShows({ ...members, record: { ...record, page: null } }, { walkthrough: true, proven: false, kind: 'build' })).toBe('no-page')
  })

  it('says a newer Flow wrote a page this app cannot read, before anything else', () => {
    expect(behaviourShows({ record: { page: { ...raw, v: 2 } } }, { walkthrough: false, proven: false, kind: 'build' })).toBe('newer')
    expect(behaviourShows({ record: { page: { ...raw, v: 'x' } } }, { walkthrough: true, proven: false, kind: 'build' })).toBe('no-page')
  })

  it('before anything is built: the plan on a build card, the reading on a review', () => {
    expect(behaviourShows({}, { walkthrough: false, proven: false, kind: 'build' })).toBe('intended')
    expect(behaviourShows({}, { walkthrough: false, proven: false, kind: 'review' })).toBe('reading')
  })
})

describe('the demo’s befores, as the engine paired them', () => {
  // Built by scripts/make-demo-pages.py from each card's before-report.md: a screen, and an API answer.
  const demo = (card: string) => toPage(JSON.parse(readFileSync(join(import.meta.dirname, '..', '..', 'fixtures', 'record', 'pages', `${card}.json`), 'utf8')))!

  it('pairs a screen with the old app’s screenshot of it, and takes the shift as seen', () => {
    const p = demo('review-onboarding-copy')
    const f = p.observations['T1/c1'].frames[0]
    expect(f).toMatchObject({ kind: 'shot', src: 'test-shots/T1-2-after.png', base: { frame: { kind: 'shot', src: 'before-shots/B1-1-emails.png' }, stale: false, before: 'B1' } })
    expect(f.base!.frame.caption).toMatch(/two emails/)
    expect(p.change.find((s) => s.id === 'SH1')).toMatchObject({ wasFrom: 'seen', seen: { base: { before: 'B1' } } })
    // A shift no row shows with a Before stays read in the code.
    expect(p.change.find((s) => s.id === 'SH2')).toMatchObject({ wasFrom: 'code', seen: null })
  })

  it('pairs an API answer with the old app’s, both as Flow sent and got them', () => {
    const f = demo('review-billing-retries').observations['T3/c1'].frames[0]
    expect(f.kind).toBe('exchange')
    expect(f.exchange!.response).toContain('"retrying"')
    expect(f.base!.frame).toMatchObject({ kind: 'exchange', exchange: { request: 'GET /api/invoices/inv-1203\nAuthorization: <hidden>' } })
    expect(f.base!.frame.exchange!.response).toContain('"unpaid"')
    expect(JSON.stringify(f)).not.toContain('flow-demo-token')
  })
})

// See what it needs opens Behaviour at the step's line, its pane open on Your step: the guard for a button that only
// switched tabs once Your step moved into a line's pane (0.5.0).
describe("the page's line for the person's step", () => {
  const p = toPage(raw)!

  it('is the never-seen-running line of the first waiting test the page has', () => {
    expect(stepPageKey(p, ['H1'])).toBe('scenario:H1')
    expect(stepPageKey(p, ['T9', 'H1'])).toBe('scenario:H1')
    expect(pageItems(p).some((x) => x.key === stepPageKey(p, ['H1']))).toBe(true)
  })

  it('is none when the page has no line for those tests, or there is no page', () => {
    expect(stepPageKey(p, ['T9'])).toBeNull()
    expect(stepPageKey(null, ['H1'])).toBeNull()
  })
})

describe('the pictures the pane opens full size', () => {
  const frame = (o: Partial<PageFrame>): PageFrame => ({ kind: 'shot', src: null, exchange: null, cast: null, caption: '', obs: 'o1', base: null, ...o })

  it("opens each side of a pair as itself, the Before first, and skips what is not a picture", () => {
    const before = frame({ src: 'test-shots/T1-before.png', caption: 'The empty list before' })
    const after = frame({ src: 'test-shots/T1-after.png', caption: 'The empty list after', base: { frame: before, stale: false, steps: 'same', before: null } })
    const plain = frame({ src: 'test-shots/T2.png' })
    const answer = frame({ kind: 'exchange', src: 'test-shots/T3.txt', exchange: { kind: 'http', request: 'GET /orders/42', response: 'HTTP/1.1 200 OK', status: 200 } as PageFrame['exchange'] })
    const recording = frame({ kind: 'cast', src: 'test-casts/T4.cast', cast: { src: 'test-casts/T4.cast', exit: 0, duration: 1, cut: null, command: 'shop export', base: null } })
    expect(picturesOf([after, answer, plain, recording]).map((f) => f.src)).toEqual(['test-shots/T1-before.png', 'test-shots/T1-after.png', 'test-shots/T2.png'])
    expect([after, answer, recording, frame({})].map(isPicture)).toEqual([true, false, false, false])
  })
})

describe('a row’s recordings, first in its detail (video first)', () => {
  const frame = (o: Partial<PageFrame>): PageFrame => ({ kind: 'shot', src: null, exchange: null, cast: null, caption: '', obs: 'o1', base: null, ...o })
  const row = page.working.find((r) => r.key === 'scenario:T1')!

  it('shows each recording once, the action’s first, with the test it is of', () => {
    // Each with when its test was seen, for its address (media-address.test.ts).
    const seen = page.observations[row.obs[0]].at
    expect(seen).toBeTruthy()
    expect(rowMedia(page, row).videos).toEqual([{ src: 'test-videos/T1.webm', scenario: 'T1', seen }])
    // A row of two tests' recordings: each once, in the order its checks come.
    const o = (id: string, scenario: string, video: string | null) => ({ ...page.observations[row.obs[0]], id, scenario, video })
    const two: Page = { ...page, action: null, observations: { ...page.observations, a: o('a', 'T7', 'test-videos/T7.mp4'), b: o('b', 'T7', 'test-videos/T7.mp4'), c: o('c', 'T8', 'test-videos/T8.webm'), d: o('d', 'T9', null) } }
    expect(rowMedia(two, { ...row, obs: ['a', 'b', 'c', 'd'] }).videos).toEqual([{ src: 'test-videos/T7.mp4', scenario: 'T7', seen }, { src: 'test-videos/T8.webm', scenario: 'T8', seen }])
    expect(rowMedia(page, page.working.find((r) => r.key === 'scenario:T2')!).videos).toEqual([])
  })

  it('leaves out the poster of a recording shown above, never a picture of its own or a poster with a Before', () => {
    expect(posterOf('test-videos/T1.webm')).toBe('test-videos/T1.jpg')
    expect(posterOf('flow-file://card/test-videos/T1.mp4?v=2')).toBe('flow-file://card/test-videos/T1.jpg?v=2')
    const poster = frame({ kind: 'poster', src: 'test-videos/T1.jpg' })
    const shot = frame({ src: 'test-shots/T1-1.png' })
    const paired = frame({ kind: 'poster', src: 'test-videos/T1.jpg', base: { frame: shot, stale: false, steps: 'same', before: null } })
    expect(framesBeside([poster, shot, paired], ['test-videos/T1.webm'])).toEqual([shot, paired])
    expect(framesBeside([poster, shot], [])).toEqual([poster, shot])
  })
})

describe('the test a row’s Replay plays', () => {
  const like = Object.values(page.observations)[0]
  const seen = (id: string, result: 'works' | 'broken') => ({ ...like, id, scenario: id.split('/')[0], source: 'test' as const, result })
  const p: Page = { ...page, observations: { 'T1/c1': seen('T1/c1', 'works'), 'T2/c1': seen('T2/c1', 'works'), 'T3/c1': seen('T3/c1', 'broken'), 'T2/c2': seen('T2/c2', 'works') } }
  const obs = ['T1/c1', 'T2/c1', 'T3/c1', 'T2/c2']

  it('is the one that doesn’t work, then the one whose picture shows, then the rest, each once', () => {
    expect(rowTests(p, { obs, frames: [{ obs: 'T2/c1' } as PageFrame] })).toEqual(['T3', 'T2', 'T1'])
    expect(rowTests(p, { obs: ['T1/c1', 'T2/c1'], frames: [] })).toEqual(['T1', 'T2'])
    expect(rowTests(p, { obs: [], frames: [] })).toEqual([])
  })
})

describe('each sentence said once', () => {
  const SAW = 'A plan with no price opens an empty page'
  const row = { ...page.broken[0], title: SAW, seen: `${SAW}.`, expected: 'A plan with no price says so', fresh: false, commit: 'a1b2c3d' }
  const o = { ...Object.values(page.observations)[0], result: 'broken' as const, caption: SAW, what: 'A plan with no price says so', fresh: false, commit: 'a1b2c3d' }

  it('knows a sentence by its words, whatever its case, spacing and full stop', () => {
    expect(isSaid('It opens.', ['it  opens'])).toBe(true)
    expect(isSaid('It opens', ['It opens a page', null])).toBe(false)
    expect(isSaid('', [''])).toBe(false)
  })

  it('leaves out Saw when the title is that sentence, on the row and in what Ask quotes; another one stays', () => {
    expect(rowSaw(row)).toBeNull()
    expect(rowSaw({ ...row, title: 'Plans with no price' })).toBe(`${SAW}.`)
    expect(itemLines(page, { kind: 'row', key: row.key, row }).filter((l) => l.startsWith('Saw: '))).toEqual([])
  })

  it('a row’s one check adds only what the row did not say; one of several keeps what it saw', () => {
    expect(checkSays(o, rowSaid(row), true)).toEqual({ saw: null, what: null, seenOn: null })
    expect(checkSays({ ...o, what: 'The page of a plan with no price' }, rowSaid(row), true)).toMatchObject({ saw: null, what: 'The page of a plan with no price' })
    expect(checkSays(o, rowSaid(row), false)).toMatchObject({ saw: SAW, what: null })
  })
})
