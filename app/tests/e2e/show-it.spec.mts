// Show it working (design.md section 19), on the evidence page: a row only read in the code offers it in its pane; a
// test seen working does not. Saved in light and dark to docs/ux/show-it-*.png.
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeApp } from '../helpers/close-app.mts'
import { openItem } from '../helpers/item.mts'
import { screenshot } from '../helpers/screenshot.mts'

const root = join(import.meta.dirname, '..', '..')
const shots = join(root, 'docs', 'ux')
let app: ElectronApplication
let page: Page
let userData: string

test.beforeAll(async () => {
  userData = mkdtempSync(join(tmpdir(), 'flow-app-show-'))
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ repos: ['/fixture/repo'] }))
  app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root],
    cwd: root,
    env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '20' } as Record<string, string>
  })
  await app.evaluate(({ shell }) => {
    shell.openExternal = async () => {}
  })
  page = await app.firstWindow()
  page.on('pageerror', (e) => console.log('pageerror:', (e.stack ?? e.message).slice(0, 1500)))
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1100, 1000))
  await page.setViewportSize({ width: 1100, height: 1000 })
})

test.afterAll(async () => {
  await closeApp(app)
  rmSync(userData, { recursive: true, force: true })
})

async function shoot(name: string) {
  for (const theme of ['light', 'dark'] as const) {
    await app.evaluate(({ nativeTheme }, t) => (nativeTheme.themeSource = t), theme)
    await page.emulateMedia({ colorScheme: theme })
    await page.waitForTimeout(150)
    await screenshot(page, join(shots, `${name}-${theme}.png`))
  }
  await app.evaluate(({ nativeTheme }) => (nativeTheme.themeSource = 'light'))
  await page.emulateMedia({ colorScheme: 'light' })
}

const view = () => page.getByTestId('evidence-page')
const pane = () => page.getByTestId('item-pane')
const item = (key: string) => view().locator(`[data-testid="page-item"][data-key="${key}"]`)

test('Show it working is offered in the pane of a row only read in the code, and not on a row seen working', async () => {
  await page.getByTestId('nav-build').click()
  await page.getByTestId('tile').filter({ hasText: 'Export members as CSV' }).locator('.tile-title').click()
  await page.getByTestId('tab-behaviour').click()
  await expect(view()).toBeVisible()
  await page.getByTestId('never-seen-toggle').click()
  await item('item:U1').click()
  await expect(pane().getByTestId('pane-unseen')).toHaveAttribute('data-why', 'read_in_code')
  await expect(pane().getByTestId('show-it')).toHaveText('Show it working')
  await shoot('show-it-offered')
  // A test seen working has nothing to show: Test again instead.
  await openItem(page, 'scenario:T1')
  await expect(pane().getByTestId('show-it')).toHaveCount(0)
  await page.keyboard.press('Escape')
})
