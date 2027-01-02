// Ask from anywhere (design.md section 59) as macOS does it: the shortcut taken, the small window over the app in front
// with the keyboard in it, and that app still the one in front. It takes the keyboard for a second or two and the
// shortcut while it runs, so it runs only when asked: FLOW_APP_OVERLAY=real npm run test:e2e -- tests/e2e/overlay-real.spec.mts
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeApp } from '../helpers/close-app.mts'

test.skip(process.platform !== 'darwin' || process.env.FLOW_APP_OVERLAY !== 'real', 'On a Mac, when asked')

const root = join(import.meta.dirname, '..', '..')
let app: ElectronApplication
let page: Page
let userData: string

/** Flow is the app in front. The person may go from one app to another meanwhile, so which other one is, is theirs. */
const flowInFront = async () => execFileSync('lsappinfo', ['info', '-only', 'pid', execFileSync('lsappinfo', ['front']).toString().trim()]).toString()
  .trim().endsWith(`=${await app.evaluate(() => process.pid)}`)
type Driven = { __press: () => void }
const press = () => app.evaluate(() => (globalThis as unknown as Driven).__press())
/** [visible, has the keyboard] of the small window, and of Flow's own. */
const small = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().filter((w) => w.isAlwaysOnTop()).map((w) => [w.isVisible(), w.isFocused()])[0] ?? [false, false])
const own = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().filter((w) => !w.isAlwaysOnTop()).map((w) => w.isVisible())[0])

test.beforeAll(async () => {
  userData = mkdtempSync(join(tmpdir(), 'flow-app-overlay-real-'))
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ repos: ['/fixture/repo'] }))
  app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root],
    cwd: root,
    env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_OVERLAY: 'real' } as Record<string, string>
  })
  page = await app.firstWindow()
  await expect(page.getByTestId('nav-chat')).toBeVisible()
  // What macOS calls on the keys, kept as Settings takes them again: pressing keys for real needs Accessibility.
  await app.evaluate(({ globalShortcut }) => {
    const take = globalShortcut.register.bind(globalShortcut)
    globalShortcut.register = (keys, heard) => (((globalThis as unknown as Driven).__press = heard), take(keys, heard))
  })
  const taken = await page.evaluate(() => (window as unknown as { flow: { overlay: { set: (p: object) => Promise<{ working: boolean }> } } }).flow.overlay.set({}))
  expect(taken.working).toBe(true)
})

// Each starts with the person in the other app.
test.beforeEach(async () => {
  await app.evaluate(({ app }) => app.hide())
  await expect.poll(flowInFront).toBe(false)
})

test.afterAll(async () => {
  if (app) await closeApp(app)
  rmSync(userData, { recursive: true, force: true })
})

test('a press shows the window with the keyboard in it, over the app in front, which stays in front', async () => {
  await press()
  await expect.poll(small).toEqual([true, true])
  const over = app.windows().find((w) => w.url().includes('#overlay'))!
  await expect(over.getByTestId('composer-input')).toBeFocused()
  expect(await flowInFront()).toBe(false)
  await press()
  await expect.poll(small).toEqual([false, false])
  expect(await flowInFront()).toBe(false)
  await press()
  await expect.poll(small).toEqual([true, true])
  await over.keyboard.press('Escape')
  await expect.poll(small).toEqual([false, false])
  expect(await flowInFront()).toBe(false)
})

/** Flow's window open and the app hidden, then a press. */
async function pressedWhileHidden() {
  await app.evaluate(({ BrowserWindow }) => {
    const w = BrowserWindow.getAllWindows().find((x) => !x.isAlwaysOnTop())!
    w.setBounds({ width: 480, height: 320 })
    w.showInactive()
  })
  // macOS un-hides the app a moment later, and drops a hide asked for before that.
  await expect.poll(async () => (await own()) && !(await app.evaluate(({ app }) => app.isHidden()))).toBe(true)
  await app.evaluate(({ app }) => app.hide())
  await expect.poll(own).toBe(false)
  await expect.poll(flowInFront).toBe(false)
  await press()
  await expect.poll(small).toEqual([true, true])
  expect(await own()).toBe(false)
  expect(await flowInFront()).toBe(false)
}

test('with Flow hidden, a press shows only the small window, and Flow\'s own is back with Flow', async () => {
  await pressedWhileHidden()
  await press()
  await expect.poll(small).toEqual([false, false])
  expect(await own()).toBe(false)
  // As the Dock does: another program asks macOS for it.
  execFileSync('osascript', ['-l', 'JavaScript', '-e',
    `ObjC.import('AppKit'); $.NSRunningApplication.runningApplicationWithProcessIdentifier(${await app.evaluate(() => process.pid)}).activateWithOptions(3)`])
  await expect.poll(own).toBe(true)
  await expect.poll(flowInFront).toBe(true)
})

test('with Flow hidden, Open in Flow opens its window in front', async () => {
  await pressedWhileHidden()
  const over = app.windows().find((w) => w.url().includes('#overlay'))!
  // A test run's window is never raised; here it is, as for a person.
  await app.evaluate(() => void (process.env.FLOW_APP_HIDDEN = ''))
  await over.getByTestId('overlay-open-chat').click()
  await expect.poll(small).toEqual([false, false])
  await expect.poll(own).toBe(true)
  await expect.poll(flowInFront).toBe(true)
  await expect(page.getByTestId('repo-chat-heading')).toBeVisible()
  await app.evaluate(() => void (process.env.FLOW_APP_HIDDEN = '1'))
})

/** The windows macOS draws now, front first, with the process each is of: none of another desktop. */
const drawn = (): { pid: number; layer: number; width: number }[] => JSON.parse(execFileSync('osascript', ['-l', 'JavaScript', '-e',
  `ObjC.import('CoreGraphics'); ObjC.bindFunction('CFMakeCollectable', ['id', ['void *']]);
  const all = ObjC.deepUnwrap($.CFMakeCollectable($.CGWindowListCopyWindowInfo($.kCGWindowListOptionOnScreenOnly, 0)));
  JSON.stringify(all.map((w) => ({ pid: w.kCGWindowOwnerPID, layer: w.kCGWindowLayer, width: w.kCGWindowBounds.Width })))`]).toString())

test('over another app in full screen', async () => {
  // Another app: a page of its own, in full screen for as long as this takes.
  const dir = mkdtempSync(join(tmpdir(), 'flow-full-screen-'))
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'full-screen', main: 'main.js' }))
  writeFileSync(join(dir, 'main.js'), `const { app, BrowserWindow } = require('electron')
app.setPath('userData', require('path').join(__dirname, 'data'))
app.whenReady().then(() => {
  const w = new BrowserWindow({ fullscreen: true })
  w.on('enter-full-screen', () => require('fs').writeFileSync(require('path').join(__dirname, 'full'), ''))
  w.loadURL('data:text/html,<h1>Full screen')
  w.focus()
})
setTimeout(() => app.quit(), 20000)`)
  const other = spawn(createRequire(import.meta.url)('electron') as unknown as string, [dir], { stdio: 'ignore' })
  try {
    await expect.poll(() => existsSync(join(dir, 'full')), { timeout: 15_000 }).toBe(true)
    await expect.poll(() => drawn().some((w) => w.pid === other.pid)).toBe(true)
    const flow = await app.evaluate(() => process.pid)
    await press()
    await expect.poll(small).toEqual([true, true])
    const now = drawn()
    // Drawn, and in front of the window in full screen, which is still there (macOS keeps its menu bar above both).
    const flows = now.findIndex((w) => w.pid === flow && w.layer > 0)
    expect(flows).toBeGreaterThanOrEqual(0)
    expect(now.findIndex((w) => w.pid === other.pid && w.layer === 0)).toBeGreaterThan(flows)
    expect(await flowInFront()).toBe(false)
    await press()
    await expect.poll(small).toEqual([false, false])
  } finally {
    const gone = new Promise((done) => other.once('exit', done))
    other.kill()
    await gone
    rmSync(dir, { recursive: true, force: true })
  }
})
