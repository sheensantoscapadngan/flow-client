// Results the code has moved past stay on the Behaviour tab (0.5.6): a test pass that was skipped or failed on a new
// commit leaves the last pass's results, with their screenshots and recordings, and each says in one quiet line the
// commit it was last seen working on and that the code changed since (shared/page.ts seenOnLine; lib/flowpage.py gives the commit). The demo review
// "Search your orders" in acme's shop, as the engine builds its page after such a pass (FLOW_APP_DEMO_SEEN_ON).
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeApp } from '../helpers/close-app.mts'

const root = join(import.meta.dirname, '..', '..')
const SEEN_ON = 'Last seen working on a1b2c3d. Changed since.'
let app: ElectronApplication
let page: Page
let userData: string

test.beforeAll(async () => {
  userData = mkdtempSync(join(tmpdir(), 'flow-app-seen-on-'))
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ repos: ['/fixture/repo'] }))
  app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root],
    cwd: root,
    env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '20', FLOW_APP_DEMO_SHOP: '1',
      FLOW_APP_DEMO_SEEN_ON: 'a1b2c3d4e5f6' } as Record<string, string>
  })
  page = await app.firstWindow()
  page.on('pageerror', (e) => console.log('pageerror:', (e.stack ?? e.message).slice(0, 1500)))
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1200, 860))
  await page.setViewportSize({ width: 1200, height: 860 })
})

test.afterAll(async () => {
  await closeApp(app)
  rmSync(userData, { recursive: true, force: true })
})

const view = () => page.getByTestId('evidence-page')
const pane = () => page.getByTestId('item-pane')
const item = (key: string) => view().locator(`[data-testid="page-item"][data-key="${key}"]`)

test('results from before the code changed stay, each with the commit it was seen on', async () => {
  await page.getByTestId('nav-review').click()
  await page.getByTestId('tile').filter({ hasText: 'Search your orders' }).locator('.tile-title').click()
  await page.getByTestId('tab-read').click()
  await expect(view()).toBeVisible()
  // Nothing left the page: the same rows, counted as before, with their pictures.
  await expect(page.getByTestId('strip-count')).toHaveText(['8 seen working', "1 doesn't work", '5 never seen running', 'nothing else changed (5 checks)'])
  await expect(page.getByTestId('seen-grid').getByTestId('page-item')).toHaveCount(8)
  await expect(item('scenario:T1').locator('img').first()).toBeVisible()
  // Each row a test showed says the commit it was seen on, in words on the row; what the person saw themselves does not.
  await expect(item('scenario:T1').getByTestId('item-older')).toHaveText(SEEN_ON)
  await expect(item('scenario:T2').getByTestId('item-older')).toHaveText(SEEN_ON)
  await expect(item('you:obs:1').getByTestId('item-older')).toHaveCount(0)
  // Opened, it says so again, and the recording is still there to watch.
  await item('scenario:T1').click()
  await expect(pane().getByTestId('pane-older')).toHaveText(SEEN_ON)
  await expect(pane().getByTestId('watch-recording')).toBeVisible()
  await expect(pane().locator('img').first()).toBeVisible()
  await page.keyboard.press('Escape')
})
