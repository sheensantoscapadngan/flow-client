import { afterEach, describe, expect, it, vi } from 'vitest'
import { AutoUpdate, CHECK_EVERY_MS, FakeUpdater, FIRST_CHECK_MS, updatesOff, type Updater } from '../../src/main/autoupdate'
import { canCheck, stepUpdate, updateWords, type UpdateView } from '../../src/shared/update'

const idle: UpdateView = { phase: 'idle', current: '0.1.0' }

describe('the update state', () => {
  it('goes from a check to a download to ready', () => {
    let v = stepUpdate(idle, { type: 'checking' }, 1)
    expect(v.phase).toBe('checking')
    v = stepUpdate(v, { type: 'available', version: '0.1.1' }, 2)
    expect(v).toEqual({ phase: 'downloading', current: '0.1.0', version: '0.1.1', percent: 0 })
    v = stepUpdate(v, { type: 'progress', percent: 41.6 }, 3)
    expect(v.percent).toBe(42)
    v = stepUpdate(v, { type: 'downloaded', version: '0.1.1' }, 4)
    expect(v).toEqual({ phase: 'ready', current: '0.1.0', version: '0.1.1', checkedAt: 4 })
  })

  it('says up to date, or that the check failed, and a later check starts again', () => {
    const current = stepUpdate(stepUpdate(idle, { type: 'checking' }), { type: 'not-available' }, 5)
    expect(current).toEqual({ phase: 'current', current: '0.1.0', checkedAt: 5 })
    const failed = stepUpdate(stepUpdate(current, { type: 'checking' }), { type: 'error' }, 6)
    expect(failed).toEqual({ phase: 'failed', current: '0.1.0', checkedAt: 6 })
    expect(stepUpdate(failed, { type: 'checking' }).phase).toBe('checking')
  })

  it('keeps a ready version ready through later checks and failures, until a newer one has downloaded', () => {
    const ready: UpdateView = { phase: 'ready', current: '0.1.0', version: '0.1.1', checkedAt: 1 }
    for (const e of [{ type: 'checking' }, { type: 'not-available' }, { type: 'error' }, { type: 'available', version: '0.1.2' },
      { type: 'progress', percent: 10 }] as const)
      expect(stepUpdate(ready, e)).toBe(ready)
    expect(stepUpdate(ready, { type: 'downloaded', version: '0.1.2' }, 9)).toEqual({ phase: 'ready', current: '0.1.0', version: '0.1.2', checkedAt: 9 })
  })

  it('stays off in a copy that does not update itself', () => {
    const off: UpdateView = { phase: 'off', current: '0.1.0' }
    expect(stepUpdate(off, { type: 'downloaded', version: '9' })).toBe(off)
    expect(canCheck(off)).toBe(false)
  })

  it('lets a check start only when none is under way', () => {
    expect(['idle', 'current', 'failed', 'ready'].map((phase) => canCheck({ ...idle, phase } as UpdateView))).toEqual([true, true, true, true])
    expect(['checking', 'downloading'].map((phase) => canCheck({ ...idle, phase } as UpdateView))).toEqual([false, false])
  })

  it('words each state plainly', () => {
    expect(updateWords({ ...idle, phase: 'current' })).toBe('Up to date')
    expect(updateWords({ ...idle, phase: 'checking' })).toBe('Checking…')
    expect(updateWords({ ...idle, phase: 'ready', version: '0.1.1' })).toBe('Version 0.1.1 is ready')
    expect(updateWords({ ...idle, phase: 'downloading', version: '0.1.1' })).toBe('Downloading version 0.1.1…')
    expect(updateWords({ ...idle, phase: 'failed' })).toBe("Couldn't check. Flow tries again later.")
    expect(updateWords({ ...idle, phase: 'off' })).toBe("This copy of Flow doesn't update itself.")
  })
})

describe('which copies update themselves', () => {
  const env = {}
  it('only a packaged app signed with a Developer ID, outside test runs', () => {
    expect(updatesOff({ packaged: true, signed: true, env })).toBeNull()
    expect(updatesOff({ packaged: true, signed: false, env })).toBe('not signed with a Developer ID')
    expect(updatesOff({ packaged: false, signed: false, env })).toBe('a development build')
    expect(updatesOff({ packaged: true, signed: true, env: { FLOW_APP_USER_DATA: '/tmp/x' } })).toBe('a test run')
    expect(updatesOff({ packaged: true, signed: true, env: { FLOW_APP_DEMO: '1' } })).toBe('a test run')
  })

  it('a test feed or, outside a package, a stand-in turns it on', () => {
    expect(updatesOff({ packaged: true, signed: false, feed: 'http://127.0.0.1:1/', env: { FLOW_APP_USER_DATA: '/t' } })).toBeNull()
    expect(updatesOff({ packaged: false, signed: false, fake: '0.1.1', env })).toBeNull()
    expect(updatesOff({ packaged: true, signed: false, fake: '0.1.1', env })).toBe('not signed with a Developer ID')
  })
})

/** electron-updater's events and calls, driven by the test. */
class StubUpdater implements Updater {
  private listeners = new Map<string, ((arg?: unknown) => void)[]>()
  on(event: string, listener: (...args: never[]) => void) {
    this.listeners.set(event, [...(this.listeners.get(event) ?? []), listener as (arg?: unknown) => void])
    return this
  }
  emit(event: string, arg?: unknown) {
    for (const l of this.listeners.get(event) ?? []) l(arg)
  }
  autoDownload = false
  autoInstallOnAppQuit = false
  checks = 0
  installs = 0
  result: () => Promise<unknown> = async () => undefined
  checkForUpdates() {
    this.checks++
    return this.result()
  }
  quitAndInstall() {
    this.installs++
  }
}

function setUp(updater: StubUpdater | FakeUpdater | null = new StubUpdater()) {
  const sent: UpdateView[] = []
  const logged: string[] = []
  const u = new AutoUpdate({ updater, current: '0.1.0', send: (v) => sent.push(v), log: (m) => logged.push(m), now: () => 7 })
  return { u, sent, logged, stub: updater as StubUpdater }
}

describe('the updater', () => {
  afterEach(() => vi.useRealTimers())

  it('downloads by itself and installs on quit', () => {
    const { stub } = setUp()
    expect(stub.autoDownload).toBe(true)
    expect(stub.autoInstallOnAppQuit).toBe(true)
  })

  it('checks shortly after launch and then every four hours', () => {
    vi.useFakeTimers()
    const { u, stub } = setUp()
    const stop = u.start()
    vi.advanceTimersByTime(FIRST_CHECK_MS - 1)
    expect(stub.checks).toBe(0)
    vi.advanceTimersByTime(1)
    expect(stub.checks).toBe(1)
    vi.advanceTimersByTime(CHECK_EVERY_MS)
    expect(stub.checks).toBe(2)
    stop()
    vi.advanceTimersByTime(CHECK_EVERY_MS * 3)
    expect(stub.checks).toBe(2)
  })

  it("passes electron-updater's events on to the window, and offers Restart only once ready", async () => {
    const { u, sent, stub } = setUp()
    stub.result = async () => {
      stub.emit('checking-for-update')
      stub.emit('update-available', { version: '0.1.1' })
      stub.emit('download-progress', { percent: 30 })
    }
    await u.check()
    expect(sent.map((v) => v.phase)).toEqual(['checking', 'downloading', 'downloading'])
    u.restart()
    expect(stub.installs).toBe(0)
    // A second check while the download runs does nothing.
    await u.check()
    expect(stub.checks).toBe(1)
    stub.emit('update-downloaded', { version: '0.1.1' })
    expect(u.state()).toEqual({ phase: 'ready', current: '0.1.0', version: '0.1.1', checkedAt: 7 })
    u.restart()
    expect(stub.installs).toBe(1)
  })

  it('logs a failed check quietly and tries again at the next one', async () => {
    const { u, logged, stub } = setUp()
    stub.result = async () => {
      stub.emit('checking-for-update')
      throw new Error('net::ERR_INTERNET_DISCONNECTED')
    }
    await u.check()
    expect(u.state().phase).toBe('failed')
    expect(logged).toEqual(['update check failed: net::ERR_INTERNET_DISCONNECTED'])
    stub.result = async () => void (stub.emit('checking-for-update'), stub.emit('update-not-available', {}))
    await u.check()
    expect(stub.checks).toBe(2)
    expect(u.state().phase).toBe('current')
  })

  it('logs an error electron-updater emits without throwing', () => {
    const { u, logged, stub } = setUp()
    stub.emit('error', new Error('Could not get code signature for running application'))
    expect(u.state().phase).toBe('failed')
    expect(logged[0]).toMatch(/code signature/)
  })

  it('with no updater, answers with the version and never checks', async () => {
    vi.useFakeTimers()
    const { u, sent } = setUp(null)
    u.start()
    vi.advanceTimersByTime(CHECK_EVERY_MS * 2)
    expect(await u.check()).toEqual({ phase: 'off', current: '0.1.0' })
    u.restart()
    expect(sent).toEqual([])
  })

  it("the tests' stand-in finds its version, or nothing, and restarts only when asked", async () => {
    let restarts = 0
    const found = setUp(new FakeUpdater('0.1.1', () => restarts++, 0))
    await found.u.check()
    expect(found.u.state()).toMatchObject({ phase: 'ready', version: '0.1.1' })
    expect(restarts).toBe(0)
    found.u.restart()
    expect(restarts).toBe(1)
    const none = setUp(new FakeUpdater('none', () => restarts++, 0))
    await none.u.check()
    expect(none.u.state().phase).toBe('current')
  })
})
