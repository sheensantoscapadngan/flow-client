// Ask from anywhere (design.md section 59) as macOS does it: the shortcut taken, the small window over the app in front
// with the keyboard in it, and that app still the one in front. It takes the keyboard for a second or two and the
// shortcut while it runs, so it runs only when asked: FLOW_APP_OVERLAY=real npm run test:e2e -- tests/e2e/overlay-real.spec.mts
// A press takes a picture of the window in front, so that is always one this test opened, never the person's. The
// clipboard holds a screenshot of that window for a second, and then again what was on it.
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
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

/** Another app, with one window of one color: what it does is asked of it by a word on its standard input. */
interface Other { at: ChildProcess; dir: string; end: () => Promise<void> }
async function another(how: 'window' | 'full screen'): Promise<Other> {
  const dir = mkdtempSync(join(tmpdir(), 'flow-other-app-'))
  const full = how === 'full screen'
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'other-app', main: 'main.js' }))
  writeFileSync(join(dir, 'main.js'), `const { app, BrowserWindow } = require('electron')
const ready = () => require('fs').writeFileSync(require('path').join(__dirname, 'ready'), '')
app.setPath('userData', require('path').join(__dirname, 'data'))
app.whenReady().then(async () => {
  const w = new BrowserWindow({ width: 900, height: 600, fullscreen: ${full} })
  w.on('enter-full-screen', ready)
  await w.loadURL('data:text/html,<title>Orders</title><body style="background:rgb(0,90,200)">')
  process.stdin.on('data', () => (app.focus({ steal: true }), w.focus()))
  if (!${full}) ready()
})
setTimeout(() => app.quit(), 90000)`)
  const at = spawn(createRequire(import.meta.url)('electron') as unknown as string, [dir], { stdio: ['pipe', 'ignore', 'ignore'] })
  await expect.poll(() => existsSync(join(dir, 'ready')), { timeout: 15_000 }).toBe(true)
  return { at, dir, end: async () => {
    const gone = new Promise((done) => at.once('exit', done))
    at.kill()
    await gone
    rmSync(dir, { recursive: true, force: true })
  } }
}
let other: Other

/** The process of the app in front. */
const front = () => Number(/=(\d+)/.exec(execFileSync('lsappinfo', ['info', '-only', 'pid', execFileSync('lsappinfo', ['front']).toString().trim()]).toString())?.[1])
/** Flow is the app in front. */
const flowInFront = async () => front() === (await app.evaluate(() => process.pid))
type Driven = { __press: () => void }
const press = () => app.evaluate(() => (globalThis as unknown as Driven).__press())
/** [visible, has the keyboard] of the small window and of a screenshot's card, and whether Flow's own is visible. */
const panel = (title: string) => app.evaluate(({ BrowserWindow }, title) =>
  BrowserWindow.getAllWindows().filter((w) => w.isAlwaysOnTop() && w.getTitle() === title).map((w) => [w.isVisible(), w.isFocused()])[0] ?? [false, false], title)
const small = () => panel('Ask Flow')
const card = () => panel('Screenshot')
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
  other = await another('window')
})

// Each starts with the person in the other app.
test.beforeEach(async () => {
  await app.evaluate(({ app }) => app.hide())
  other.at.stdin!.write('front\n')
  await expect.poll(front).toBe(other.at.pid)
})

test.afterAll(async () => {
  if (app) await closeApp(app)
  await other?.end()
  rmSync(userData, { recursive: true, force: true })
})

test('a press shows the window with the keyboard in it, over the app in front, which stays in front', async () => {
  await press()
  await expect.poll(small).toEqual([true, true])
  const over = app.windows().find((w) => w.url().includes('#overlay'))!
  await expect(over.getByTestId('composer-input')).toBeFocused()
  expect(await flowInFront()).toBe(false)
  const may = await page.evaluate(() => (window as unknown as { flow: { overlay: { state: () => Promise<{ pictures: boolean }> } } }).flow.overlay.state())
  console.log(`pictures: ${may.pictures ? 'taken' : 'macOS does not allow them here'}`)
  if (may.pictures) {
    // The other app's window and nothing over it: the small window was in front of its middle.
    const img = over.getByTestId('overlay-shot-open').locator('img')
    await expect(img).toBeVisible()
    const seen = await img.evaluate(async (el: HTMLImageElement) => {
      await el.decode()
      const c = new OffscreenCanvas(el.naturalWidth, el.naturalHeight).getContext('2d')!
      c.drawImage(el, 0, 0)
      const at = (x: number, y: number) => [...c.getImageData(Math.round(el.naturalWidth * x), Math.round(el.naturalHeight * y), 1, 1).data]
      return { wide: el.naturalWidth / el.naturalHeight, points: [at(0.5, 0.5), at(0.1, 0.9), at(0.9, 0.3)] }
    })
    expect(seen.wide).toBeCloseTo(1.5, 1)
    // A color is as the display shows it, so near it is enough.
    for (const [r, g, b] of seen.points) expect(r < 90 && g > 50 && g < 130 && b > 150).toBe(true)
  } else await expect(over.getByTestId('overlay-blocked')).toBeVisible()
  await press()
  await expect.poll(small).toEqual([false, false])
  expect(await flowInFront()).toBe(false)
  await press()
  await expect.poll(small).toEqual([true, true])
  await over.keyboard.press('Escape')
  await expect.poll(small).toEqual([false, false])
  expect(await flowInFront()).toBe(false)
})

/** To Flow as the Dock does: another program asks macOS for it. */
const toFlow = async () =>
  execFileSync('osascript', ['-l', 'JavaScript', '-e',
    `ObjC.import('AppKit'); $.NSRunningApplication.runningApplicationWithProcessIdentifier(${await app.evaluate(() => process.pid)}).activateWithOptions(3)`])

/** Flow's window open, and the app hidden. */
async function ownHidden() {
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
}

/** The same, then a press. */
async function pressedWhileHidden() {
  await ownHidden()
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
  await toFlow()
  await expect.poll(own).toBe(true)
  await expect.poll(flowInFront).toBe(true)
})

test('with Flow hidden, Open in Flow opens its window in front', async () => {
  await pressedWhileHidden()
  const over = app.windows().find((w) => w.url().includes('#overlay'))!
  // A test run's window is never raised; here it is, as for a person.
  await app.evaluate(() => void (process.env.FLOW_APP_HIDDEN = ''))
  await over.getByTestId('overlay-recent').getByTestId('repo-chat-row').first().click()
  await over.getByTestId('overlay-open-chat').click()
  await expect.poll(small).toEqual([false, false])
  await expect.poll(own).toBe(true)
  await expect.poll(flowInFront).toBe(true)
  await expect(page.getByTestId('repo-chat-heading')).toBeVisible()
  await app.evaluate(() => void (process.env.FLOW_APP_HIDDEN = '1'))
})

/** The windows macOS draws now, front first, with the process each is of: none of another desktop. */
const drawn = (): { id: number; pid: number; layer: number; width: number }[] => JSON.parse(execFileSync('osascript', ['-l', 'JavaScript', '-e',
  `ObjC.import('CoreGraphics'); ObjC.bindFunction('CFMakeCollectable', ['id', ['void *']]);
  const all = ObjC.deepUnwrap($.CFMakeCollectable($.CGWindowListCopyWindowInfo($.kCGWindowListOptionOnScreenOnly, 0)));
  JSON.stringify(all.map((w) => ({ id: w.kCGWindowNumber, pid: w.kCGWindowOwnerPID, layer: w.kCGWindowLayer, width: w.kCGWindowBounds.Width })))`]).toString())

/** A screenshot of a window copied as macOS does it: its tool runs, the picture is copied, the tool ends. What was on the
 * clipboard is back after. Without the keys it can't be the tool itself that copies. */
function screenshot(window: number) {
  execFileSync('osascript', ['-l', 'JavaScript', '-e', `ObjC.import('AppKit')
  const here = Application.currentApplication(); here.includeStandardAdditions = true
  const board = $.NSPasteboard.generalPasteboard, was = board.pasteboardItems, kept = $.NSMutableArray.array
  for (let i = 0; i < was.count; i++) {
    const from = was.objectAtIndex(i), to = $.NSPasteboardItem.alloc.init
    for (let t = 0; t < from.types.count; t++) to.setDataForType(from.dataForType(from.types.objectAtIndex(t)), from.types.objectAtIndex(t))
    kept.addObject(to)
  }
  try {
    here.doShellScript('open -g -b com.apple.screenshot.launcher; for i in $(seq 50); do pgrep -x screencaptureui && break; sleep 0.1; done; of="$(pgrep -x screencapture) $(pgrep -x screencaptureui)"; sleep 0.5; screencapture -x -o -c -l ${window}; sleep 0.5; kill $of; sleep 0.3')
  } finally {
    board.clearContents
    if (kept.count) board.writeObjects(kept)
  }`])
}

test('a screenshot of the person\'s brings a card that leaves the keyboard where it is, and a click on it asks', async () => {
  expect(await card()).toEqual([false, false])
  const window = drawn().find((w) => w.pid === other.at.pid && w.layer === 0)!
  screenshot(window.id)
  await expect.poll(card).toEqual([true, false])
  expect(await small()).toEqual([false, false])
  expect(front()).toBe(other.at.pid)
  const flow = await app.evaluate(() => process.pid)
  expect(drawn().find((w) => w.pid === flow)).toMatchObject({ width: 300 })
  await app.windows().find((w) => w.url().includes('#screenshot'))!.getByTestId('shot-card-ask').click()
  await expect.poll(small).toEqual([true, true])
  expect(await card()).toEqual([false, false])
  const over = app.windows().find((w) => w.url().includes('#overlay'))!
  await expect(over.getByTestId('overlay-shot')).toContainText('Your screenshot')
  await expect(over.getByTestId('overlay-shot')).toHaveAttribute('data-state', 'there')
  // Another one while the window has the keyboard: the shortcut brings it, and pressed again hides the window.
  screenshot(window.id)
  await expect.poll(card).toEqual([true, false])
  await press()
  await expect(over.getByTestId('overlay-shot')).toHaveCount(2)
  expect(await small()).toEqual([true, true])
  expect(await card()).toEqual([false, false])
  await press()
  await expect.poll(small).toEqual([false, false])
  expect(await flowInFront()).toBe(false)
})

test('with Flow hidden, the card shows alone, and Flow\'s own window is back with Flow', async () => {
  await ownHidden()
  screenshot(drawn().find((w) => w.pid === other.at.pid && w.layer === 0)!.id)
  await expect.poll(card).toEqual([true, false])
  expect(await own()).toBe(false)
  expect(front()).toBe(other.at.pid)
  await app.windows().find((w) => w.url().includes('#screenshot'))!.getByTestId('shot-card-dismiss').click()
  await expect.poll(card).toEqual([false, false])
  expect(await own()).toBe(false)
  await toFlow()
  await expect.poll(own).toBe(true)
})

test('over another app in full screen', async () => {
  const other = await another('full screen')
  try {
    await expect.poll(() => drawn().some((w) => w.pid === other.at.pid)).toBe(true)
    const flow = await app.evaluate(() => process.pid)
    await press()
    await expect.poll(small).toEqual([true, true])
    const now = drawn()
    // Drawn, and in front of the window in full screen, which is still there (macOS keeps its menu bar above both).
    const flows = now.findIndex((w) => w.pid === flow && w.layer > 0)
    expect(flows).toBeGreaterThanOrEqual(0)
    expect(now.findIndex((w) => w.pid === other.at.pid && w.layer === 0)).toBeGreaterThan(flows)
    expect(await flowInFront()).toBe(false)
    await press()
    await expect.poll(small).toEqual([false, false])
  } finally {
    await other.end()
  }
})
