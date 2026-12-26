// The dock of minimized conversations (design.md section 19, "Minimize and reopen"): one for the whole app, a chip per
// thread minimized on any page, the newest first; a chip reopens its thread at its own page's host and leaves the
// dock; × closes it; it is kept across a restart; chips whose card or machine is gone, or whose thread has nothing
// said, are dropped; and a row that cannot hold them all shows what fits and "+n more". Invented demo data only.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { answersIn, chipWords, dock, DOCK_MAX, fitting, lastDocked, pruned, readAsked, readDock, sameHost, seen, undock, unread, writeDock, CHIP, type Asked, type AskPlace, type DockThread } from '../../src/shared/askdock'
import type { MachineEntry } from '../../src/shared/machines'
import type { ChatTurn } from '../../src/shared/chat'

const decisions: AskPlace = { view: 'card', name: 'shop-export', tab: 'decisions', label: 'Decisions' }
const behaviour: AskPlace = { ...decisions, tab: 'behaviour', label: 'Behavior' }
const next: AskPlace = { view: 'card', name: 'shop-export', part: 'next', label: 'Next' }
const thisMac: AskPlace = { view: 'machine', name: 'local', label: 'This Mac' }

const thread = (key: string, place: AskPlace = decisions, text = `About ${key}`): DockThread => ({
  ask: { key, task: place.name ?? '@repair', quote: { text, where: place.label, about: null, item: null } },
  place,
  seen: null
})

const turn = (state: ChatTurn['state']): ChatTurn => ({ id: state, user: null, steps: [], notes: [], state, startedAt: null, endedAt: null, durationMs: null })

describe('the dock', () => {
  it('takes a minimized thread first, once, and ⌘. reopens the newest', () => {
    let list = dock([], thread('shop-export/plan:Q1'))
    list = dock(list, thread('ask:abc123'))
    expect(list.map((t) => t.ask.key)).toEqual(['ask:abc123', 'shop-export/plan:Q1'])
    // Minimized again (reopened and put back): first again, never twice.
    list = dock(list, thread('shop-export/plan:Q1'))
    expect(list.map((t) => t.ask.key)).toEqual(['shop-export/plan:Q1', 'ask:abc123'])
    expect(lastDocked(list)?.ask.key).toBe('shop-export/plan:Q1')
    expect(lastDocked([])).toBeNull()
  })

  it('keeps at most DOCK_MAX chips, the oldest going first', () => {
    let list: DockThread[] = []
    for (let i = 0; i < DOCK_MAX + 3; i++) list = dock(list, thread(`ask:t${i}`))
    expect(list).toHaveLength(DOCK_MAX)
    expect(list[0].ask.key).toBe(`ask:t${DOCK_MAX + 2}`)
    expect(list.some((t) => t.ask.key === 'ask:t0')).toBe(false)
  })

  it('lets a thread go when it is opened again or closed, and is the same list when it was not there', () => {
    const list = [thread('ask:one'), thread('ask:two')]
    expect(undock(list, 'ask:one').map((t) => t.ask.key)).toEqual(['ask:two'])
    expect(undock(list, 'ask:none')).toBe(list)
  })

  it('remembers the answers a chip first read, and says there is a new reply once Flow answered since', () => {
    let list = [thread('ask:one')]
    expect(unread(list[0], 3)).toBe(false)
    list = seen(list, 'ask:one', 2)
    expect(list[0].seen).toBe(2)
    // Read once: a later read does not move it.
    expect(seen(list, 'ask:one', 5)).toBe(list)
    expect(unread(list[0], 2)).toBe(false)
    expect(unread(list[0], 3)).toBe(true)
    // A turn still running is not an answer yet; a stopped or failed one is.
    expect(answersIn([turn('done'), turn('failed'), turn('stopped'), turn('running')])).toBe(3)
  })

  it('names a chip by its conversation, else by the words it quotes, plainly', () => {
    expect(chipWords(thread('ask:one', decisions, 'Exports use **CSV**,\n  not XLSX').ask)).toBe('Exports use CSV, not XLSX')
    const repair = { ...thread('repair:this', thisMac).ask, conversation: { session: 'repair', label: 'Repair This Mac' } }
    expect(chipWords(repair)).toBe('Repair This Mac')
    expect(chipWords({ ...repair, conversation: { session: 'repair', label: 'Fixing: the app didn’t start', title: 'Fixing: the app didn’t start' } }))
      .toBe('Fixing: the app didn’t start')
  })

  it('goes back to the host it came from: the same page and part, whatever tab that host shows now', () => {
    expect(sameHost(decisions, behaviour)).toBe(true)
    expect(sameHost(decisions, next)).toBe(false)
    expect(sameHost(decisions, { ...decisions, name: 'shop-import' })).toBe(false)
    expect(sameHost({ view: 'review', name: 'shop-export', tab: 'decisions' }, decisions)).toBe(false)
  })
})

describe('kept across a restart', () => {
  it('reads back what it wrote', () => {
    const list = seen(dock(dock([], thread('ask:one')), { ...thread('repair:this', thisMac), ask: { ...thread('repair:this', thisMac).ask, conversation: { session: 'repair', label: 'Repair This Mac' } } }), 'ask:one', 1)
    expect(readDock(writeDock(list))).toEqual(list)
  })

  it('reads nothing from nothing, junk, or another version, and drops only the threads that are not well formed', () => {
    expect(readDock(null)).toEqual([])
    expect(readDock('not json')).toEqual([])
    expect(readDock(JSON.stringify({ v: 2, threads: [thread('ask:one')] }))).toEqual([])
    const good = thread('ask:one')
    const raw = JSON.stringify({ v: 1, threads: [good, null, { ask: { key: 'ask:two' } }, { ...thread('ask:three'), place: { view: 'elsewhere', name: null, label: 'x' } },
      { ...thread('ask:four'), seen: 'two' }, good] })
    expect(readDock(raw)).toEqual([good])
  })
})

describe('a conversation’s place, handed from a window to the notifications', () => {
  it('is read whole, or not at all', () => {
    const asked: Asked = { ask: thread('ask:one').ask, place: decisions, row: true }
    expect(readAsked(asked)).toEqual(asked)
    for (const bad of [null, undefined, 'ask:one', {}, { ask: asked.ask }, { ...asked, ask: { ...asked.ask, quote: null } }, { ...asked, place: { ...decisions, view: 'elsewhere' } },
      { ...asked, place: { ...decisions, name: null } }]) expect(readAsked(bad)).toBeNull()
  })
})

describe('pruned', () => {
  const list = [thread('ask:one'), thread('ask:two', { ...decisions, name: 'shop-gone' }), thread('repair:this', thisMac),
    thread('repair:build-box', { view: 'machine', name: 'build-box', label: 'build-box' }), thread('repair:list', { view: 'machine', name: null, label: 'Machines' })]

  const cards = (...names: string[]) => names.map((name) => ({ name }))
  const machine = (id: string, answers: boolean): MachineEntry => ({ id, host: id === 'local' ? null : id, name: id, this: id === 'local', source: 'added',
    reachable: answers, latency_ms: null, error: null, doctor: null, capacity: answers ? ({} as MachineEntry['capacity']) : null })

  it('drops a chip whose card is no longer on the boards, or whose machine Flow no longer lists', () => {
    expect(pruned(list, { cards: cards('shop-export'), machines: [machine('local', true)] }).map((t) => t.ask.key)).toEqual(['ask:one', 'repair:this', 'repair:list'])
  })

  it('keeps every chip while the boards or the machines are not read yet, and is the same list when nothing is gone', () => {
    expect(pruned(list, {})).toBe(list)
    expect(pruned(list, { cards: cards('shop-export') })).toBe(list)
    expect(pruned(list, { cards: cards('shop-export', 'shop-gone'), machines: [machine('local', true), machine('build-box', true)] })).toBe(list)
  })

  it('keeps the cards’ chips while a machine does not answer: its cards may be missing from the boards', () => {
    const away = [machine('local', true), machine('build-box', false)]
    expect(pruned(list, { cards: cards('shop-export'), machines: away })).toBe(list)
  })
})

describe('one row', () => {
  const per = CHIP.width + CHIP.gap

  it('shows every chip that fits, and leaves room for "+n more" only when some do not', () => {
    expect(fitting(0, 600)).toBe(0)
    expect(fitting(3, 3 * per - CHIP.gap)).toBe(3)
    expect(fitting(4, 3 * per - CHIP.gap)).toBe(Math.floor((3 * per - CHIP.gap - CHIP.more) / per))
    expect(fitting(10, 1000)).toBe(Math.floor((1000 - CHIP.more) / per))
    // Too narrow for any chip: "n conversations" alone.
    expect(fitting(2, 120)).toBe(0)
  })
})

describe('the store', () => {
  let saved: Record<string, string>
  const transcript = vi.fn(async (_task: string, _session: string): Promise<unknown[]> => [])
  beforeEach(() => {
    saved = {}
    vi.stubGlobal('localStorage', { getItem: (k: string) => saved[k] ?? null, setItem: (k: string, v: string) => void (saved[k] = v), removeItem: (k: string) => void delete saved[k] })
    vi.doMock('../../src/renderer/src/api', () => ({ flow: () => ({ transcript }) }))
    vi.resetModules()
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.doUnmock('../../src/renderer/src/api')
    transcript.mockReset()
  })
  const load = async () => (await import('../../src/renderer/src/components/ask-dock')).askDock

  it('a chip clicked waits for its own host, which takes it off the dock; × runs what closing does', async () => {
    const dockStore = await load()
    const ended = vi.fn()
    dockStore.minimize(thread('repair:this', thisMac), ended)
    dockStore.minimize(thread('shop-export/plan:Q1'))
    expect(dockStore.reopen('ask:none')).toBeNull()
    expect(dockStore.reopen('shop-export/plan:Q1')?.place).toEqual(decisions)
    // Another page's host, or the card's Next panel, does not take it; the tabs' host does, on any tab.
    expect(dockStore.claim(thisMac)).toBeNull()
    expect(dockStore.claim(next)).toBeNull()
    expect(dockStore.claim(behaviour)?.ask.key).toBe('shop-export/plan:Q1')
    expect(dockStore.claim(behaviour)).toBeNull()
    dockStore.take('shop-export/plan:Q1')
    dockStore.close('repair:this')
    expect(ended).toHaveBeenCalledOnce()
    expect(JSON.parse(saved['flow.askDock']).threads).toEqual([])
  })

  it('a click its host never takes runs out', async () => {
    const dockStore = await load()
    dockStore.minimize(thread('ask:one'))
    vi.useFakeTimers()
    try {
      dockStore.reopen('ask:one')
      vi.advanceTimersByTime(31_000)
      expect(dockStore.claim(decisions)).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })

  it('a notification’s conversation opens where it was asked, on the dock or not, once', async () => {
    const dockStore = await load()
    const asked: Asked = { ask: thread('ask:one').ask, place: decisions }
    // Not on the dock: closed, or this is a new window.
    dockStore.show(asked)
    expect(dockStore.claim(thisMac)).toBeNull()
    expect(dockStore.claim(behaviour)).toEqual(asked)
    expect(dockStore.claim(behaviour)).toBeNull()
  })

  it('what waits for a page the person left, or was closed meanwhile, opens nowhere', async () => {
    const dockStore = await load()
    const asked: Asked = { ask: thread('ask:one').ask, place: decisions }
    dockStore.show(asked)
    // Its own page, still loading: it goes on waiting.
    dockStore.left({ view: 'card', name: 'shop-export' })
    dockStore.left(null)
    expect(dockStore.claim(decisions)).toBeNull()
    dockStore.minimize(thread('ask:one'))
    dockStore.reopen('ask:one')
    dockStore.close('ask:one')
    expect(dockStore.claim(decisions)).toBeNull()
  })

  it('knows where each conversation was last asked, by its card and session, and which panel is open', async () => {
    const dockStore = await load()
    const asked: Asked = { ask: thread('ask:one').ask, place: decisions }
    dockStore.asked(asked)
    expect(dockStore.askedAt('shop-export', 'thread:ask:one')).toEqual(asked)
    expect(dockStore.askedAt('shop-import', 'thread:ask:one')).toBeNull()
    expect(dockStore.askedAt('shop-export', 'plan')).toBeNull()
    dockStore.asked({ ...asked, place: behaviour })
    expect(dockStore.askedAt('shop-export', 'thread:ask:one')?.place).toEqual(behaviour)
    const [host, other] = [{}, {}]
    expect(dockStore.showing('ask:one')).toBe(false)
    dockStore.front(host, 'ask:one')
    expect([dockStore.showing('ask:one'), dockStore.showing('ask:two')]).toEqual([true, false])
    // The same host at another thread, then another host's panel taking over.
    dockStore.front(host, 'ask:two')
    expect([dockStore.showing('ask:one'), dockStore.showing('ask:two')]).toEqual([false, true])
    dockStore.front(other, 'ask:three')
    dockStore.back(host)
    expect(dockStore.showing('ask:three')).toBe(true)
    dockStore.back(other)
    expect(dockStore.showing('ask:three')).toBe(false)
  })

  it('is there again after a restart, less a thread with nothing said in it; one Flow cannot read now stays', async () => {
    const before = await load()
    before.minimize(thread('ask:said'))
    before.minimize(thread('ask:empty'))
    before.minimize(thread('ask:unreachable'))
    vi.resetModules()
    const after = await load()
    transcript.mockImplementation(async (_task, session) => {
      if (session === 'thread:ask:unreachable') throw new Error('Flow is not answering')
      return session === 'thread:ask:said' ? [{ type: 'user' }] : []
    })
    after.verify()
    await vi.waitFor(() => expect(JSON.parse(saved['flow.askDock']).threads.map((t: DockThread) => t.ask.key)).toEqual(['ask:unreachable', 'ask:said']))
    // Checked once a launch.
    after.verify()
    expect(transcript).toHaveBeenCalledTimes(3)
  })
})
