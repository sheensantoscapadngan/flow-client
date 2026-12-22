// Deciding folds the row (shared/fold.ts): the one fold state every list of things to decide goes through.
import { describe, expect, it } from 'vitest'
import { foldOf, foldOpen, foldStale, foldStep, keepOrder, type Fold, type FoldRow, type Here } from '@shared/fold'

const rows = (...decided: (string | null)[]): FoldRow[] => decided.map((d, i) => ({ key: `F${i + 1}`, decided: d }))
const here = (): Here => 'made'
const elsewhere = (): Here => null
const failed = (): Here => 'failed'
/** The fold after the rows change to `after`, as each list reads it. */
const step = (f: Fold, after: FoldRow[], made = here, o = {}) => (foldStale(f, after) ? foldStep(f, after, made, o) : f)

describe('deciding folds the row', () => {
  it('folds a row decided here, at once, to its closed line', () => {
    const f = foldOf(rows(null, null), ['F1'])
    const g = step(f, rows('drop', null))
    expect(g.open).toEqual([])
    expect(g.focus).toBeNull()
    // Nothing changed since: nothing moves.
    expect(foldStale(g, rows('drop', null))).toBe(false)
  })

  it('opens the next one still to decide in its place, with the keyboard, where the list is gone through', () => {
    const f = foldOf(rows(null, 'fix', null, null), ['F1'])
    const g = step(f, rows('comment', 'fix', null, null), here, { single: true, next: true })
    expect(g.open).toEqual(['F3'])
    expect(g.focus).toEqual({ key: 'F3' })
    // The last one decided goes back to the first still to decide before it.
    const h = step(foldOf(rows(null, 'drop', null), ['F3']), rows(null, 'drop', 'drop'), here, { next: true })
    expect(h.open).toEqual(['F1'])
    // Nothing left: only the fold.
    expect(step(foldOf(rows(null), ['F1']), rows('drop'), here, { next: true }).open).toEqual([])
  })

  it('keeps a decided row where it is when the list would sort it elsewhere, and opens the one after it', () => {
    const f = foldOf(rows(null, null, null), ['F2'])
    // A list by what needs you puts a decided row last.
    const sorted: FoldRow[] = [{ key: 'F1', decided: null }, { key: 'F3', decided: null }, { key: 'F2', decided: 'fix' }]
    const g = step(f, sorted, here, { next: true })
    expect(g.seen.map((r) => r.key)).toEqual(['F1', 'F2', 'F3'])
    expect(g.seen[1].decided).toBe('fix')
    expect(g.open).toEqual(['F3'])
    // The same rows in another order are nothing new.
    expect(foldStale(g, [...sorted].reverse())).toBe(false)
  })

  it('puts a new row after the one before it in the list, and drops the ones gone', () => {
    const at = (...keys: string[]) => keys.map((key) => ({ key, decided: null }))
    expect(keepOrder(at('A', 'B', 'C'), at('B', 'A', 'C')).map((r) => r.key)).toEqual(['A', 'B', 'C'])
    expect(keepOrder(at('A', 'B', 'C'), at('B', 'N', 'A')).map((r) => r.key)).toEqual(['A', 'B', 'N'])
    expect(keepOrder(at('A', 'B'), at('N', 'A', 'B')).map((r) => r.key)).toEqual(['N', 'A', 'B'])
    // The newest of each row is what shows.
    expect(keepOrder(at('A'), [{ key: 'A', decided: 'drop' }])).toEqual([{ key: 'A', decided: 'drop' }])
  })

  it('folds a row decided otherwise, as Change does', () => {
    const f = foldOf(rows('drop'), ['F1'])
    expect(step(f, rows('fix')).open).toEqual([])
  })

  it('opens it again when its decision does not hold (not saved, or taken back), with the keyboard', () => {
    const f = foldOf(rows(null, null), ['F1'])
    const decided = step(f, rows('drop', null), here, { single: true, next: true })
    expect(decided.open).toEqual(['F2'])
    const back = step(decided, rows(null, null), here, { single: true, next: true })
    expect(back.open).toEqual(['F1'])
    expect(back.focus).toEqual({ key: 'F1' })
    expect(back.focus).not.toBe(decided.focus)
  })

  it('opens it again, on the decision before, when Change’s new decision is not saved', () => {
    const f = foldOf(rows('drop', null), [])
    // Change opens it; the new decision folds it at the click.
    const changed = step(foldOpen(f, 'F1', true), rows('note', null), here, { next: true })
    expect(changed.open).toEqual(['F2'])
    // Not saved: the decision before is back, and the row opens again, with the keyboard, to say why.
    const back = step(changed, rows('drop', null), failed, { next: true })
    expect(back.open).toEqual(['F2', 'F1'])
    expect(back.focus).toEqual({ key: 'F1' })
    // A first decision not saved opens it again the same way.
    expect(step(foldOf(rows('drop'), []), rows(null), failed).open).toEqual(['F1'])
  })

  it('moves nothing for a decision made elsewhere: the rows stay as the person has them', () => {
    const f = foldOf(rows(null, null), ['F1'])
    const g = step(f, rows('drop', null), elsewhere, { next: true })
    expect(g.open).toEqual(['F1'])
    expect(g.focus).toBeNull()
    // and reads it, so it is not taken for a decision later
    expect(step(g, rows('drop', null)).open).toEqual(['F1'])
  })

  it('leaves rows that come and go, and the person\'s own opening, alone', () => {
    const f = foldOf(rows(null), ['F1'])
    const g = step(f, rows(null, null), here, { next: true })
    expect(g.open).toEqual(['F1'])
    expect(foldOpen(g, 'F2', true).open).toEqual(['F1', 'F2'])
    expect(foldOpen(g, 'F2', true, { single: true }).open).toEqual(['F2'])
    expect(foldOpen(g, 'F1', undefined).open).toEqual([])
    expect(foldOpen(g, 'F1', true)).toBe(g)
  })
})
