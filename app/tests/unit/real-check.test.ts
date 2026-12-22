// A test that passed only with a stand-in, its real check waiting on the person (design.md section 19): what its row
// says, what Your step asks for, what the person's answer sends, and how it stands once the pull request is open.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { cardNeeds, cardSteps, type OpenItem, type OpenView } from '@shared/open'
import { pageItems, partWaits, stepPageKey, strip, toPage, unseenTag, unseenWhy } from '@shared/page'
import { nextView } from '@shared/stages'
import { accessOf, signInWhere, yourSteps } from '@shared/step'
import type { Scenario, TaskStatus } from '@shared/types'

const status = (name: string): TaskStatus => JSON.parse(readFileSync(join(__dirname, '..', '..', 'fixtures', 'status', `${name}.json`), 'utf8'))
const ASKS = { service: 'Acme Cloud', sign_in: 'acme auth login', details: [{ id: 'project', label: 'Project' }, { id: 'bucket', label: 'Storage bucket to write to' }] }
const T2: Scenario = {
  id: 'T2', name: 'An order is sent on', via: 'ui', result: 'needs-you', screenshots: [], video: null, proves: ['A1'],
  note: 'Flow is not signed in to Acme Cloud. Send order 42 to the real one and check it arrives.', stand_in: 'Acme Cloud', asks: ASKS,
  checks: [{ what: 'The order is sent', result: 'pass' }, { what: 'Acme Cloud itself takes it' }]
}
const test = (scenarios: Scenario[]) => ({ status: 'stale', skipped: null, failed: [], report: null, scenarios })
const step = (sc: Partial<Scenario> = {}) => yourSteps(test([{ ...T2, ...sc }]), ['T2'])[0]

const obs = (id: string) => ({ id, scenario: id.split('/')[0], source: 'test', kind: 'change', result: 'works', what: `Check ${id}`, caption: `Saw ${id}` })
const row = (key: string, ids: string[], more = {}) => ({ key, title: `Row ${key}`, seen: '', obs: ids, frames: [], ...more })
const line = { key: 'scenario:T2', title: T2.name, why: 'waits_on_you', scenario: 'T2', action: 'step', stand_in: 'Acme Cloud' }
const pageWith = (working: object[], unseen: object[]) => toPage({ v: 1, working, broken: [], unseen: { items: unseen },
  observations: Object.fromEntries(['T1/c1', 'T2/c1'].map((id) => [id, obs(id)])) })!

describe('a test that passed only with a stand-in', () => {
  it('says both things together on its one row, and is not among what was seen working', () => {
    const p = pageWith([row('scenario:T1', ['T1/c1'])], [{ ...line, obs: ['T2/c1', 'gone/c9'] }])
    expect(unseenTag(p.unseen[0])).toBe('Passed with the Acme Cloud stand-in; the real check waits for setup')
    expect(unseenWhy(p.unseen[0])).toBe('What it checked held against a stand-in for Acme Cloud. The real Acme Cloud has not been tried yet.')
    expect(p.unseen[0].obs).toEqual(['T2/c1'])
    expect(strip(p).find((x) => x.group === 'working')?.count).toBe(1)
  })

  it('is one row on an older engine too, which listed what held under the same key and so hid the step', () => {
    const p = pageWith([row('scenario:T1', ['T1/c1']), row('scenario:T2', ['T2/c1'])], [line])
    expect(p.working.map((r) => r.key)).toEqual(['scenario:T1'])
    expect(p.unseen[0].obs).toEqual(['T2/c1'])
    const key = stepPageKey(p, ['T2'])
    expect(pageItems(p).find((x) => x.key === key)?.kind).toBe('unseen')
  })

  it('marks a row that also rests on it, and only that one', () => {
    const p = pageWith([row('item:A1', ['T1/c1', 'T2/c1'], { waits: 'T2', stand_in: 'Acme Cloud' }), row('scenario:T1', ['T1/c1'])], [line])
    expect(p.working.map(partWaits)).toEqual(['Part of it passed with the Acme Cloud stand-in; the real check waits for setup', null])
    expect(partWaits({ waits: 'T2', standIn: null })).toBe('Part of it waits on your step')
  })
})

describe('what its step asks for', () => {
  it('is what the test named: a sign-in, and the names only the person knows', () => {
    expect(step()).toMatchObject({
      standIn: 'Acme Cloud', blocker: { kind: 'signin', why: 'Flow isn’t signed in to Acme Cloud.' },
      unblock: { kind: 'access', label: 'Give Flow access to Acme Cloud', asks: ASKS },
      summary: '1 check passed with a stand-in for Acme Cloud; the real Acme Cloud has not been tried.', open: ['Acme Cloud itself takes it']
    })
    expect(step({ asks: { service: 'Acme', secret: 'A test API key', details: [] } }).blocker).toEqual({ kind: 'login', why: 'Flow needs a key or login for Acme.' })
    expect(step({ asks: { details: ASKS.details } })).toMatchObject({ blocker: { kind: 'details', why: 'Flow needs you to say what to use.' }, unblock: { label: 'Give Flow what it needs' } })
  })

  it('falls back to the note when it named nothing it can ask for', () => {
    for (const asks of [undefined, null, 'x', {}, { service: 'Acme', details: [] }, { details: [null, { id: 'x' }] }])
      expect(step({ asks: asks as never }).unblock?.kind).not.toBe('access')
  })

  it('says which computer the sign-in is for', () => {
    expect(signInWhere(null)).toBe('this Mac')
    expect(signInWhere('build-box')).toBe('build-box')
  })

  it('sends the sign-in with the names, a secret only as the value, and nothing while something is empty', () => {
    const both = { project: ' shop-dev ', bucket: 'exports' }
    expect(accessOf(ASKS, both, '')).toEqual({ kind: 'sign-in', details: { project: 'shop-dev', bucket: 'exports' } })
    expect(accessOf(ASKS, { project: 'shop-dev', bucket: ' ' }, '')).toBeNull()
    expect(accessOf({ ...ASKS, secret: 'A key' }, both, ' ')).toBeNull()
    expect(accessOf({ ...ASKS, secret: 'A key' }, both, 'k-1')).toMatchObject({ kind: 'sign-in', value: 'k-1' })
    expect(accessOf({ secret: 'A key', details: [] }, {}, 'k-1')).toEqual({ kind: 'login', value: 'k-1' })
    expect(accessOf({ details: ASKS.details }, both, '')).toEqual({ kind: 'details', details: { project: 'shop-dev', bucket: 'exports' } })
  })
})

describe('once the pull request is open', () => {
  const item = (id: string, needs: boolean): OpenItem => ({ kind: 'step', key: id, id, title: id, tab: 'evidence', source: 'test', needs, blocks: [] })
  const open = (items: OpenItem[]): OpenView => ({ items, early: [], choices_listed: true, skipped: true, counts: {
    tabs: { evidence: items.filter((i) => i.needs).length }, needs: items.filter((i) => i.needs).length, look: 0,
    kinds: { step: { needs: items.filter((i) => i.needs).length, look: items.filter((i) => !i.needs).length } }, blocks: {} } })

  it('a step it passed over can still be done, and asks for nothing', () => {
    const o = open([item('T4', false), item('T2', true)])
    expect(cardSteps(o)).toEqual(['T2', 'T4'])
    expect(cardNeeds({ open: o, needs_you: [] }).steps).toEqual(['T2'])
    expect(cardNeeds({ open: open([item('T4', false)]), needs_you: [] }).nothingNeeded).toBe(true)
  })

  it('one asked for since is a line beside the pull request, with the way to it, and the card stays in review', () => {
    const s = { ...status('7-finished'), pr: { url: 'https://github.com/acme/app/pull/42', state: 'OPEN' }, reached: { stage: 'in_review' } } as unknown as TaskStatus
    const after = { ...s, test: { ...s.test, ...test([T2]) }, needs_you: [{ code: 'test_needs_you', title: 'x', blocks: false, action: 'test', scenarios: ['T2'], items: [{ key: 'T2', label: T2.name! }] }],
      open: open([item('T2', true)]) } as unknown as TaskStatus
    const [was, now] = [{ ...s, needs_you: [] } as TaskStatus, after].map((x) => nextView(x, {}))
    expect(now.state).toBe(was.state)
    expect(now.says).toBe(was.says)
    expect(now.notes).toContainEqual({ text: 'A test passed with a stand-in for Acme Cloud; the real check waits on you', needs: true, act: { kind: 'step', label: 'See what it needs' } })
  })
})
