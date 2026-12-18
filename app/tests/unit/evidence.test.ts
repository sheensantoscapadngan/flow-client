import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { behaviourReadItems, behaviourTabReads, changedLine, checkName, checksChanged, checksHash, checksLine, checksReadItem, evidenceRowHash, gatesReview, isCodeCheck, looseProof, rowEvidence, untiedReadItems } from '@shared/evidence'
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
  it('keeps only the project’s own checks in its first line: a scenario of the change run as a suite test is not one', () => {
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

  it('tells the code checks from the rest by how the pass ran them, and shows each once', () => {
    const { checks, other } = looseProof(proof, scenarios)
    expect(checks.map((e) => e.id)).toEqual(['test:X2', 'test:X3', 'test:X4'])
    expect(other).toEqual([])
    // Without the pass's word on it, a test no behaviour claims is not taken for a code check.
    expect(looseProof(proof, []).other.map((e) => e.id)).toEqual(['test:X2', 'test:X3', 'test:X4'])
    // A CI check is a code check; a note on the whole change is not.
    expect(isCodeCheck({ ...check('ci:unit', 'unit'), kind: 'ci', scenario: null }, [])).toBe(true)
    expect(isCodeCheck({ ...check('obs:1', 'saw it'), kind: 'observation', scenario: null }, [])).toBe(false)
    expect(isCodeCheck(check('test:X9', 'make check'), [{ id: 'X9', via: 'command' }])).toBe(true)
    expect(isCodeCheck(check('test:T9', 'A journey'), [{ id: 'T9', via: 'ui' }])).toBe(false)
  })

  it('says the code checks in one line, in plain words, a failure first', () => {
    const { checks } = looseProof(proof, scenarios)
    expect(checks.map(checkName)).toEqual(['lint', 'formatting', 'types'])
    expect(checksLine(checks)).toEqual({ text: 'lint, formatting and types all pass', state: 'passed' })
    expect(checksLine(checks.slice(0, 1))).toEqual({ text: 'lint passes', state: 'passed' })
    expect(checksLine([check('test:X9', 'the project’s tests')])).toEqual({ text: 'tests pass', state: 'passed' })
    const failed = checks.map((e) => (e.id === 'test:X3' ? { ...e, result: 'fails' as const } : e))
    expect(checksLine(failed)).toEqual({ text: 'formatting fails · lint and types pass', state: 'failed' })
    expect(checksLine(checks.map((e) => (e.id === 'test:X4' ? { ...e, result: 'fails' as const } : e))).text).toBe('types fail · lint and formatting pass')
    expect(checksLine([check('test:X1', 'unit', 'unsure'), check('test:X2', 'oxlint', 'holds', false)]))
      .toEqual({ text: 'tests didn’t finish · lint out of date', state: 'unsure' })
    expect(checkName(check('test:X5', 'The project’s tests'))).toBe('tests')
  })

  it('reads the code checks, each behaviour’s row and each piece of proof tied to no behaviour, in the tab’s order', () => {
    const { items, folded } = rowsOf(proof)
    const reads = behaviourTabReads(items, folded, proof, scenarios)
    expect(reads[0]).toMatchObject({ key: 'e:checks', tab: 'behaviour' })
    expect(reads.every((i) => i.tab === 'behaviour')).toBe(true)
    // One mark per row: every behaviour the Evidence tab listed has its row here, under the row's own key.
    expect(reads.slice(1).map((i) => i.key)).toEqual(items.map((c) => `b:${c.id}`))
    const rows = new Set(reads.map((i) => i.was?.key).filter(Boolean))
    expect(rows).toEqual(new Set(evidenceModel(proof).flatMap((g) => g.groups).map((g) => `e:${g.b.id}`)))
    expect(reads.every((i) => /^[0-9a-f]{1,32}$/.test(i.hash))).toBe(true)
    // No code checks: no line to read.
    expect(checksReadItem([])).toBeNull()
    expect(behaviourTabReads(items, folded, proof, []).some((i) => i.key === 'e:checks')).toBe(false)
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
    expect(t3.length).toBeLessThan(after.length - 1)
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
    // The project's own checks are not here: they are the header's line.
    expect(untiedReadItems(proof, scenarios)).toEqual([])
  })

  it('says which code check’s result changed since it was read, and nothing when the checks themselves changed', () => {
    const checks = [check('test:X2', 'oxlint'), check('test:X3', 'oxfmt check'), check('test:X4', 'frontend type check')]
    const was = checksHash(checks)
    expect(was).toMatch(/^[0-9a-f]{8}111$/)
    expect(checksChanged(was, checks)).toEqual([])
    const now = [check('test:X2', 'oxlint', 'fails'), checks[1], check('test:X4', 'frontend type check', 'unsure')]
    expect(checksHash(now)).not.toBe(was)
    const changes = checksChanged(was, now)
    expect(changes).toEqual([{ name: 'lint', was: 'holds', now: 'fails' }, { name: 'types', was: 'holds', now: 'unsure' }])
    expect(changedLine(changes, 'review')).toBe('Changed since your last round: lint now fails (it passed then); types now don’t finish (they passed then).')
    expect(changedLine(changes.slice(0, 1), 'build')).toBe('Changed since you read it: lint now fails (it passed then).')
    expect(changedLine([], 'build')).toBe('Changed since you read it: the checks that ran are not the same ones.')
    // A check added or gone: the mark says it changed; which result did is not known.
    expect(checksChanged(was, [...now, check('test:X5', 'unit')])).toEqual([])
    expect(checksChanged(null, now)).toEqual([])
    // A rerun that still fails stays as it was read.
    expect(checksHash(now.map((e) => ({ ...e, observed: 'again', at: 'later' })))).toBe(checksHash(now))
  })

  it('makes no behaviour of a code check on a card the app reads before the engine writes its record', () => {
    const s = read('behaviour/proof/status.json') as TaskStatus
    const derived = deriveRecord({ ...s, plan: { ...s.plan, criteria: [], acceptance_criteria: [] }, phase: 'discussing' } as TaskStatus)
    expect(derived.behaviours.map((b) => b.id)).not.toContain('X2')
    expect(looseProof(derived, scenarios).checks.map((e) => e.id)).toEqual(['test:X2', 'test:X3', 'test:X4'])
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
