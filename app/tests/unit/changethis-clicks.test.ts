// Answering a change (renderer/src/changeThis.ts): each answer shows from the click, the answers to one change reach
// Flow in the order they were given, one pressed twice is one, and a change taken back never reaches the plan.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { IntentAnswer, IntentBody } from '../../src/shared/intent'
import type { TaskStatus } from '../../src/shared/types'

/** The plan's conversation: what was sent to it, and what waits in its queue. */
const plan = vi.hoisted(() => ({ sent: [] as string[], queue: [] as { answers: string; onUnqueue: () => void }[], opened: 0 }))
vi.mock('../../src/renderer/src/components/Chat', () => ({
  sendTurn: async (_task: string, _session: string, text: string, _files: unknown[], o: { answers: string; onUnqueue: () => void }) => (plan.sent.push(text), plan.queue.push(o), { ok: true }),
  unqueueAnswer: (_task: string, _session: string, answers: string) => {
    const q = plan.queue.find((x) => x.answers === answers)
    plan.queue = plan.queue.filter((x) => x !== q)
    q?.onUnqueue()
    return Boolean(q)
  },
  useChatSession: () => ({ lines: [], running: false, queue: [], failed: [], current: null })
}))
vi.mock('../../src/renderer/src/components/ChatPlan', () => ({ reopenPlan: async () => (plan.opened++, null) }))
vi.mock('../../src/renderer/src/components/Done', () => ({ cardEnded: () => false }))
vi.mock('../../src/renderer/src/components/record/store', () => ({ usePublished: () => null }))

const one = { id: 'ch-0000000001', key: 'ask:one', summary: 'The total is in the answer' }
const status = { task: { kind: 'build' }, phase: 'planning', stages: [{ name: 'implement', status: 'pending' }], plan: { exists: true, approved: false }, changes: { 'ask:one': [{ ...one, state: 'open' }] } } as unknown as TaskStatus
let sent: { answer: string; done: (a: Partial<IntentAnswer>) => void }[]

beforeEach(() => {
  sent = []
  plan.sent = []
  plan.queue = []
  plan.opened = 0
  ;(globalThis as { window?: unknown }).window = {
    flow: {
      task: async () => structuredClone(status),
      intent: (_card: string, b: IntentBody) => new Promise((r) => sent.push({
        answer: (b.args as { thread_change: { answer: string } }).thread_change.answer, done: (a) => r({ id: b.id, state: 'done', ...a })
      })),
      onCaughtUp: () => () => {}
    }
  }
})
afterEach(async () => {
  const { clearIntents } = await import('../../src/renderer/src/intent')
  const { taskStatus } = await import('../../src/renderer/src/resources')
  clearIntents()
  taskStatus.clear()
  vi.resetModules()
})

const load = async () => {
  const mod = await import('../../src/renderer/src/changeThis')
  const { taskStatus } = await import('../../src/renderer/src/resources')
  taskStatus.seed('shop', structuredClone(status))
  return { ...mod, state: () => taskStatus.get('shop').value!.changes!['ask:one'][0].state }
}
const flush = () => new Promise((r) => setTimeout(r, 0))
const into = (p: 'open' | 'approved') => ({ result: { decision: { plan: p } } }) as Partial<IntentAnswer>

describe('answering a change', () => {
  it('shows from the click, and tells the plan once Flow has it, opening an approved plan first', async () => {
    const { makeChange, state } = await load()
    const made = makeChange('shop', one, status)
    expect(state()).toBe('plan')
    await flush()
    sent[0].done(into('approved'))
    expect(await made).toBeNull()
    expect([plan.opened, plan.sent]).toEqual([1, ['Change the plan: The total is in the answer']])
  })
  it('pressed twice is one', async () => {
    const { makeChange } = await load()
    const first = makeChange('shop', one, status)
    expect(makeChange('shop', one, status)).toBe(first)
    await flush()
    expect(sent.map((x) => x.answer)).toEqual(['make'])
  })
  it('taken back before Flow answered: shown at once, sent after it, and the plan is never told', async () => {
    const { makeChange, undoChange, state } = await load()
    const made = makeChange('shop', one, status)
    const undone = undoChange('shop', one)
    expect(state()).toBe('open')
    await flush()
    expect(sent.map((x) => x.answer)).toEqual(['make'])
    sent[0].done(into('open'))
    expect(await made).toBeNull()
    await flush()
    expect(sent.map((x) => x.answer)).toEqual(['make', 'undo'])
    sent[1].done({})
    expect(await undone).toBeNull()
    expect(plan.sent).toEqual([])
  })
  it('taken back while it waits in the plan’s queue: its message leaves the queue, and it is taken back once', async () => {
    const { makeChange, undoChange } = await load()
    const made = makeChange('shop', one, status)
    await flush()
    sent[0].done(into('open'))
    await made
    expect(plan.queue).toHaveLength(1)
    const undone = undoChange('shop', one)
    expect(plan.queue).toEqual([])
    await flush()
    sent[1].done({})
    expect(await undone).toBeNull()
    expect(sent.map((x) => x.answer)).toEqual(['make', 'undo'])
  })
  it('made again after a Cancel: each reaches Flow in turn, and the last one stands', async () => {
    const { makeChange, undoChange, state } = await load()
    void makeChange('shop', one, status)
    void undoChange('shop', one)
    const again = makeChange('shop', one, status)
    expect(state()).toBe('plan')
    for (const [i, a] of [into('open'), {}, into('open')].entries()) {
      await flush()
      expect(sent).toHaveLength(i + 1)
      sent[i].done(a)
    }
    expect(await again).toBeNull()
    expect(sent.map((x) => x.answer)).toEqual(['make', 'undo', 'make'])
    expect(plan.sent).toHaveLength(1)
  })
})
