// Behaviour answers "what does it do for people?" (2026-12-14): the walkthrough's rules, contracts, cases for
// existing users, states and who-can-do-what fold into the behaviour rows they belong to, by the links the walkthrough
// and the record already hold; what belongs to none is a row of its own when it changes something, else around it.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { behaviourModel, toWalkthrough, withRecord, type Criterion, type Intended, type RuleItem, type Rules } from '../../src/shared/behaviour'
import { behaviourRows, closestRow, foldIntoRows, foldPrint, rowKey } from '../../src/shared/fold'
import { behaviourReadItem, contentHash } from '../../src/shared/readmarks'
import { toRecord, type CardRecord, type RecBehaviour } from '../../src/shared/record'

const read = (p: string) => JSON.parse(readFileSync(join(__dirname, '..', '..', 'fixtures', p), 'utf8'))
const planOf = (r: CardRecord): Intended => withRecord({
  answers: { behaves: null, looks: null, feels: null, rules: null },
  criteria: r.behaviours.filter((b) => b.kind === 'criterion').map((b) => ({ id: b.id, text: b.statement, question: b.question, scenarios: [], status: 'planned' as const })),
  scenarios: [], decisions: [], proven: true
}, r)

function card(recordFile: string, walkFile: string) {
  const r = toRecord(read(recordFile))!
  const w = toWalkthrough(read(walkFile))!
  const m = behaviourModel(w, null)
  return { r, w, m, ...behaviourRows(planOf(r), r, m, w.tests) }
}

const rule = (id: string, extra: Partial<RuleItem> = {}): RuleItem =>
  ({ id, type: 'validation', rule: `Rule ${id} about ${id.toLowerCase()} things`, before: 'old', after: 'new', kind: 'changed', evidence: [], ...extra })
const rules = (x: Partial<Rules>): Rules =>
  ({ summary: null, permissions: null, items: [], states: [], inventory: null, contracts: null, existing: null, md: null, ...x })
const row = (id: string, text: string): Criterion => ({ id, text, question: 'behaves', scenarios: [], status: 'proven' })
const rec = (b: Partial<RecBehaviour> & { id: string }): RecBehaviour =>
  ({ question: 'rules', statement: b.id, before: null, after: null, status: 'built', origin: 'built', kind: 'rules', decisions: [], evidence: [], refs: [], scenarios: [], at: null, card: null, ...b })

describe('folding the walkthrough into the behaviour rows', () => {
  it('on the proof card, every rule and case for existing users goes under the criterion the record files it under', () => {
    const { items, folded } = card('record/proof.json', 'behaviour/proof/walkthrough.json')
    // One list: the six criteria, nothing added, and the rule it keeps and the unchanged case are the record's around.
    expect(items.map((c) => c.id)).toEqual(['A1', 'A2', 'A3', 'A4', 'A5', 'A6'])
    expect(folded.extra).toEqual([])
    expect(folded.around).toEqual([])
    const of = (id: string) => folded.rows.get(id)!
    expect(of('A2').rules.map((r) => r.id)).toEqual(['R1', 'R5'])
    expect(of('A3').rules.map((r) => r.id)).toEqual(['R1'])
    expect(of('A4').rules.map((r) => r.id)).toEqual(['R2'])
    expect(of('A2').existing.map((e) => e.id)).toEqual(['U1'])
    // R6 (kept, standing alone) and U6 ("Unchanged") are in no row: the record lists them around the change.
    const all = [...folded.rows.values()].flatMap((f) => [...f.rules.map((r) => r.id), ...f.existing.map((e) => e.id)])
    expect(all).not.toContain('R6')
    expect(all).not.toContain('U6')
  })

  it('on the members card, a contract goes where its route goes, and what nothing links is matched by its words only when clear', () => {
    const { items, folded } = card('record/members-csv.json', 'behaviour/members-csv/walkthrough.json')
    const of = (id: string) => folded.rows.get(id)!
    // C1's request and response are shown by route P1, which the record files under A1, A6 and A7.
    expect(of('A1').contracts.map((x) => x.contract.id)).toEqual(['C1', 'C2'])
    expect(of('A7').contracts.map((x) => x.contract.id)).toEqual(['C1'])
    // The inventory's line for it says who calls it.
    expect(of('A1').contracts[0].inventory?.who).toBe('API clients and scripts')
    // Rules the record does not hold, matched by their words to the one row they clearly restate.
    expect(of('A6').rules.map((r) => r.id)).toEqual(['R1'])
    expect(of('A7').rules.map((r) => r.id)).toEqual(['R3'])
    expect(of('A8').rules.map((r) => r.id)).toEqual(['R4'])
    // Who can do what goes with the row that holds a permission.
    expect(of('A6').permissions?.roles).toEqual(['Owner', 'Admin', 'Member', 'API token'])
    // A case the record files under a rule that stands alone is that rule's.
    expect(of('R5').existing.map((e) => e.id)).toEqual(['U4'])
    // What belongs to no row and changes something is a row of its own, after the record's, its status from its tests.
    expect(folded.extra.map((c) => c.id)).toEqual(['U1', 'U2', 'U3', 'R6', 'R7', 'ST1'])
    expect(folded.extra.find((c) => c.id === 'R7')!.status).toBe('proven')
    expect(folded.extra.find((c) => c.id === 'R6')!.status).toBe('untested')
    expect(of('ST1').states.map((s) => s.id)).toEqual(['ST1'])
    // R6 shares "export", "holds" and "member" with R2's row, but not enough of its words: never folded by a guess.
    expect(of('R2').rules.map((r) => r.id)).toEqual(['R2'])
    expect(items.slice(-6).map((c) => c.id)).toEqual(['U1', 'U2', 'U3', 'R6', 'R7', 'ST1'])
  })

  it('follows the walkthrough\'s own links: a criterion, or a rule that names its rows', () => {
    const items = [row('A1', 'Someone signs up'), row('A2', 'Someone invites a teammate')]
    const f = foldIntoRows({
      rules: rules({
        items: [rule('R1', { criteria: ['A1'] }), rule('R2', { criteria: ['A1', 'A2'] })],
        existing: [{ id: 'U1', situation: 'A script calling the API', before: 'accepted', after: 'refused', criteria: ['R2'] }]
      }),
      items, record: null
    })
    expect(f.rows.get('A1')!.rules.map((r) => r.id)).toEqual(['R1', 'R2'])
    expect(f.rows.get('A2')!.rules.map((r) => r.id)).toEqual(['R2'])
    expect(f.rows.get('A2')!.existing.map((e) => e.id)).toEqual(['U1'])
    expect(f.extra).toEqual([])
  })

  it('puts what belongs to no row around the change when it keeps things as they were, and a row of its own when it changes', () => {
    const items = [row('A1', 'Someone signs up with a name')]
    const f = foldIntoRows({
      rules: rules({
        items: [rule('R1', { kind: 'same', criteria: [] }), rule('R2', { criteria: [], evidence: [{ scenario: 'T1' }] })],
        existing: [
          { id: 'U1', situation: 'Scripts calling the API', before: 'checked by the server', after: 'Unchanged, the server is not edited', criteria: [] },
          { id: 'U2', situation: 'Someone on the old app', before: 'no warning', after: 'a warning above the form', criteria: [] }
        ]
      }),
      items, record: null, tests: [{ id: 'T1', result: 'fail' }], proven: true
    })
    expect(f.around.map((a) => [a.id, a.label])).toEqual([['U1', 'Existing users'], ['R1', 'Still holds']])
    expect(f.extra.map((c) => [c.id, c.row, c.status])).toEqual([['U2', 'existing', 'untested'], ['R2', 'rule', 'failed']])
    expect(f.rows.get('U2')!.existing.map((e) => e.id)).toEqual(['U2'])
    // Its title says what changes for them, not only who: who and what they get now, or its own title.
    expect(f.extra.find((c) => c.id === 'U2')!.text).toBe('Someone on the old app: a warning above the form')
    const titled = foldIntoRows({
      rules: rules({ existing: [{ id: 'U3', situation: 'Someone who picks their own sync interval', statement: 'If you set a long sync interval, the app now also syncs when an order is due', before: 'synced hours late', after: 'syncs when an order is due', criteria: [] }] }),
      items, record: null
    })
    expect(titled.extra.map((c) => c.text)).toEqual(['If you set a long sync interval, the app now also syncs when an order is due'])
    // Before a test pass, a row of its own with no proof reads planned.
    const before = foldIntoRows({ rules: rules({ items: [rule('R2', { criteria: [] })] }), items, record: null })
    expect(before.extra[0].status).toBe('planned')
  })

  it('leaves out what the record dropped, and what it lists around the change', () => {
    const items = [row('A1', 'Someone signs up')]
    const record = { behaviours: [rec({ id: 'R1', status: 'dropped' }), rec({ id: 'R2', change: 'kept' }), rec({ id: 'R3', context: true })] }
    const f = foldIntoRows({ rules: rules({ items: [rule('R1'), rule('R2', { kind: 'same' }), rule('R3')] }), items, record })
    expect([f.extra, f.around, [...f.rows.keys()]]).toEqual([[], [], []])
  })

  it('puts who can do what with its row, else in a row of its own when it changes, else around the change', () => {
    const items = [row('A1', 'Someone exports')]
    const changed = { roles: ['Admin', 'Member'], rows: [{ action: 'Export', cells: ['yes', 'no (was yes)'], changed: true }] }
    const held = foldIntoRows({ rules: rules({ items: [rule('R1', { type: 'permission', criteria: ['A1'] })], permissions: changed }), items, record: null })
    expect(held.rows.get('A1')!.permissions).toBe(changed)
    const alone = foldIntoRows({ rules: rules({ permissions: changed }), items, record: null })
    expect(alone.extra.map((c) => c.text)).toEqual(['Who can do what changes'])
    const same = foldIntoRows({ rules: rules({ permissions: { ...changed, rows: [{ action: 'Export', cells: ['yes', 'no'], changed: false }] } }), items, record: null })
    expect(same.around.map((a) => a.statement)).toEqual(['Who can do what stays as it was for Admin, Member'])
  })

  it('matches by words only to one row that clearly restates it', () => {
    const rows = [row('A1', 'A download link stops working after 24 hours.'), row('A2', 'One export at a time per organisation.')]
    expect(closestRow('A download link lasts 24 hours.', rows)).toBe('A1')
    expect(closestRow('An export never holds a member from another organisation.', rows)).toBeNull()
    expect(closestRow('Links', rows)).toBeNull()
    // Two rows as close as each other: neither.
    expect(closestRow('download link export', [row('A1', 'download link export now'), row('A2', 'download link export later')])).toBeNull()
  })
})

describe('read marks over what is folded in', () => {
  const items = [row('A1', 'Someone signs up'), row('A2', 'Someone invites a teammate')]
  const fold = (rs: RuleItem[]) => foldIntoRows({ rules: rules({ items: rs }), items, record: null })

  it('says a row\'s share by stable id and content, in any order', () => {
    const a = fold([rule('R1', { criteria: ['A1'] }), rule('R2', { criteria: ['A1'] })])
    const b = fold([rule('R2', { criteria: ['A1'] }), rule('R1', { criteria: ['A1'] })])
    expect(foldPrint(a.rows.get('A1'))).toEqual(foldPrint(b.rows.get('A1')))
    const c = fold([rule('R1', { criteria: ['A1'], after: 'newer' }), rule('R2', { criteria: ['A1'] })])
    expect(foldPrint(c.rows.get('A1'))).not.toEqual(foldPrint(a.rows.get('A1')))
    expect(foldPrint(undefined)).toEqual([])
  })

  it('a new round reopens only the rows whose folded share changed', () => {
    const r1 = fold([rule('R1', { criteria: ['A1'] }), rule('R2', { criteria: ['A2'] })])
    // The next round rewrites the walkthrough: R2 keeps its id and words but moves in the list; R1's now changes.
    const r2 = fold([rule('R2', { criteria: ['A2'] }), rule('R1', { criteria: ['A1'], after: 'newer' })])
    const hash = (f: typeof r1, c: Criterion) => behaviourReadItem(c, null, foldPrint(f.rows.get(rowKey(c)))).hash
    expect(hash(r2, items[1])).toBe(hash(r1, items[1]))
    expect(hash(r2, items[0])).not.toBe(hash(r1, items[0]))
  })

  it('a row with nothing folded in hashes as it did before, and a record facet that changes reopens its row', () => {
    const c = items[0]
    expect(behaviourReadItem(c, null).hash).toBe(contentHash([c.text, c.status, undefined, undefined]))
    const withFacet: Criterion = { ...c, facets: [{ kind: 'rules', ref: { id: 'R1', kind: 'rule', question: 'rules', statement: 'R1' } }] }
    const record = (after: string) => ({ behaviours: [rec({ id: 'A1', kind: 'criterion' }), rec({ id: 'R1', after, shows: ['A1'] })], evidence: [] })
    expect(behaviourReadItem(withFacet, record('a')).hash).toBe(behaviourReadItem(withFacet, record('a')).hash)
    expect(behaviourReadItem(withFacet, record('b')).hash).not.toBe(behaviourReadItem(withFacet, record('a')).hash)
  })
})
