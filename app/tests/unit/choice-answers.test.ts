// A walkthrough's risk cards keep their answers when a later pass rewords or reorders the risks (shared/behaviour.ts
// matchChoices): found by the risk's key, then by the same words, then by the closest earlier answer; new risks are
// marked new, and answers nothing matches any more are listed.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { behaviourModel, changeChoices, choiceAnswers, choiceAsk, choiceChecking, choiceLikeness, engineChoices, matchChoices, orphanLine, parseRisks, riskChoiceId, toWalkthrough, withMeaning, type ChangeChoice, type WalkItem } from '../../src/shared/behaviour'
import { decisionRequest, toDecision } from '../../src/shared/record'

const members = toWalkthrough(JSON.parse(readFileSync(join(import.meta.dirname, '..', '..', 'fixtures', 'behaviour', 'members-csv', 'walkthrough.json'), 'utf8')))!

const TABLE = (rows: [string, string][]) =>
  `### Needs a decision\n\n| Risk | Level | What happens |\n|---|---|---|\n${rows.map(([r, l]) => `| ${r} | ${l} | Something happens. |`).join('\n')}\n`

/** A risk card as changeChoices makes it, with its key and when the page first asked it. */
const card = (id: string, title: string, key: string | null, since: string | null = '2026-12-10T09:00:00'): ChangeChoice => ({
  id, kind: 'risk', ask: 'Accept this risk?', question: `Risk: ${title}`, title, detail: null, options: ['Fix it first', 'Accept it'], md: title, stake: true,
  subject: key, since
})
/** A recorded answer to a risk card, as the record lists it. */
const answer = (id: string, title: string, chosen: string, extra: { subject?: string | null; at?: string; superseded_by?: string | null; supersedes?: string | null } = {}) => ({
  id, title: `Risk: ${title}`, chosen, superseded_by: extra.superseded_by ?? null, supersedes: extra.supersedes ?? null, subject: extra.subject ?? null, at: extra.at ?? '2026-12-10T10:00:00'
})

describe('a risk’s key', () => {
  it('reads each risk’s key from the part’s block: by its words, else by its place', () => {
    const md = TABLE([['An order id the importer won’t accept stops it at start', 'Needs attention'], ['Slow imports on large shops', 'Low']])
    const byWords = parseRisks(md, { part: 'risk', decide: [{ id: 'RK4', risk: 'Slow imports on large shops' }, { id: 'RK2', risk: 'An order id the importer won’t accept stops it at start', since: '2026-12-11T08:00:00' }] })
    expect(byWords.decide!.map((r) => [r.id, r.since])).toEqual([['RK2', '2026-12-11T08:00:00'], ['RK4', null]])
    // Worded a little apart from the table (a trim): the block's order, as both list the same risks.
    const byPlace = parseRisks(md, { part: 'risk', decide: [{ id: 'RK1', risk: 'An order id stops the import' }, { id: 'RK3', risk: 'Slow imports' }] })
    expect(byPlace.decide!.map((r) => r.id)).toEqual(['RK1', 'RK3'])
    // A key given twice names its first risk only; a malformed one names none.
    const twice = parseRisks(md, { part: 'risk', decide: [{ id: 'RK1', risk: 'An order id the importer won’t accept stops it at start' }, { id: 'RK1', risk: 'Slow imports on large shops' }] })
    expect(twice.decide!.map((r) => r.id)).toEqual(['RK1', null])
    expect(parseRisks(md, { decide: [{ id: 'risk one', risk: 'Slow imports on large shops' }] }).decide!.map((r) => r.id)).toEqual([null, null])
    // A walkthrough from before keys: none, and the cards keep their place ids.
    expect(parseRisks(md).decide!.map((r) => r.id)).toEqual([null, null])
  })

  it('takes each risk’s key from flow’s listing, so its card, its thread and the engine’s placing all name it alike', () => {
    // An edit changed the table and not the block: flow lists the risk the block has no words for by its place.
    const md = TABLE([['Slow imports on large shops', 'Needs attention'], ['Refunds over the limit email the wrong team', 'Needs attention'], ['[Full access](https://example.com/scopes) reaches beyond the shop', 'Low']])
    const data = { part: 'risk', decide: [{ id: 'RK1', risk: 'Slow imports on large shops' }, { id: 'RK2', risk: 'Full access reaches beyond the shop' }] }
    const item = (key: string, title: string): WalkItem => ({ key, kind: 'item', part: 'risk', id: key.slice(5), title, quote: title })
    const listed = [item('risk:RK1', 'Slow imports on large shops'), item('risk:2', 'Refunds over the limit email the wrong team'),
      item('risk:RK2', '[Full access](https://example.com/scopes) reaches beyond the shop'), { ...item('raise:1', 'Breaks existing clients'), kind: 'raise' as const, part: 'raise' }]
    const risks = parseRisks(md, data, listed).decide!
    expect(risks.map((r) => r.key)).toEqual(['risk:RK1', 'risk:2', 'risk:RK2'])
    expect(risks.map((r, i) => riskChoiceId(r, i))).toEqual(['risk:RK1', 'risk:2', 'risk:RK2'])
    // Listed in other words than the table's (flow's own reading of the cells), as many as it shows: by place.
    const reworded = parseRisks(md, data, listed.slice(0, 3).map((x, i) => ({ ...x, title: `Risk ${i}`, quote: `Risk ${i}` }))).decide!
    expect(reworded.map((r) => r.key)).toEqual(['risk:RK1', 'risk:2', 'risk:RK2'])
    // A Flow that lists no risks: the block's key, else the place, as before.
    expect(parseRisks(md, data).decide!.map((r, i) => [r.key, riskChoiceId(r, i)])).toEqual([[null, 'risk:RK1'], [null, 'risk:2'], [null, 'risk:RK2']])
    // The record places each card under the same key, so the engine's placing is used for every one of them.
    const m = behaviourModel({ ...members, items: listed, sections: members.sections.map((s) => (s.id === 'risk' ? { ...s, md, json: data } : s)) })
    const cards = changeChoices(m, 'review')
    expect(cards.filter((c) => c.kind === 'risk').map((c) => c.id)).toEqual(['risk:RK1', 'risk:2', 'risk:RK2'])
    const given = { cards: Object.fromEntries(cards.map((c) => [c.id, c.id === 'risk:2' ? { under: { finding: 'SEC-1@abc123' } } : {}])), orphans: [] }
    expect(engineChoices(given, cards)?.under?.get('risk:2')).toEqual({ finding: 'SEC-1@abc123' })
  })

  it('makes a keyed risk’s card id and the subject its answer is recorded under', () => {
    const risks = changeChoices(behaviourModel(members), 'build').filter((c) => c.kind === 'risk')
    expect(risks.map((c) => [c.id, c.subject])).toEqual([['risk:RK1', 'risk:RK1'], ['risk:RK2', 'risk:RK2']])
    expect(changeChoices(behaviourModel(members), 'build').find((c) => c.kind === 'raise')).toMatchObject({ id: 'raise:1' })
  })

  it('sends the subject with the answer, and reads it back from the record', () => {
    const req = decisionRequest({ task: 'shop', question: 'Risk: Slow imports', chosen: 'Accept it', why: '', conversation: 'discuss', subject: 'risk:RK2', supersedes: 'rec:1' })
    expect(req).toMatchObject({ subject: 'risk:RK2', supersedes: 'rec:1' })
    expect(decisionRequest({ task: 'shop', question: 'Risk: Slow imports', chosen: 'Accept it', why: '', conversation: 'discuss' })).not.toHaveProperty('subject')
    // What its row also covers goes with an answer under a key, never with one that has none.
    const covers = [{ id: 'fault:R1', kind: 'fault' as const, title: 'Imports time out' }]
    const risk = { task: 'shop', question: 'Risk: Slow imports', chosen: 'Accept it', why: '', conversation: 'discuss', covers }
    expect(decisionRequest({ ...risk, subject: 'risk:RK2' })).toMatchObject({ covers })
    expect(decisionRequest(risk)).not.toHaveProperty('covers')
    expect(decisionRequest({ ...risk, subject: 'risk:RK2', covers: [] })).not.toHaveProperty('covers')
    expect(toDecision({ id: 'rec:3', subject: 'risk:RK2', question: 'Risk: Slow imports', chosen: 'Accept it' })).toMatchObject({ subject: 'risk:RK2' })
    // The engine names every other decision by itself: no subject worth keeping.
    expect(toDecision({ id: 'rec:4', subject: 'rec:4', question: 'Risk: Slow imports', chosen: 'Accept it' })).not.toHaveProperty('subject')
  })
})

describe('how alike two wordings are', () => {
  it('scores a reworded risk high and a different one low', () => {
    const was = 'Stricter order-id check stops the import at start'
    expect(choiceLikeness(was, 'An order id the importer won’t accept stops it at start')).toBeGreaterThan(0.5)
    expect(choiceLikeness(was, 'Refunds over the limit email the wrong team')).toBeLessThan(0.2)
    expect(choiceLikeness('Orders are ordered', 'order')).toBe(1)
    expect(choiceLikeness('', 'anything')).toBe(0)
  })
})

describe('earlier answers to the walkthrough’s risks', () => {
  const was = [answer('rec:1', 'Stricter order-id check stops the import at start', 'Accept it'), answer('rec:2', 'Slow imports on large shops', 'Fix it first')]

  it('keeps an answer by its key when a later pass rewords and reorders the risks', () => {
    const keyed = [answer('rec:1', 'Stricter order-id check stops the import at start', 'Accept it', { subject: 'risk:RK1' }), answer('rec:2', 'Slow imports on large shops', 'Fix it first', { subject: 'risk:RK2' })]
    const now = [card('risk:RK2', 'Large shops import slowly', 'risk:RK2'), card('risk:RK1', 'An order id the importer won’t accept stops it at start', 'risk:RK1')]
    const m = matchChoices(now, keyed)
    expect(m.of.get('risk:RK1')).toMatchObject({ state: 'answered', by: 'key', earlier: { id: 'rec:1', chosen: 'Accept it' } })
    expect(m.of.get('risk:RK2')).toMatchObject({ state: 'answered', by: 'key', earlier: { id: 'rec:2', chosen: 'Fix it first' } })
    expect(m.orphans).toEqual([])
  })

  it('asks the person to confirm a key whose words moved too far to be sure it is the same risk', () => {
    const keyed = [answer('rec:1', 'Stricter order-id check stops the import at start', 'Accept it', { subject: 'risk:RK1' })]
    const m = matchChoices([card('risk:RK1', 'Refunds over the limit email the wrong team', 'risk:RK1')], keyed)
    expect(m.of.get('risk:RK1')).toMatchObject({ state: 'earlier', earlier: { id: 'rec:1' } })
  })

  it('finds an answer from before keys by its words, and a reworded one by the closest earlier answer', () => {
    const now = [card('risk:2', 'Slow imports on large shops', null), card('risk:1', 'An order id the importer won’t accept stops it at start', null)]
    const m = matchChoices(now, was)
    expect(m.of.get('risk:2')).toMatchObject({ state: 'answered', by: 'words', earlier: { id: 'rec:2' } })
    // Reworded: offered, not taken for answered, until the person keeps it.
    expect(m.of.get('risk:1')).toMatchObject({ state: 'earlier', earlier: { id: 'rec:1', chosen: 'Accept it', title: 'Stricter order-id check stops the import at start' } })
    expect(m.orphans).toEqual([])
  })

  it('marks a risk asked after the earlier answers new, and lists the answers nothing matches any more', () => {
    const now = [
      card('risk:RK1', 'An order id the importer won’t accept stops it at start', 'risk:RK1'),
      card('risk:RK5', 'Refunds over the limit email the wrong team', 'risk:RK5', '2026-12-11T09:00:00'),
      card('risk:RK4', 'A shop with no orders shows an empty export', 'risk:RK4', '2026-12-09T09:00:00')
    ]
    const m = matchChoices(now, [...was, answer('rec:3', 'Coupons applied twice at checkout', 'Accept it')])
    expect(m.of.get('risk:RK1')?.state).toBe('earlier')
    expect(m.of.get('risk:RK5')).toEqual({ state: 'new' })
    // Already on the page when the others were answered: open, not new.
    expect(m.of.get('risk:RK4')).toEqual({ state: 'open' })
    expect(m.orphans.map((a) => [a.id, a.title, a.chosen])).toEqual([['rec:2', 'Slow imports on large shops', 'Fix it first'], ['rec:3', 'Coupons applied twice at checkout', 'Accept it']])
    expect(orphanLine(m.orphans)).toBe('2 earlier answers no longer match a risk on the page')
    // Answering others after it came stays new: it came after the person first went through the risks.
    const later = matchChoices(now, [...was, answer('rec:4', 'A shop with no orders shows an empty export', 'Accept it', { at: '2026-12-12T09:00:00' })])
    expect(later.of.get('risk:RK5')).toEqual({ state: 'new' })
  })

  it('marks nothing new when it is not known when the page first asked it, or before anything was answered', () => {
    expect(matchChoices([card('risk:1', 'Refunds over the limit email the wrong team', null, null)], was).of.get('risk:1')).toEqual({ state: 'open' })
    expect(matchChoices([card('risk:1', 'Refunds over the limit email the wrong team', null, '2026-12-11T09:00:00')], []).of.get('risk:1')).toEqual({ state: 'open' })
  })

  it('gives each earlier answer to one card only, the closest pair first', () => {
    const now = [card('risk:1', 'Night imports of large shops time out', null), card('risk:2', 'Slow imports on large shops at start', null)]
    const m = matchChoices(now, [answer('rec:2', 'Slow imports on large shops', 'Fix it first')])
    expect(m.of.get('risk:2')).toMatchObject({ state: 'earlier', earlier: { id: 'rec:2' } })
    // Close too, but not the closest: the answer is taken, and the card was there when it was given.
    expect(m.of.get('risk:1')?.state).toBe('open')
  })

  it('reads only current answers to the walkthrough’s choices, the newest of each', () => {
    const decisions = [
      answer('rec:1', 'Slow imports on large shops', 'Accept it'),
      answer('rec:2', 'Slow imports on large shops', 'Fix it first'),
      answer('rec:3', 'Coupons applied twice', 'Accept it', { superseded_by: 'rec:4' }),
      answer('rec:4', 'Coupons applied twice at checkout', 'Fix it first', { supersedes: 'rec:5' }),
      answer('rec:5', 'Coupons apply twice', 'Accept it'),
      { id: 'rec:6', title: 'How long should a link last?', chosen: '24 hours', superseded_by: null },
      { id: 'plan:Q1', title: 'Risk: still open', chosen: null, superseded_by: null }
    ]
    expect(choiceAnswers(decisions).map((a) => [a.id, a.chosen])).toEqual([['rec:2', 'Fix it first'], ['rec:4', 'Fix it first']])
  })

  it('reads the engine’s standing when it covers every card, and matches itself otherwise', () => {
    const now = [card('risk:RK1', 'Large shops import slowly', 'risk:RK1'), card('risk:RK5', 'Refunds email the wrong team', 'risk:RK5', '2026-12-11T09:00:00'), card('risk:RK6', 'Coupons apply twice', 'risk:RK6')]
    const a = (id: string, title: string, chosen: string) => ({ id, kind: 'risk', title, chosen, subject: null, at: '2026-12-10T10:00:00' })
    const given = {
      cards: { 'risk:RK1': { carried: a('rec:1', 'Slow imports on large shops', 'Fix it first'), by: 'key' }, 'risk:RK5': { isNew: true }, 'risk:RK6': { earlier: a('rec:2', 'Coupons applied twice at checkout', 'Accept it') } },
      orphans: [a('rec:3', 'Export files are kept forever', 'Fix it first')]
    }
    // The record's decisions say nothing here: what shows is the engine's.
    const m = matchChoices(now, [], given)
    expect(m.of.get('risk:RK1')).toMatchObject({ state: 'answered', by: 'key', earlier: { id: 'rec:1', chosen: 'Fix it first' } })
    expect(m.of.get('risk:RK5')).toEqual({ state: 'new' })
    expect(m.of.get('risk:RK6')).toMatchObject({ state: 'earlier', earlier: { id: 'rec:2', title: 'Coupons applied twice at checkout' } })
    expect(m.orphans.map((x) => x.id)).toEqual(['rec:3'])
    // About another walkthrough than the page's (a card it does not list), or from an older engine: matched here.
    const fallback = matchChoices([...now, card('risk:RK7', 'Slow imports on large shops', null)], [answer('rec:9', 'Slow imports on large shops', 'Accept it')], given)
    expect(fallback.of.get('risk:RK7')).toMatchObject({ state: 'answered', by: 'words', earlier: { id: 'rec:9' } })
    expect(matchChoices(now, [], undefined).of.get('risk:RK5')).toEqual({ state: 'open' })
  })

  it('never matches an answer to a risk with a point worth raising', () => {
    const raised = { id: 'rec:7', title: 'Raise: Slow imports on large shops', chosen: 'Raise it', superseded_by: null }
    const m = matchChoices([card('risk:1', 'Slow imports on large shops', null)], [raised])
    expect(m.of.get('risk:1')?.state).toBe('open')
    expect(orphanLine(m.orphans)).toBe('1 earlier answer no longer matches a point worth raising on the page')
    expect(orphanLine([{ kind: 'risk' }, { kind: 'raise' }])).toBe('2 earlier answers no longer match a risk or point on the page')
  })
})

describe('an answer in other words goes to the meaning check', () => {
  const reworded = card('risk:RK4', 'Big imports of a shop slow down its other jobs', 'risk:RK4', '2026-12-11T09:00:00')
  const given = [answer('rec:1', 'Big imports slow down a shop’s other jobs', 'Accept it')]

  it('waits on the check, not counted, with what the check is asked', () => {
    const m = matchChoices([reworded], given)
    const s = m.of.get('risk:RK4')!
    expect(choiceChecking(s)).toBe(true)
    expect(s).toMatchObject({ state: 'earlier', earlier: { id: 'rec:1' }, ifOther: 'new',
      meaning: { kind: 'choice', was: { words: 'Big imports slow down a shop’s other jobs', answer: 'Accept it' }, now: { words: reworded.title } } })
    // The same words give the same key, so the verdict is found again on every read.
    expect(choiceAsk(given.map((a) => ({ ...a, kind: 'risk' as const, title: a.title.slice(6), then: null }))[0], reworded).key)
      .toBe((s as { meaning: { key: string } }).meaning.key)
  })

  it('carries the answer when it means the same, asks again with what changed, and drops a pair that is another risk', () => {
    const m = matchChoices([reworded], given)
    const key = (m.of.get('risk:RK4') as { meaning: { key: string } }).meaning.key
    expect(withMeaning(m, {}).of.get('risk:RK4')).toBe(m.of.get('risk:RK4'))
    expect(withMeaning(m, { [key]: { same: true } }).of.get('risk:RK4')).toMatchObject({ state: 'answered', by: 'meaning', earlier: { id: 'rec:1' } })
    const changed = withMeaning(m, { [key]: { same: false, change: 'Now also slows the checkout' } }).of.get('risk:RK4')!
    expect(changed).toEqual({ state: 'earlier', earlier: expect.objectContaining({ id: 'rec:1' }), change: 'Now also slows the checkout' })
    expect(choiceChecking(changed)).toBe(false)
    const other = withMeaning(m, { [key]: { same: false, other: true } })
    expect(other.of.get('risk:RK4')).toEqual({ state: 'new' })
    expect(other.orphans.map((a) => a.id)).toEqual(['rec:1'])
    // A check that failed: asked again, as before, with the earlier answer beside it.
    expect(withMeaning(m, { [key]: { failed: true } }).of.get('risk:RK4')).toEqual({ state: 'earlier', earlier: expect.objectContaining({ id: 'rec:1' }) })
  })

  it('reads the engine’s standing: carried by meaning, what changed, and a check still to come', () => {
    const a = { id: 'rec:1', kind: 'risk', title: 'Big imports slow down a shop’s other jobs', chosen: 'Accept it', subject: null, at: null }
    const ask = { key: 'ab'.repeat(16), kind: 'choice', was: { words: a.title, answer: 'Accept it' }, now: { words: 'x' } }
    const read = (s: Record<string, unknown>) => engineChoices({ cards: { 'risk:RK4': s }, orphans: [] }, [reworded])!.of.get('risk:RK4')
    expect(read({ carried: a, by: 'meaning' })).toMatchObject({ state: 'answered', by: 'meaning' })
    expect(read({ earlier: a, change: 'Now hits every shop' })).toMatchObject({ state: 'earlier', change: 'Now hits every shop' })
    expect(read({ earlier: a, meaning: ask, isNew: true })).toMatchObject({ state: 'earlier', meaning: { key: ask.key, kind: 'choice' }, ifOther: 'new' })
    expect(choiceChecking(read({ earlier: a }))).toBe(false)
  })
})
