import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { changedLine, checkName, checksChanged, checksHash, checksLine, evidenceReadItems, isCodeCheck, looseProof, readWith, rowEvidence, withEvidenceReads } from '@shared/evidence'
import { linkedMarks, readProgress, readState, type ReadItem, type ReadMarks, type ReadSeenMap } from '@shared/readmarks'
import { deriveRecord, evidenceModel, toRecord, type CardRecord, type RecEvidence, type RowRef } from '@shared/record'
import type { Scenario, TaskStatus } from '@shared/types'

const FIX = join(__dirname, '..', '..', 'fixtures')
const read = (p: string) => JSON.parse(readFileSync(join(FIX, p), 'utf8'))
// The proof run's real card: three code checks (oxlint, oxfmt check, frontend type check) no behaviour claims.
const proof = toRecord(read('record/proof.json'))! as CardRecord
const scenarios = (read('behaviour/proof/status.json') as TaskStatus).test!.scenarios as Scenario[]

const check = (id: string, title: string, result: RecEvidence['result'] = 'holds', fresh = true): RecEvidence => ({
  id, kind: 'scenario', title, proves: [], result, observed: '', media: [], at: null, fresh, scenario: id.replace('test:', ''), url: null, card: null
})

describe('the Evidence list', () => {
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

  it('reads the code checks and each behaviour as rows, in the list’s order', () => {
    const { checks } = looseProof(proof, scenarios)
    const items = evidenceReadItems(proof, checks)
    expect(items[0]).toMatchObject({ key: 'e:checks', tab: 'evidence' })
    expect(items.slice(1).map((i) => i.key)).toEqual(evidenceModel(proof).flatMap((g) => g.groups).map((g) => `e:${g.b.id}`))
    expect(items.every((i) => /^[0-9a-f]{1,32}$/.test(i.hash))).toBe(true)
    // No code checks: no line to read.
    expect(evidenceReadItems(proof, []).some((i) => i.key === 'e:checks')).toBe(false)
  })

  it('clears a mark only for a row whose results changed: a rerun with the same results stays read', () => {
    const { checks } = looseProof(proof, scenarios)
    const before = evidenceReadItems(proof, checks)
    const marks = Object.fromEntries(before.map((i) => [i.key, i.hash]))
    // The next round: every test ran again, later, with new words, and only T3 now fails.
    const next: CardRecord = {
      ...proof,
      evidence: proof.evidence.map((e) => ({ ...e, at: '2026-12-15T10:00:00Z', observed: `${e.observed} (again)`, ...(e.id === 'test:T3' ? { result: 'fails' as const } : {}) }))
    }
    const after = evidenceReadItems(next, looseProof(next, scenarios).checks)
    const changed = after.filter((i) => readState(marks, i) === 'changed').map((i) => i.key)
    // The rows T3's proof shows under (in full, or pointing back to it), and only those.
    const t3 = evidenceModel(next).flatMap((g) => g.groups).filter((g) => g.items.some((e) => e.id === 'test:T3')).map((g) => `e:${g.b.id}`)
    expect(t3.length).toBeGreaterThan(0)
    expect(t3.length).toBeLessThan(after.length - 1)
    expect(changed).toEqual(t3)
    expect(readProgress(after, marks).read).toBe(after.length - t3.length)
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

// Issue 29: a Behaviour row shows its proof in place, and marking the row read reads that proof too.
describe('a behaviour’s proof in its row', () => {
  const row = (id: string): RowRef => ({ id, kind: 'criterion' })

  it('is the proof the Evidence tab shows on the same behaviour’s row, each once, under that row’s read mark', () => {
    const groups = evidenceModel(proof).flatMap((g) => g.groups)
    const g = groups.find((x) => x.items.length > 0)!
    const shown = rowEvidence(proof, row(g.b.id))!
    expect(shown.key).toBe(`e:${g.b.id}`)
    expect(shown.b.id).toBe(g.b.id)
    // Everything the Evidence row counts in its mark, and nothing twice.
    for (const e of [...g.items, ...g.parts.flatMap((p) => p.items)]) expect(shown.items.map((x) => x.id)).toContain(e.id)
    expect(new Set(shown.items.map((e) => e.id)).size).toBe(shown.items.length)
    // A facet (a journey) is no row of its own on Evidence: its proof is shown, with no mark to read with it.
    expect(rowEvidence(proof, row('J1'))?.key).toBeNull()
    // A row the record does not hold has none.
    expect(rowEvidence(proof, { id: 'X99', kind: 'criterion', statement: 'Nothing like this is recorded' })).toBeNull()
  })

  it('links each Behaviour row’s read item to its Evidence row, by the same hash the Evidence tab keeps', () => {
    const evidence = evidenceReadItems(proof, [])
    const items: ReadItem[] = [
      { key: 'b:A1', tab: 'behaviour', id: 'A1', title: 'A1', hash: 'aaaa0001' },
      { key: 'b:J1', tab: 'behaviour', id: 'J1', title: 'J1', hash: 'aaaa0002' },
      { key: 'b:X99', tab: 'behaviour', id: 'X99', title: 'Nothing like this is recorded', hash: 'aaaa0003' }
    ]
    const linked = withEvidenceReads(items, [row('A1'), row('J1'), { id: 'X99', statement: 'Nothing like this is recorded' }], proof)
    const a1 = evidence.find((i) => i.key === 'e:A1')!
    expect(linked[0].also).toEqual([{ key: 'e:A1', hash: a1.hash, seen: a1.seen }])
    expect(linked[1].also).toBeUndefined()
    expect(linked[2].also).toBeUndefined()
    expect(readWith(linked)).toEqual(new Set(['e:A1']))
  })

  it('marks the row’s proof read with it, and counts what is left once', () => {
    const evidence = evidenceReadItems(proof, [])
    const a1 = evidence.find((i) => i.key === 'e:A1')!
    const b1: ReadItem = { key: 'b:A1', tab: 'behaviour', id: 'A1', title: 'A1', hash: 'aaaa0001', also: [{ key: a1.key, hash: a1.hash, seen: a1.seen }] }
    const marks: ReadMarks = {}
    const seen: ReadSeenMap = {}
    for (const c of linkedMarks(b1, true, marks, seen)) {
      marks[c.key] = c.hash!
      if (c.seen) seen[c.key] = c.seen
    }
    expect(readState(marks, a1, seen)).toBe('read')
    expect(seen['e:A1'].by).toBe('b:A1')
    // Unread on Evidence, it is still counted there; read with its row, both tabs say so and the row counts once.
    expect(readProgress(evidence, marks, seen).read).toBe(1)
    const left = readProgress(evidence, {}, null).unread.filter((i) => !readWith([b1]).has(i.key))
    expect(left.map((i) => i.key)).not.toContain('e:A1')
  })
})
