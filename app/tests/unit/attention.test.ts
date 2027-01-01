// What of a card's decisions needs the person (shared/attention.ts, 0.5.1): only what needs them is listed, each
// decision in one place. With the engine's `record.attention` the app shows its groups as given (laying a kept choice
// over at once); without it (an older engine, a stored card) the same rules run on the record alone, minus faults,
// folding and the model's verdicts. The build record is the demo card's (fixtures/record/members-csv.json), invented;
// the engine's own build and review records are fixtures/record/shop-orders-decisions.json (docs/shapes-decisions.md).
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  attentionContext, attentionOf, byAuthor, codeChoices, FAULT_ANSWERED, FAULT_ANSWERS, faultRequest, faultsAnswered, faultsOf, IN_PLACE, isAccepted, recordApart, reasonLabel, recordEntries, recordLine, roleOf, rowChoices, shownIds,
  toAttention, withFaultAnswered, withKept, type AttentionContext, type InPlace
} from '../../src/shared/attention'
import { choiceAnswerIds, matchChoices } from '../../src/shared/behaviour'
import { displayText, engineWords } from '../../src/shared/display'
import { planAnswers } from '../../src/shared/planquestions'
import { tabCount, type OpenView } from '../../src/shared/open'
import { toRecord, type CardRecord, type RecDecision } from '../../src/shared/record'
import type { TaskStatus } from '../../src/shared/types'

const raw = JSON.parse(readFileSync(join(import.meta.dirname, '..', '..', 'fixtures', 'record', 'members-csv.json'), 'utf8')) as Record<string, unknown>
const NONE: AttentionContext = { findings: new Set(), severity: new Map(), against: new Set(), open: new Set(), conflicts: new Set() }
const ids = (xs: { d: RecDecision }[] | { e: { d: RecDecision } }[]) => xs.map((x) => ('e' in x ? x.e.d.id : x.d.id))

/** The record as an engine before 0.5.1 wrote it: no attention, no roles, no basis, nothing kept or judged. */
function older(r: Record<string, unknown>): Record<string, unknown> {
  const { attention: _a, ...rest } = r
  const decisions = (r.decisions as Record<string, unknown>[]).map(({ role: _r, key: _k, judged: _j, code: _c, accepted: _x, ...d }) => ({
    ...d, ...(d.followed ? { followed: (({ basis: _b, ...f }) => f)(d.followed as Record<string, unknown>) } : {})
  }))
  return { ...rest, decisions }
}

/** A made decision with only what a rule reads. */
function decision(o: Partial<RecDecision> & { id: string }): Record<string, unknown> {
  return { status: 'current', question: o.title ?? `What about ${o.id}?`, chosen: 'Yes', why: '', who: 'user', at: '2026-12-12T10:00:00', about: [], options: [], conflicts: [], source: 'recorded', ...o }
}

const record = (decisions: Record<string, unknown>[], extra: Record<string, unknown> = {}): CardRecord =>
  toRecord({ behaviours: [], evidence: [], decisions, ...extra })!

describe('the engine’s attention', () => {
  const r = toRecord(raw)!

  it('reads version 1, its look items with why and where, and drops what it does not know', () => {
    const a = toAttention(raw.attention)!
    expect(a.look.map((l) => [l.id, l.why, l.judged])).toEqual([['plan:Q2#2', 'conflict', true], ['walkthrough:DC1', 'unasked', true]])
    expect(a.look[1].rows).toEqual(['scenario:T1'])
    expect(a.rest).toEqual(['discuss:D1', 'plan:Q4', 'plan:Q1'])
    expect(toAttention({ ...(raw.attention as object), v: 2 })).toBeNull()
    expect(toAttention({ v: 1, look: [{ id: 'x', why: 'because' }, { why: 'conflict' }] })!.look).toEqual([])
    expect(toAttention(null)).toBeNull()
  })

  it('shows what needs the person on the demo card: the open question and the conflict, one to look at again, and the rest on one line', () => {
    const v = attentionOf(r, NONE, 'build')
    expect(v.derived).toBe(false)
    expect(ids(v.open)).toEqual(['plan:Q5'])
    // A conflict waits on the person's answer: under Needs your answer, never also worth a second look.
    expect(ids(v.conflicts)).toEqual(['plan:Q2#2'])
    expect(ids(v.look)).toEqual(['walkthrough:DC1'])
    expect(v.look[0].effect).toMatch(/keep the page waiting/)
    // Newest first, and the one the code outran is counted as not seen.
    expect(ids(v.rest)).toEqual(['discuss:D1', 'plan:Q4', 'plan:Q1'])
    expect(v.unseen).toBe(1)
    expect(recordLine(v)).toBe('3 choices on record · 1 not seen running yet')
  })

  it('never shows a decision twice, nor one folded into another', () => {
    const v = attentionOf(r, NONE, 'build')
    const all = shownIds(v)
    expect(new Set(all).size).toBe(all.length)
    // A superseded answer is never listed: its newer answer is.
    expect(all).not.toContain('plan:Q2')
  })

  it('moves a kept choice into the record at once, and takes it out again once it says something else', () => {
    const s = { record: raw } as unknown as TaskStatus
    const kept = withKept(s, 'walkthrough:DC1', 'walkthrough:DC1@a1f3c9', '2026-12-19T10:00:00Z')
    // It converges: laid over a status that already shows it, nothing changes.
    expect(withKept(kept, 'walkthrough:DC1', 'walkthrough:DC1@a1f3c9')).toBe(kept)
    expect(withKept(s, 'nothing:here', null)).toBe(s)
    const v = attentionOf(toRecord((kept as unknown as { record: unknown }).record)!, NONE, 'build')
    expect(ids(v.look)).toEqual([])
    expect(ids(v.rest)).toContain('walkthrough:DC1')
    // A conflict is never kept away by Keep: it is settled.
    const conflict = withKept(s, 'plan:Q2#2', null)
    expect(ids(attentionOf(toRecord((conflict as unknown as { record: unknown }).record)!, NONE, 'build').conflicts)).toContain('plan:Q2#2')
    // Rewritten since it was kept (its key moved on): a second look again.
    expect(isAccepted({ accepted: { at: null, key: 'walkthrough:DC1@a1f3c9' }, key: 'walkthrough:DC1@ffff00' })).toBe(false)
    expect(isAccepted({ accepted: { at: null, key: 'walkthrough:DC1@a1f3c9' }, key: 'walkthrough:DC1@a1f3c9' })).toBe(true)
  })

  it('keeps a fault out of the view, and a decision a broken row shows on that row alone', () => {
    const rec = record([decision({ id: 'walkthrough:DC4', who: 'claude', source: 'walkthrough' } as never), decision({ id: 'plan:Q1', source: 'plan' } as never)],
      { attention: { v: 1, look: [{ id: 'walkthrough:DC4', why: 'unasked', judged: true }, { id: 'plan:Q1', why: 'not_followed' }], rest: { ids: [] }, notes: [], faults: [{ id: 'walkthrough:DC4', fault_of: 'BUG-1' }] } })
    const v = attentionOf(rec, { ...NONE, against: new Set(['plan:Q1']) }, 'build')
    expect(v.look).toEqual([])
    // The fault is nowhere; the broken row's decision is on that row ("Goes against"), in one place.
    expect(shownIds(v)).toEqual([])
    expect(ids(v.rest)).toEqual([])
  })

  it('places a decision recorded since the engine sorted them by the rules', () => {
    const rec = record([decision({ id: 'rec:1' }), decision({ id: 'rec:2', kind: 'process' })], { attention: { v: 1, look: [], rest: { ids: [] }, notes: [], faults: [] } })
    const v = attentionOf(rec, NONE, 'build')
    expect(ids(v.rest)).toEqual(['rec:1'])
    expect(ids(v.notes)).toEqual(['rec:2'])
  })
})

describe('a record with no attention (an older engine, a stored card)', () => {
  it('gives the same groups on the demo card, except Flow’s own choice, which needs the second look’s verdict', () => {
    const r = toRecord(older(raw))!
    const v = attentionOf(r, NONE, 'build')
    expect(v.derived).toBe(true)
    expect(ids(v.open)).toEqual(['plan:Q5'])
    // The documented difference: no verdicts, so a walkthrough choice waits in the record.
    expect(ids(v.conflicts)).toEqual(['plan:Q2#2'])
    expect(ids(v.look)).toEqual([])
    expect(ids(v.rest)).toEqual(['walkthrough:DC1', 'discuss:D1', 'plan:Q4', 'plan:Q1'])
    expect(v.unseen).toBe(1)
  })

  it('works out each role from the record alone', () => {
    const f = new Set(['BUG-1'])
    const role = (o: Partial<RecDecision>) => roleOf({ ...(toRecord({ decisions: [decision({ id: 'x', ...o })] })!.decisions[0]) }, f)
    expect(role({ source: 'triage' })).toBe('finding')
    expect(role({ source: 'review_fix_loop', who: 'claude' })).toBe('finding')
    expect(role({ source: 'plan_review' })).toBe('finding')
    expect(role({ source: 'discuss', subject: 'BUG-1' })).toBe('finding')
    expect(role({ subject: 'risk:RK2' })).toBe('answer')
    expect(role({ title: 'Raise: The total is rounded twice' })).toBe('answer')
    expect(role({ kind: 'process' })).toBe('note')
    expect(role({ source: 'discuss', chosen: 'note' })).toBe('note')
    expect(role({ title: 'How Flow lists a test’s recordings' })).toBe('note')
    expect(role({ title: 'How Flow lists a test’s recordings', about: ['A1'] })).toBe('choice')
    expect(role({ source: 'plan' })).toBe('choice')
    // The engine's own role wins.
    expect(role({ source: 'triage', role: 'choice' } as never)).toBe('choice')
  })

  it('shows a failure only where it rests on what the decision said, and never one a broken row shows', () => {
    const evidence = [{ id: 'test:T2', kind: 'scenario', title: 'Filter by date', result: 'fails', proves: [], fresh: true, scenario: 'T2' }]
    const failing = (o: Partial<RecDecision> & { id: string }) => decision({ ...o, expect: [{ id: 'E1', what: 'The last day is in', state: 'not_seen', refs: ['test:T2'] }], followed: { state: 'not_followed', refs: ['test:T2'] } } as never)
    const rec = record([failing({ id: 'plan:Q1', source: 'plan' } as never), failing({ id: 'walkthrough:DC1', who: 'claude', source: 'walkthrough' } as never), failing({ id: 'plan:Q3', source: 'plan' } as never)], { evidence })
    const v = attentionOf(rec, { ...NONE, against: new Set(['plan:Q3']) }, 'build')
    expect(v.look.map((l) => [l.e.d.id, l.why])).toEqual([['plan:Q1', 'not_followed']])
    expect(reasonLabel(v.look[0], 'build')).toBe('Not followed')
    // The one a broken row shows is said there ("Goes against"), and only there.
    expect(shownIds(v)).not.toContain('plan:Q3')
  })

  it('lists a serious finding Flow set aside in its fix rounds, and a deviation, not judged; never the person’s own answer', () => {
    const rec = record([
      decision({ id: 'BUG-2', subject: 'BUG-2', source: 'review_fix_loop', who: 'claude', chosen: 'deferred' } as never),
      decision({ id: 'BUG-3', subject: 'BUG-3', source: 'review_fix_loop', who: 'claude', chosen: 'deferred' } as never),
      decision({ id: 'deviation:1', source: 'deviation', who: 'claude', title: 'Sorted results by date, not by best match' } as never),
      decision({ id: 'deviation:2', source: 'deviation', who: 'claude', kind: 'build', title: 'Put the search in its own module' } as never),
      decision({ id: 'plan:Q1', source: 'plan', who: 'claude-recommended' } as never)
    ])
    const ctx = attentionContext({ run: { loop: { ledger: [{ key: 'BUG-2', severity: 'high' }, { key: 'BUG-3', severity: 'low' }] } } } as unknown as TaskStatus)
    const v = attentionOf(rec, ctx, 'build')
    expect(v.look.map((l) => [l.e.d.id, l.why, l.judged])).toEqual([['BUG-2', 'set_aside', true], ['deviation:1', 'unasked', false]])
    expect(reasonLabel(v.look[0], 'build')).toBe('Flow set this aside')
    expect(reasonLabel(v.look[1], 'build')).toBe('Flow chose this')
    // A low finding set aside is the finding's own call: with its finding, not on the record line.
    expect(ids(v.rest)).toEqual(['deviation:2', 'plan:Q1'])
  })

  it('puts the person’s call on a finding they settled on their own change on the record, and only then', () => {
    const rec = record([
      decision({ id: 'discuss:D3', subject: 'BUG-5', source: 'discuss', chosen: 'change', at: '2026-12-12T11:00:00' } as never),
      decision({ id: 'discuss:D4', subject: 'BUG-6', source: 'discuss', chosen: 'drop' } as never),
      decision({ id: 'BUG-7', subject: 'BUG-7', source: 'triage', chosen: 'comment' } as never)
    ])
    // BUG-6 is still a Findings row (its fix not made yet), so its call is shown there.
    const ctx = attentionContext({ findings: { open: [{ key: 'BUG-6', severity: 'high' }], folded: [{ key: 'BUG-5' }] }, triage: { decisions: [{ key: 'BUG-7' }] } } as unknown as TaskStatus)
    expect(ids(attentionOf(rec, ctx, 'build').rest)).toEqual(['discuss:D3'])
    // A review lists every finding, decided or not, on its Findings tab.
    expect(ids(attentionOf(rec, ctx, 'review').rest)).toEqual([])
  })

  it('names the PR author for a choice a review’s walkthrough inferred', () => {
    const d = toRecord({ decisions: [decision({ id: 'walkthrough:DC2', who: 'claude', source: 'walkthrough' } as never)] })!.decisions[0]
    expect(byAuthor(d, 'review')).toBe(true)
    expect(byAuthor(d, 'build')).toBe(false)
    expect(reasonLabel({ why: 'unasked', e: { d, was: [], conflicts: [], settles: [], kept: [] } }, 'review')).toBe('The author chose this')
  })

  it('reads the card’s findings and the page’s broken rows from its status', () => {
    const ctx = attentionContext({ findings: { open: [{ key: 'BUG-1', severity: 'High' }] }, triage: { undecided: ['BUG-4'] },
      record: { page: { broken: [{ key: 'scenario:T2', against: ['plan:Q1'] }] } } } as unknown as TaskStatus)
    expect([...ctx.findings]).toEqual(['BUG-1', 'BUG-4'])
    expect(ctx.severity.get('BUG-1')).toBe('high')
    expect([...ctx.against]).toEqual(['plan:Q1'])
    expect([...ctx.open]).toEqual(['BUG-1', 'BUG-4'])
    expect(attentionContext(null).findings.size).toBe(0)
  })
})

describe('the engine’s records (docs/shapes-decisions.md)', () => {
  const shop = JSON.parse(readFileSync(join(import.meta.dirname, '..', '..', 'fixtures', 'record', 'shop-orders-decisions.json'), 'utf8')) as
    Record<'build' | 'review', { record: Record<string, unknown>; open: { items: unknown[] } }>
  const counts = { tabs: {}, needs: 0, look: 0, kinds: {}, blocks: {} }
  const view = (kind: 'build' | 'review', rec = shop[kind].record) =>
    attentionOf(toRecord(rec)!, attentionContext({ open: { ...shop[kind].open, counts }, record: rec } as unknown as TaskStatus), kind)
  const engine = (kind: 'build' | 'review') => toAttention(shop[kind].record.attention)!
  const once = (ids: string[]) => expect(new Set(ids).size).toBe(ids.length)

  it('shows a build’s groups as the engine placed them, each decision once, a finding still listed only on Findings', () => {
    const v = view('build')
    // The fix rounds set the serious SEC-1 aside, and no Findings row lists it: worth a second look, for that reason.
    expect(v.look.map((l) => [l.e.d.id, l.why])).toEqual([['deviation:1', 'unasked'], ['SEC-1@9f8e7d', 'set_aside']])
    // Listed to decide again, its Findings row says it, not a second look.
    const listed = { kind: 'finding', key: 'SEC-1@9f8e7d', title: 'x', tab: 'decisions', source: 'deferred', needs: true, blocks: [] }
    const again = attentionOf(toRecord(shop.build.record)!, attentionContext({ open: { items: [...shop.build.open.items, listed], counts }, record: shop.build.record } as unknown as TaskStatus), 'build')
    expect(again.look.map((l) => l.e.d.id)).toEqual(['deviation:1'])
    expect(ids(v.rest).sort()).toEqual([...engine('build').rest].sort())
    expect(ids(v.notes)).toEqual(['rec:2'])
    expect(v.unseen).toBe((shop.build.record.attention as { rest: { unseen: number } }).rest.unseen)
    once(shownIds(v))
    // The decision a Doesn't work row goes against is said on that row, never as a second look.
    expect(ids(v.look)).not.toContain('plan:Q2')
    // No finding's call but the set-aside one: the others are with their findings.
    expect(shownIds(v).filter((id) => id.includes('@'))).toEqual(['SEC-1@9f8e7d'])
  })

  it('shows a review’s: the author’s choices with where they apply, never a fault or a finding’s triage', () => {
    const v = view('review')
    expect(v.look.map((l) => [l.e.d.id, l.why, l.rows.length > 0])).toEqual([['walkthrough:DC4', 'unasked', true], ['walkthrough:DC5', 'unasked', true]])
    expect(reasonLabel(v.look[0], 'review')).toBe('The author chose this')
    expect(ids(v.rest).sort()).toEqual([...engine('review').rest].sort())
    for (const f of engine('review').faults) expect(shownIds(v)).not.toContain(f)
    expect(shownIds(v).filter((id) => id.includes('@'))).toEqual([])
    once(shownIds(v))
  })

  it('works out the same groups from an older record, but for what only the engine knows', () => {
    const old = (kind: 'build' | 'review') => view(kind, older(shop[kind].record))
    // A build: the same, Flow's deviation marked not judged.
    const b = old('build')
    expect(b.look.map((l) => [l.e.d.id, l.why, l.judged])).toEqual([['deviation:1', 'unasked', false]])
    expect(ids(b.rest).sort()).toEqual([...engine('build').rest].sort())
    expect(ids(b.notes)).toEqual(['rec:2'])
    // A review: the author's build choices wait in the rest for a verdict, and faults are not known as faults.
    const r = old('review')
    expect(r.look).toEqual([])
    expect(ids(r.rest).sort()).toEqual([...engine('review').rest, ...engine('review').faults, 'walkthrough:DC4', 'walkthrough:DC5'].sort())
    once(shownIds(r))
  })
})

describe('the record the one line opens', () => {
  const r = toRecord(raw)!
  const v = attentionOf(r, NONE, 'build')

  it('filters by who chose and by what nothing has shown yet', () => {
    expect(recordEntries(r, v, 'all', '').length).toBe(3)
    expect(recordEntries(r, v, 'yours', '').map((e) => e.d.id)).toEqual(['discuss:D1', 'plan:Q4', 'plan:Q1'])
    expect(recordEntries(r, v, 'flow', '')).toEqual([])
    expect(recordEntries(r, v, 'unseen', '').map((e) => e.d.id)).toEqual(['discuss:D1'])
    expect(recordEntries(r, v, 'notes', '')).toEqual([])
  })

  it('finds every word of the search in what was asked, chosen, why or who chose it', () => {
    expect(recordEntries(r, v, 'all', 'button').map((e) => e.d.id)).toEqual(['plan:Q4'])
    expect(recordEntries(r, v, 'all', 'invoices deactivated').map((e) => e.d.id)).toEqual([])
    expect(recordEntries(r, v, 'all', 'audits').map((e) => e.d.id)).toEqual(['plan:Q1'])
    expect(recordEntries(r, v, 'all', 'deactivated members').map((e) => e.d.id)).toEqual(['plan:Q1'])
    expect(recordEntries(r, v, 'all', 'nothing like this').map((e) => e.d.id)).toEqual([])
  })

  it('says notes apart, and nothing at all for an empty record', () => {
    const notes = attentionOf(record([decision({ id: 'rec:1', kind: 'process' })]), NONE, 'build')
    expect(recordLine(notes)).toBe('Notes on record')
    expect(recordLine(attentionOf(record([]), NONE, 'build'))).toBeNull()
    expect(recordLine({ rest: [1, 2].map(() => null as never), notes: [], unseen: 0 })).toBe('2 choices on record')
  })
})

describe('where a choice applies', () => {
  it('lists the choices about a row, one it goes against first, never a finding’s call', () => {
    const rec = record([
      decision({ id: 'plan:Q1', source: 'plan', about: ['A1'] }),
      decision({ id: 'plan:Q2', source: 'plan', about: ['A2'] }),
      decision({ id: 'BUG-1', subject: 'BUG-1', source: 'triage', about: ['A1'] } as never),
      decision({ id: 'walkthrough:DC1', who: 'claude', source: 'walkthrough' } as never)
    ])
    const row = { items: ['A1'], findings: ['BUG-1'], decisions: ['walkthrough:DC1'], against: ['walkthrough:DC1'] }
    expect(rowChoices(rec, row).map((x) => [x.d.id, x.against])).toEqual([['walkthrough:DC1', true], ['plan:Q1', false]])
  })

  it('finds the choices whose code is near the lines open', () => {
    const rec = record([decision({ id: 'a', code: ['src/orders/search.js:88'] } as never), decision({ id: 'b', code: ['src/orders/list.js:10'] } as never)])
    expect(codeChoices(rec.decisions, 'src/orders/search.js', 80, 90).map((d) => d.id)).toEqual(['a'])
    expect(codeChoices(rec.decisions, 'src/orders/search.js', 200, null)).toEqual([])
    expect(codeChoices(rec.decisions, 'src/orders/list.js', null, null).map((d) => d.id)).toEqual(['b'])
  })
})

describe('what needs the person’s answer, in one place', () => {
  const shop = JSON.parse(readFileSync(join(import.meta.dirname, '..', '..', 'fixtures', 'record', 'shop-orders-decisions.json'), 'utf8')) as
    Record<'build' | 'review', { record: Record<string, unknown>; open: { items: OpenView['items'] } }>
  /** The open list with the engine's counts (bin/flow open_counts): what needs the person, per tab and kind. */
  const opened = (items: OpenView['items']): OpenView => {
    const kinds: OpenView['counts']['kinds'] = {}
    for (const i of items) {
      const k = (kinds[i.kind] ??= { needs: 0, look: 0 })
      if (i.needs) k.needs++
      else k.look++
    }
    return { items, counts: { tabs: { decisions: items.filter((i) => i.needs && i.tab === 'decisions').length }, needs: items.filter((i) => i.needs).length, look: 0, kinds, blocks: {} }, choices_listed: true }
  }
  const status = (kind: 'build' | 'review', items = shop[kind].open.items) => ({ open: opened(items), record: shop[kind].record }) as unknown as TaskStatus

  it('lists a fault no failure showed and no point is at, with what goes wrong and where, answered as the card’s kind asks', () => {
    const [f] = faultsOf(status('review'), 'review')
    expect(f).toEqual({ key: 'fault:DC2', title: 'Clear the search when Older is pressed', detail: 'The code does this instead of keeping the search across pages.',
      refs: ['src/orders/OrdersPage.jsx:70'], ask: 'finding' })
    expect(FAULT_ANSWERS[f.ask]).toEqual(['Comment on it', 'Drop it'])
    expect(FAULT_ANSWERS.decision).toEqual(['Raise it', 'Drop it'])
    // Recorded as the engine reads a fault's answer (lib/flowrecord.py CHANGE_CHOICES "Fault"), under its key.
    expect(faultRequest('review-order-search', f, 'Drop it')).toEqual({ task: 'review-order-search', question: 'Fault: Clear the search when Older is pressed',
      options: ['Comment on it', 'Drop it'], chosen: 'Drop it', subject: 'fault:DC2' })
    // A fault at a point worth raising is that point's, never a row of its own.
    expect(faultsOf(status('build'), 'build')).toEqual([])
  })

  it('finds the faults in the engine’s record when the status has no open list', () => {
    const rec = shop.review.record
    expect(faultsOf({ record: rec } as unknown as TaskStatus, 'review').map((f) => f.key)).toEqual(['fault:DC2'])
    const answered = { ...rec, decisions: [...(rec.decisions as unknown[]), { id: 'rec:9', subject: 'fault:DC2', chosen: 'Drop it', question: 'Fault: x' }] }
    expect(faultsOf({ record: answered } as unknown as TaskStatus, 'review')).toEqual([])
  })

  it('takes an answered fault off the list at the click, its count with it, and converges once the engine shows it', () => {
    const s = status('review')
    const before = tabCount(s.open!, 'decisions')
    const after = withFaultAnswered(s, 'fault:DC2', 'Comment on it', 'Clear the search when Older is pressed', '2026-12-19T10:00:00Z')
    expect(faultsOf(after, 'review')).toEqual([])
    expect(tabCount(after.open!, 'decisions')).toBe(before - 1)
    expect(withFaultAnswered(after, 'fault:DC2', 'Comment on it', 'x')).toBe(after)
    // The answer is on the record at once, as an answer, never a choice to look at again.
    const v = attentionOf(toRecord((after as unknown as { record: unknown }).record)!, attentionContext(after), 'review')
    expect(v.rest.map((e) => e.d.subject)).toContain('fault:DC2')
    expect(v.look.map((l) => l.e.d.subject)).not.toContain('fault:DC2')
  })

  it('keeps an answered fault, with its answer, for its row to fold to; answered again, the newest answer counts', () => {
    const s = status('review')
    expect(faultsAnswered(s, 'review')).toEqual([])
    const once = withFaultAnswered(s, 'fault:DC2', 'Comment on it', 'Clear the search when Older is pressed', '2026-12-19T10:00:00Z')
    expect(faultsAnswered(once, 'review')).toEqual([{ key: 'fault:DC2', title: 'Clear the search when Older is pressed',
      detail: 'The code does this instead of keeping the search across pages.', refs: ['src/orders/OrdersPage.jsx:70'], ask: 'finding', chosen: 'Comment on it',
      answer: 'fault-answer:fault:DC2' }])
    // Change: the new answer supersedes the one before, on the record at the click, and the count does not move.
    const twice = withFaultAnswered(once, 'fault:DC2', 'Drop it', 'Clear the search when Older is pressed', '2026-12-19T10:05:00Z')
    expect(faultsAnswered(twice, 'review').map((f) => f.chosen)).toEqual(['Drop it'])
    expect(faultsOf(twice, 'review')).toEqual([])
    expect(tabCount(twice.open!, 'decisions')).toBe(tabCount(once.open!, 'decisions'))
    const ds = ((twice as unknown as { record: { decisions: { id: string; subject: string; superseded_by?: string; supersedes?: string }[] } }).record.decisions)
      .filter((d) => d.subject === 'fault:DC2')
    expect(ds.map((d) => [d.id, d.superseded_by ?? null, d.supersedes ?? null])).toEqual([
      ['fault-answer:fault:DC2', 'fault-answer:fault:DC2@2026-12-19T10:05:00Z', null],
      ['fault-answer:fault:DC2@2026-12-19T10:05:00Z', null, 'fault-answer:fault:DC2']])
    // The same answer again changes nothing.
    expect(withFaultAnswered(twice, 'fault:DC2', 'Drop it', 'x')).toBe(twice)
    // Without an open list, from the record alone, as the demo shows it; each answer says itself on the folded row.
    const rec = { record: (twice as unknown as { record: unknown }).record } as unknown as TaskStatus
    expect(faultsOf(rec, 'review')).toEqual([])
    expect(faultsAnswered(rec, 'review').map((f) => [f.key, FAULT_ANSWERED[f.chosen]])).toEqual([['fault:DC2', 'Dropped']])
    expect(Object.keys(FAULT_ANSWERED).sort()).toEqual([...new Set(Object.values(FAULT_ANSWERS).flat())].sort())
  })

  it('one answer settles a fault and what its row covers, at the click; two answered on their own rows stay one row', () => {
    // The engine folded a second fault and a risk under DC2: the same problem in other words.
    const covers = [{ id: 'fault:R9', kind: 'fault' as const, title: 'Older keeps an old search' }, { id: 'risk:RK4', kind: 'risk' as const, title: 'A search outlives its page' }]
    const base = status('review')
    const rec = shop.review.record as { attention: { off_page: Record<string, unknown>[] }; decisions: Record<string, unknown>[] }
    const off = (o: Record<string, unknown>) => (o.key === 'fault:DC2' ? { ...o, choices: covers } : o)
    const twin = { key: 'fault:R9', item: 'R9', title: 'Older keeps an old search', detail: null, refs: [], fault_of: 'fault:DC2' }
    const record = { ...rec, attention: { ...rec.attention, off_page: [...rec.attention.off_page.map(off), twin] } }
    const s = { ...base, record } as unknown as TaskStatus
    const [f, ...more] = faultsOf(s, 'review')
    expect([f.key, f.choices, more]).toEqual(['fault:DC2', covers, []])
    expect(faultsOf({ record } as unknown as TaskStatus, 'review').map((x) => x.key)).toEqual(['fault:DC2'])
    expect(faultRequest('t', f, 'Drop it')).toMatchObject({ subject: 'fault:DC2', covers })
    const once = withFaultAnswered(s, f.key, 'Drop it', f.title, '2026-12-19T10:00:00Z', covers)
    expect(faultsOf(once, 'review')).toEqual([])
    expect(faultsAnswered(once, 'review').map((x) => [x.key, x.chosen, x.also])).toEqual([['fault:DC2', 'Drop it', undefined]])

    // Both answered on rows of their own, before Flow knew they are one: one row, which stands for both answers.
    const answer = (id: string, subject: string) => ({ id, subject, question: 'Fault: x', chosen: 'Comment on it', status: 'current' })
    const both = { ...once, record: { ...record, decisions: [...rec.decisions, answer('rec:8', 'fault:DC2'), answer('rec:9', 'fault:R9')] } } as unknown as TaskStatus
    expect(faultsAnswered(both, 'review').map((x) => [x.key, x.answer, x.also])).toEqual([['fault:DC2', 'rec:8', ['rec:9']]])
    // Changed there, the new answer takes the place of both; an answer that covers more is not lost to a narrower one.
    const by = (st: TaskStatus) => (st as unknown as { record: { decisions: { id: string; superseded_by?: string }[] } }).record.decisions.filter((d) => /^rec:[89]$|^fault-answer/.test(d.id)).map((d) => !!d.superseded_by)
    expect(by(withFaultAnswered(both, 'fault:DC2', 'Drop it', f.title, '2026-12-19T10:05:00Z', covers))).toEqual([true, true, false])
    expect(by(withFaultAnswered(once, 'fault:R9', 'Comment on it', twin.title, '2026-12-19T10:05:00Z'))).toEqual([false, false])
  })

  it('shows a fault’s answer once, laid over at the click too: on its folded row, never in the record’s line as well', () => {
    const s = withFaultAnswered(status('review'), 'fault:DC2', 'Drop it', 'Clear the search when Older is pressed', '2026-12-19T10:00:00Z')
    const rec = toRecord((s as unknown as { record: unknown }).record)!
    const v = attentionOf(rec, attentionContext(s), 'review')
    expect(v.rest.map((e) => e.d.subject)).toContain('fault:DC2')
    const line = recordApart(v, rec, { changes: [], faults: faultsAnswered(s, 'review').map((f) => f.answer), choices: [], questions: [] })
    expect(line.rest.map((e) => e.d.subject)).not.toContain('fault:DC2')
    expect(line.rest).toHaveLength(v.rest.length - 1)
  })

  it('shows every decision a row shows in place once, whatever kind of row: never in the record’s line as well', () => {
    const fault = decision({ id: 'fault-answer:fault:R6', subject: 'fault:R6', title: 'Fault: A team with no members gets a file with no header row', chosen: 'Raise it' })
    const risk = decision({ id: 'rec:3', subject: 'risk:RK2', title: 'Risk: A member list leaves the product', chosen: 'Fix it first' })
    const change = decision({ id: 'discuss:D7', title: 'Send the link by email too' })
    const other = decision({ id: 'plan:Q4', title: 'Which button starts the export?' })
    const answer = decision({ id: 'rec:5', subject: 'plan:Q5', title: 'Which file type does the export use?', chosen: 'CSV' })
    const attention = { off_page: [{ key: 'fault:R6', title: 'A team with no members gets a file with no header row', fault_of: null }], needs: [] }
    const rec = record([fault, risk, change, other, answer])
    const v = attentionOf(rec, NONE, 'build')
    expect(ids(v.rest).sort()).toEqual(['discuss:D7', 'fault-answer:fault:R6', 'plan:Q4', 'rec:3', 'rec:5'])
    // What each kind of row shows in place, found as the view finds it. The type asks for every kind (IN_PLACE), so a
    // new kind of row that shows an answer where it is has to be given here, and is held to the same rule.
    const choice = { id: 'risk-RK2', kind: 'risk' as const, title: 'A member list leaves the product', subject: 'risk:RK2', since: null }
    const shown: InPlace = {
      changes: [String(change.id)],
      faults: faultsAnswered({ record: { decisions: [fault, risk, change, other], attention } } as unknown as TaskStatus, 'build').map((f) => f.answer),
      choices: choiceAnswerIds([choice], matchChoices([choice], rec.decisions)),
      questions: planAnswers({ plan: { exists: true, valid: true, approved: false, open_decisions: [
        { id: 'Q5', question: 'Which file type does the export use?', recommended: 'CSV', answer: 'CSV', recorded: 'rec:5', taking_in: true }] } }).map((a) => a.decision)
    }
    expect(shown).toEqual({ changes: ['discuss:D7'], faults: ['fault-answer:fault:R6'], choices: ['rec:3'], questions: ['rec:5'] })
    for (const k of IN_PLACE) {
      const line = recordApart(v, rec, { changes: [], faults: [], choices: [], questions: [], [k]: shown[k] })
      expect(ids(line.rest)).toEqual(ids(v.rest).filter((id) => !shown[k].includes(id)))
      expect(line.rest).toHaveLength(v.rest.length - 1)
    }
    // All at once: only what no row shows is on the line, and the line counts only that.
    const line = recordApart(v, rec, shown)
    expect(ids(line.rest)).toEqual(['plan:Q4'])
    expect(recordLine(line)).toBe('1 choice on record')
    // Nothing shown in place: the view as it was.
    expect(recordApart(v, rec, { changes: [], faults: [], choices: [], questions: [] })).toBe(v)
  })

  it('counts on the tab exactly the rows it shows: findings, faults, points and conflicts, one row per decision', () => {
    const items: OpenView['items'] = [...shop.review.open.items,
      { kind: 'conflict', key: 'walkthrough:DC4|walkthrough:DC5', decision: 'walkthrough:DC4', title: 'x', tab: 'decisions', source: 'record', needs: true, blocks: [] },
      { kind: 'conflict', key: 'walkthrough:DC4|walkthrough:DC6', decision: 'walkthrough:DC4', title: 'y', tab: 'decisions', source: 'record', needs: true, blocks: [] }]
    const s = status('review', items)
    const v = attentionOf(toRecord(shop.review.record)!, attentionContext(s), 'review')
    // The conflict the open list says waits on the person is under Needs your answer, never also a second look.
    expect(ids(v.conflicts)).toEqual(['walkthrough:DC4'])
    expect(ids(v.look)).not.toContain('walkthrough:DC4')
    const findings = s.open!.items.filter((i) => i.kind === 'finding' && i.needs).length
    const points = s.open!.items.filter((i) => i.kind === 'choice' && i.needs).length
    expect(tabCount(s.open!, 'decisions')).toBe(findings + points + faultsOf(s, 'review').length + v.conflicts.length + v.open.length)
    once(shownIds(v))
  })

  it('never shows a review comment’s GitHub id in a decision’s words', () => {
    const rec = record([decision({ id: 'discuss:D2', source: 'discuss', title: 'Name the export button Download', chosen: 'change',
      why: 'The button says Download. Answers review comment r1234567890.' } as never)])
    const v = attentionOf(rec, NONE, 'build')
    const said = [...v.open, ...v.conflicts.map((l) => l.e), ...v.look.map((l) => l.e), ...v.rest].flatMap((e) => [e.d.title, e.d.chosen ?? '', e.d.why].map((t) => displayText(t)))
    expect(said.join(' ')).not.toMatch(/\br\d{6,}\b/)
    expect(said.flatMap(engineWords)).toEqual([])
  })
})

const once = (xs: string[]) => expect(new Set(xs).size).toBe(xs.length)
