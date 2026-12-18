// What Flow did (design.md section 37), on demo data: a change's discussion holds Flow's own work (the fixes it made
// and their check), which is not a chat. The Next panel's quiet line after Flow's round opens it, as do ⋯ and ⌘K; it
// shows Flow's turns only, with no box, and the person's old Main turns stay their Earlier discussion. Views go to
// docs/ux/flow-log-{light,dark}.png.
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeApp } from '../helpers/close-app.mts'

const root = join(import.meta.dirname, '..', '..')
const shots = join(root, 'docs', 'ux')
let app: ElectronApplication
let page: Page
let userData: string

test.beforeAll(async () => {
  userData = mkdtempSync(join(tmpdir(), 'flow-app-flow-log-'))
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ repos: ['/fixture/repo'] }))
  app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root], cwd: root,
    env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '20' } as Record<string, string>
  })
  page = await app.firstWindow()
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1440, 900))
  await page.setViewportSize({ width: 1440, height: 900 })
})

test.afterAll(async () => {
  await closeApp(app)
  rmSync(userData, { recursive: true, force: true })
})

async function shot(name: string) {
  for (const theme of ['light', 'dark'] as const) {
    await app.evaluate(({ nativeTheme }, t) => (nativeTheme.themeSource = t), theme)
    await page.emulateMedia({ colorScheme: theme })
    await page.waitForTimeout(300)
    const png = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].capturePage()).toPNG().toString('base64'))
    writeFileSync(join(shots, `${name}-${theme}.png`), Buffer.from(png, 'base64'))
  }
  await app.evaluate(({ nativeTheme }) => (nativeTheme.themeSource = 'light'))
  await page.emulateMedia({ colorScheme: 'light' })
}

const log = () => page.getByTestId('flow-log')

async function openCard() {
  await page.getByTestId('nav-build').click()
  await page.getByTestId('tile').filter({ hasText: 'Show reports in the viewer’s timezone' }).locator('.tile-title').click()
  await expect(page.getByTestId('head-row')).toBeVisible()
}

test("the Next panel's line after Flow's round opens What Flow did: its fixes and their check, and no box", async () => {
  await openCard()
  const line = page.getByTestId('flow-log-line')
  await expect(line).toHaveText(/^Flow made the fixes · they check out · What Flow did/)
  await line.click()
  await expect(log()).toBeVisible()
  await expect(log()).toContainText('What Flow did')
  await expect(log().getByTestId('user-message')).toHaveCount(1)
  await expect(log().getByTestId('user-message')).toContainText('Make the fixes I decided now')
  await expect(log().getByTestId('answer')).toContainText('The date range now ends at the viewer’s midnight')
  await expect(log()).toContainText('The fixes check out')
  // Not a chat: no box. What the person typed in the old Main chat is not here (it is their Earlier discussion).
  await expect(log().getByTestId('composer-input')).toHaveCount(0)
  await expect(log()).not.toContainText('Does the weekly report still start on Monday')
  await page.mouse.move(200, 600)
  await shot('flow-log')
  await page.keyboard.press('Escape')
  await expect(log()).toHaveCount(0)
})

test('⋯ and ⌘K open it too', async () => {
  await openCard()
  await page.getByTestId('more').click()
  await page.getByTestId('menu-flow-log').click()
  await expect(log()).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(log()).toHaveCount(0)
  await page.keyboard.press('ControlOrMeta+k')
  await page.getByTestId('palette-input').fill('what flow did')
  await page.getByTestId('palette-item').filter({ hasText: 'What Flow did' }).first().click()
  await expect(log()).toBeVisible()
  await page.keyboard.press('Escape')
})

test('a change Flow has not fixed anything on offers no line and no menu item', async () => {
  await page.getByTestId('nav-build').click()
  await page.getByTestId('tile').filter({ hasText: 'Export members as CSV' }).locator('.tile-title').click()
  await expect(page.getByTestId('head-row')).toBeVisible()
  await expect(page.getByTestId('next')).toBeVisible()
  await expect(page.getByTestId('flow-log-line')).toHaveCount(0)
  await page.getByTestId('more').click()
  await expect(page.getByTestId('menu-flow-log')).toHaveCount(0)
  await page.keyboard.press('Escape')
})
