// A card's changes pushed by Flow (renderer/src/push.ts): a `card` line lays its sections over the status shown at
// once, a line older than what is shown is ignored, a `stale` line reads again what it names, a click's overlay stays on
// top of a push until a status shows the click (a line carries none, so it never takes one off, and never makes a
// click's result the engine's own), and the feed's health is kept per machine (unknown: the app polls).
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { CardPush, FeedState } from '../../src/shared/feed'
import type { TaskStatus } from '../../src/shared/types'

let reads: string[]
let base: TaskStatus

beforeEach(() => {
  reads = []
  base = { phase: 'ready_to_test', rev: 4, entries: [], findings: { open: [{ key: 'k1', id: 'F1', severity: 'high', title: 'A' }] } } as unknown as TaskStatus
  ;(globalThis as { window?: unknown }).window = {
    flow: {
      task: async (name: string) => (reads.push(`status:${name}`), structuredClone(base)),
      address: async (name: string) => (reads.push(`address:${name}`), null),
      behaviour: async (name: string) => (reads.push(`walkthrough:${name}`), null),
      intent: () => new Promise(() => {}),
      onCaughtUp: () => () => {}
    }
  }
})

afterEach(async () => {
  const { resetPush } = await import('../../src/renderer/src/push')
  const { clearIntents } = await import('../../src/renderer/src/intent')
  const { taskStatus } = await import('../../src/renderer/src/resources')
  resetPush()
  clearIntents()
  taskStatus.clear()
})

const load = async () => {
  const push = await import('../../src/renderer/src/push')
  const { taskStatus } = await import('../../src/renderer/src/resources')
  return { ...push, taskStatus }
}
const card = (rev: number, sections: object): CardPush => ({ key: 'shop', machine: null, line: { type: 'card', card: 'shop', rev, sections } })
const entry = { id: 'e1', what: { code: 'running.test' }, by: 'you' }

describe('a pushed change', () => {
  it('lays its sections over the status shown, at once, and keeps the rest', async () => {
    const { onPush, taskStatus } = await load()
    taskStatus.seed('shop', structuredClone(base))
    onPush(card(5, { entries: [entry] }))
    const s = taskStatus.get('shop').value!
    expect(s.entries).toEqual([entry])
    expect(s.rev).toBe(5)
    expect(s.findings?.open.map((f) => f.key)).toEqual(['k1'])
    expect(reads).toEqual([])
  })

  it('marks the status as from before a run that starts or ends, until it is read again', async () => {
    const { onPush, taskStatus } = await load()
    taskStatus.seed('shop', structuredClone(base))
    onPush(card(5, { entries: [entry] }))
    expect(taskStatus.base('shop')?.stale).toBe(true)
    taskStatus.seed('shop', { ...structuredClone(base), rev: 6, entries: [entry] } as unknown as TaskStatus)
    // The same run a step further says nothing new of the rest.
    onPush(card(7, { entries: [{ ...entry, working: { step: 2 } }] }))
    expect(taskStatus.base('shop')?.stale).toBeUndefined()
    onPush(card(8, { entries: [] }))
    expect(taskStatus.base('shop')?.stale).toBe(true)
  })

  it('lays its head over the title and the stage shown, before the status is built again', async () => {
    const { onPush, taskStatus } = await load()
    taskStatus.seed('shop', { ...structuredClone(base), task: { name: 'shop', title: 'Shop export' }, reached: { stage: 'planning' } } as unknown as TaskStatus)
    onPush(card(5, { head: { title: 'Shop export, renamed', reached: { stage: 'building' } } }))
    const s = taskStatus.get('shop').value as unknown as { task: { name: string; title: string }; reached: { stage: string }; head?: unknown }
    expect(s.task).toEqual({ name: 'shop', title: 'Shop export, renamed' })
    expect(s.reached).toEqual({ stage: 'building' })
    expect(s.head).toBeUndefined()
    expect(reads).toEqual([])
  })

  it('reads the cards again at once on a `board` line, for as long as the boards are watched', async () => {
    const { onPush, watchBoard } = await load()
    const watched: string[] = []
    Object.assign((window as unknown as { flow: object }).flow, {
      onFeedState: () => () => {},
      onCardPush: () => () => {},
      feedWatch: async (key: string) => (watched.push(`+${key}`), { machine: null, healthy: true }),
      feedUnwatch: async (key: string) => void watched.push(`-${key}`)
    })
    let n = 0
    const off = watchBoard(() => n++)
    onPush({ key: '@board', machine: null, line: { type: 'board', rev: 3 } })
    onPush(card(5, { entries: [entry] }))
    expect(n).toBe(1)
    off()
    onPush({ key: '@board', machine: null, line: { type: 'board', rev: 4 } })
    expect(n).toBe(1)
    expect(watched).toEqual(['+@board', '-@board'])
  })

  it('ignores a line older than what is shown', async () => {
    const { onPush, taskStatus } = await load()
    taskStatus.seed('shop', structuredClone(base))
    onPush(card(6, { entries: [entry] }))
    onPush(card(5, { entries: [] }))
    expect(taskStatus.get('shop').value?.entries).toEqual([entry])
  })

  it('reads the whole status when nothing is shown yet, and what a stale line names', async () => {
    const { onPush } = await load()
    onPush(card(5, { entries: [entry] }))
    onPush({ key: 'shop', machine: null, line: { type: 'stale', card: 'shop', rev: 6, what: ['walkthrough', 'address'] } })
    onPush({ key: 'shop', machine: null, line: { type: 'stale', card: 'shop', rev: 7, what: [] } })
    await new Promise((r) => setTimeout(r, 0))
    expect(reads).toEqual(expect.arrayContaining(['status:shop', 'walkthrough:shop', 'address:shop']))
  })

  it('keeps a click’s result on top of a push until a status shows the click', async () => {
    const { onPush, taskStatus } = await load()
    const { runIntent } = await import('../../src/renderer/src/intent')
    taskStatus.seed('shop', structuredClone(base))
    const shown: number[] = []
    taskStatus.listen('shop', () => shown.push(taskStatus.get('shop').value?.findings?.open.length ?? -1))
    const v = runIntent('shop', 'decide', { key: 'k1', decision: 'drop' }, { status: (s) => ({ ...s, findings: { ...s.findings!, open: [] } }) })
    onPush(card(5, { entries: [entry] }))
    expect(taskStatus.get('shop').value?.findings?.open).toEqual([])
    expect(taskStatus.get('shop').value?.entries).toEqual([entry])
    // The engine applied it and says so on a line (an older Flow lists it there): the line carries no status, and
    // the one held is from before the click, so the click's result stays on top of it.
    onPush(card(6, { applied: [v.id] }))
    expect(taskStatus.overlays('shop')).toContain(v.id)
    expect(taskStatus.base('shop')?.findings?.open.map((f) => f.key)).toEqual(['k1'])
    // The status it built after the click lists it: the overlay goes, and the row never came back.
    base = { ...base, rev: 6, applied: [v.id], findings: { open: [] } } as unknown as TaskStatus
    onPush({ key: 'shop', machine: null, line: { type: 'stale', card: 'shop', rev: 6, what: ['status'] } })
    await taskStatus.refresh('shop')
    expect(taskStatus.overlays('shop')).not.toContain(v.id)
    expect(shown.every((n) => n === 0)).toBe(true)
  })

  it('lays a line over what the engine said, so a click that fails after it still goes back', async () => {
    const { onPush, taskStatus } = await load()
    const { runIntent } = await import('../../src/renderer/src/intent')
    let refuse: (a: object) => void = () => {}
    ;(window as unknown as { flow: { intent: unknown } }).flow.intent = (_c: string, b: { id: string }) =>
      new Promise((r) => (refuse = () => r({ id: b.id, state: 'failed', reason: { code: 'failed.engine' } })))
    taskStatus.seed('shop', structuredClone(base))
    runIntent('shop', 'decide', { key: 'k1', decision: 'drop' }, { line: true, status: (s) => ({ ...s, findings: { ...s.findings!, open: [] } }) })
    onPush(card(5, { entries: [entry] }))
    expect(taskStatus.get('shop').value?.findings?.open).toEqual([])
    refuse({})
    await new Promise((r) => setTimeout(r, 0))
    expect(taskStatus.get('shop').value?.findings?.open.map((f) => f.key)).toEqual(['k1'])
  })

  it('keeps the feed’s health per machine, from the watch and from what the feed says after; unknown is not healthy', async () => {
    const { feedHealthy, watchCard } = await load()
    expect(feedHealthy('build-box:shop')).toBe(false)
    let said: (s: FeedState) => void = () => {}
    const watched: string[] = []
    Object.assign((window as unknown as { flow: object }).flow, {
      onFeedState: (cb: (s: FeedState) => void) => ((said = cb), () => {}),
      onCardPush: () => () => {},
      feedWatch: async (key: string) => (watched.push(`+${key}`), { machine: 'build-box', healthy: true }),
      feedUnwatch: async (key: string) => void watched.push(`-${key}`)
    })
    const off = watchCard('build-box:shop')
    const again = watchCard('build-box:shop')
    await new Promise((r) => setTimeout(r, 0))
    expect(feedHealthy('build-box:shop')).toBe(true)
    expect(feedHealthy('shop')).toBe(false)
    said({ machine: 'build-box', healthy: false, why: 'dying' })
    expect(feedHealthy('build-box:shop')).toBe(false)
    off()
    again()
    expect(watched).toEqual(['+build-box:shop', '-build-box:shop'])
  })

  it('stays unhealthy where the machine’s Flow has no feed (an older one): the card polls', async () => {
    const { watchCard, feedHealthy } = await load()
    Object.assign((window as unknown as { flow: object }).flow, {
      onFeedState: () => () => {},
      onCardPush: () => () => {},
      feedWatch: async () => ({ machine: null, healthy: false, why: 'old' }),
      feedUnwatch: async () => {}
    })
    const off = watchCard('shop')
    await new Promise((r) => setTimeout(r, 0))
    expect(feedHealthy('shop')).toBe(false)
    expect(() => off()).not.toThrow()
  })
})
