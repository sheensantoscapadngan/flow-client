// Terminals inside the app (design.md, "Terminals") on demo data: a card's pane opens a real shell from "+" (New
// terminal), in a throwaway folder named for the card (the demo never opens one in a real repository); what is typed
// runs and its output shows; a second terminal is numbered; closing one at its prompt just closes it, and closing one
// running a program asks first; a reload brings the terminals back with what they showed; Ctrl+` opens the panel of
// terminals outside any card. The shell is /bin/sh with a throwaway HOME, so nobody's startup files run. Views go to
// docs/ux/terminal-{light,dark}.png, terminal-panel-{light,dark}.png and terminal-narrow.png.
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeApp } from '../helpers/close-app.mts'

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
const tab = (name: string) => pane().locator(`[data-testid=pane-tab][data-name="${name}"]`)
const shown = () => pane().locator('[data-testid=terminal][data-visible]')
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
  if (!(await pane().isVisible())) await page.getByTestId('try-it-header').click()
  await expect(pane()).toHaveAttribute('data-state', 'running', { timeout: 15_000 })
}

test('"+" opens a terminal in the card\'s folder; what is typed runs there', async () => {
  await openCard()
  await pane().getByTestId('pane-new-tab').click()
  const offer = pane().locator('[data-testid=pane-suggestion][data-kind=terminal]')
  await expect(offer).toContainText('New terminal')
  await offer.click()
  await expect(tab('Terminal')).toHaveAttribute('aria-selected', 'true')
  await expect(tab('New tab')).toHaveCount(0)
  await expect(shown()).toHaveAttribute('data-state', 'running', { timeout: 15_000 })
  // Where it runs, in the toolbar: the demo's throwaway folder for this card.
  await expect(pane().getByTestId('terminal-place-line')).toContainText('flow-demo-terminals/members-csv')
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

test('a second terminal is numbered; one at its prompt closes at once, one running a program asks first', async () => {
  await pane().getByTestId('pane-new-terminal').click()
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
  await page.waitForTimeout(300)
  await tab('Terminal 2').getByTestId('close-tab').click()
  const ask = page.getByTestId('terminal-close-ask')
  await expect(ask).toContainText('sleep is still running in Terminal 2. Close it anyway?')
  await ask.getByRole('button', { name: 'Cancel' }).click()
  await expect(tab('Terminal 2')).toHaveCount(1)
  await tab('Terminal 2').getByTestId('close-tab').click()
  await page.getByTestId('terminal-close-ask-ok').click()
  await expect(tab('Terminal 2')).toHaveCount(0)
  await expect(pane().getByTestId('terminal')).toHaveCount(1)

  // At its prompt, a third closes without a question.
  await pane().getByTestId('pane-new-terminal').click()
  await expect(tab('Terminal 2')).toHaveCount(1)
  await expect(shown()).toHaveAttribute('data-state', 'running', { timeout: 15_000 })
  await tab('Terminal 2').getByTestId('close-tab').click()
  await expect(page.getByTestId('terminal-close-ask')).toHaveCount(0)
  await expect(tab('Terminal 2')).toHaveCount(0)
})

test('a reload brings the terminals back with what they showed, still running', async () => {
  // Every size the window tells a shell: one attached while hidden is never told xterm's unfitted 80×24.
  await app.evaluate(({ ipcMain }) => {
    const g = globalThis as unknown as { termSizes: number[][] }
    g.termSizes = []
    ipcMain.on('term-resize', (_e, _id, cols: number, rows: number) => g.termSizes.push([cols, rows]))
  })
  await page.reload()
  await openCard()
  await expect(tab('Terminal')).toHaveCount(1)
  await page.waitForTimeout(800)
  await tab('Terminal').click()
  await expect(screen()).toContainText('hello', { timeout: 15_000 })
  await typeIn(shown(), 'echo after""-reload')
  await expect(screen()).toContainText('after-reload')
  const sizes = await app.evaluate(() => (globalThis as unknown as { termSizes: number[][] }).termSizes)
  expect(sizes).not.toContainEqual([80, 24])
})

test('a narrow window: the terminal fits the pane', async () => {
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1000, 720))
  await page.setViewportSize({ width: 1000, height: 720 })
  await page.waitForTimeout(400)
  await typeIn(shown(), 'stty size')
  const box = (await shown().boundingBox())!
  expect(box.width).toBeLessThan(1000)
  // stty's answer, on a line of its own: rows and columns.
  const size = async () => (await screen().innerText()).match(/^\s*(\d+) (\d+)\s*$/m)
  await expect.poll(size).not.toBeNull()
  // No row is wider than the pane: the shell was told the fitted size.
  const cols = Number((await size())![2])
  expect(cols).toBeGreaterThan(20)
  expect(cols).toBeLessThan(box.width / 5)
  await shot('terminal-narrow', ['light'])
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1440, 900))
  await page.setViewportSize({ width: 1440, height: 900 })
})

test('Ctrl+` opens the terminals outside any card, in the home folder; the palette offers them too', async () => {
  await page.getByTestId('nav-build').click()
  await page.keyboard.press('Control+Backquote')
  const panel = page.getByTestId('terminal-panel')
  await expect(panel).toBeVisible()
  const term = panel.locator('[data-testid=terminal][data-visible]')
  await expect(term).toHaveAttribute('data-state', 'running', { timeout: 15_000 })
  await expect(panel.locator('[data-testid=pane-tab]')).toHaveText(['Terminal'])
  await typeIn(term, 'pwd')
  await expect(screen(term)).toContainText('flow-demo-terminals/home')
  await shot('terminal-panel')
  // Hidden and shown again: the same terminal, with what it showed.
  await page.keyboard.press('Control+Backquote')
  await expect(panel).toHaveCount(0)
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+k' : 'Control+k')
  await page.getByTestId('palette-input').fill('terminal')
  await page.getByTestId('palette-item').filter({ hasText: 'Terminals' }).first().click()
  await expect(panel).toBeVisible()
  await expect(screen(panel.locator('[data-testid=terminal][data-visible]'))).toContainText('flow-demo-terminals/home', { timeout: 15_000 })
  await panel.getByTestId('terminal-panel-hide').click()
  await expect(panel).toHaveCount(0)
})
