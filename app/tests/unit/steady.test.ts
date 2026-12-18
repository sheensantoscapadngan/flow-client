// The card's status as shown (shared/steady.ts, design.md "Never blank"): a part the engine could not build this time
// is carried over for at most a minute; a list that is really empty shows empty.
import { describe, expect, it } from 'vitest'
import { CARRY_MS, steadyStatus } from '../../src/shared/steady'
import type { TaskStatus } from '../../src/shared/types'

const record = (n: number, error?: string) => ({
  behaviours: Array.from({ length: n }, (_, i) => ({ id: `b${i}`, text: `Shoppers can see order ${i}` })),
  decisions: [], evidence: [], summary: null, ...(error ? { error } : {})
})
const status = (extra: Record<string, unknown>) => ({ task: { name: 'acme-orders' }, ...extra }) as unknown as TaskStatus
const recOf = (s: TaskStatus) => (s as { record?: ReturnType<typeof record> }).record

describe('steadyStatus', () => {
  it('carries the record over when this answer could not build it', () => {
    const since = {}
    const prev = status({ record: record(3) })
    const out = steadyStatus(prev, status({ record: record(0, 'notes half written') }), 1000, since)
    expect(recOf(out)?.behaviours).toHaveLength(3)
    expect(out.carried).toEqual(['record'])
  })

  it('carries the findings over, without their error', () => {
    const since = {}
    const prev = status({ findings: { open: [{ key: 'F1' }], blocking: ['F1'], carried: [] } })
    const out = steadyStatus(prev, status({ findings: { open: [], blocking: [], error: 'notes half written' } }), 1000, since)
    expect(out.findings?.open).toHaveLength(1)
    expect(out.findings?.error).toBeUndefined()
    expect(out.carried).toEqual(['findings'])
  })

  it('shows a list that is really empty at once', () => {
    const since = {}
    const out = steadyStatus(status({ record: record(3), findings: { open: [{ key: 'F1' }] } }),
      status({ record: record(0), findings: { open: [] } }), 1000, since)
    expect(recOf(out)?.behaviours).toHaveLength(0)
    expect(out.findings?.open).toHaveLength(0)
    expect(out.carried).toBeUndefined()
  })

  it('stops carrying after a minute of the same part failing, and shows what came back', () => {
    const since = {}
    let shown = steadyStatus(undefined, status({ record: record(2) }), 0, since)
    const broken = status({ record: record(0, 'still broken') })
    shown = steadyStatus(shown, broken, 1000, since)
    expect(recOf(shown)?.behaviours).toHaveLength(2)
    shown = steadyStatus(shown, broken, 1000 + CARRY_MS - 1, since)
    expect(recOf(shown)?.behaviours).toHaveLength(2)
    shown = steadyStatus(shown, broken, 1000 + CARRY_MS, since)
    expect(recOf(shown)?.error).toBe('still broken')
    expect(shown.carried).toBeUndefined()
    // Good again, then failing again: a new minute.
    shown = steadyStatus(shown, status({ record: record(4) }), 200_000, since)
    shown = steadyStatus(shown, broken, 201_000, since)
    expect(recOf(shown)?.behaviours).toHaveLength(4)
  })

  it("keeps the PR's details for the same PR, and not for another", () => {
    const url = 'https://github.com/acme/shop/pull/42'
    const prev = status({ pr: { url, title: 'Orders', details: { url, number: 42, body: 'Lists orders', checks: { state: 'passing' } } } })
    const same = steadyStatus(prev, status({ pr: { url, title: 'Orders' } }), 1000, {})
    expect((same.pr as { details?: { body?: string } }).details?.body).toBe('Lists orders')
    const other = steadyStatus(prev, status({ pr: { url: 'https://github.com/acme/shop/pull/43', title: 'Other' } }), 1000, {})
    expect((other.pr as { details?: unknown }).details).toBeUndefined()
  })
})
