// Terminals outside a card (design.md, "Terminals") on demo data: the terminal button is at the end of the top bar on
// every page that isn't a card, the same spot and look; from a board it opens a shell in the home folder, from an open
// chat in the chat's repository, and it takes the keyboard at once; the terminals stay as they were from page to page,
// chat to chat and past a card, which shows its own; "+▾" offers the chat's repositories first and names the one that
// isn't on this computer; the keyboard goes back where it was when the panel hides; at the window's smallest, with a
// minimized conversation on the dock, nothing covers anything. The shell is /bin/sh with a throwaway HOME. Views go to
// docs/ux/terminal-chat-{light,dark}.png, terminal-chat-menu.png and terminal-chat-narrow.png (a board's are terminal.spec.mts's
// terminal-panel-{light,dark}.png).
import { _electron as electron, expect, test, type ElectronApplication, type Locator, type Page } from '@playwright/test'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeApp } from '../helpers/close-app.mts'
import { expectWhole } from '../helpers/whole.mts'

const root = join(import.meta.dirname, '..', '..')
const shots = join(root, 'docs', 'ux')
let app: ElectronApplication
let page: Page
let userData: string
let home: string
const TMP = '/tmp/flow-e2e'

test.beforeAll(async () => {
  mkdirSync(TMP, { recursive: true })
  userData = mkdtempSync(join(tmpdir(), 'flow-app-terminal-top-'))
  home = realpathSync(mkdtempSync(join(tmpdir(), 'flow-app-terminal-top-home-')))
  writeFileSync(join(home, '.profile'), "PS1='$ '; export PS1\n")
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ repos: ['/fixture/repo', '/fixture/docs'] }))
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
  await size(1440, 900)
  await page.evaluate(() => localStorage.clear())
})

test.afterAll(async () => {
  await closeApp(app)
  rmSync(userData, { recursive: true, force: true })
  rmSync(home, { recursive: true, force: true })
})

async function size(width: number, height: number) {
  await app.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setContentSize(w, h), [width, height])
  await page.setViewportSize({ width, height })
}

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

const button = () => page.getByTestId('terminal-button')
const panel = () => page.getByTestId('terminal-panel')
const tabs = () => panel().getByTestId('pane-tab')
const up = () => panel().locator('[data-testid=terminal][data-visible]')
const screen = () => up().locator('.xterm-rows')
const place = () => panel().getByTestId('terminal-place-line')
const composer = () => page.getByTestId('composer-input')
const chat = (words: string) => page.getByTestId('repo-chat-row').filter({ hasText: words })
const box = async (l: Locator) => (await l.boundingBox())!
/** Types without a click first: the shell has the keyboard. */
async function type(line: string) {
  await expect(up()).toHaveAttribute('data-state', 'running', { timeout: 15_000 })
  await expect(up().locator('.xterm-helper-textarea')).toBeFocused()
  await page.keyboard.type(line)
  await page.keyboard.press('Enter')
}

test('the button is in the same place on every page that isn’t a card, and a card keeps its own', async () => {
  await expect(button()).toBeVisible()
  const at = await box(button())
  for (const nav of ['nav-build', 'nav-review', 'nav-chat', 'nav-machine', 'nav-settings']) {
    await page.getByTestId(nav).click()
    await expect(button()).toHaveCount(1)
    expect(await box(button()), nav).toEqual(at)
    await expect(button()).toHaveAttribute('aria-pressed', 'false')
    await expect(button()).toHaveAttribute('title', nav === 'nav-chat' ? /^Terminal in acme\/app’s folder \(/ : /^Terminal in your home folder \(/)
    // Clear of the page's own actions.
    const header = await box(page.getByTestId('page-header'))
    expect(header.x + header.width).toBeLessThanOrEqual(at.x)
  }
  await page.getByTestId('nav-build').click()
  await page.getByText('Export members as CSV', { exact: true }).first().click()
  await expect(page.getByTestId('card-terminal-button')).toBeVisible()
  await expect(button()).toHaveCount(0)
  const own = await box(page.getByTestId('card-terminal-button'))
  expect([own.width, own.height, own.y]).toEqual([at.width, at.height, at.y])
})

test('from a board it opens in the home folder, and is still there after another page', async () => {
  await page.getByTestId('nav-build').click()
  await button().click()
  await expect(panel()).toBeVisible()
  await expect(button()).toHaveAttribute('aria-pressed', 'true')
  await expect(button()).toHaveAttribute('title', /^Hide the terminals \(/)
  await type('pwd')
  await expect(screen()).toContainText('flow-demo-terminals/home')
  // Typed as bo""ard, so only the output reads board.
  await type('echo from the bo""ard')
  await expect(screen()).toContainText('from the board')
  for (const nav of ['nav-settings', 'nav-machine', 'nav-review', 'nav-build']) {
    await page.getByTestId(nav).click()
    await expect(screen()).toContainText('from the board')
  }
  await expect(tabs()).toHaveText(['Terminal'])
  // Hidden and shown again, on another page: the same one, and the button said so.
  await button().click()
  await expect(panel()).toHaveCount(0)
  await page.getByTestId('nav-review').click()
  await expect(button()).toHaveAttribute('title', /^Show the terminals \(/)
  await button().click()
  await expect(tabs()).toHaveText(['Terminal'])
  await expect(screen()).toContainText('from the board', { timeout: 15_000 })
  await button().click()
})

test('from an open chat it opens in the chat’s repository, beside the one already there', async () => {
  await page.getByTestId('nav-chat').click()
  await chat('Could people download their invoices').click()
  await composer().click()
  await page.keyboard.press('Control+Backquote')
  await expect(tabs()).toHaveText(['Terminal', 'Terminal 2'])
  await expect(place()).toContainText('flow-demo-terminals/acme-app')
  await type('pwd')
  await expect(screen()).toContainText('flow-demo-terminals/acme-app')
  await type('echo in the re""po')
  await expect(screen()).toContainText('in the repo')
  await shot('terminal-chat')
  // Hidden: the keyboard is back in the box it was in. Shown again: the same terminals, the same one up.
  await page.keyboard.press('Control+Backquote')
  await expect(panel()).toHaveCount(0)
  await expect(composer()).toBeFocused()
  await button().click()
  await expect(tabs()).toHaveText(['Terminal', 'Terminal 2'])
  await expect(screen()).toContainText('in the repo', { timeout: 15_000 })
  await expect(up().locator('.xterm-helper-textarea')).toBeFocused()
})

test('it stays as it was from chat to chat and past a card, which shows its own; coming back it leaves the keyboard alone', async () => {
  // The home folder's is up as the person goes: it is up when they come back, though it isn't the latest.
  await tabs().filter({ hasText: /^Terminal$/ }).click()
  await expect(screen()).toContainText('from the board')
  await chat('Empty states across the billing pages').click()
  await expect(screen()).toContainText('from the board')
  await page.getByTestId('chat-building').click()
  await expect(page.getByTestId('card-terminal-button')).toBeVisible()
  await expect(panel()).toHaveCount(0)
  await expect(page.getByTestId('card-terminal-panel')).toHaveCount(0)
  await page.getByTestId('nav-chat').click()
  await expect(screen()).toContainText('from the board', { timeout: 15_000 })
  await page.waitForTimeout(300)
  await expect(up().locator('.xterm-helper-textarea')).not.toBeFocused()
  // A reload too.
  await page.reload()
  await page.getByTestId('nav-chat').click()
  await expect(screen()).toContainText('from the board', { timeout: 15_000 })
})

test('a chat about several repositories offers them first, and says which isn’t on this computer', async () => {
  await chat('Empty states across the billing pages').click()
  await panel().getByTestId('terminal-place').click()
  const menu = page.getByTestId('terminal-place-menu')
  await expect(menu.getByRole('menuitem')).toHaveText(['acme/app', 'Home folder', 'docs'])
  await expect(menu.getByTestId('terminal-place-away')).toHaveText('acme/api isn’t on this computer')
  await expectWhole(menu)
  await shot('terminal-chat-menu', ['light'])
  await menu.getByRole('menuitem', { name: 'docs' }).click()
  await expect(tabs()).toHaveText(['Terminal', 'Terminal 2', 'Terminal 3'])
  await expect(place()).toContainText('flow-demo-terminals/docs')
  await type('pwd')
  await expect(screen()).toContainText('flow-demo-terminals/docs')
  await tabs().filter({ hasText: 'Terminal 3' }).getByTestId('close-tab').click()
  await expect(tabs()).toHaveCount(2)
})

test('⌘K names it once, on every kind of page', async () => {
  const listed = async () => {
    await page.keyboard.press('ControlOrMeta+k')
    await page.getByTestId('palette-input').fill('terminal')
    const items = page.getByTestId('palette-item').filter({ hasText: /terminal/i })
    await expect(items).toHaveCount(1)
    return items
  }
  await page.locator('h1', { hasText: 'Chat' }).click()
  await expect(await listed()).toContainText('Hide the terminals')
  await page.getByTestId('palette-item').first().click()
  await expect(panel()).toHaveCount(0)
  await page.getByTestId('nav-build').click()
  await expect(await listed()).toContainText('Show the terminals')
  await page.keyboard.press('Escape')
  await page.getByText('Export members as CSV', { exact: true }).first().click()
  await expect(page.getByTestId('card-terminal-button')).toBeVisible()
  await expect(await listed()).toContainText('Terminal in this change’s folder')
  await page.keyboard.press('Escape')
})

test('at the window’s smallest, with a conversation minimized on the dock, nothing covers anything', async () => {
  // A question minimized on a card waits on the dock on every page.
  await page.getByTestId('tab-decisions').click()
  const row = page.getByTestId('decision').first()
  await row.hover()
  await row.getByTestId('ask-row').click()
  const thread = page.getByTestId('inline-ask')
  await thread.locator('textarea').fill('Why this one?')
  await thread.locator('textarea').press('Enter')
  await expect(thread.getByTestId('turn')).toHaveCount(1)
  await expect(thread.getByTestId('chat')).toHaveAttribute('data-busy', 'false', { timeout: 10_000 })
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('ask-dock-chip')).toHaveCount(1)

  await size(980, 640)
  await page.getByTestId('nav-chat').click()
  await chat('Could people download their invoices').click()
  await button().click()
  await type('echo sm""all')
  await expect(screen()).toContainText('small')
  const stacked = async () => {
    const [bar, content, term, dock] = [await box(page.getByTestId('top-bar')), await box(page.locator('.content')), await box(panel()), await box(page.getByTestId('ask-dock'))]
    expect(content.y).toBeGreaterThanOrEqual(bar.y + bar.height)
    expect(content.height).toBeGreaterThan(60)
    expect(term.y).toBeGreaterThanOrEqual(content.y + content.height - 1)
    expect(dock.y).toBeGreaterThanOrEqual(term.y + term.height - 1)
    expect(dock.y + dock.height).toBeLessThanOrEqual(640)
  }
  await stacked()
  await shot('terminal-chat-narrow', ['light'])
  // Dragged as tall as it goes, a page is still left above it, and the menu is inside the window.
  const edge = await box(panel().getByTestId('terminal-panel-resize'))
  await page.mouse.move(edge.x + edge.width / 2, edge.y + edge.height / 2)
  await page.mouse.down()
  await page.mouse.move(edge.x + edge.width / 2, 20, { steps: 6 })
  await page.mouse.up()
  await stacked()
  await panel().getByTestId('terminal-place').click()
  await expectWhole(page.getByTestId('terminal-place-menu'))
  const menu = await box(page.getByTestId('terminal-place-menu'))
  expect(menu.y).toBeGreaterThanOrEqual(40)
  expect(menu.y + menu.height).toBeLessThanOrEqual(640)
  await expect(page.getByTestId('terminal-place-menu').getByRole('menuitem')).toHaveText(['acme/app', 'Home folder', 'docs'])
  // With no other machine, nothing about machines is offered.
  await expect(page.getByTestId('terminal-place-machines')).toHaveCount(0)
  await page.keyboard.press('Escape')
})
