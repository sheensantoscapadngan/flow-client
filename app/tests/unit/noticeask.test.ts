// Whether the person lets Flow notify them (main/noticeask.ts, design.md "Notifications"), in the app's own wiring
// (main/noticewire.ts) on a fake clock, with the notifier that only records and settings kept in memory: Flow asks
// before anything touches macOS's notifications, what macOS makes of the answer, and Not now for good. One view is
// what every window's bar and Settings read. Linux is as it was.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AGAIN_MS } from '../../src/main/noticeask'
import { BURST_MS, SETTLE_MS } from '../../src/main/notices'
import type { RecordingNotifier } from '../../src/main/notifier'
import { NOTICE_DEFAULTS, noticeClicked, type NoticeSettings, type NoticeView } from '@shared/notice'
import type { TaskSummary } from '@shared/types'

const electron = vi.hoisted(() => ({ handles: new Map<string, (...a: unknown[]) => unknown>(), on: new Map<string, () => void>(), sent: [] as [string, unknown][], opened: [] as string[] }))
vi.mock('electron', () => {
  const win = { isDestroyed: () => false, webContents: { send: (c: string, v: unknown) => void electron.sent.push([c, v]) } }
  return {
    app: { on: (e: string, f: () => void) => void electron.on.set(e, f), setBadgeCount: () => {} },
    // Two windows, neither with the keyboard.
    BrowserWindow: { getAllWindows: () => [win, win], getFocusedWindow: () => null },
    ipcMain: { handle: (c: string, f: () => unknown) => void electron.handles.set(c, f), on: () => {} },
    shell: { openExternal: (u: string) => void electron.opened.push(u) },
    Notification: class {
      constructor() {
        throw new Error('A test never makes a real notification.')
      }
    }
  }
})
const { wireNotices } = await import('../../src/main/noticewire')

const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
const on = (os: 'darwin' | 'linux') => Object.defineProperty(process, 'platform', { ...platform, value: os })
beforeEach(() => vi.useFakeTimers())
afterEach(() => {
  electron.on.get('before-quit')?.()
  Object.defineProperty(process, 'platform', platform)
  vi.useRealTimers()
})

const card = (name: string, over: Partial<TaskSummary> = {}): TaskSummary => ({
  name, kind: 'build', pr: null, title: `About ${name}`, branch: name, worktree: '', phase: 'building', needsYou: 0, running: false, progress: 0, ...over
})
const working = (name: string) => card(name, { running: true })
const waits = (name: string) => card(name, { needsYou: 1, phase: 'needs_you', next: { action: 'needs-you', why: '', state: 'needs_you' } })

/** The app from its start, with what it kept before; `setUp` false: this computer's setup isn't done. */
async function start(o: { kept?: unknown; os?: 'darwin' | 'linux'; cards?: TaskSummary[]; setUp?: boolean } = {}) {
  const os = o.os ?? 'darwin'
  on(os)
  electron.sent.length = 0
  const disk = { kept: o.kept }
  const wired = wireNotices({
    record: true, watch: true, asks: os === 'darwin', machines: () => [], openWindow: () => {}, aside: () => false, watching: () => false,
    // Its cards come as a window lists them.
    ds: async () => { throw new Error('Not here.') },
    feed: { watch: (key) => ({ key, healthy: true }) as never, unwatch: () => {}, onPush: () => () => {}, onState: () => () => {} },
    settings: { read: () => disk.kept, write: (s) => void (disk.kept = JSON.parse(JSON.stringify(s))) }
  })
  const notifier = (globalThis as unknown as { __flowNotified: RecordingNotifier }).__flowNotified
  if (o.setUp !== false) wired.setUp(true)
  const call = <T,>(channel: string, ...a: unknown[]) => electron.handles.get(channel)!({}, ...a) as T
  const a = {
    disk, notifier, setUp: wired.setUp,
    list: (cards: TaskSummary[]) => wired.windowListed(cards, Date.now()),
    view: () => call<NoticeView>('notices'),
    set: (patch: Partial<NoticeSettings>) => call<NoticeView>('set-notices', patch),
    test: () => call<Promise<NoticeView>>('notices-test'),
    back: () => electron.on.get('browser-window-focus')!(),
    pass: (ms: number) => vi.advanceTimersByTimeAsync(ms),
    /** Something to tell, all the way: Flow replied in the card's chat, with no window in front. */
    async tell() {
      await wired.turn('cart', 'plan', null).end(true)
      await a.pass(SETTLE_MS + BURST_MS)
    },
    touched: () => notifier.prepared + notifier.tried
  }
  a.list(o.cards ?? [working('cart')])
  await a.pass(0)
  return a
}
const MINUTE = AGAIN_MS.reduce((n, ms) => n + ms, 0)
const answered = { on: true, sound: true, cards: true, prs: true, chats: true }

describe('Flow asks before macOS does', () => {
  it('nothing touches macOS’s notifications until the person answered, whatever happens; the icon says how many', async () => {
    const a = await start()
    a.list([waits('cart'), waits('export')])
    await a.pass(60_000)
    a.list([working('cart'), waits('export')])
    await a.pass(60_000)
    a.back()
    await a.tell()
    await a.test()
    expect(a.touched()).toBe(0)
    expect(a.notifier.count).toBe(1)
    // Settings' switch says so too.
    expect(a.view().settings.on).toBeNull()
  })

  it('asks once something needs the person and this computer is set up, and goes on asking until answered', async () => {
    const a = await start({ setUp: false })
    expect(a.view().bar).toBeNull()
    a.list([waits('cart')])
    expect(a.view().bar).toBeNull()
    a.setUp(true)
    expect(a.view().bar).toBe('ask')
    // Every window heard.
    expect(electron.sent.filter(([c, v]) => c === 'notices-changed' && (v as NoticeView).bar === 'ask')).toHaveLength(2)
    a.list([working('cart')])
    expect(a.view().bar).toBe('ask')

    const b = await start()
    expect(b.view().bar).toBeNull()
    b.list([waits('cart')])
    expect(b.view().bar).toBe('ask')
  })

  it('Turn on: macOS asks now and the confirmation is sent; the switch is on, and the card that waited is not told', async () => {
    const a = await start({ cards: [waits('cart')] })
    const v = a.set({ on: true })
    expect(a.notifier.sent.map((s) => s.title)).toEqual(['Flow can notify you'])
    expect(v).toMatchObject({ settings: { on: true }, held: null, bar: null })
    expect(a.disk.kept).toEqual({ ...answered, macAnswered: true })
    a.list([waits('cart')])
    await a.pass(60_000)
    expect(a.notifier.sent).toHaveLength(1)
  })

  it('Not now is no: the switch is off, the icon clear, and it never asks again, after a restart too', async () => {
    const a = await start({ cards: [waits('cart')] })
    expect(a.set({ on: false })).toMatchObject({ settings: { on: false }, bar: null })
    expect(a.notifier.count).toBe(0)
    const b = await start({ kept: a.disk.kept, cards: [waits('cart'), waits('export')] })
    await b.pass(60_000)
    b.back()
    expect(b.view()).toMatchObject({ settings: { on: false }, held: null, bar: null })
    expect(b.touched()).toBe(0)
  })

  it('who moved any switch before there was a question answered already, either way', async () => {
    const yes = await start({ kept: { ...answered, sound: false }, cards: [waits('cart')] })
    expect(yes.view()).toMatchObject({ settings: { on: true, sound: false }, bar: null })
    expect(yes.notifier.prepared).toBeGreaterThan(0)
    const no = await start({ kept: { ...answered, on: false }, cards: [waits('cart')] })
    expect(no.view()).toMatchObject({ settings: { on: false }, bar: null })
  })
})

describe('while macOS is asking', () => {
  it('the bar says so, and goes by itself once the confirmation gets through; not answered is never blocked at once', async () => {
    const a = await start({ cards: [waits('cart')] })
    a.notifier.asking = true
    expect(a.set({ on: true })).toMatchObject({ settings: { on: true }, health: 'dropped', held: 'asking', bar: 'asking' })
    await a.pass(AGAIN_MS[0] + AGAIN_MS[1])
    expect(a.view().bar).toBe('asking')
    a.notifier.asking = false
    await a.pass(AGAIN_MS[2])
    expect(a.view()).toMatchObject({ held: null, bar: null })
    expect((electron.sent.at(-1)![1] as NoticeView).bar).toBeNull()
    // One, and none after it.
    await a.pass(10 * MINUTE)
    expect(a.notifier.sent.map((s) => s.id)).toEqual(['test'])
  })

  it('it is sent again a few times only, then the bar says blocked; coming back to Flow sends one more', async () => {
    const a = await start({ cards: [waits('cart')] })
    a.notifier.asking = true
    a.set({ on: true })
    await a.pass(MINUTE - 100)
    expect(a.view().bar).toBe('asking')
    await a.pass(200)
    expect(a.view()).toMatchObject({ held: 'blocked', bar: 'blocked' })
    const tried = a.notifier.tried
    expect(tried).toBe(AGAIN_MS.length)
    await a.pass(60 * MINUTE)
    expect(a.notifier.tried).toBe(tried)
    a.back()
    expect(a.notifier.tried).toBe(tried + 1)
    expect(a.view().bar).toBe('blocked')
    a.notifier.asking = false
    a.back()
    expect(a.view().bar).toBeNull()
    a.back()
    expect(a.notifier.tried).toBe(tried + 2)
  })

  it('they say no to macOS: blocked at the next one', async () => {
    const a = await start({ cards: [waits('cart')] })
    a.notifier.asking = true
    a.set({ on: true })
    a.notifier.refuse = true
    await a.pass(AGAIN_MS[0])
    expect(a.view().bar).toBe('blocked')
  })

  it('switched off meanwhile, nothing more is sent', async () => {
    const a = await start({ cards: [waits('cart')] })
    a.notifier.asking = true
    a.set({ on: true })
    a.set({ on: false })
    const tried = a.notifier.tried
    await a.pass(2 * MINUTE)
    a.back()
    expect(a.notifier.tried).toBe(tried)
    expect(a.view()).toMatchObject({ held: null, bar: null })
  })
})

describe('when macOS doesn’t let them through', () => {
  /** Notifications on since before, as macOS has it now. */
  async function since(kept: unknown, how: 'refuse' | 'asking') {
    const a = await start({ kept })
    a.notifier[how] = true
    return a
  }

  it('one refused at Turn on says so at once, and one that gets through later takes it away', async () => {
    const a = await start({ cards: [waits('cart')] })
    a.notifier.refuse = true
    expect(a.set({ on: true })).toMatchObject({ held: 'blocked', bar: 'blocked' })
    // Nothing is sent by the clock: only coming back tries again.
    await a.pass(10 * MINUTE)
    expect(a.notifier.tried).toBe(1)
    a.notifier.refuse = false
    a.back()
    expect(a.view()).toMatchObject({ held: null, bar: null })
    expect(a.notifier.sent.map((s) => s.title)).toEqual(['Flow can notify you'])
  })

  it('any later one refused says so, for who had them on', async () => {
    const a = await since(answered, 'refuse')
    expect(a.view().bar).toBeNull()
    await a.tell()
    expect(a.view()).toMatchObject({ held: 'blocked', bar: 'blocked' })
  })

  it('a later one macOS dropped, its question never answered, asks for the answer', async () => {
    const a = await since(answered, 'asking')
    await a.tell()
    expect(a.view().bar).toBe('asking')
    await a.pass(MINUTE)
    expect(a.view().bar).toBe('blocked')
  })

  it('Not now is for good, after a restart too; Settings still says it, and switching it on again themselves asks anew', async () => {
    const a = await since(answered, 'refuse')
    await a.tell()
    expect(a.set({ hushed: true })).toMatchObject({ settings: { on: true }, held: 'blocked', bar: null })
    const tried = a.notifier.tried
    a.back()
    await a.pass(10 * MINUTE)
    expect(a.notifier.tried).toBe(tried)

    for (const how of ['refuse', 'asking'] as const) {
      const b = await since(a.disk.kept, how)
      await b.tell()
      expect(b.view(), how).toMatchObject({ held: 'blocked', bar: null })
      b.back()
      await b.pass(10 * MINUTE)
      expect(b.notifier.tried, how).toBe(1)
    }

    const c = await since(a.disk.kept, 'refuse')
    c.set({ sound: false })
    expect(c.disk.kept).toMatchObject({ hushed: true })
    c.set({ on: false })
    expect(c.set({ on: true })).toMatchObject({ held: 'blocked', bar: 'blocked' })
    expect(c.disk.kept).toEqual({ ...answered, sound: false, macAnswered: true })
  })

  it('that macOS’s question was answered is kept once one got through or was refused, not while macOS drops them', async () => {
    const a = await since(answered, 'asking')
    await a.tell()
    await a.pass(MINUTE)
    expect(a.disk.kept).toEqual(answered)
    a.notifier.asking = false
    a.notifier.refuse = true
    a.back()
    expect(a.disk.kept).toEqual({ ...answered, macAnswered: true })
    // The switches moved after keep it.
    a.set({ on: false })
    a.set({ on: true })
    expect(a.disk.kept).toMatchObject({ macAnswered: true })
  })

  it('Send a test in Settings is one of them: refused or through, the bar says the same', async () => {
    const a = await since(answered, 'refuse')
    expect(await a.test()).toMatchObject({ held: 'blocked', bar: 'blocked' })
    a.notifier.refuse = false
    expect(await a.test()).toMatchObject({ health: 'shown', held: null, bar: null })
  })
})

describe('a click shows its result at once', () => {
  it('as the main process says a moment later', async () => {
    for (const how of ['asking', 'refuse'] as const) {
      const a = await start({ cards: [waits('cart')] })
      a.notifier[how] = true
      for (const patch of [{ on: true }, { hushed: true }, { sound: false }, { on: false }, { on: true }, { on: false }] as const) {
        const guess = noticeClicked(a.view(), patch, true)
        const v = a.set(patch)
        // The first yes, refused: known only once macOS says.
        if (v.health === 'refused' && guess.health === 'unknown') expect(guess.bar).toBe('asking')
        else expect({ ...guess, health: v.health }, `${how} ${JSON.stringify(patch)}`).toEqual(v)
      }
    }
  })
})

describe('Linux', () => {
  it('asks nobody: on by default, nothing held, no bar, and switching it on sends nothing', async () => {
    const a = await start({ os: 'linux', cards: [waits('cart')] })
    expect(a.view()).toEqual({ settings: NOTICE_DEFAULTS, health: 'unknown', held: null, bar: null })
    expect(a.notifier.count).toBe(1)
    expect(a.notifier.prepared).toBeGreaterThan(0)
    a.set({ on: false })
    expect(a.set({ on: true })).toMatchObject({ settings: { on: true }, held: null, bar: null })
    expect(a.notifier.tried).toBe(0)
    a.back()
    await a.pass(10 * MINUTE)
    expect(await a.test()).toMatchObject({ health: 'shown', held: null, bar: null })
    expect(a.notifier.tried).toBe(1)
  })
})
