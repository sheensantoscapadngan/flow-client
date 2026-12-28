// Every column can be made wider and narrower (design.md section 10, "Columns"), on demo data: the sidebar, the list of
// chats, a change's files, and the Ask panel pinned to the side, in a window of 1134 px and in a wide one, by the mouse,
// the arrow keys and a double-click; what is remembered after a restart, and that it all still works where nothing can
// be remembered; the list of chats hidden and shown; and that no width leaves the open chat too little to read or type
// in. The last test is the guard for all columns, today's and later ones: each page is looked at for one with no handle.
// Views go to docs/ux/columns-*.png.
import { _electron as electron, expect, test, type ElectronApplication, type Locator, type Page } from '@playwright/test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeApp } from '../helpers/close-app.mts'
import { columnsWithoutHandle, drag, rect, reset, sizeWindow, widthOf } from '../helpers/sizes.mts'

const root = join(import.meta.dirname, '..', '..')
const shots = join(root, 'docs', 'ux')
const CARD = 'Export members as CSV'
const NARROW = [1134, 760] as const
const WIDE = [1600, 900] as const
const LONG_TITLE = 'Could every shopper get one invoice a month with all of their orders, refunds and delivery fees listed?'
let app: ElectronApplication
let page: Page
let userData: string

async function launch() {
  app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root], cwd: root,
    env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '20' } as Record<string, string>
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
  userData = mkdtempSync(join(tmpdir(), 'flow-app-columns-'))
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ repos: ['/fixture/repo'] }))
  await launch()
})

test.afterEach(async () => {
  await closeApp(app)
  rmSync(userData, { recursive: true, force: true })
})

async function shot(name: string) {
  // As it is at rest: no handle in focus from a key pressed on it.
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
  for (const theme of ['light', 'dark'] as const) {
    await app.evaluate(({ nativeTheme }, t) => (nativeTheme.themeSource = t), theme)
    await page.emulateMedia({ colorScheme: theme })
    await page.mouse.move(2, 2)
    await page.waitForTimeout(300)
    const png = await app.evaluate(async ({ BrowserWindow }) =>
      (await BrowserWindow.getAllWindows().find((w) => !w.webContents.isOffscreen())!.capturePage()).toPNG().toString('base64'))
    writeFileSync(join(shots, `columns-${name}-${theme}.png`), Buffer.from(png, 'base64'))
  }
  await app.evaluate(({ nativeTheme }) => (nativeTheme.themeSource = 'light'))
  await page.emulateMedia({ colorScheme: 'light' })
}

const at = (id: string) => page.getByTestId(id)
const handle = (id: string) => page.getByTestId(`${id}-resize`)
const is = (of: Locator, px: number, what?: string) => expect.poll(async () => Math.abs((await widthOf(of)) - px), what).toBeLessThanOrEqual(1)

async function openCard(title: string) {
  await at('nav-build').click()
  await at('tile').filter({ hasText: title }).locator('.tile-title').click()
  await expect(at('head-row')).toBeVisible()
}
async function openChanges() {
  await openCard('Rate limit the login endpoint')
  await at('head-row').getByTestId('view-changes').or(at('head-row').getByTestId('pr-size')).click()
  await expect(at('changes-files')).toBeVisible()
}
/** The changes are over the whole window: nothing else is in reach until they are closed. */
async function closeChanges() {
  await page.keyboard.press('Escape')
  await expect(at('changes')).toHaveCount(0)
}
async function openChats() {
  await at('nav-chat').click()
  await expect(at('repo-chat')).toBeVisible()
}
/** Nothing in the page, or in `within` it, is wider than its place. */
async function noSideways(within = '.content') {
  expect(await page.evaluate((s) => {
    const el = document.querySelector(s)!
    return [document.documentElement, el].map((e) => e.scrollWidth - e.clientWidth)
  }, within)).toEqual([0, 0])
}

/** The one handle, on any column: dragged, held at its least and its most, moved by the arrow keys, and put back.
 * `out`: +1 where dragging right makes it wider, -1 where dragging left does. */
async function sizes(column: Locator, grip: Locator, { start, min, max, out = 1 }: { start: number; min: number; max: number; out?: 1 | -1 }) {
  await is(column, start, 'where it starts')
  // A click on it changes nothing.
  await grip.click()
  await is(column, start, 'after a click')
  await drag(page, grip, 30 * out)
  await is(column, start + 30, 'dragged wider')
  await drag(page, grip, -50 * out)
  await is(column, Math.max(min, start - 20), 'dragged narrower')
  await drag(page, grip, -500 * out)
  await is(column, min, 'at its least')
  await grip.focus()
  await page.keyboard.press(out > 0 ? 'ArrowRight' : 'ArrowLeft')
  await is(column, min + 32, 'an arrow key wider')
  await page.keyboard.press(out > 0 ? 'ArrowLeft' : 'ArrowRight')
  await is(column, min, 'an arrow key narrower')
  // As far as the window lets the pointer go, twice: a column near the edge has no room for it in one.
  await drag(page, grip, 700 * out)
  await drag(page, grip, 700 * out)
  await is(column, max, 'at its most')
  await expect(grip).toHaveAttribute('aria-valuenow', String(max))
  await expect(grip).toHaveAttribute('aria-valuemax', String(max))
  await reset(page, grip)
  await is(column, start, 'after a double-click')
}

for (const [name, size] of [['narrow', NARROW], ['wide', WIDE]] as [string, readonly [number, number]][]) {
  test(`the sidebar, the list of chats and the files of a change are sized by hand in a ${name} window`, async () => {
    await sizeWindow(app, page, ...size)
    await sizes(at('sidebar'), handle('sidebar'), { start: 220, min: 180, max: 400 })
    await openChats()
    const room = size[0] - 220
    await sizes(at('repo-chats'), handle('chats'), { start: Math.round(Math.min(280, room * 0.26)), min: 180, max: Math.min(480, room - 440) })
    await openChanges()
    await sizes(at('changes-files'), handle('changes-files'), { start: 300, min: 180, max: 640 })
    await drag(page, handle('changes-files'), 160)
    await noSideways()
    if (name === 'narrow') await shot('files')
  })
}

test('the Ask panel pinned to the side is sized by hand, and the page moves over for it', async () => {
  await sizeWindow(app, page, 1440, 900)
  await openCard(CARD)
  await at('tab-decisions').click()
  const row = at('decision').first()
  await row.focus()
  await page.keyboard.press('a')
  const panel = at('inline-ask')
  await expect(panel).toBeVisible()
  // Floating, it sits by what it is about, at its one width.
  await expect(handle('ask-pin')).toHaveCount(0)
  await panel.getByTestId('ask-pin').click()
  await expect(panel).toHaveAttribute('data-mode', 'pinned')
  await sizes(panel, handle('ask-pin'), { start: 448, min: 320, max: 640, out: -1 })
  await drag(page, handle('ask-pin'), -120)
  await is(panel, 568)
  await expect.poll(async () => (await rect(row)).right <= (await rect(panel)).left).toBe(true)
  await shot('ask')
})

test('widths and hidden lists are kept after a restart, and a smaller window only borrows from them', async () => {
  await sizeWindow(app, page, ...WIDE)
  await drag(page, handle('sidebar'), 130)
  await openChanges()
  await drag(page, handle('changes-files'), 200)
  await closeChanges()
  await openChats()
  await drag(page, handle('chats'), 180)
  await is(at('repo-chats'), 460)
  await restart()
  // Narrower, each shows what fits beside it and leaves the rest its room.
  await sizeWindow(app, page, ...NARROW)
  await is(at('sidebar'), 350)
  await openChats()
  await is(at('repo-chats'), 1134 - 350 - 440)
  await is(at('repo-chat'), 440)
  // As wide as it was once there is room again.
  await sizeWindow(app, page, ...WIDE)
  await is(at('repo-chats'), 460)
  await at('chats-toggle').click()
  await expect(at('repo-chats')).toHaveCount(0)
  await openChanges()
  await is(at('changes-files'), 500)
  await restart()
  await sizeWindow(app, page, ...WIDE)
  await openChats()
  await expect(at('repo-chats')).toHaveCount(0)
  await expect(at('chats-toggle')).toHaveText('Show chats')
  await at('chats-toggle').click()
  await is(at('repo-chats'), 460)
})

test('the list of chats is hidden and shown from the page’s header, and the open chat takes the room', async () => {
  await sizeWindow(app, page, ...NARROW)
  await openChats()
  const toggle = at('chats-toggle')
  const chat = await widthOf(at('repo-chat'))
  const list = await widthOf(at('repo-chats'))
  await at('composer-input').fill('Half a thought')
  await expect(toggle).toHaveText('Hide chats')
  await expect(toggle).toHaveAttribute('aria-expanded', 'true')
  // In the top bar, which drags the window: a click on it is the button's.
  expect(await toggle.evaluate((el) => getComputedStyle(el.parentElement!).getPropertyValue('-webkit-app-region'))).toBe('no-drag')
  const place = await rect(toggle)
  await toggle.click()
  await expect(at('repo-chats')).toHaveCount(0)
  await is(at('repo-chat'), chat + list)
  // It stays in its place, says what it does now, and the chat is as it was.
  await expect(toggle).toHaveText('Show chats')
  await expect(toggle).toHaveAttribute('aria-expanded', 'false')
  expect((await rect(toggle)).left).toBe(place.left)
  await expect(at('composer-input')).toHaveValue('Half a thought')
  await noSideways()
  await shot('chats-hidden')
  // Reached from ⌘K too, and with the sidebar hidden as well.
  await page.keyboard.press('ControlOrMeta+k')
  await at('palette-item').filter({ hasText: 'Show the list of chats' }).click()
  await expect(at('repo-chats')).toBeVisible()
  await page.keyboard.press('ControlOrMeta+\\')
  await expect(at('sidebar')).toHaveCount(0)
  await toggle.click()
  await expect(at('repo-chats')).toHaveCount(0)
  await expect(toggle).toBeInViewport({ ratio: 1 })
  await is(at('repo-chat'), NARROW[0])
  await toggle.click()
  await expect(at('repo-chats')).toBeVisible()
})

test('a chat reads and types well however wide its list is, long names, chips and all', async () => {
  await sizeWindow(app, page, ...NARROW)
  await openChats()
  // A long name, a branch and a pull request with long names of their own.
  await at('repo-chat-row').filter({ hasText: 'Empty states' }).click()
  await page.evaluate(async (title) => {
    const chat = (await window.flow.repoChats.list())!.find((c) => c.title.startsWith('Empty states'))!
    await window.flow.repoChats.rename(chat.id, title)
    await window.flow.repoChats.setBranch(chat.id, { github: 'acme/api', pr: 57 })
  }, LONG_TITLE)
  await expect(at('repo-chat-heading')).toHaveText(LONG_TITLE, { timeout: 15_000 })
  await expect(at('repo-chat-pr')).toBeVisible()
  const fits = async (what: string) => {
    await noSideways()
    await noSideways('[data-testid=repo-chat-list]')
    await noSideways('[data-testid=repo-chat]')
    const chat = await rect(at('repo-chat'))
    const head = at('repo-chat-head')
    // The name gives way with an end that says so, and still shows some of itself; every button and chip is whole.
    expect(await widthOf(at('repo-chat-heading')), what).toBeGreaterThan(100)
    for (const el of [...await head.getByRole('button').all(), ...await at('repo-chat-repo').all(), at('composer-input')]) {
      const r = await rect(el)
      expect(r.width, what).toBeGreaterThan(0)
      expect([r.left >= chat.left, r.right <= chat.right], what).toEqual([true, true])
    }
    expect(await widthOf(at('composer-input')), what).toBeGreaterThan(300)
    // Each chat in the list is whole in it.
    const list = await rect(at('repo-chats'))
    for (const row of await at('repo-chat-row').all()) {
      const r = await rect(row)
      expect([r.left >= list.left, r.right <= list.right], what).toEqual([true, true])
    }
  }
  await fits('as it starts')
  await drag(page, handle('chats'), 500)
  await is(at('repo-chat'), 440)
  await fits('at its widest')
  await shot('chats-widest')
  await drag(page, handle('chats'), -600)
  await is(at('repo-chats'), 180)
  await fits('at its narrowest')
  await shot('chats-narrowest')
  // The smallest window there is, zoomed in, with the sidebar as wide as it goes: the chat keeps what there is.
  await drag(page, handle('sidebar'), 400)
  await is(at('sidebar'), 400)
  await is(at('repo-chat'), 1134 - 400 - 180)
  await sizeWindow(app, page, 980, 640, 1.3)
  await expect.poll(async () => (await rect(at('repo-chat'))).right).toBeLessThanOrEqual(754)
  await noSideways()
})

test('a slide-over beside a sidebar dragged wide leaves it, and some of the page, in sight', async () => {
  await sizeWindow(app, page, ...NARROW)
  await drag(page, handle('sidebar'), 180)
  await is(at('sidebar'), 400)
  await openCard(CARD)
  await at('read-plan').click()
  const plan = at('plan-sheet')
  await expect(plan).toBeVisible()
  await drag(page, at('sheet-resize'), -900)
  await expect.poll(async () => (await rect(plan)).left).toBe(400 + 140)
  await reset(page, at('sheet-resize'))
  await is(plan, 1134 / 2)
})

test('where nothing can be remembered, every column and list still works', async () => {
  await page.addInitScript(() => {
    Object.defineProperty(window, 'localStorage', { get: () => { throw new DOMException('denied', 'SecurityError') } })
  })
  await page.reload()
  await expect(at('nav-build')).toBeVisible()
  expect(await page.evaluate(() => { try { return String(localStorage) } catch (e) { return (e as Error).name } })).toBe('SecurityError')
  await sizeWindow(app, page, ...NARROW)
  await drag(page, handle('sidebar'), 60)
  await is(at('sidebar'), 280)
  await openChats()
  await drag(page, handle('chats'), 40)
  await is(at('repo-chats'), 262)
  await at('chats-toggle').click()
  await expect(at('repo-chats')).toHaveCount(0)
  // For as long as the window is open, it holds.
  await openChanges()
  await closeChanges()
  await openChats()
  await expect(at('repo-chats')).toHaveCount(0)
  await at('chats-toggle').click()
  await is(at('repo-chats'), 262)
  await reset(page, handle('sidebar'))
  await is(at('sidebar'), 220)
})

test('no column on any page is left at a fixed width without a handle', async () => {
  await sizeWindow(app, page, ...NARROW)
  const every = async (what: string) => {
    expect(await columnsWithoutHandle(page), what).toEqual([])
    // A handle over what drags the window (the sidebar, the top bar) is a handle still. Playwright's own clicks never go
    // through those regions, so what is checked is the style.
    expect(await page.locator('[role=separator][aria-orientation=vertical]').evaluateAll((all) =>
      all.filter((el) => getComputedStyle(el).getPropertyValue('-webkit-app-region') !== 'no-drag').map((el) => (el as HTMLElement).dataset.testid)), what).toEqual([])
  }
  // The check itself: a column drawn with a line and no handle is found, whatever draws it, and one with its handle isn't.
  await openChats()
  await every('Chat')
  await page.evaluate(() => {
    const planted = document.createElement('div')
    planted.dataset.testid = 'planted'
    planted.style.cssText = 'flex:none;width:240px;border-right:1px solid #888'
    document.querySelector('[data-testid=chats-page]')!.prepend(planted)
  })
  expect(await columnsWithoutHandle(page)).toEqual(['div[planted] 240 px wide'])
  await page.evaluate(() => document.querySelector('[data-testid=planted]')!.remove())
  // Every page of the sidebar.
  const navs = await page.locator('[data-testid=sidebar] button[data-testid^=nav-]').evaluateAll((all) => all.map((n) => (n as HTMLElement).dataset.testid!))
  expect(navs.length).toBeGreaterThanOrEqual(5)
  for (const nav of navs) {
    await at(nav).click()
    await expect(at(nav)).toHaveAttribute('aria-current', 'page')
    await page.waitForTimeout(200)
    await every(nav)
  }
  // A card of each board, on each of its tabs, and what opens over it.
  for (const [board, title] of [['build', CARD], ['review', 'Dark mode for the dashboard']] as const) {
    await at(`nav-${board}`).click()
    await at('tile').filter({ hasText: title }).locator('.tile-title').click()
    await expect(at('head-row')).toBeVisible()
    for (const tab of await page.locator('[role=tab][data-testid^=tab-]').all()) {
      await tab.click()
      await page.waitForTimeout(150)
      await every(`${title}, ${await tab.textContent()}`)
    }
  }
  await openCard(CARD)
  await at('read-plan').click()
  await expect(at('plan-sheet')).toBeVisible()
  await every('the plan')
  await page.keyboard.press('Escape')
  await openChanges()
  await every('the changes')
})
