import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { behaviourReadItems, behaviourTabReads, evidenceRowHash, gatesReview, isCheckRow, isCodeCheck, looseProof, rowEvidence, untiedReadItems } from '@shared/evidence'
import { carryMarks, contentHash as contentHashOf, readProgress, readState, type ReadMarks } from '@shared/readmarks'
import { behaviourRows } from '@shared/fold'
import { deriveRecord, evidenceModel, facetEvidence, toRecord, type CardRecord, type RecEvidence, type RowRef } from '@shared/record'
import type { Intended } from '@shared/behaviour'
import type { Scenario, TaskStatus } from '@shared/types'

const FIX = join(__dirname, '..', '..', 'fixtures')
const read = (p: string) => JSON.parse(readFileSync(join(FIX, p), 'utf8'))
// The proof run's real card: three code checks (oxlint, oxfmt check, frontend type check) no behaviour claims.
const proof = toRecord(read('record/proof.json'))! as CardRecord
const scenarios = (read('behaviour/proof/status.json') as TaskStatus).test!.scenarios as Scenario[]

const check = (id: string, title: string, result: RecEvidence['result'] = 'holds', fresh = true): RecEvidence => ({
  id, kind: 'scenario', title, proves: [], result, observed: '', media: [], at: null, fresh, scenario: id.replace('test:', ''), url: null, card: null
})

// The rows on Behaviour from the record alone, as a card Flow wrote no walkthrough for lists them.
const rowsOf = (r: CardRecord) => behaviourRows({ answers: {}, criteria: [], scenarios: [], decisions: [], proven: true } as unknown as Intended, r, null)

describe('the proof on Behaviour', () => {
  it('knows the project’s own checks: a scenario of the change run as a suite test is not one', () => {
    // The sandbox review's pass, run with no app: the change's scenarios as a suite file, and the project's npm test.
    const via = [{ id: 'T4', via: 'suite' }, { id: 'X1', via: 'suite' }, { id: 'X9', via: 'suite' }, { id: 'X10', via: 'command' }]
    const t4 = check('test:T4', 'the search term is escaped in the heading', 'fails')
    const x1 = check('test:X1', 'the note list still pages')
    expect(isCodeCheck(t4, via)).toBe(false)
    expect(isCodeCheck(x1, via)).toBe(false)
    expect(isCodeCheck(check('test:X9', 'the project’s tests'), via)).toBe(true)
    expect(isCodeCheck(check('test:X10', 'eslint on the changed files'), via)).toBe(true)
    // The engine's word wins over the name: a check it calls one is one, and one it says is not, is not.
    expect(isCodeCheck({ ...x1, check: true }, [])).toBe(true)
    expect(isCodeCheck({ ...check('test:X9', 'npm test'), check: false }, via)).toBe(false)
    expect(toRecord({ evidence: [{ id: 'test:X9', kind: 'test', scenario: 'X9', project_check: true }] })!.evidence[0].check).toBe(true)
  })

  it('leaves the project’s own checks and CI’s out of Behaviour: shown nowhere, as no behaviour', () => {
    expect(looseProof(proof, scenarios)).toEqual([])
    // Without the pass's word on it, a test no behaviour claims is not taken for a code check: it is "Also tested".
    expect(looseProof(proof, []).map((e) => e.id)).toEqual(['test:X2', 'test:X3', 'test:X4'])
    // A CI check (an older record's) is a code check; a note on the whole change is not.
    expect(isCodeCheck({ ...check('ci:unit', 'unit'), kind: 'ci', scenario: null }, [])).toBe(true)
    expect(isCodeCheck({ ...check('obs:1', 'saw it'), kind: 'observation', scenario: null }, [])).toBe(false)
    expect(isCodeCheck(check('test:X9', 'make check'), [{ id: 'X9', via: 'command' }])).toBe(true)
    expect(isCodeCheck(check('test:T9', 'A journey'), [{ id: 'T9', via: 'ui' }])).toBe(false)
  })

  it('leaves the project’s own checks out of "All N tests Flow ran", as the engine reads them', () => {
    expect(isCheckRow({ via: 'command', name: 'oxlint on changed pages' })).toBe(true)
    expect(isCheckRow({ via: 'suite', name: 'Backend unit tests for changed code' })).toBe(true)
    expect(isCheckRow({ via: 'suite', name: 'Archived orders are left out', did: 'ran npm test' })).toBe(true)
    expect(isCheckRow({ via: 'suite', name: 'Archived orders are left out of the export' })).toBe(false)
    expect(isCheckRow({ via: 'ui', name: 'lint the page' })).toBe(false)
    expect(isCheckRow({ via: null, name: 'unit tests' })).toBe(false)
  })

  it('reads each behaviour’s row and each piece of proof tied to no behaviour, in the tab’s order, and no checks', () => {
    const { items, folded } = rowsOf(proof)
    const reads = behaviourTabReads(items, folded, proof, scenarios)
    expect(reads.some((i) => i.key === 'e:checks')).toBe(false)
    expect(reads.every((i) => i.tab === 'behaviour')).toBe(true)
    // One mark per row: every behaviour the Evidence tab listed has its row here, under the row's own key.
    expect(reads.map((i) => i.key)).toEqual(items.map((c) => `b:${c.id}`))
    const rows = new Set(reads.map((i) => i.was?.key).filter(Boolean))
    expect(rows).toEqual(new Set(evidenceModel(proof).flatMap((g) => g.groups).map((g) => `e:${g.b.id}`)))
    expect(reads.every((i) => /^[0-9a-f]{1,32}$/.test(i.hash))).toBe(true)
    // On a review, only the rows stand before posting.
    expect(reads.filter(gatesReview).map((i) => i.key)).toEqual(items.map((c) => `b:${c.id}`))
  })

  it('carries each Evidence row’s mark over by the hash that row had', () => {
    // The hash the Evidence tab kept on its row: the behaviour's words and its proof's results.
    const facets = facetEvidence(proof)
    for (const g of evidenceModel(proof).flatMap((x) => x.groups)) {
      const shown = [...new Map([...g.items, ...g.parts.flatMap((p) => p.items), ...facets.filter((f) => f.owner === g.b.id).flatMap((f) => f.items)].map((e) => [e.id, e])).values()]
      expect(evidenceRowHash(proof, g.b)).toBe(contentHashOf([g.b.statement, ...shown.map((e) => `${e.id}:${e.result}`).sort()]))
    }
    const { items, folded } = rowsOf(proof)
    const rows = behaviourReadItems(items, folded, proof)
    // Read on the Evidence tab only: every row is read here, and keeps that as its own mark.
    const marks: ReadMarks = Object.fromEntries(rows.filter((i) => i.was).map((i) => [i.was!.key, i.was!.hash]))
    expect(readProgress(rows, marks).read).toBe(rows.length)
    const kept = carryMarks(rows, marks)
    expect(kept.map((c) => c.key)).toEqual(rows.map((i) => i.key))
  })

  it('clears a mark only for a row whose results changed: a rerun with the same results stays read', () => {
    const { items, folded } = rowsOf(proof)
    const before = behaviourTabReads(items, folded, proof, scenarios)
    const marks = Object.fromEntries(before.map((i) => [i.key, i.hash]))
    const seen = Object.fromEntries(before.map((i) => [i.key, i.seen ?? {}]))
    // The next round: every test ran again, later, with new words, and only T3 now fails.
    const next: CardRecord = {
      ...proof,
      evidence: proof.evidence.map((e) => ({ ...e, at: '2026-12-15T10:00:00Z', observed: `${e.observed} (again)`, ...(e.id === 'test:T3' ? { result: 'fails' as const } : {}) }))
    }
    const again = rowsOf(next)
    const after = behaviourTabReads(again.items, again.folded, next, scenarios)
    const changed = after.filter((i) => readState(marks, i, seen) !== 'read').map((i) => i.key)
    // The rows T3's proof shows under (in full, or pointing back to it), and only those.
    const t3 = evidenceModel(next).flatMap((g) => g.groups).filter((g) => g.items.some((e) => e.id === 'test:T3')).map((g) => `b:${g.b.id}`)
    expect(t3.length).toBeGreaterThan(0)
    expect(t3.length).toBeLessThan(after.length)
    expect(changed).toEqual(t3)
    expect(readProgress(after, marks, seen).read).toBe(after.length - t3.length)
  })

  it('gives each piece of proof tied to no behaviour a mark of its own, which a failure clears', () => {
    const loose: CardRecord = { ...proof, evidence: [...proof.evidence, check('test:T9', 'A note list nobody claims', 'holds')] }
    const items = untiedReadItems(loose, scenarios)
    expect(items.map((i) => i.key)).toEqual(['u:test:T9'])
    expect(items[0]).toMatchObject({ tab: 'behaviour', id: 'test:T9' })
    const marks = { [items[0].key]: items[0].hash }
    const failing = untiedReadItems({ ...loose, evidence: loose.evidence.map((e) => (e.id === 'test:T9' ? { ...e, result: 'fails' as const } : e)) }, scenarios)
    expect(readState(marks, failing[0])).toBe('changed')
    // The project's own checks are not here: Behaviour leaves them out.
    expect(untiedReadItems(proof, scenarios)).toEqual([])
  })

  it('makes no behaviour of a code check on a card the app reads before the engine writes its record', () => {
    const s = read('behaviour/proof/status.json') as TaskStatus
    const derived = deriveRecord({ ...s, plan: { ...s.plan, criteria: [], acceptance_criteria: [] }, phase: 'discussing' } as TaskStatus)
    expect(derived.behaviours.map((b) => b.id)).not.toContain('X2')
    expect(looseProof(derived, scenarios)).toEqual([])
    expect(derived.evidence.filter((e) => isCodeCheck(e, scenarios)).map((e) => e.id)).toEqual(['test:X2', 'test:X3', 'test:X4'])
  })
})

// A Behaviour row shows its proof in place (issue 29), the Evidence tab's row and all (2026-12-18).
describe('a behaviour’s proof in its row', () => {
  const row = (id: string): RowRef => ({ id, kind: 'criterion' })

  it('is the proof the Evidence tab showed on the same behaviour’s row, each once', () => {
    const groups = evidenceModel(proof).flatMap((g) => g.groups)
    const g = groups.find((x) => x.items.length > 0)!
    const shown = rowEvidence(proof, row(g.b.id))!
    expect(shown.key).toBe(`e:${g.b.id}`)
    expect(shown.b.id).toBe(g.b.id)
    for (const e of [...g.items, ...g.parts.flatMap((p) => p.items)]) expect(shown.items.map((x) => x.id)).toContain(e.id)
    expect(new Set(shown.items.map((e) => e.id)).size).toBe(shown.items.length)
    // A facet (a journey) had no row of its own on Evidence: no mark to carry over.
    expect(rowEvidence(proof, row('J1'))?.key).toBeNull()
    expect(rowEvidence(proof, { id: 'X99', kind: 'criterion', statement: 'Nothing like this is recorded' })).toBeNull()
  })
})
