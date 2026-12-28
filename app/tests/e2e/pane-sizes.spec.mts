// Any pane can fill the window, and be made wider or narrower, whatever the window's width (design.md section 16, "How
// wide the pane is"), on demo data: the card's app, a replay, Try it's terminal and a chat's own pane, in a window of
// 1134 px, where an open pane is a sheet over the page, and in a wide one, where it is beside it; by the mouse, the
// arrow keys and a double-click; what is remembered after a restart; that the page in the pane never loads again for
// it; and the same with the page zoomed in. Views go to docs/ux/pane-sizes-*.png.
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeApp } from '../helpers/close-app.mts'
import { drag, rect, reset, sizeWindow, widthOf } from '../helpers/sizes.mts'
import { openStep } from '../helpers/step.mts'

const root = join(import.meta.dirname, '..', '..')
const shots = join(root, 'docs', 'ux')
const TASK = 'members-csv'
const CARD = 'Export members as CSV'
const CHAT = 'repo-chat:rc-7f3a2c'
const CHAT_TITLE = 'Could people download their invoices as PDFs?'
const NARROW = [1134, 760] as const
const WIDE = [1440, 900] as const
let app: ElectronApplication
let page: Page
let userData: string

async function launch() {
  app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root], cwd: root,
    env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '20', FLOW_APP_DEMO_SPEED: '3',
      FLOW_APP_DEMO_REPLAY: 'manual', FLOW_APP_BROWSER_ENDPOINT: '', FLOW_APP_DEMO_STEP: TASK, FLOW_APP_DEMO_KIND: JSON.stringify({ 'review-dark-mode': 'service' }) } as Record<string, string>
  })
  await app.evaluate(({ shell }) => {
    shell.openExternal = async () => {}
  })
  page = await app.firstWindow()
  page.on('pageerror', (e) => console.log('pageerror:', (e.stack ?? e.message).slice(0, 1500)))
  await expect(page.getByTestId('nav-build')).toBeVisible()
}

/** What the page keeps is written to disk before the app quits, as a real quit does. */
async function restart() {
  await app.evaluate(({ session }) => session.defaultSession.flushStorageData())
  await closeApp(app)
  await launch()
}

test.beforeEach(async () => {
  userData = mkdtempSync(join(tmpdir(), 'flow-app-pane-sizes-'))
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ repos: ['/fixture/repo'] }))
  await launch()
})

test.afterEach(async () => {
  await closeApp(app)
  rmSync(userData, { recursive: true, force: true })
})

async function shot(name: string) {
  for (const theme of ['light', 'dark'] as const) {
    await app.evaluate(({ nativeTheme }, t) => (nativeTheme.themeSource = t), theme)
    await page.emulateMedia({ colorScheme: theme })
    await page.mouse.move(2, 2)
    await page.waitForTimeout(300)
    const png = await app.evaluate(async ({ BrowserWindow }) =>
      (await BrowserWindow.getAllWindows().find((w) => !w.webContents.isOffscreen())!.capturePage()).toPNG().toString('base64'))
    writeFileSync(join(shots, `pane-sizes-${name}-${theme}.png`), Buffer.from(png, 'base64'))
  }
  await app.evaluate(({ nativeTheme }) => (nativeTheme.themeSource = 'light'))
  await page.emulateMedia({ colorScheme: 'light' })
}

const split = () => page.getByTestId('browser-split')
const sheet = () => page.getByTestId('browser-sheet')
const pane = () => page.getByTestId('browser-pane')
const expand = () => page.getByTestId('pane-expand')
const steps = () => page.getByTestId('replay-steps')
const toggle = () => page.getByTestId('replay-steps-toggle')
const shows = (layout: 'sheet' | 'split' | 'full') => expect(split()).toHaveAttribute('data-layout', layout)
const blur = () => page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
const esc = async () => (await blur(), await page.keyboard.press('Escape'))
const openInPane = (detail: Record<string, unknown>) =>
  page.evaluate((d) => window.dispatchEvent(new CustomEvent('flow:open-in-pane', { detail: d })), detail)

async function openCard(title: string, board: 'build' | 'review' = 'build') {
  await page.getByTestId(`nav-${board}`).click()
  await page.getByTestId('tile').filter({ hasText: title }).locator('.tile-title').click()
  await expect(page.getByTestId('head-row')).toBeVisible()
}

/** Runs script in the page the pane shows. */
const inPage = (script: string) => app.evaluate(async ({ webContents }, code) => {
  const view = webContents.getAllWebContents().filter((w) => w.getType() === 'webview' && !w.isDestroyed()).at(-1)
  return view ? view.executeJavaScript(code, true) : null
}, script)

/** The card's app in its pane, up, and its page marked: a page loaded again has lost the mark. */
async function openApp() {
  await openCard(CARD)
  await page.keyboard.press('ControlOrMeta+t')
  await expect(pane()).toHaveAttribute('data-state', 'running', { timeout: 20_000 })
  await expect.poll(() => inPage('document.title')).toBe('Projects')
  await expect.poll(() => inPage('document.readyState')).toBe('complete')
  await inPage('window.__here = 1')
}
const pageKept = async () => expect(await inPage('window.__here')).toBe(1)

/** The replay of a recorded test, from beside what it captured, moved on by hand to its second step. */
async function openReplay() {
  await openCard(CARD)
  // Left open, the pane is over the card again.
  if (await page.getByTestId('pane-close').count()) await page.getByTestId('pane-close').click()
  await openStep(page, 'T1')
  const step = page.getByTestId('your-step-item').and(page.locator('[data-id="T1"]'))
  if (!(await step.getByTestId('your-step-did').count())) await step.getByTestId('your-step-details-toggle').click()
  await step.getByTestId('replay').click()
  await expect(page.getByTestId('replay-words')).toContainText('Setting up')
  for (let i = 0; i < 3; i++) await app.evaluate(() => (globalThis as unknown as { flowDemoReplay: (op: string) => unknown }).flowDemoReplay('next'))
  await expect(page.getByTestId('replay-words')).toContainText('step 2 of 5')
  await expect(page.getByTestId('live-frame')).toBeVisible()
}

/** The open pane covers everything the card has: from the sidebar to the window's edge, under the top bar. */
async function fills(of = pane()) {
  const [p, main] = [await rect(of), await rect(page.locator('.content'))]
  expect(Math.abs(p.left - main.left)).toBeLessThan(2)
  expect(Math.abs(p.right - main.right)).toBeLessThan(2)
  expect(Math.abs(p.top - main.top)).toBeLessThan(2)
  expect(Math.abs(p.bottom - main.bottom)).toBeLessThan(2)
}

test('in a narrow window the app fills the window and goes back, and Esc steps back to the page', async () => {
  await sizeWindow(app, page, ...NARROW)
  await openApp()
  await shows('sheet')
  await shot('sheet')
  await expect(expand()).toHaveAttribute('aria-label', 'Fill the window')
  await expand().click()
  await shows('full')
  await fills()
  await shot('sheet-filled')
  await pageKept()
  await expect(expand()).toHaveAttribute('aria-label', 'Back over the page')
  await expand().click()
  await shows('sheet')
  // Esc: from the whole window to the sheet, then the sheet closes.
  await expand().click()
  await shows('full')
  await esc()
  await shows('sheet')
  await pageKept()
  await esc()
  await expect(split()).toHaveCount(0)
  // The card's title in the top bar brings the card back at once, from the sheet and from the whole window.
  for (const filled of [false, true]) {
    await page.keyboard.press('ControlOrMeta+b')
    await shows('sheet')
    if (filled) (await expand().click(), await shows('full'))
    await page.getByTestId('title-show-card').click()
    await expect(split()).toHaveCount(0)
  }
})

test('the sheet is dragged wider and narrower, moved by the arrow keys, reset, and closed by its own button', async () => {
  await sizeWindow(app, page, ...NARROW)
  await openApp()
  const room = await widthOf(split())
  const start = Math.round(room * 0.7)
  const near = (px: number) => expect.poll(async () => Math.abs((await widthOf(sheet())) - px)).toBeLessThanOrEqual(1)
  const grip = page.getByTestId('sheet-handle')
  await near(start)
  // A click on the grip does nothing: it closed the pane before it was a handle.
  await grip.click()
  await shows('sheet')
  await near(start)
  await drag(page, grip, -90)
  await near(start + 90)
  await drag(page, grip, 60)
  await near(start + 30)
  // Never over all of the card, and never too narrow to use.
  await drag(page, grip, -600)
  await near(room - 64)
  await drag(page, grip, room - 64 - 400)
  await near(440)
  await grip.focus()
  await page.keyboard.press('ArrowLeft')
  await near(472)
  await page.keyboard.press('ArrowRight')
  await page.keyboard.press('ArrowRight')
  await near(440)
  await shows('sheet')
  await reset(page, grip)
  await near(start)
  await pageKept()
  // Dragged far enough right it closes, and opens again as wide as it was.
  await drag(page, grip, -50)
  await near(start + 50)
  await drag(page, page.getByTestId('sheet-handle'), start)
  await expect(split()).toHaveCount(0)
  await page.keyboard.press('ControlOrMeta+b')
  await shows('sheet')
  await near(start + 50)
  // Close, in the toolbar, in sight; and a click on the dimmed card.
  await expect(page.getByTestId('pane-close')).toHaveAttribute('title', 'Close the pane')
  await page.getByTestId('pane-close').click()
  await expect(split()).toHaveCount(0)
  await page.keyboard.press('ControlOrMeta+b')
  await shows('sheet')
  await page.getByTestId('sheet-scrim').click({ position: { x: 40, y: 300 } })
  await expect(split()).toHaveCount(0)
})

test('the sheet keeps its width after a restart, on every card', async () => {
  await sizeWindow(app, page, ...NARROW)
  await openApp()
  await drag(page, page.getByTestId('sheet-handle'), -100)
  const wide = await widthOf(sheet())
  expect(wide).toBeGreaterThan((await widthOf(split())) * 0.7 + 90)
  await restart()
  await sizeWindow(app, page, ...NARROW)
  await openCard(CARD)
  await shows('sheet')
  expect(await widthOf(sheet())).toBe(wide)
  await openCard('Dark mode for the dashboard', 'review')
  await page.keyboard.press('ControlOrMeta+b')
  await shows('sheet')
  expect(await widthOf(sheet())).toBe(wide)
})

test('resizing the window across 1200 px keeps the pane and its page: beside, over, and filling', async () => {
  await sizeWindow(app, page, ...WIDE)
  await openApp()
  await shows('split')
  await sizeWindow(app, page, ...NARROW)
  await shows('sheet')
  await sizeWindow(app, page, ...WIDE)
  await shows('split')
  await expect(page.locator('.browser-left')).toBeVisible()
  // Filling the window, it fills it at any width.
  await expand().click()
  await shows('full')
  await sizeWindow(app, page, ...NARROW)
  await shows('full')
  await fills()
  await sizeWindow(app, page, ...WIDE)
  await shows('full')
  await expand().click()
  await shows('split')
  await pageKept()
})

test('in a wide window the pane is beside the card: dragged, moved by keys, reset, filled, and dragged shut', async () => {
  await sizeWindow(app, page, ...WIDE)
  await openApp()
  const room = await widthOf(split())
  const near = (px: number) => expect.poll(async () => Math.abs((await widthOf(pane())) - px)).toBeLessThanOrEqual(1)
  const handle = page.getByTestId('browser-handle')
  await near(room / 2)
  await drag(page, handle, -100)
  await near(room / 2 + 100)
  // The card always keeps room for itself.
  await drag(page, handle, -500)
  await near(room - 440)
  await handle.focus()
  await page.keyboard.press('ArrowRight')
  await near(room - 440 - 32)
  await reset(page, handle)
  await near(room / 2)
  await expand().click()
  await shows('full')
  await fills()
  await expect(expand()).toHaveAttribute('aria-label', 'Back beside the page')
  // Only a pane over the page has a Close: Try it closes this one.
  await expect(page.getByTestId('pane-close')).toHaveCount(0)
  await expand().click()
  await shows('split')
  await near(room / 2)
  // A window made smaller never pushes the pane past its edge.
  await drag(page, handle, -150)
  await sizeWindow(app, page, 1210, 760)
  await shows('split')
  expect((await rect(pane())).right).toBeLessThanOrEqual(1210)
  expect(await widthOf(page.locator('.browser-left'))).toBeGreaterThanOrEqual(439)
  await pageKept()
  await drag(page, handle, 700)
  await expect(split()).toHaveCount(0)
})

test('a sidebar dragged wide leaves the pane its room: over the card where the two no longer fit side by side', async () => {
  await sizeWindow(app, page, 1240, 800)
  await openApp()
  await shows('split')
  await drag(page, page.getByTestId('sidebar-resize'), 170)
  await shows('sheet')
  expect((await rect(sheet())).right).toBeLessThanOrEqual(1240)
  await reset(page, page.getByTestId('sidebar-resize'))
  await shows('split')
  await pageKept()
})

test('a replay fills a narrow window, and its steps are dragged, hidden and shown, and stay so', async () => {
  await sizeWindow(app, page, ...NARROW)
  await openReplay()
  await shows('sheet')
  const place = page.getByTestId('replay-place')
  await expect(steps()).toBeVisible()
  await place.evaluate((el) => void ((el as HTMLElement & { __here?: number }).__here = 1))
  const small = await widthOf(place)
  await shot('replay')
  await expand().click()
  await shows('full')
  await fills()
  expect(await widthOf(place)).toBeGreaterThan(small + 200)
  await shot('replay-filled')
  // Dragged, by the mouse and the keys, and back.
  const column = page.getByTestId('replay-steps-resize')
  await drag(page, column, 80)
  await expect.poll(() => widthOf(steps())).toBe(208 + 80 - 1)
  await column.focus()
  await page.keyboard.press('ArrowLeft')
  await expect.poll(() => widthOf(steps())).toBe(208 + 48 - 1)
  await reset(page, column)
  await expect.poll(() => widthOf(steps())).toBe(207)
  await drag(page, column, -40)
  // Hidden: the page has the whole pane, and the toolbar still says where the replay is.
  await expect(toggle()).toHaveText('Hide steps')
  await toggle().click()
  await expect(steps()).toHaveCount(0)
  expect(await widthOf(place)).toBe((await widthOf(pane())) - 1)
  await expect(page.getByTestId('replay-words')).toContainText('step 2 of 5')
  await expect(toggle()).toHaveText('Show steps')
  await shot('replay-steps-hidden')
  await expand().click()
  await shows('sheet')
  // The view it plays in is the same one throughout: nothing connected again.
  expect(await place.evaluate((el) => (el as HTMLElement & { __here?: number }).__here)).toBe(1)
  await restart()
  await sizeWindow(app, page, ...NARROW)
  await openReplay()
  await expect(steps()).toHaveCount(0)
  await toggle().click()
  await expect.poll(() => widthOf(steps())).toBe(208 - 40 - 1)
  // A test with no steps has nothing to hide.
  await openInPane({ task: TASK, target: { kind: 'replay', scenario: 'T9', name: 'A page someone only looked at', since: null } })
  await expect(page.getByTestId('replay-words')).toHaveText('Starting the replay…')
  await expect(toggle()).toHaveCount(0)
})

test('a replay beside the card in a wide window fills it and goes back', async () => {
  await sizeWindow(app, page, ...WIDE)
  await openReplay()
  await shows('split')
  await expand().click()
  await shows('full')
  await fills()
  await esc()
  await shows('split')
  await expect(steps()).toBeVisible()
  // Hide steps is over the list it hides, and stays there when the replay is the person's and Take over goes.
  const place = await rect(toggle())
  expect(place.right).toBeLessThan((await rect(steps())).right)
  await page.getByTestId('replay-take-over').click()
  await expect(page.getByTestId('replay-words')).toHaveText('Yours now')
  expect((await rect(toggle())).left).toBe(place.left)
  await expect(steps()).toBeVisible()
})

async function openChatFile() {
  await page.getByTestId('nav-chat').click()
  await page.getByTestId('repo-chat-row').filter({ hasText: CHAT_TITLE }).click()
  await openInPane({ task: CHAT, target: { kind: 'file', chat: CHAT, path: 'invoice.svg' } })
  await expect(page.getByTestId('chat-pane')).toBeVisible()
}

test('a chat’s pane fills the window and goes back, is resized, and is never cut off beside the list of chats', async () => {
  const chatPane = page.getByTestId('chat-pane')
  const area = page.getByTestId('repo-chat')
  /** The pane has the chat's whole width, beside the list. */
  const filled = async () => {
    const [p, a] = [await rect(chatPane), await rect(area)]
    expect([Math.round(p.left - a.left), Math.round(p.right - a.right)]).toEqual([0, 0])
  }
  await sizeWindow(app, page, ...NARROW)
  await openChatFile()
  await shows('sheet')
  await shot('chat')
  await expand().click()
  await shows('full')
  await filled()
  await expect(expand()).toHaveAttribute('aria-label', 'Back over the chat')
  await expand().click()
  await shows('sheet')
  const before = await widthOf(sheet())
  await drag(page, page.getByTestId('sheet-handle'), -40)
  await expect.poll(() => widthOf(sheet())).toBe(before + 40)
  // Wide enough for a card's pane, not for the list, a chat and its pane: over the chat, whole, its buttons in reach.
  await sizeWindow(app, page, 1280, 820)
  await shows('sheet')
  expect((await rect(expand())).right).toBeLessThan(1280)
  await expect(page.getByTestId('pane-close')).toBeInViewport({ ratio: 1 })
  // Hidden, the list gives the two their room side by side.
  await page.getByTestId('chats-toggle').click()
  await shows('split')
  await page.getByTestId('chats-toggle').click()
  await shows('sheet')
  await sizeWindow(app, page, ...WIDE)
  await shows('split')
  await expand().click()
  await shows('full')
  await filled()
  await expect(expand()).toHaveAttribute('aria-label', 'Back beside the chat')
  await esc()
  await shows('split')
  await page.getByTestId('pane-close').click()
  await expect(chatPane).toHaveCount(0)
})

test('zoomed in on a wide screen, the pane is a sheet that follows the pointer and fills the window', async () => {
  const zoom = 1.3
  await sizeWindow(app, page, 1470, 900, zoom)
  await openApp()
  await shows('sheet')
  const start = await widthOf(sheet())
  await drag(page, page.getByTestId('sheet-handle'), -80)
  await expect.poll(async () => Math.abs((await widthOf(sheet())) - start - 80)).toBeLessThanOrEqual(2)
  await expand().focus()
  await page.keyboard.press('Enter')
  await shows('full')
  await fills()
  await pageKept()
  await esc()
  await shows('sheet')
  await drag(page, page.getByTestId('sidebar-resize'), 60)
  await expect.poll(async () => Math.abs((await widthOf(page.getByTestId('sidebar'))) - 280)).toBeLessThanOrEqual(2)
  await shot('zoomed')
})

// ------------------------------------------------------------------------------------------------ the guard

/** Whatever the pane shows now fills a narrow window and goes back, with the button in sight. */
async function fillsAndBack(what: string, of = pane()) {
  await shows('sheet')
  await expect(expand(), what).toBeInViewport({ ratio: 1 })
  await expect(page.getByTestId('pane-close'), what).toBeInViewport({ ratio: 1 })
  await expand().click()
  await shows('full')
  expect((await rect(of)).right, what).toBeGreaterThan(NARROW[0] - 2)
  await expand().click()
  await shows('sheet')
}

test('everything a pane can show has Fill the window in a narrow window, and Close', async () => {
  await sizeWindow(app, page, ...NARROW)
  const seen = new Set<string>()
  /** `icon`: what its tab shows, where that is not its kind. */
  const tab = async (kind: string, icon = kind) => {
    await expect(pane().locator('[data-testid=pane-tab][aria-selected=true]')).toHaveAttribute('data-kind', icon)
    seen.add(kind)
    await fillsAndBack(kind)
  }
  await openApp()
  await tab('app')
  await expect(pane().locator('[data-testid=pane-tab][data-name=Admin]')).toBeVisible()
  await openInPane({ task: TASK, target: { kind: 'page', id: 'admin' } })
  await tab('page', 'tool')
  await openInPane({ task: TASK, target: { kind: 'file', chat: `${TASK}/chat:c1`, path: 'pages/report.html' } })
  await tab('file')
  await openInPane({ task: TASK, target: { kind: 'url', url: 'http://127.0.0.1:9/elsewhere' } })
  await tab('web')
  await pane().getByTestId('pane-new-tab').click()
  await tab('new', 'web')
  await openInPane({ task: TASK, target: { kind: 'live' } })
  await tab('live')
  await openInPane({ task: TASK, target: { kind: 'replay', scenario: 'T1', name: 'An admin exports 2,400 members and gets the link', since: null } })
  await tab('replay')
  // Every kind of tab there is (PaneTabs.tsx Tab): a new one is shown here too, or this fails.
  const kinds = /interface Tab \{[\s\S]*?\bkind: ([^\n]+)/.exec(readFileSync(join(root, 'src', 'renderer', 'src', 'components', 'PaneTabs.tsx'), 'utf8'))![1]
  expect([...seen].sort()).toEqual([...kinds.matchAll(/'(\w+)'/g)].map((m) => m[1]).sort())
  // Software that isn't a web page: Try it's own pane, alone and with a file beside it.
  await openCard('Dark mode for the dashboard', 'review')
  await page.keyboard.press('ControlOrMeta+b')
  await expect(page.getByTestId('try-pane')).toBeVisible()
  await fillsAndBack('try it', page.getByTestId('try-pane'))
  await openChatFile()
  await fillsAndBack('chat', page.getByTestId('chat-pane'))
})
