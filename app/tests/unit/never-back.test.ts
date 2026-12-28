// What the person sees never goes back in time (design.md "Clicks answer at once", shared/resource.ts, renderer/src/
// intent.ts). A stand-in for Flow is driven through random orders of everything that can happen around a click: the
// click, Flow applying it, its answer, its refusal, a read that started before it landing after, a read after it, a
// pushed line, Flow building its status again. After every step, on every store the click shows on (the card's status,
// the comments on its PR, its read marks), each row's value is the one last shown or a newer one; the only step back is
// the one a refused request makes, once. Run against each Flow the app meets: one without an owner (the demo data, an
// older Flow), today's owner (a status lists the requests it shows), and an older owner (it lists every request
// applied to date on a status from before them, and on its pushed lines).
// Then the same for work a click starts (a test run): Flow says at once what runs, on its reads and its pushed lines,
// and shows it in the rest of the card's status only once that is built again.
import { afterEach, describe, expect, it } from 'vitest'
import type { IntentAnswer, IntentBody } from '../../src/shared/intent'
import type { TaskStatus } from '../../src/shared/types'

type Vals = Record<string, number>
type Mode = 'no owner' | 'owner' | 'older owner'
type StoreName = 'status' | 'address' | 'marks'
const STORES: StoreName[] = ['status', 'address', 'marks']
const ROWS = ['a', 'b', 'c']
const CARD = 'shop'

/** A small seeded generator: a failing order can be run again from its seed. */
function rng(seed: number) {
  let s = seed >>> 0
  return () => {
    s = (s + 0x6d2b79f5) >>> 0
    let t = s
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

interface Request {
  id: string
  row: string
  value: number
  /** The stores it shows on. */
  on: StoreName[]
  state: 'sent' | 'applied' | 'refused'
  answer: (a: IntentAnswer) => void
  answered: boolean
}

/** Flow, as the app meets it: what is true now, the status it built last, and the reads and requests on their way. */
class Engine {
  truth: Record<StoreName, Vals> = { status: {}, address: {}, marks: {} }
  rev = 1
  applied: string[] = []
  /** The status built last: what it showed, and the requests applied before it was built. */
  built = { vals: {} as Vals, applied: [] as string[], of: 0 }
  writes = 0
  requests: Request[] = []
  /** Reads on their way: each took its value when it started, and lands when the test says. */
  reads: { store: StoreName; land: () => void }[] = []

  constructor(readonly mode: Mode) {
    for (const store of STORES) for (const row of ROWS) this.truth[store][row] = 0
    this.build()
  }

  build() {
    this.built = { vals: { ...this.truth.status }, applied: [...this.applied], of: this.writes }
  }

  /** The card's status as a read that starts now takes it. */
  status(): TaskStatus {
    if (this.mode === 'no owner') return { phase: 'review', vals: { ...this.truth.status } } as unknown as TaskStatus
    const stale = this.built.of !== this.writes
    // Today's owner lists what the status shows; an older one, everything applied to date.
    const applied = this.mode === 'owner' && stale ? this.built.applied : this.applied
    return { phase: 'review', vals: { ...this.built.vals }, rev: this.rev, applied: [...applied], stale, entries: [], intents: [] } as unknown as TaskStatus
  }

  read<T>(store: StoreName, value: T): Promise<T> {
    return new Promise((done) => this.reads.push({ store, land: () => done(value) }))
  }

  apply(q: Request) {
    for (const store of q.on) this.truth[store][q.row] = q.value
    q.state = 'applied'
    this.applied.push(q.id)
    this.writes++
    this.rev++
  }
}

let engine: Engine

function install(mode: Mode) {
  engine = new Engine(mode)
  ;(globalThis as { window?: unknown }).window = {
    flow: {
      task: () => engine.read('status', engine.status()),
      address: () => engine.read('address', { ok: true, value: { vals: { ...engine.truth.address } } }),
      readMarks: () => engine.read('marks', { ok: true, value: { marks: {}, seen: {}, vals: { ...engine.truth.marks } } }),
      intent: (_card: string, b: IntentBody) => new Promise<IntentAnswer>((answer) => {
        const q = engine.requests.find((x) => x.id === b.id)!
        q.answer = answer
      }),
      cancelIntent: async () => ({ ok: true }),
      onCaughtUp: () => () => {}
    }
  }
}

const settle = async () => {
  for (let i = 0; i < 30; i++) await Promise.resolve()
}

afterEach(async () => {
  const { clearIntents } = await import('../../src/renderer/src/intent')
  const { address, readMarks, taskStatus } = await import('../../src/renderer/src/resources')
  const { resetPush } = await import('../../src/renderer/src/push')
  clearIntents()
  resetPush()
  for (const s of [taskStatus, address, readMarks]) s.clear()
})

async function run(mode: Mode, seed: number, steps: number) {
  install(mode)
  const { runIntent, intentsOf } = await import('../../src/renderer/src/intent')
  const { address, readMarks, taskStatus } = await import('../../src/renderer/src/resources')
  const { onPush } = await import('../../src/renderer/src/push')
  const stores = { status: taskStatus, address, marks: readMarks } as unknown as Record<StoreName, {
    get(k: string): { value: { vals: Vals } | undefined }
    listen(k: string, l: () => void): () => void
    refresh(k: string): Promise<void>
    overlays(k: string): string[]
  }>
  const rand = rng(seed)
  const pick = <T>(xs: T[]): T => xs[Math.floor(rand() * xs.length)]
  const log: string[] = []
  const wrong: string[] = []
  /** The request whose refusal is being shown now: the one step back allowed, once per store and row. */
  let refusing: Request | null = null
  const backs = new Map<string, number>()
  const last: Record<StoreName, Vals> = { status: {}, address: {}, marks: {} }
  let next = 0

  for (const name of STORES) {
    stores[name].listen(CARD, () => {
      const vals = stores[name].get(CARD).value?.vals
      if (!vals) return
      for (const row of ROWS) {
        const was = last[name][row] ?? 0
        if (vals[row] < was) {
          const key = `${refusing?.id}|${name}|${row}`
          const allowed = refusing !== null && refusing.row === row && refusing.on.includes(name) && !backs.has(key)
          if (allowed) backs.set(key, 1)
          else wrong.push(`${name} ${row}: ${was} -> ${vals[row]} after "${log[log.length - 1]}"`)
        }
        last[name][row] = vals[row]
      }
    })
  }
  // The card is open: each store has read once.
  for (const name of STORES) void stores[name].refresh(CARD)
  await settle()
  for (const r of engine.reads.splice(0)) r.land()
  await settle()

  const lay = (row: string, value: number) => <T,>(v: T): T => ({ ...(v as object), vals: { ...(v as unknown as { vals: Vals }).vals, [row]: value } }) as T
  const steppers: Record<string, () => boolean> = {
    click: () => {
      const row = pick(ROWS)
      const value = ++next
      const on: StoreName[] = ['status', ...(rand() < 0.4 ? ['address' as const] : []), ...(rand() < 0.4 ? ['marks' as const] : [])]
      const q: Request = { id: '', row, value, on, state: 'sent', answer: () => {}, answered: false }
      engine.requests.push(q)
      // The id is the app's own; the stand-in learns it as the request is sent.
      const sent = engine.requests.length - 1
      const kind = 'decide'
      const origIntent = (window as unknown as { flow: { intent: (c: string, b: IntentBody) => Promise<IntentAnswer> } }).flow.intent
      ;(window as unknown as { flow: { intent: unknown } }).flow.intent = (c: string, b: IntentBody) => {
        engine.requests[sent].id = b.id
        ;(window as unknown as { flow: { intent: unknown } }).flow.intent = origIntent
        return origIntent(c, b)
      }
      runIntent(CARD, kind, { key: row, decision: 'drop', value }, {
        target: `${row}:${value}`, line: true, status: lay(row, value),
        ...(on.includes('address') ? { address: lay(row, value) } : {}), ...(on.includes('marks') ? { marks: lay(row, value) } : {})
      })
      log.push(`click ${row}=${value} on ${on.join('+')}`)
      return true
    },
    apply: () => {
      // Flow does a card's requests in the order they were made.
      const q = engine.requests.find((x) => x.state === 'sent')
      if (!q) return false
      engine.apply(q)
      log.push(`applied ${q.row}=${q.value}`)
      return true
    },
    answer: () => {
      const q = pick(engine.requests.filter((x) => x.state === 'applied' && !x.answered))
      if (!q) return false
      q.answered = true
      q.answer({ id: q.id, state: 'done', ...(engine.mode === 'no owner' ? {} : { rev: engine.rev }) })
      log.push(`answered ${q.row}=${q.value}`)
      return true
    },
    refuse: () => {
      const q = engine.requests.find((x) => x.state === 'sent')
      if (!q || rand() < 0.5) return false
      q.state = 'refused'
      q.answered = true
      refusing = q
      q.answer({ id: q.id, state: 'failed', reason: { code: 'failed.engine' } })
      log.push(`refused ${q.row}=${q.value}`)
      return true
    },
    read: () => {
      // A poll starts: it takes its value now, and lands later.
      const name = pick(STORES)
      void stores[name].refresh(CARD)
      log.push(`read of ${name} starts`)
      return true
    },
    land: () => {
      const r = engine.reads.shift()
      if (!r) return false
      r.land()
      log.push(`read of ${r.store} lands`)
      return true
    },
    push: () => {
      if (engine.mode === 'no owner') return false
      engine.rev++
      onPush({ key: CARD, machine: null, line: { type: 'card', card: CARD, rev: engine.rev,
        sections: { entries: [], intents: [], ...(engine.mode === 'older owner' ? { applied: [...engine.applied] } : {}) } } })
      log.push('a card line')
      return true
    },
    build: () => {
      if (engine.mode === 'no owner' || engine.built.of === engine.writes) return false
      engine.build()
      engine.rev++
      onPush({ key: CARD, machine: null, line: { type: 'stale', card: CARD, rev: engine.rev, what: ['status'] } })
      log.push('status built again')
      return true
    }
  }
  const names = Object.keys(steppers)
  for (let i = 0; i < steps; i++) {
    refusing = null
    if (steppers[pick(names)]()) await settle()
  }
  // Everything on its way arrives: requests applied and answered, the status built, reads landed.
  for (let i = 0; i < 200 && (engine.requests.some((q) => !q.answered) || engine.reads.length || engine.built.of !== engine.writes || intentsOf(CARD).some((v) => v.phase !== 'failed')); i++) {
    refusing = null
    if (!(steppers.apply() || steppers.answer() || steppers.build() || steppers.land())) for (const name of STORES) void stores[name].refresh(CARD)
    await settle()
  }
  const shown = Object.fromEntries(STORES.map((name) => [name, stores[name].get(CARD).value?.vals]))
  const left = STORES.flatMap((name) => stores[name].overlays(CARD))
  return { wrong, log, shown, truth: engine.truth, left, backs: backs.size, refused: engine.requests.filter((q) => q.state === 'refused').length }
}

describe('what the person sees never goes back in time', () => {
  for (const mode of ['no owner', 'owner', 'older owner'] as Mode[]) {
    it(`whatever order clicks, answers, reads, pushes and refusals come in, on Flow with ${mode}`, async () => {
      let refused = 0
      let backs = 0
      for (let seed = 1; seed <= 150; seed++) {
        const r = await run(mode, seed, 60)
        expect(r.wrong, `seed ${seed}:\n${r.log.join('\n')}`).toEqual([])
        // Once everything has arrived, what shows is what Flow has, and no click's own result is left laid over it.
        expect(r.shown, `seed ${seed}`).toEqual(r.truth)
        expect(r.left, `seed ${seed}`).toEqual([])
        refused += r.refused
        backs += r.backs
        const { clearIntents } = await import('../../src/renderer/src/intent')
        const { address, readMarks, taskStatus } = await import('../../src/renderer/src/resources')
        clearIntents()
        for (const s of [taskStatus, address, readMarks]) s.clear()
      }
      // The orders did refuse requests, and a refusal did step back: the rule is tested, not skipped.
      expect(refused).toBeGreaterThan(50)
      expect(backs).toBeGreaterThan(20)
    }, 60_000)
  }
})

/** Flow with one test run a click asks for: what runs and what waits are always said as they are now; `going` and `ran`
 * (the runs that ended) are in the status it built last. */
class Runs {
  truth = { going: false, ran: 0 }
  built = { ...this.truth, applied: [] as string[], of: 0 }
  writes = 0
  rev = 1
  applied: string[] = []
  now: { id: string; state: 'saved' | 'running' } | null = null
  reads: (() => void)[] = []
  answers: (() => void)[] = []

  constructor(readonly mode: Exclude<Mode, 'no owner'>) {}

  live() {
    const n = this.now
    return { entries: n?.state === 'running' ? [{ id: `w-${n.id}`, what: { code: 'running.test' }, intent: n.id }] : [],
      intents: n ? [{ id: n.id, kind: 'test.again' as const, state: n.state }] : [] }
  }

  status(): TaskStatus {
    const stale = this.built.of !== this.writes
    const applied = this.mode === 'owner' && stale ? this.built.applied : this.applied
    const { going, ran } = this.built
    return { phase: 'review', going, ran, rev: this.rev, applied: [...applied], stale, ...this.live() } as unknown as TaskStatus
  }
}

/** Presses Test again over and over while Flow does everything around it in a random order: the states its row showed
 * that are from before one already shown. */
async function runs(mode: Exclude<Mode, 'no owner'>, seed: number, steps: number) {
  const flow = new Runs(mode)
  const rand = rng(seed)
  ;(globalThis as { window?: unknown }).window = {
    flow: {
      task: () => { const value = flow.status(); return new Promise((done) => flow.reads.push(() => done(value))) },
      intent: (_card: string, b: IntentBody) => new Promise<IntentAnswer>((answer) => {
        const state = rand() < 0.5 ? 'saved' as const : 'started' as const
        flow.now = { id: b.id, state: state === 'saved' ? 'saved' : 'running' }
        if (state === 'started') (flow.truth.going = true, flow.writes++)
        const rev = ++flow.rev
        flow.answers.push(() => answer({ id: b.id, state, rev }))
      }),
      onCaughtUp: () => () => {}
    }
  }
  const { runIntent, intentsOf } = await import('../../src/renderer/src/intent')
  const { taskStatus } = await import('../../src/renderer/src/resources')
  const { onPush } = await import('../../src/renderer/src/push')
  const log: string[] = []
  const wrong: string[] = []
  let last = 0
  let clicks = 0
  // The row: how many runs ended, and between two of them whether one is asked for or going on.
  const look = () => {
    const s = taskStatus.get(CARD).value as unknown as { going: boolean; ran: number } | undefined
    if (!s) return
    const at = s.ran * 2 + (s.going || intentsOf(CARD).some((v) => v.phase !== 'failed') ? 1 : 0)
    if (at < last) wrong.push(`${last} -> ${at} after "${log[log.length - 1]}"`)
    last = Math.max(last, at)
  }
  const line = (l: { type: 'card'; sections: object } | { type: 'stale'; what: 'status'[] }) =>
    onPush({ key: CARD, machine: null, line: { ...l, card: CARD, rev: ++flow.rev } as Parameters<typeof onPush>[0]['line'] })
  const steppers: Record<string, () => boolean> = {
    click: () => {
      if (flow.now || flow.answers.length || last % 2 || flow.built.of !== flow.writes) return false
      runIntent(CARD, 'test.again', {}, { line: true })
      clicks++
      log.push('click')
      return true
    },
    answer: () => (flow.answers.length ? (flow.answers.shift()!(), log.push('answered'), true) : false),
    drain: () => {
      if (flow.now?.state !== 'saved' || flow.answers.length) return false
      flow.now.state = 'running'
      flow.truth.going = true
      flow.writes++
      flow.rev++
      log.push('the saved one starts')
      return true
    },
    // A run takes longer than Flow takes to build the status that shows it, and the app to read that.
    end: () => {
      if (flow.now?.state !== 'running' || !flow.built.going || !(taskStatus.base(CARD) as unknown as { going: boolean }).going) return false
      flow.truth = { going: false, ran: flow.truth.ran + 1 }
      flow.applied.push(flow.now.id)
      flow.now = null
      flow.writes++
      flow.rev++
      log.push('the run ends')
      return true
    },
    build: () => {
      if (flow.built.of === flow.writes) return false
      flow.built = { ...flow.truth, applied: [...flow.applied], of: flow.writes }
      log.push('status built again')
      line({ type: 'stale', what: ['status'] })
      return true
    },
    push: () => (log.push('a card line'), line({ type: 'card', sections: flow.live() }), true),
    read: () => (log.push('a read starts'), void taskStatus.refresh(CARD), true),
    land: () => (flow.reads.length ? (log.push('a read lands'), flow.reads.shift()!(), true) : false)
  }
  void taskStatus.refresh(CARD)
  await settle()
  steppers.land()
  await settle()
  const offs = [taskStatus.listen(CARD, look), taskStatus.listenBase(CARD, look)]
  const names = Object.keys(steppers)
  for (let i = 0; i < steps; i++) {
    if (steppers[names[Math.floor(rand() * names.length)]]()) await settle()
    look()
  }
  offs.forEach((off) => off())
  return { wrong, log, clicks, ran: flow.truth.ran }
}

describe('a run a click starts', () => {
  for (const mode of ['owner', 'older owner'] as const) {
    it(`shows from the click until it ends, whatever order Flow says so in, on Flow with ${mode}`, async () => {
      let ran = 0
      for (let seed = 1; seed <= 150; seed++) {
        const r = await runs(mode, seed, 120)
        expect(r.wrong, `seed ${seed}:\n${r.log.join('\n')}`).toEqual([])
        ran += r.ran
        const { clearIntents } = await import('../../src/renderer/src/intent')
        const { taskStatus } = await import('../../src/renderer/src/resources')
        clearIntents()
        taskStatus.clear()
      }
      // The orders did take runs from the click to their end.
      expect(ran).toBeGreaterThan(150)
    }, 60_000)
  }
})
