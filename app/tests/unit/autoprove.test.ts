import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { proofRun, rowRun } from '@shared/autoprove'
import { nextView } from '@shared/stages'
import type { TaskStatus } from '@shared/types'

const FIX = join(__dirname, '..', '..', 'fixtures')
const status = (name: string): TaskStatus => JSON.parse(readFileSync(join(FIX, 'status', `${name}.json`), 'utf8'))
// "Empty name, v1" (T1) shows A1, A3 and A4; T2 shows A2 alone.
const rows = [{ id: 'A1', scenarios: ['T1'] }, { id: 'A2', scenarios: ['T2'] }, { id: 'A3', scenarios: ['T1'] }, { id: 'A4', scenarios: ['T1', 'T3'] }]

describe('a test run on the Evidence rows', () => {
  it('spins on the row clicked alone; the rows the same test proves say the run rechecks them', () => {
    // The bug: Prove it on A1 reran T1, and every row T1 proves showed "Testing it again…".
    const run = proofRun(null, { ids: ['T1'], behaviour: 'A1' })
    expect(rows.map((r) => rowRun(run, r.id, r.scenarios))).toEqual(['clicked', null, 'also', 'also'])
    // Once the engine reports the run, the same.
    const seen = proofRun({ only: ['T1'], progress: {} }, { ids: ['T1'], behaviour: 'A1' })
    expect(rowRun(seen, 'A3', ['T1'])).toBe('also')
  })

  it('says a whole pass once at the top, with how far it got, and spins on no row', () => {
    const run = proofRun({ only: null, progress: { T1: 'pass' } }, { ids: null, behaviour: null })
    expect(rows.map((r) => rowRun(run, r.id, r.scenarios))).toEqual([null, null, null, null])
  })

  it('has no run when nothing tests the card', () => {
    expect(proofRun(null, null)).toBeNull()
    expect(rowRun(null, 'A1', ['T1'])).toBeNull()
  })
})

describe('the Next panel', () => {
  it('offers Prove it for what is not proven, and says so', () => {
    const s = status('6-ready-to-test')
    const unproven = [{ id: 'A1', title: 'Export', why: null, fails: false }]
    expect(nextView(s, { canProve: true, unproven }).secondary).toMatchObject({ kind: 'prove' })
    expect(nextView(s, { canProve: true, unproven }).notes.map((n) => n.text).join(' ')).not.toMatch(/by itself|Flow tests/)
  })
})
