// The same problem from several sources, said once (design.md "Answered once"): a folded finding's "Also found by",
// the walkthrough's choices placed under the finding they restate, and points worth raising by their durable keys.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { alsoFoundBy, alsoPlace, restatedBy, toRestated } from '../../src/shared/also'
import { behaviourModel, changeChoices, engineChoices, matchChoices, toWalkthrough } from '../../src/shared/behaviour'

const raw = JSON.parse(readFileSync(join(import.meta.dirname, '..', '..', 'fixtures', 'behaviour', 'members-csv', 'walkthrough.json'), 'utf8'))

describe('also found by', () => {
  it('says each other source once, in plain words, never the finding’s own review again', () => {
    expect(alsoFoundBy({ review: 'review-bugs', also: [
      { found_in: 'stale', review: 'review-bugs', key: 'BUG-4@b' },
      { found_in: 'own_review', review: 'review-bugs', key: 'review:BUG-1@c' },
      { found_in: 'current', review: 'review-bugs', key: 'BUG-9@d' },
      { found_in: 'test', scenario: 'T3', name: '"Total of a shop with archived orders"' }
    ] })).toBe('Also found by the bugs review on older code, your review of this branch and the failing test “Total of a shop with archived orders”.')
    expect(alsoFoundBy({ review: 'review-bugs', also: [{ found_in: 'current', review: 'review-security' }, { found_in: 'merge', review: 'review-merge@abc' }] }))
      .toBe('Also found by the security review and the merge check.')
    expect(alsoFoundBy({ review: 'review-bugs' })).toBeNull()
    expect(alsoFoundBy({ review: 'review-bugs', also: [{ found_in: 'current', review: 'review-bugs' }] })).toBeNull()
    expect(alsoPlace({ found_in: 'deferred', review: 'review-bugs' })).toBe('the fix rounds')
    expect(alsoPlace({ found_in: 'test' })).toBe('a failing test')
  })

  it('says which of the walkthrough’s choices restate it', () => {
    expect(restatedBy({ choices: [{ id: 'risk:RK1', kind: 'risk', title: 'Archived orders are left out of totals' }] }))
      .toBe('The walkthrough also raises this as a risk: Archived orders are left out of totals.')
    expect(restatedBy({ choices: [{ id: 'risk:RK1', kind: 'risk', title: 'A' }, { id: 'raise:RP1', kind: 'raise', title: 'B' }, { id: 'raise:RP2', kind: 'raise', title: 'C' }] }))
      .toBe('The walkthrough also raises this as a risk: A, and as points worth raising: B; C.')
    // A fault is a sentence of its own: in the line, one full stop, at its end.
    expect(restatedBy({ choices: [{ id: 'fault:R1', kind: 'fault', title: 'A refund is paid twice.' }, { id: 'fault:R2', kind: 'fault', title: 'Nothing locks the order.' }] }))
      .toBe('The walkthrough also raises this as faults: A refund is paid twice; Nothing locks the order.')
    expect(restatedBy({})).toBeNull()
  })
})

describe('what a row covers', () => {
  it('reads the engine’s list, and drops what it cannot show', () => {
    expect(toRestated([{ id: 'fault:R1', kind: 'fault', title: 'A refund is paid twice' }, { id: 'risk:RK1', title: 'Slow refunds' }, { kind: 'fault', title: 'no key' }, 'x', { id: 'BUG-1@a', title: 'a finding' }]))
      .toEqual([{ id: 'fault:R1', kind: 'fault', title: 'A refund is paid twice' }, { id: 'risk:RK1', kind: 'risk', title: 'Slow refunds' }])
    expect(toRestated(undefined)).toEqual([])
  })
})

describe('walkthrough choices placed by the engine', () => {
  it('says all that one answer to a choice settles: the points under it, the faults it restates, and theirs', () => {
    const choices = [{ id: 'risk:RK1', kind: 'risk' as const, title: 'A refund is paid twice' }, { id: 'raise:RP1', kind: 'raise' as const, title: 'Lock the order first' }, { id: 'raise:RP2', kind: 'raise' as const, title: 'Another' }]
    const f = (id: string) => ({ id, kind: 'fault', title: `t ${id}` })
    const m = engineChoices({ cards: { 'risk:RK1': { choices: [f('fault:R1')] }, 'raise:RP1': { under: { choice: 'risk:RK1' }, choices: [f('fault:R2'), f('fault:R1')] }, 'raise:RP2': {} }, orphans: [] }, choices)!
    expect(m.covers!.get('risk:RK1')!.map((c) => c.id)).toEqual(['fault:R1', 'raise:RP1', 'fault:R2'])
    expect(m.covers!.has('raise:RP2')).toBe(false)
    expect(engineChoices({ cards: { 'risk:RK1': {} }, orphans: [] }, choices.slice(0, 1))!.covers).toBeUndefined()
  })

  it('reads where each choice goes, beside its standing', () => {
    const choices = [{ id: 'risk:RK1' }, { id: 'raise:RP1' }, { id: 'raise:RP2' }]
    const m = engineChoices({ cards: { 'risk:RK1': { under: { finding: 'BUG-1@a' } }, 'raise:RP1': { under: { choice: 'risk:RK1' }, isNew: true }, 'raise:RP2': {} }, orphans: [] }, choices)!
    expect([...m.under!.entries()]).toEqual([['risk:RK1', { finding: 'BUG-1@a' }], ['raise:RP1', { choice: 'risk:RK1' }]])
    expect(m.of.get('raise:RP1')).toEqual({ state: 'new' })
    // An engine that places nothing, or the app matching itself: nothing is placed.
    expect(matchChoices(choices.map((c) => ({ ...c, kind: 'risk' as const, title: c.id })), []).under).toBeUndefined()
  })
})

describe('points worth raising by their durable keys', () => {
  it('names each point by the key flow gives it, and records its answer under it', () => {
    const keys = ['RP3', 'RP1', 'RP7']
    const w = structuredClone(raw)
    let n = 0
    w.items = w.items.map((i: { kind: string; key: string; id: string }) => (i.kind === 'raise' ? { ...i, key: `raise:${keys[n]}`, id: keys[n++] } : i))
    const section = w.sections.find((s: { id: string }) => s.id === 'raise')
    section.data = { part: 'raise', points: keys.map((id, i) => ({ id, point: `point ${i}`, since: `2026-12-0${i + 1}T09:00:00` })) }
    const raise = changeChoices(behaviourModel(toWalkthrough(w)!), 'build').filter((c) => c.kind === 'raise')
    expect(raise.map((c) => [c.id, c.subject, c.since])).toEqual([
      ['raise:RP3', 'raise:RP3', '2026-12-01T09:00:00'], ['raise:RP1', 'raise:RP1', '2026-12-02T09:00:00'], ['raise:RP7', 'raise:RP7', '2026-12-03T09:00:00']])
  })

  it('keeps a point’s place on a page from before those keys, which is no key to record under', () => {
    const raise = changeChoices(behaviourModel(toWalkthrough(structuredClone(raw))!), 'review').filter((c) => c.kind === 'raise')
    expect(raise.map((c) => [c.id, c.subject])).toEqual([['raise:1', null], ['raise:2', null], ['raise:3', null]])
  })
})
