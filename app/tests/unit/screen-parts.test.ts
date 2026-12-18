// A screen's words, states and waits are parts of its row (record.ts foldOntoScreens, 2026-12-15): on a review, where
// they show no criterion, each stood alone and Evidence listed dozens of rows that only said "Also shown by".
import { describe, expect, it } from 'vitest'
import { behaviourCount, countsAsBehaviour, evidenceModel, toRecord } from '@shared/record'
import { evidenceRowHash, partWords, screenParts } from '@shared/evidence'
import { behaviourReadItem } from '@shared/readmarks'

const b = (id: string, kind: string, statement: string, more: Record<string, unknown> = {}) =>
  ({ id, kind, statement, question: 'looks', status: 'proven', origin: 'built', evidence: [], ...more })
const test = (id: string, proves: string[], result = 'passed') => ({ id: `test:${id}`, kind: 'test', title: id, proves, result, fresh: true })

const raw = (result = 'passed') => ({
  behaviours: [
    b('S1', 'screens', 'Note list: a search box and a Search button', { screen: 'S1', evidence: ['test:H1'] }),
    b('FC1', 'copy', 'Search button: Search', { screen: 'S1', after: 'Search', code: ['src/views.js:78'], evidence: ['test:H2'] }),
    b('FS1', 'states', 'empty on Note list, no notes', { screen: 'S1', evidence: ['test:H3'] }),
    b('FW1', 'waits', 'Open the note list: 0.0 s', { screen: 'S1' }),
    // No screen: a row of its own, as before.
    b('FW2', 'waits', 'Sign in: 0.2 s', { evidence: ['test:H4'] }),
    // A build card's facet of a criterion keeps its criterion.
    b('A1', 'criterion', 'Search finds notes'),
    b('FC2', 'copy', 'Heading: Results', { screen: 'S1', shows: ['A1'] }),
    // Around the change: stays around it.
    b('FS2', 'states', 'loading on Search', { screen: 'S1', context: true })
  ],
  evidence: [test('H1', ['S1']), test('H2', ['FC1'], result), test('H3', ['FS1']), test('H4', ['FW2'])]
})

describe('a screen’s parts', () => {
  it('folds the words, states and waits that name a screen into its row, and nothing else', () => {
    const r = toRecord(raw())!
    expect(r.behaviours.filter(countsAsBehaviour).map((x) => x.id)).toEqual(['S1', 'FW2', 'A1'])
    const byId = new Map(r.behaviours.map((x) => [x.id, x]))
    expect(byId.get('FC1')).toMatchObject({ shows: ['S1'], onScreen: 'S1' })
    expect(byId.get('FC2')).toMatchObject({ shows: ['A1'] })
    expect(byId.get('FC2')!.onScreen).toBeUndefined()
    expect(byId.get('FS2')!.onScreen).toBeUndefined()
    const s1 = evidenceModel(r).flatMap((x) => x.groups).find((g) => g.b.id === 'S1')!
    expect(s1.parts.map((p) => p.b.id)).toEqual(['FC1', 'FS1', 'FW1'])
    expect(screenParts(s1.parts).map((k) => [k.label, k.parts.map((p) => p.b.id)])).toEqual([
      ['Words on this screen', ['FC1']], ['Loading, empty and error states', ['FS1']], ['How long it takes', ['FW1']]])
  })

  it('a failing word fails its screen, in the count, on Evidence and in both tabs’ marks', () => {
    const ok = toRecord(raw())!
    const bad = toRecord(raw('failed'))!
    expect(behaviourCount(ok)).toMatchObject({ behaviours: 3, failing: 0 })
    expect(behaviourCount(bad)).toMatchObject({ behaviours: 3, failing: 1 })
    const s1 = (r: typeof ok) => evidenceModel(r).flatMap((x) => x.groups).find((g) => g.b.id === 'S1')!
    expect(s1(bad).state).toBe('fails')
    expect(s1(bad).items.map((e) => e.id)).toEqual(['test:H1'])
    expect(s1(bad).parts.find((p) => p.b.id === 'FC1')!.state).toBe('fails')
    // Read with the screen: a part's result changing makes the screen's row changed (and the mark its Evidence row
    // had no longer carries over).
    const b = (r: typeof ok) => r.behaviours.find((x) => x.id === 'S1')!
    expect(evidenceRowHash(ok, b(ok))).not.toBe(evidenceRowHash(bad, b(bad)))
    const row = { id: 'S1', text: 'Note list', question: 'looks' as const, status: 'proven' as const, scenarios: [], row: 'screen' as const }
    expect(behaviourReadItem(row, ok).hash).not.toBe(behaviourReadItem(row, bad).hash)
    // The tests here are named only by their ids, so each reads by what it proves, never "H2" (no internal names).
    const proof = behaviourReadItem(row, bad).seen?.proof ?? []
    expect(proof.map((p) => p.title)).not.toContain('H2')
    expect(proof.find((p) => p.result === 'failed')?.title).toBe('Test of ‘Note list: a search box and a Search button’')
  })

  it('says a word by where it is and the words themselves', () => {
    expect(partWords({ kind: 'copy', statement: 'Search box, placeholder and screen reader label: Search your notes', after: 'Search your notes' }))
      .toMatchObject({ where: 'Search box, placeholder and screen reader label', words: 'Search your notes' })
    expect(partWords({ kind: 'copy', statement: 'Results heading: Results for "{term}"' })).toMatchObject({ where: 'Results heading', words: 'Results for "{term}"' })
    expect(partWords({ kind: 'waits', statement: 'Open the note list: 0.0 s' })).toEqual({ where: null, words: null, title: 'Open the note list (not timed)' })
  })
})
