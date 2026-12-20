// Change what's built (design.md section 25): after a change is built, any decision about what it does or how it's
// built is made as a fix, never a change of the plan, and its row says where that stands whatever path recorded it.
// shared/change.ts and its demo stand-in (src/main/fixtures-change.ts).
import { describe, expect, it } from 'vitest'
import { aboutTheProduct, canChangeWhatItDoes, CHANGE_LABEL, CHANGE_PLACEHOLDER, CHANGE_QUESTION, CHANGE_STATUS, changeFixOf, changeRequest, changesAfterBuild, changeStatus, isBuilt, isChangeQuestion,
  newChangeFixes, recordedLine, statusLine, withRecordedChange } from '@shared/change'
import { cardRecord, decisionRequest, type RecDecision } from '@shared/record'
import type { TaskStatus } from '@shared/types'
import { DemoChange, madeAfterBuild } from '../../src/main/fixtures-change'

const stages = (implement: string) => [{ name: 'approve', status: 'done' }, { name: 'implement', status: implement }]

describe('Change what’s built', () => {
  it('asks one neutral question for what it does and how it’s built, and still knows the old one', () => {
    expect(CHANGE_LABEL).toBe('Change what’s built')
    expect(CHANGE_QUESTION).toBe('What should be different?')
    expect(isChangeQuestion('What should it do differently?')).toBe(true)
    expect(isChangeQuestion(CHANGE_QUESTION)).toBe(true)
    expect(isChangeQuestion('Should archived orders be exported?')).toBe(false)
    expect(CHANGE_PLACEHOLDER).toMatch(/Leave out archived orders/)
    expect(CHANGE_PLACEHOLDER).toMatch(/background job instead of polling/)
  })

  it('is offered once the change is built, and not while it is planned, re-planned or finished', () => {
    expect(isBuilt({ stages: stages('done') })).toBe(true)
    expect(isBuilt({ stages: stages('stale') })).toBe(true)
    expect(isBuilt({ stages: stages('pending') })).toBe(false)
    expect(isBuilt({ stages: stages('running') })).toBe(false)
    // Re-planning from scratch (the ⋯ menu's rare way): the plan is open again, so it is planned, not changed.
    expect(isBuilt({ stages: stages('done'), replan: { open: true, at: null, why: null, changed: false } })).toBe(false)
    expect(canChangeWhatItDoes({ stages: stages('done'), phase: 'ready_to_test' })).toBe(true)
    expect(canChangeWhatItDoes({ stages: stages('done'), phase: 'finished' })).toBe(false)
    expect(canChangeWhatItDoes({ stages: stages('pending'), phase: 'approved' })).toBe(false)
  })

  it('sends the person’s words as a decision made after the build', () => {
    expect(changeRequest('orders-csv', '  leave out   archived orders ')).toEqual({
      task: 'orders-csv', question: CHANGE_QUESTION, settles: null, options: [], chosen: 'leave out archived orders', why: '', who: 'user',
      about: [], from: { conversation: 'discuss', turn: null, quote: 'leave out archived orders' }, after_build: 'asked' })
    // No kind: the decision's check files it under what it does or how it's built.
    expect(changeRequest('orders-csv', 'Use a background job instead of polling')).not.toHaveProperty('kind')
    expect(changeRequest('orders-csv', '   ')).toBeNull()
    // From Claude's "This changes what it does", the person's own words are the quote.
    expect(changeRequest('orders-csv', 'Leave out archived orders', { quote: 'skip the archived ones', turn: 3 })?.from).toEqual({ conversation: 'discuss', turn: 3, quote: 'skip the archived ones' })
  })

  it('says how its fix goes, from the engine’s answer and the card’s notes', () => {
    expect(changeFixOf({ id: 'rec:3', fix: 'pending' })).toBe('pending')
    expect(changeFixOf({ id: 'rec:3', fix: 'made' })).toBeNull()
    expect(changeFixOf({ id: 'rec:3', fix: 'already' })).toBe('already')
    expect(recordedLine('already', false)).toBe('The code already does this.')
    expect(changeFixOf(undefined)).toBeNull()
    expect(recordedLine('pending', false)).toBe('Recorded. Flow is making the code do it, and bringing the plan in line.')
    expect(recordedLine('pending', true)).toBe('Done: the code does it now, and the plan says so.')
    expect(recordedLine('waiting', false)).toBe('Recorded. Flow makes the code do it once its current work ends.')
    expect(recordedLine('held', false)).toMatch(/^This changes what the change is for\. Start a new card/)
    // A Flow that took it as a plain decision (no `fix`) never says Flow is making it.
    expect(recordedLine(null, false)).not.toMatch(/Flow is making/)
    expect(recordedLine(null, false)).toMatch(/update Flow to use this/)
    const s = { discuss: { points: [{ id: 'D1', decision: 'drop', finding: 'BUG-1@8bcf29' },
      { id: 'D2', decision: 'change', status: 'pending', change_of: 'rec:3', summary: 'leave out archived orders' }] } } as Pick<TaskStatus, 'discuss'>
    expect(changesAfterBuild(s)).toEqual([{ point: 'D2', decision: 'rec:3', text: 'leave out archived orders', made: false }])
  })

  it('the demo makes it a fix to make, then made; words that name invoices change what the change is for', async () => {
    const demo = new DemoChange()
    const base = { phase: 'ready_to_test', needs_you: [], findings: { open: [], blocking: [] }, discuss: { points: [] } } as unknown as TaskStatus
    const req = changeRequest('orders-csv', 'leave out archived orders')!
    const d = demo.record('orders-csv', req, { id: 'rec:1', check: { verdict: 'clear' } }, 0)
    expect(d).toMatchObject({ id: 'rec:1', after_build: 'asked', fix: 'pending' })
    let s = demo.over('orders-csv', base)
    expect(s.needs_you?.map((n) => n.code)).toEqual(['fixes_pending'])
    expect(s.findings?.fixes_due).toBe(true)
    expect(s.discuss?.points[0]).toMatchObject({ change_of: 'rec:1', status: 'pending' })
    demo.make('orders-csv')
    s = demo.over('orders-csv', base)
    expect(s.needs_you).toEqual([])
    expect(changesAfterBuild(s)[0].made).toBe(true)
    const held = demo.record('orders-csv', changeRequest('orders-csv', 'Export invoices instead of orders')!, { id: 'rec:2', check: { verdict: 'clear' } }, 0)
    expect(held).toMatchObject({ fix: 'held', check: { direction: expect.any(String) } })
    expect(demo.over('orders-csv', base).needs_you?.map((n) => n.code)).toEqual(['change_of_direction'])
    expect(demo.action('orders-csv', 'change-new-card')).toBe(true)
    expect(demo.over('orders-csv', base).needs_you).toEqual([])
  })

  it('one status per decision row, from the record and the card’s notes, wherever it was recorded', () => {
    const d = (o: Partial<RecDecision>): Pick<RecDecision, 'id' | 'afterBuild' | 'check' | 'superseded_by'> => ({ id: 'rec:4', afterBuild: 'asked', check: null, superseded_by: null, ...o })
    const notes = (status: string) => ({ discuss: { points: [{ id: 'D3', decision: 'change', status, change_of: 'rec:4' }] } }) as Pick<TaskStatus, 'discuss'>
    // Made before the build, or replaced by a newer one: no status (latest wins).
    expect(changeStatus(d({ afterBuild: undefined }), notes('pending'))).toBeNull()
    expect(changeStatus(d({ superseded_by: 'rec:5' }), notes('pending'))).toBeNull()
    // Just recorded, not checked yet: Flow is making it.
    expect(changeStatus(d({}), { discuss: { points: [] } } as never)).toBe('making')
    expect(changeStatus(d({ check: { verdict: 'clear', error: null } }), notes('pending'))).toBe('making')
    expect(changeStatus(d({ check: { verdict: 'clear', error: null } }), notes('applied'))).toBe('done')
    expect(changeStatus(d({ check: { verdict: 'clear', error: null, already: 'The export already leaves them out.' } }), { discuss: { points: [] } } as never)).toBe('already')
    expect(changeStatus(d({ check: { verdict: 'clear', error: null, direction: 'This makes it a different change.' } }), notes('pending'))).toBe('held')
    // Made here anyway: its fix goes as any other.
    expect(changeStatus(d({ check: { verdict: 'clear', error: null, direction: 'x', here: true } }), notes('pending'))).toBe('making')
    expect(Object.values(CHANGE_STATUS)).toEqual(['Making the code follow this…', 'Done', 'The code already does this', 'Held: it changes what the change is for'])
    expect(statusLine('making')).toBe('Recorded. Flow is making the code do it, and bringing the plan in line.')
    expect(statusLine('done')).toBe('Done: the code does it now, and the plan says so.')
    // Nothing raw: no id, path or engine word in what a row says.
    for (const w of Object.values(CHANGE_STATUS)) expect(w).not.toMatch(/rec:|D\d|plan\.md|after_build/)
  })

  it('a decision about the product made after the build, whatever path: not one about the work, a risk’s answer or a settled conflict', () => {
    const plain = decisionRequest({ task: 'orders-csv', question: 'Should archived orders be exported?', chosen: 'No, leave them out', why: '', conversation: 'discuss' })
    if ('error' in plain) throw new Error(plain.error)
    expect(aboutTheProduct(plain)).toBe(true)
    expect(aboutTheProduct({ ...plain, kind: 'process' })).toBe(false)
    expect(aboutTheProduct({ ...plain, subject: 'risk:RK2' })).toBe(false)
    expect(aboutTheProduct({ ...plain, settle_conflict: { decision: 'rec:1', with: 'rec:2', how: 'both' } })).toBe(false)
    expect(aboutTheProduct({ ...plain, who: 'claude' as never })).toBe(false)
    expect(madeAfterBuild(plain, true)).toBe(true)
    expect(madeAfterBuild(plain, false)).toBe(false)
  })

  it('shows a decision recorded on a built change at once, as Flow making it, replacing the one it supersedes; converges', () => {
    const base = { stages: stages('done'), discuss: { points: [] },
      record: { decisions: [{ id: 'rec:1', question: 'Should archived orders be exported?', chosen: 'Yes', source: 'recorded', status: 'current', who: 'user' }], behaviours: [], evidence: [] } } as unknown as TaskStatus
    const req = { task: 'orders-csv', question: 'Should archived orders be exported?', chosen: 'No, leave them out', why: '', options: [], settles: null, who: 'user', about: [], supersedes: 'rec:1',
      from: { conversation: 'discuss', turn: null, quote: null } }
    const s = withRecordedChange(base, req, 'i1')
    const r = cardRecord(s)
    const shown = r.decisions.find((x) => x.id === 'pending:i1')!
    expect(shown).toMatchObject({ chosen: 'No, leave them out', afterBuild: 'asked' })
    expect(changeStatus(shown, s)).toBe('making')
    expect(r.decisions.find((x) => x.id === 'rec:1')?.superseded_by).toBeTruthy()
    // Once the engine's record holds it, nothing is laid over.
    const later = { ...base, record: { ...(base as unknown as { record: { decisions: unknown[] } }).record,
      decisions: [{ id: 'rec:2', chosen: 'No, leave them out', source: 'recorded', after_build: 'asked', status: 'current' }] } } as unknown as TaskStatus
    expect(withRecordedChange(later, req, 'i1')).toBe(later)
    // Not built, or about the work: as it was.
    expect(withRecordedChange({ ...base, stages: stages('pending') }, req, 'i1')).toEqual({ ...base, stages: stages('pending') })
    expect(withRecordedChange(base, { ...req, kind: 'process' }, 'i1')).toBe(base)
  })

  it('starts the fix once for each decision newly waiting, never for one already waiting when the card opened', () => {
    const s = (ids: string[]) => ({ discuss: { points: ids.map((id, i) => ({ id: `D${i + 1}`, decision: 'change', status: 'pending', change_of: id })) } }) as Pick<TaskStatus, 'discuss'>
    expect(newChangeFixes(s(['rec:1']), null)).toEqual(['rec:1'])
    expect(newChangeFixes(s(['rec:1', 'rec:2']), new Set(['rec:1']))).toEqual(['rec:2'])
    expect(newChangeFixes(s(['rec:1']), new Set(['rec:1']))).toEqual([])
  })

  it('the demo makes any decision on the built card a change: already done, about how it’s built, and latest wins', () => {
    const demo = new DemoChange()
    const base = { phase: 'ready_to_test', needs_you: [], findings: { open: [], blocking: [] }, discuss: { points: [] } } as unknown as TaskStatus
    const plain = decisionRequest({ task: 'orders-csv', question: 'What file does it write?', chosen: 'Write the orders as CSV', why: '', conversation: 'discuss' })
    if ('error' in plain) throw new Error(plain.error)
    const stored: Record<string, unknown> = { id: 'rec:1', check: { verdict: 'clear' } }
    expect(demo.record('orders-csv', plain, stored, 0)).toMatchObject({ fix: 'already', after_build: 'asked', check: { already: expect.any(String) } })
    expect(stored).toMatchObject({ after_build: 'asked' })
    expect(demo.over('orders-csv', base).discuss?.points).toEqual([])
    const how = demo.record('orders-csv', changeRequest('orders-csv', 'Use a background job instead of polling')!, { id: 'rec:2', check: { verdict: 'clear' } }, 0)
    expect(how).toMatchObject({ fix: 'pending', kind: 'build' })
    // Replaced before its fix ran: that fix goes, the newer one's comes.
    const newer = { ...changeRequest('orders-csv', 'Use a queue instead of polling')!, supersedes: 'rec:2' }
    demo.record('orders-csv', newer, { id: 'rec:3', check: { verdict: 'clear' } }, 0)
    expect(demo.over('orders-csv', base).discuss?.points.map((p) => p.change_of)).toEqual(['rec:3'])
  })
})
