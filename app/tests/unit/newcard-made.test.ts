// Start a new card (design.md section 25): the change leaves the card it came from only once the new card exists, and
// a New change closed without starting leaves it held there.
import { describe, expect, it } from 'vitest'
import { PendingMade } from '../../src/renderer/src/views/newcard-open'
import { DemoChange } from '../../src/main/fixtures-change'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { TaskStatus } from '@shared/types'

describe('what waits on the new card', () => {
  it('goes with the card started, once; a New change cancelled drops it', () => {
    const p = new PendingMade()
    let ran = 0
    p.set(() => ran++)
    const made = p.take()
    expect(p.take()).toBeNull()
    made?.()
    expect(ran).toBe(1)
    p.set(() => ran++)
    p.set(null)
    expect(p.take()).toBeNull()
  })

  it('only the decision Start a new card is for leaves this change; another held stays held', () => {
    const s = JSON.parse(readFileSync(join(import.meta.dirname, '..', '..', 'fixtures', 'status', '6-ready-to-test.json'), 'utf8')) as TaskStatus
    const demo = new DemoChange()
    const ask = (chosen: string) => ({ task: 'orders-csv', question: 'What should it do differently?', chosen, why: '', options: [], settles: null, who: 'user', about: [], after_build: 'asked' }) as never
    demo.record('orders-csv', ask('Export invoices instead of orders'), { id: 'rec:3' }, 0)
    demo.record('orders-csv', ask('Email the invoices to the shop'), { id: 'rec:4' }, 0)
    demo.action('orders-csv', 'change-new-card', 'rec:3')
    const stop = demo.over('orders-csv', s).needs_you?.find((n) => n.code === 'change_of_direction') as { decisions?: string[] } | undefined
    expect(stop?.decisions).toEqual(['rec:4'])
  })
})
