// What a view looked like when it was left, kept per card and tab (renderer/src/ui/kept.ts): it comes back as it was,
// one card's never another's, a value asked to come back changed comes back changed, and only the last 50 card tabs
// are kept.
import { beforeEach, describe, expect, it } from 'vitest'
import { forgetAll, keep, kept, keptOr } from '../../src/renderer/src/ui/kept'

beforeEach(() => forgetAll())

describe('kept view state', () => {
  it('comes back as it was left, per card and tab', () => {
    keep('shop-cli:behaviour', 'unfolded', { unchanged: true })
    keep('shop-cli:behaviour', 'top', 640)
    expect(keptOr('shop-cli:behaviour', 'unfolded', { unchanged: false })).toEqual({ unchanged: true })
    expect(kept('shop-cli:behaviour', 'top')).toBe(640)
    expect(keptOr('acme-orders:behaviour', 'unfolded', { unchanged: false })).toEqual({ unchanged: false })
    expect(kept('acme-orders:behaviour', 'top')).toBeUndefined()
  })

  it('keeps a value that is nothing as nothing, not as never kept', () => {
    keep('shop-cli:behaviour', 'open', null)
    expect(keptOr('shop-cli:behaviour', 'open', { key: 'scenario:T1' })).toBeNull()
  })

  it('a value comes back as asked: a recording asked to play is there, paused', () => {
    keep('shop-cli:behaviour', 'open', { key: 'scenario:T1', watch: true, detail: true })
    const back = (o: { key: string; watch: boolean; detail: boolean } | null) => o && { ...o, watch: false }
    expect(keptOr('shop-cli:behaviour', 'open', null, back)).toEqual({ key: 'scenario:T1', watch: false, detail: true })
    expect(keptOr('acme-orders:behaviour', 'open', null, back)).toBeNull()
  })

  it('keeps the last 50 card tabs, the one used longest ago going first', () => {
    for (let i = 0; i < 50; i++) keep(`card-${i}:behaviour`, 'top', i)
    keep('card-0:behaviour', 'top', 100)
    keep('card-50:behaviour', 'top', 50)
    expect(kept('card-1:behaviour', 'top')).toBeUndefined()
    expect(kept('card-0:behaviour', 'top')).toBe(100)
    expect(kept('card-2:behaviour', 'top')).toBe(2)
    expect(kept('card-50:behaviour', 'top')).toBe(50)
  })
})
