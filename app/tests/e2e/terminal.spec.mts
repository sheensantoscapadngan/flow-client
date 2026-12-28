// Terminals inside the app (design.md, "Terminals") on demo data: the terminal button beside Try it shows a card's
// terminals panel at the foot of the card, below the page and the browser pane, with a real shell in a throwaway
// folder named for the card (the demo never opens one in a real repository); the browser page and a terminal show
// together; what is typed runs and its output shows; a second terminal is numbered; closing one at its prompt just
// closes it, and closing one running a program asks first; the pane's "+" New terminal opens one in the panel, not as
// a tab; hiding the panel, leaving the card and a reload bring the terminals back with what they showed; its height is
// dragged from its top edge, the pointer over the browser page or not, moved by the arrow keys and put back; Ctrl+` is the
// card's panel on a card and the panel of the terminals outside any card elsewhere. The shell is /bin/sh with a
// throwaway HOME, so nobody's startup files run. Views go to docs/ux/terminal-{light,dark}.png,
// card-terminal-{light,dark}.png, terminal-panel-{light,dark}.png and terminal-narrow.png.
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeApp } from '../helpers/close-app.mts'
import { dragDown, heightOf, rect, reset } from '../helpers/sizes.mts'

const root = join(import.meta.dirname, '..', '..')
const shots = join(root, 'docs', 'ux')
let app: ElectronApplication
let page: Page
let userData: string
let home: string
const TMP = '/tmp/flow-e2e'

test.beforeAll(async () => {
  mkdirSync(TMP, { recursive: true })
  userData = mkdtempSync(join(tmpdir(), 'flow-app-terminal-'))
  home = realpathSync(mkdtempSync(join(tmpdir(), 'flow-app-terminal-home-')))
  writeFileSync(join(home, '.profile'), "PS1='$ '; export PS1\n")
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ repos: ['/fixture/repo'] }))
  app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root],
    cwd: root,
    env: {
      ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '20', FLOW_APP_DEMO_SPEED: '3',
      FLOW_APP_INHERIT_ENV: '1', SHELL: '/bin/sh', HOME: home, ENV: '', BASH_ENV: '',
      // The demo's folders go here, so the screenshots show a short path that names nothing of this machine's.
      TMPDIR: TMP
    } as Record<string, string>
  })
  await app.evaluate(({ shell }) => {
    shell.openExternal = async () => {}
  })
  page = await app.firstWindow()
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1440, 900))
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.evaluate(() => localStorage.clear())
})

test.afterAll(async () => {
  await closeApp(app)
  rmSync(userData, { recursive: true, force: true })
  rmSync(home, { recursive: true, force: true })
})

async function shot(name: string, themes: readonly ('light' | 'dark')[] = ['light', 'dark']) {
  for (const theme of themes) {
    await app.evaluate(({ nativeTheme }, t) => (nativeTheme.themeSource = t), theme)
    await page.emulateMedia({ colorScheme: theme })
    await page.waitForTimeout(400)
    const png = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].capturePage()).toPNG().toString('base64'))
    writeFileSync(join(shots, themes.length > 1 ? `${name}-${theme}.png` : `${name}.png`), Buffer.from(png, 'base64'))
  }
  await app.evaluate(({ nativeTheme }) => (nativeTheme.themeSource = 'light'))
  await page.emulateMedia({ colorScheme: 'light' })
}

const pane = () => page.getByTestId('browser-pane')
const panel = () => page.getByTestId('card-terminal-panel')
const button = () => page.getByTestId('card-terminal-button')
const tab = (name: string) => panel().locator(`[data-testid=pane-tab][data-name="${name}"]`)
const shown = () => panel().locator('[data-testid=terminal][data-visible]')
/** What the shown terminal has on its screen. */
const screen = (where = shown()) => where.locator('.xterm-rows')

async function typeIn(where: ReturnType<typeof shown>, line: string) {
  await where.getByTestId('terminal-screen').click()
  await page.keyboard.type(line)
  await page.keyboard.press('Enter')
}

async function openCard() {
  await page.getByTestId('nav-build').click()
  await page.getByText('Export members as CSV', { exact: true }).first().click()
  await expect(page.getByTestId('try-it-header')).toBeVisible()
}

/** How long the terminal button takes to show the panel, in ms: from the click to the panel in the page. */
async function timeToPanel(): Promise<number> {
  await page.evaluate(() => {
    const w = window as unknown as { panelAt?: number; clickAt?: number }
    w.panelAt = undefined
    const b = document.querySelector('[data-testid=card-terminal-button]')!
    b.addEventListener('click', () => (w.clickAt = performance.now()), { capture: true, once: true })
    const seen = new MutationObserver(() => {
      if (!document.querySelector('[data-testid=card-terminal-panel]')) return
      w.panelAt = performance.now()
      seen.disconnect()
    })
    seen.observe(document.body, { childList: true, subtree: true })
  })
  await button().click()
  await expect(panel()).toBeVisible()
  return page.evaluate(() => {
    const w = window as unknown as { panelAt: number; clickAt: number }
    return w.panelAt - w.clickAt
  })
}

test('the terminal button beside Try it opens a terminal in the card\'s folder, at once; what is typed runs there', async () => {
  await openCard()
  await expect(pane()).toHaveCount(0)
  // Beside Try it, its size, saying what it does.
  const [tryBox, termBox] = [(await page.getByTestId('try-it-header').boundingBox())!, (await button().boundingBox())!]
  expect(termBox.height).toBe(tryBox.height)
  expect(Math.abs(termBox.x - (tryBox.x + tryBox.width))).toBeLessThan(16)
  await expect(button()).toHaveAttribute('title', /Terminal in this change’s folder/)
  await expect(button()).toHaveAttribute('aria-pressed', 'false')
  const ms = await timeToPanel()
  console.log(`terminal button → panel shown: ${ms.toFixed(1)} ms`)
  expect(ms).toBeLessThan(100)
  await expect(button()).toHaveAttribute('aria-pressed', 'true')
  await expect(tab('Terminal')).toHaveAttribute('aria-selected', 'true')
  await expect(shown()).toHaveAttribute('data-state', 'running', { timeout: 15_000 })
  // Every column shows: none under the scrollbar, whatever space is around the terminal.
  const [right, columns] = await shown().getByTestId('terminal-screen').evaluate((el) =>
    [el.getBoundingClientRect().right, el.querySelector('.xterm-screen')!.getBoundingClientRect().right])
  expect(columns).toBeLessThanOrEqual(right - 14)
  // Where it runs, on the panel's strip: the demo's throwaway folder for this card.
  await expect(panel().getByTestId('terminal-place-line')).toContainText('flow-demo-terminals/members-csv')
  await typeIn(shown(), 'pwd')
  await expect(screen()).toContainText('flow-demo-terminals/members-csv')
  // Typed as hel""lo, so only the output reads hello.
  await typeIn(shown(), 'echo hel""lo')
  await expect(screen()).toContainText('hello')
  // A program's colours come through.
  await typeIn(shown(), "printf '\\033[32mrea''dy\\033[0m\\n'")
  await expect(screen().locator('span', { hasText: 'ready' }).first()).toHaveClass(/xterm-fg-2/)
  await shot('terminal')
})

test('with Try it open, the browser page and a terminal show together', async () => {
  await page.getByTestId('try-it-header').click()
  await expect(pane()).toHaveAttribute('data-state', 'running', { timeout: 15_000 })
  const web = pane().locator('webview:visible').first()
  await expect(web).toBeVisible()
  // The panel stays, below the page and the pane, and the terminal still answers.
  await expect(panel()).toBeVisible()
  await typeIn(shown(), 'echo h""i t""here')
  await expect(screen()).toContainText('hi there')
  const [paneBox, webBox, panelBox] = [(await pane().boundingBox())!, (await web.boundingBox())!, (await panel().boundingBox())!]
  expect(webBox.height).toBeGreaterThan(200)
  expect(panelBox.y).toBeGreaterThanOrEqual(paneBox.y + paneBox.height - 1)
  expect(panelBox.width).toBeGreaterThan(paneBox.width)
  // No terminal is a tab of the pane any more, and its toolbar has no terminal button.
  await expect(pane().getByTestId('terminal')).toHaveCount(0)
  await expect(pane().getByTestId('pane-new-terminal')).toHaveCount(0)
  await shot('card-terminal')
})

test('the panel is made taller and shorter by its top edge, over the page above it too, by keys, and put back', async () => {
  const size = async (width: number, height: number) => {
    await app.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setContentSize(w, h), [width, height])
    await page.setViewportSize({ width, height })
  }
  await size(1134, 760)
  const edge = panel().getByTestId('terminal-panel-resize')
  const is = (px: number, what: string) => expect.poll(async () => Math.abs((await heightOf(panel())) - px), what).toBeLessThanOrEqual(1)
  /** The page in the pane is the one that was there: loaded again, it has lost the mark. */
  const inPage = (script: string) => app.evaluate(async ({ webContents }, code) =>
    webContents.getAllWebContents().find((w) => w.getType() === 'webview' && !w.isDestroyed())!.executeJavaScript(code, true), script)
  await inPage('window.__here = 1')
  await is(300, 'where it starts')
  // The app's page is right above the panel, where the drag goes.
  const [web, at] = [await rect(pane().locator('webview:visible').first()), await rect(edge)]
  expect(Math.abs(web.bottom - at.bottom)).toBeLessThan(8)
  expect(web.left).toBeLessThan(at.left + at.width / 2)
  await edge.click()
  await is(300, 'after a click')
  await dragDown(page, edge, -150)
  await is(450, 'dragged up over the page')
  await dragDown(page, edge, 100)
  await is(350, 'dragged down')
  // The page above always keeps room, and the panel enough for a few lines.
  await dragDown(page, edge, -700)
  await is(760 - 160, 'at its most')
  await expect(edge).toHaveAttribute('aria-valuenow', String(760 - 160))
  await expect(edge).toHaveAttribute('aria-valuemax', String(760 - 160))
  await dragDown(page, edge, 700)
  await is(140, 'at its least')
  await edge.focus()
  await page.keyboard.press('ArrowUp')
  await page.keyboard.press('ArrowUp')
  await is(140 + 64, 'the arrow keys, up')
  await page.keyboard.press('ArrowDown')
  await is(140 + 32, 'the arrow keys, down')
  await reset(page, edge)
  await is(300, 'after a double-click')
  // Kept as the person left it: a smaller window shows it shorter, a taller one brings it back, and so does a reload.
  await dragDown(page, edge, -200)
  await size(1134, 600)
  await is(600 - 160, 'in a smaller window')
  await size(1134, 760)
  await is(500, 'with room again')
  expect(await inPage('window.__here')).toBe(1)
  await page.reload()
  await openCard()
  await is(500, 'after a reload')
  await expect(pane().locator('webview:visible').first()).toBeVisible({ timeout: 15_000 })
  await reset(page, edge)
  await is(300, 'put back')
  await size(1440, 900)
})

test('a second terminal is numbered; one at its prompt closes at once, one running a program asks first', async () => {
  await panel().getByTestId('pane-new-tab').click()
  await expect(tab('Terminal 2')).toHaveAttribute('aria-selected', 'true')
  await expect(shown()).toHaveAttribute('data-state', 'running', { timeout: 15_000 })
  await typeIn(shown(), 'echo sec""ond')
  await expect(screen()).toContainText('second')
  // The first one kept its own screen.
  await tab('Terminal').click()
  await expect(screen()).toContainText('hello')
  await expect(screen()).not.toContainText('sec')

  await tab('Terminal 2').click()
  await typeIn(shown(), 'sleep 600')
  // The shell says the program runs in front once it started; asked until it does.
  await expect.poll(async () => {
    const id = await shown().getAttribute('data-id')
    return page.evaluate(async (i) => (await (window as unknown as { flow: { terminal: { busy: (id: string) => Promise<{ busy: boolean }> } } }).flow.terminal.busy(i!)).busy, id)
  }).toBe(true)
  await tab('Terminal 2').getByTestId('close-tab').click()
  const ask = page.getByTestId('terminal-close-ask')
  await expect(ask).toContainText('sleep is still running in Terminal 2. Close it anyway?')
  await ask.getByRole('button', { name: 'Cancel' }).click()
  await expect(tab('Terminal 2')).toHaveCount(1)
  await tab('Terminal 2').getByTestId('close-tab').click()
  await page.getByTestId('terminal-close-ask-ok').click()
  await expect(tab('Terminal 2')).toHaveCount(0)
  await expect(panel().getByTestId('terminal')).toHaveCount(1)
})

test('the pane\'s "+" New terminal opens one in the panel; it closes at its prompt without a question', async () => {
  await pane().getByTestId('pane-new-tab').click()
  const offer = pane().locator('[data-testid=pane-suggestion][data-kind=terminal]')
  await expect(offer).toContainText('New terminal')
  await offer.click()
  await expect(pane().locator('[data-testid=pane-tab][data-name="New tab"]')).toHaveCount(0)
  await expect(tab('Terminal 2')).toHaveAttribute('aria-selected', 'true')
  await expect(shown()).toHaveAttribute('data-state', 'running', { timeout: 15_000 })
  await tab('Terminal 2').getByTestId('close-tab').click()
  await expect(page.getByTestId('terminal-close-ask')).toHaveCount(0)
  await expect(tab('Terminal 2')).toHaveCount(0)
})

test('a sheet on the card ends where the terminals panel starts, beside the browser pane or not', async () => {
  const sheet = page.getByTestId('plan-sheet')
  const column = page.locator('.browser-left')
  /** The sheet's foot is at or above the panel's top: it never runs down over the terminals. */
  const above = async () => {
    const [s, p] = [(await sheet.boundingBox())!, (await panel().boundingBox())!]
    return s.y + s.height - p.y
  }
  const readPlan = async () => {
    await page.getByTestId('more').click()
    await page.getByTestId('read-plan').click()
    await expect(sheet).toBeVisible()
  }
  // Beside the browser pane: on the card's column, and above the panel.
  await expect(pane()).toBeVisible()
  await readPlan()
  expect(await above()).toBeLessThanOrEqual(1)
  const [s, c] = [(await sheet.boundingBox())!, (await column.boundingBox())!]
  expect(s.x + s.width).toBeLessThanOrEqual(c.x + c.width + 1)
  // The panel dragged taller: the sheet follows it up.
  const before = (await panel().boundingBox())!
  const edge = (await panel().getByTestId('terminal-panel-resize').boundingBox())!
  await page.mouse.move(edge.x + edge.width / 2, edge.y + edge.height / 2)
  await page.mouse.down()
  await page.mouse.move(edge.x + edge.width / 2, edge.y + edge.height / 2 - 120, { steps: 6 })
  await page.mouse.up()
  await expect.poll(async () => (await panel().boundingBox())!.y).toBeLessThan(before.y - 60)
  await expect.poll(above).toBeLessThanOrEqual(1)
  await page.keyboard.press('Escape')
  await expect(sheet).toHaveCount(0)
  // The card alone: the sheet still ends where the panel starts.
  await page.keyboard.press('ControlOrMeta+b')
  await expect(pane()).toHaveCount(0)
  await readPlan()
  expect(await above()).toBeLessThanOrEqual(1)
  // The panel hidden: the sheet runs down to the window's foot.
  await button().click()
  await expect(panel()).toHaveCount(0)
  await expect.poll(async () => { const b = (await sheet.boundingBox())!; return Math.round(b.y + b.height) }).toBe(900)
  await page.keyboard.press('Escape')
  await expect(sheet).toHaveCount(0)
  await button().click()
  await expect(panel()).toBeVisible()
  await page.keyboard.press('ControlOrMeta+b')
  await expect(pane()).toBeVisible()
})

test('hidden, left and reloaded, the terminals come back with what they showed, still running', async () => {
  // Hidden and shown again: the same terminal.
  await button().click()
  await expect(panel()).toHaveCount(0)
  await button().click()
  await expect(tab('Terminal')).toHaveCount(1)
  await expect(screen()).toContainText('hello', { timeout: 15_000 })
  // Another page and back: the panel is as it was.
  await page.getByTestId('nav-build').click()
  await expect(panel()).toHaveCount(0)
  await openCard()
  await expect(screen()).toContainText('hello', { timeout: 15_000 })
  // Every size the window tells a shell: one attached while hidden is never told xterm's unfitted 80×24.
  await app.evaluate(({ ipcMain }) => {
    const g = globalThis as unknown as { termSizes: number[][] }
    g.termSizes = []
    ipcMain.on('term-resize', (_e, _id, cols: number, rows: number) => g.termSizes.push([cols, rows]))
  })
  await page.reload()
  await openCard()
  await expect(tab('Terminal')).toHaveCount(1)
  await expect(screen()).toContainText('hello', { timeout: 15_000 })
  await typeIn(shown(), 'echo after""-reload')
  await expect(screen()).toContainText('after-reload')
  const sizes = await app.evaluate(() => (globalThis as unknown as { termSizes: number[][] }).termSizes)
  expect(sizes).not.toContainEqual([80, 24])
})

test('a narrow window: the terminal fits the panel', async () => {
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1000, 720))
  await page.setViewportSize({ width: 1000, height: 720 })
  await expect.poll(async () => (await panel().boundingBox())!.width).toBeLessThan(1000)
  await typeIn(shown(), 'stty size')
  const box = (await shown().boundingBox())!
  // stty's answer, on a line of its own: rows and columns.
  const size = async () => (await screen().innerText()).match(/^\s*(\d+) (\d+)\s*$/m)
  await expect.poll(size).not.toBeNull()
  // No row is wider than the panel: the shell was told the fitted size.
  const cols = Number((await size())![2])
  expect(cols).toBeGreaterThan(20)
  expect(cols).toBeLessThan(box.width / 5)
  await shot('terminal-narrow', ['light'])
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1440, 900))
  await page.setViewportSize({ width: 1440, height: 900 })
})

test('Ctrl+` is the card\'s panel on a card; ⌘K lists it once', async () => {
  await page.keyboard.press('Control+Backquote')
  await expect(panel()).toHaveCount(0)
  await expect(page.getByTestId('terminal-panel')).toHaveCount(0)
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+k' : 'Control+k')
  await page.getByTestId('palette-input').fill('terminal')
  const item = page.getByTestId('palette-item').filter({ hasText: 'Terminal in this change’s folder' })
  await expect(item).toHaveCount(1)
  await item.click()
  await expect(panel()).toBeVisible()
  await expect(screen()).toContainText('after-reload', { timeout: 15_000 })
  await page.keyboard.press('Control+Backquote')
  await expect(panel()).toHaveCount(0)
})

test('Ctrl+` opens the terminals outside any card, in the home folder; the palette offers them too', async () => {
  await page.getByTestId('nav-build').click()
  await page.keyboard.press('Control+Backquote')
  const home = page.getByTestId('terminal-panel')
  await expect(home).toBeVisible()
  const term = home.locator('[data-testid=terminal][data-visible]')
  await expect(term).toHaveAttribute('data-state', 'running', { timeout: 15_000 })
  await expect(home.locator('[data-testid=pane-tab]')).toHaveText(['Terminal'])
  await typeIn(term, 'pwd')
  await expect(screen(term)).toContainText('flow-demo-terminals/home')
  await shot('terminal-panel')
  // Hidden and shown again: the same terminal, with what it showed.
  await page.keyboard.press('Control+Backquote')
  await expect(home).toHaveCount(0)
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+k' : 'Control+k')
  await page.getByTestId('palette-input').fill('terminal')
  await page.getByTestId('palette-item').filter({ hasText: 'Terminals' }).first().click()
  await expect(home).toBeVisible()
  await expect(screen(home.locator('[data-testid=terminal][data-visible]'))).toContainText('flow-demo-terminals/home', { timeout: 15_000 })
  await home.getByTestId('terminal-panel-hide').click()
  await expect(home).toHaveCount(0)
})
