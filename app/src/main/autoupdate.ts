// Flow updating itself (design.md section 35). A signed, packaged Flow checks GitHub Releases shortly after it opens
// and every four hours, downloads a newer version in the background, and then tells the window, which shows "A new
// version of Flow is ready" with Restart. Restart installs it at once; quitting installs it on the way out. Nothing
// here ever restarts the app by itself, and a failed check is a line in the log and another try at the next check.
// electron-updater does the work (Squirrel.Mac underneath); it talks only to the release's URLs on GitHub.
import { execFile } from 'node:child_process'
import { canCheck, stepUpdate, type UpdateEvent, type UpdateView } from '../shared/update'

/** The part of electron-updater's AppUpdater Flow uses, so the tests can drive a stand-in. */
export interface Updater {
  autoDownload: boolean
  autoInstallOnAppQuit: boolean
  on(event: string, listener: (...args: never[]) => void): unknown
  checkForUpdates(): Promise<unknown>
  quitAndInstall(): void
}

export const FIRST_CHECK_MS = 10_000
export const CHECK_EVERY_MS = 4 * 3600_000

/**
 * Why this copy does not update itself, or null when it does: only a packaged app signed with a Developer ID can take
 * a signed update (Squirrel.Mac checks the new app is signed by the same team). Development builds, unsigned packages
 * and test runs (their own user data) never check, unless a test names a feed (`feed`, test builds only) or asks for
 * a stand-in (`fake`, never in a packaged app). On Linux `signed` means it runs as an AppImage, the one Linux package
 * that replaces itself; a .deb or .rpm is updated the way it was installed.
 */
export function updatesOff(o: { packaged: boolean; signed: boolean; feed?: string; fake?: string; env: NodeJS.ProcessEnv; os?: 'mac' | 'linux' }): string | null {
  if (o.fake && !o.packaged) return null
  if (o.feed) return null
  if (!o.packaged) return 'a development build'
  if (o.env.FLOW_APP_USER_DATA || o.env.FLOW_APP_DEMO === '1' || o.env.FLOW_APP_DATA === 'fixtures') return 'a test run'
  if (!o.signed) return o.os === 'linux' ? 'installed from a package: update it with your package manager' : 'not signed with a Developer ID'
  return null
}

/** Whether the app bundle is signed with a Developer ID (codesign names the certificate as its first authority). */
export function developerIdSigned(bundle: string): Promise<boolean> {
  return new Promise((done) =>
    execFile('codesign', ['-dv', '--verbose=2', bundle], { timeout: 10_000 }, (err, _out, err2) =>
      done(!err && /^Authority=Developer ID Application: /m.test(String(err2)))))
}

/**
 * The updater's state and its schedule. `send` gets every change, for the windows; `log` gets what went wrong, for
 * main.log. With no updater (`off`), it only answers with the version and why it does not update.
 */
export class AutoUpdate {
  private view: UpdateView
  private timers: ReturnType<typeof setTimeout>[] = []

  constructor(private o: {
    updater: Updater | null
    current: string
    send: (v: UpdateView) => void
    log: (message: string) => void
    firstMs?: number
    everyMs?: number
    now?: () => number
  }) {
    this.view = { phase: o.updater ? 'idle' : 'off', current: o.current }
    const u = o.updater
    if (!u) return
    u.autoDownload = true
    u.autoInstallOnAppQuit = true
    const on = (event: string, fn: (arg: { version?: string; percent?: number } | undefined) => void) =>
      u.on(event, fn as (...args: never[]) => void)
    on('checking-for-update', () => this.apply({ type: 'checking' }))
    on('update-available', (info) => this.apply({ type: 'available', version: String(info?.version ?? '') }))
    on('download-progress', (p) => this.apply({ type: 'progress', percent: Number(p?.percent ?? 0) }))
    on('update-not-available', () => this.apply({ type: 'not-available' }))
    on('update-downloaded', (info) => this.apply({ type: 'downloaded', version: String(info?.version ?? '') }))
    on('error', (err) => {
      this.o.log(`update check failed: ${String((err as unknown as Error)?.message ?? err)}`)
      this.apply({ type: 'error' })
    })
  }

  state(): UpdateView {
    return this.view
  }

  /** The first check shortly after launch, then one every four hours. Returns a stop. */
  start(): () => void {
    if (!this.o.updater) return () => {}
    this.timers.push(setTimeout(() => void this.check(), this.o.firstMs ?? FIRST_CHECK_MS))
    this.timers.push(setInterval(() => void this.check(), this.o.everyMs ?? CHECK_EVERY_MS))
    return () => this.timers.splice(0).forEach((t) => clearTimeout(t))
  }

  /** A check now (Check now in Settings, or the schedule); nothing while one is under way. */
  async check(): Promise<UpdateView> {
    const u = this.o.updater
    if (!u || !canCheck(this.view)) return this.view
    try {
      await u.checkForUpdates()
    } catch (err) {
      // electron-updater also emits 'error' for most failures; a second one changes nothing.
      this.o.log(`update check failed: ${String((err as Error)?.message ?? err)}`)
      this.apply({ type: 'error' })
    }
    return this.view
  }

  /** Restart into the version that is ready: only when the person asks. */
  restart(): void {
    if (this.view.phase === 'ready') this.o.updater?.quitAndInstall()
  }

  private apply(e: UpdateEvent) {
    const next = stepUpdate(this.view, e, this.o.now?.())
    if (next === this.view) return
    this.view = next
    this.o.send(next)
  }
}

/**
 * A stand-in updater for the end-to-end tests (FLOW_APP_UPDATE_FAKE, never in a packaged app): each check takes
 * `delayMs` and finds `version` (downloaded at once), or nothing when it is "none". Restart calls `restart`.
 */
export class FakeUpdater implements Updater {
  autoDownload = false
  autoInstallOnAppQuit = false
  private listeners = new Map<string, ((arg?: unknown) => void)[]>()

  constructor(private version: string, private restartApp: () => void, private delayMs = 300) {}

  on(event: string, listener: (...args: never[]) => void) {
    this.listeners.set(event, [...(this.listeners.get(event) ?? []), listener as (arg?: unknown) => void])
    return this
  }

  private emit(event: string, arg?: unknown) {
    for (const l of this.listeners.get(event) ?? []) l(arg)
  }

  async checkForUpdates() {
    this.emit('checking-for-update')
    await new Promise((r) => setTimeout(r, this.delayMs))
    if (this.version === 'none') return this.emit('update-not-available', {})
    this.emit('update-available', { version: this.version })
    this.emit('download-progress', { percent: 50 })
    this.emit('update-downloaded', { version: this.version })
  }

  quitAndInstall() {
    this.restartApp()
  }
}
