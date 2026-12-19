// The main process's one way to send a click (main/intents.ts): to the card's owner when its Flow has one, else by the
// older call, answered the same way; kept and sent again while Flow can't be reached, then answered "couldn't reach
// Flow"; and a failure that carries a reason code keeps it, so the app says it in its own words.
import { describe, expect, it } from 'vitest'
import { failedAnswer, legacyIntent, sendIntent, unreachable } from '../../src/main/intents'
import { ServiceUnavailable, type DataSource } from '../../src/main/datasource'
import type { IntentAnswer } from '../../src/shared/intent'
import { toAddress } from '../../src/shared/address'

const body = { id: 'c-1', kind: 'decide' as const, args: { key: 'k1', decision: 'fix', note: '' } }
const noSleep = async () => {}

describe('the outbox', () => {
  it('sends to the owner first and takes its answer as it is', async () => {
    const calls: string[] = []
    const ds = { intent: async () => (calls.push('owner'), { id: 'c-1', state: 'saved', waits: { res: 'code' } } as IntentAnswer),
      decide: async () => void calls.push('legacy') } as unknown as DataSource
    expect(await sendIntent(ds, 'acme-1', body)).toEqual({ id: 'c-1', state: 'saved', waits: { res: 'code' } })
    expect(calls).toEqual(['owner'])
  })

  it('carries it out by the older call where the Flow has no owner, answered done', async () => {
    const calls: unknown[][] = []
    const ds = { intent: async () => null, decide: async (...a: unknown[]) => void calls.push(a) } as unknown as DataSource
    expect(await sendIntent(ds, 'acme-1', body)).toEqual({ id: 'c-1', state: 'done' })
    expect(calls).toEqual([['acme-1', 'k1', 'fix', '']])
  })

  it("an address view is parsed once: the owner's raw answer is, the older call's (parsed already) is kept as it is", async () => {
    const raw = { pr: { number: 7, url: 'https://github.com/acme/shop/pull/7' }, answered: [], waiting: [], problems: [], held: null, push: null, preparing: false,
      threads: [{ key: 'T1-1', id: 'T1', url: null, path: 'a.ts', line: 1, outdated: false, diff_hunk: '', comments: [], decision: null, reply: null, posted: false,
        proposal: { action: 'fix', about: 'a', change: 'c', reply: 'r', brief: 'b', same_as: 'T0-0' } }] }
    const decide = { id: 'c-2', kind: 'address.decide' as const, args: { key: 'T1-1', action: 'skip', reply: '' } }
    const owner = { intent: async () => ({ id: 'c-2', state: 'done', result: raw }) } as unknown as DataSource
    const sameAs = (a: IntentAnswer) => (a.result as { threads: { proposal: { sameAs: string | null } }[] }).threads[0].proposal.sameAs
    expect(sameAs(await sendIntent(owner, 'acme-1', decide))).toBe('T0-0')
    const older = { intent: async () => null, addressDecide: async () => toAddress(raw) } as unknown as DataSource
    expect(sameAs(await sendIntent(older, 'acme-1', decide))).toBe('T0-0')
  })

  it('keeps a request while Flow cannot be reached and sends it again with the same id', async () => {
    let tries = 0
    const ids: string[] = []
    const ds = { intent: async (_: string, b: { id: string }) => {
      ids.push(b.id)
      if (++tries < 3) throw new ServiceUnavailable('can’t reach Flow')
      return { id: b.id, state: 'done' } as IntentAnswer
    } } as unknown as DataSource
    expect(await sendIntent(ds, 'acme-1', body, { windowMs: 60_000, retryMs: 1, sleep: noSleep })).toEqual({ id: 'c-1', state: 'done' })
    expect(ids).toEqual(['c-1', 'c-1', 'c-1'])
  })

  it('past its window, answers that Flow could not be reached', async () => {
    const ds = { intent: async () => { throw new ServiceUnavailable('can’t reach Flow') } } as unknown as DataSource
    expect(await sendIntent(ds, 'acme-1', body, { windowMs: 0, retryMs: 1, sleep: noSleep }))
      .toEqual({ id: 'c-1', state: 'failed', reason: { code: 'failed.offline' } })
  })

  it('answers any other failure at once, with its reason code when it carries one', async () => {
    const coded = Object.assign(new Error('the engine said no'), { reason: 'failed.engine', fields: {} })
    const ds = { intent: async () => { throw coded } } as unknown as DataSource
    expect(await sendIntent(ds, 'acme-1', body, { sleep: noSleep })).toEqual({ id: 'c-1', state: 'failed', reason: { code: 'failed.engine', fields: {} } })
    expect(failedAnswer('c-2', new Error('No test scenario T9 in this card.'))).toEqual({ id: 'c-2', state: 'failed', error: 'No test scenario T9 in this card.' })
    expect(unreachable(new Error('No test scenario T9 in this card.'))).toBe(false)
    expect(unreachable(new Error('connect ECONNREFUSED 127.0.0.1:7777'))).toBe(true)
  })

  it('a kind the older Flow has no call for fails with that reason, never a guess', async () => {
    const ds = {} as DataSource
    expect(await legacyIntent(ds, 'acme-1', { id: 'c-3', kind: 'nothing.such' as never, args: {} }))
      .toEqual({ id: 'c-3', state: 'failed', reason: { code: 'failed.unknown_kind' } })
    // An older Flow that answers false to marking a step has no such call: the same reason.
    const old = { markStep: async () => false } as unknown as DataSource
    expect(await legacyIntent(old, 'acme-1', { id: 'c-4', kind: 'step.mark', args: { case: 'T1', result: 'pass', saw: '' } }))
      .toMatchObject({ id: 'c-4', state: 'failed', reason: { code: 'failed.unknown_kind' } })
  })
})
