// A result kept from an earlier commit (design.md section 19, "Only what the changes could reach"): on demo data
// (FLOW_APP_DEMO_KEPT, fixtures-retest.ts) the last pass of "Export members as CSV" reran only what the changes could
// affect and kept its first test's result. The test's line says it was not tested again, why, and the commit it ran
// on; its evidence says "Earlier commit" with the same line. Test again on it makes it fresh. Views go to
// docs/ux/retest-kept-*.png, light and dark, and a narrow window.
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeApp } from '../helpers/close-app.mts'

const root = join(import.meta.dirname, '..', '..')
const shots = process.env.FLOW_APP_UX_SHOTS || join(root, 'docs', 'ux')
let app: ElectronApplication
let page: Page
let userData: string

test.describe.configure({ mode: 'serial' })

test.beforeAll(async () => {
  userData = mkdtempSync(join(tmpdir(), 'flow-app-kept-'))
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ repos: ['/fixture/repo'] }))
  app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root], cwd: root,
    env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '20',
      FLOW_APP_DEMO_SPEED: '3', FLOW_APP_DEMO_KEPT: 'members-csv', FLOW_APP_DEMO_TEST_MS: '1500' } as Record<string, string>
  })
  page = await app.firstWindow()
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1280, 900))
  await page.setViewportSize({ width: 1280, height: 900 })
  await page.evaluate(() => localStorage.clear())
  mkdirSync(shots, { recursive: true })
})

test.afterAll(async () => {
  await closeApp(app)
  rmSync(userData, { recursive: true, force: true })
})

async function shot(name: string) {
  for (const theme of ['light', 'dark'] as const) {
    await app.evaluate(({ nativeTheme }, t) => (nativeTheme.themeSource = t), theme)
    await page.emulateMedia({ colorScheme: theme })
    await page.waitForTimeout(250)
    await page.screenshot({ path: join(shots, `retest-${name}-${theme}.png`) })
  }
  await app.evaluate(({ nativeTheme }) => (nativeTheme.themeSource = 'light'))
  await page.emulateMedia({ colorScheme: 'light' })
}

const item = (id: string) => page.locator(`[data-testid=evidence-item][data-entity="test:${id}"]`)
const testRow = (id: string) => page.getByTestId('test-row').and(page.locator(`[data-id="${id}"]`))

test('a kept result says it was not tested again, why, and the commit it ran on, until it runs again', async () => {
  await page.getByTestId('nav-build').click()
  await page.getByTestId('tile').filter({ hasText: 'Export members as CSV' }).locator('.tile-title').click()
  await expect(page.getByTestId('head-row')).toBeVisible()
  await page.getByTestId('tab-evidence').click()

  // By behaviour: its evidence is from an earlier commit, not just out of date, and says why in its title.
  const chip = item('T1').getByTestId('stale')
  await expect(chip).toHaveText('Earlier commit')
  await expect(chip).toHaveAttribute('title', /^Not tested again: The change is in the export email; this test only opens the Members page · ran on commit 1a2b3c4\./)
  // A test that ran on this code has no such chip.
  await expect(item('T2').getByTestId('stale')).toHaveCount(0)

  // By test: the line says the same.
  await page.getByTestId('evidence-by-test').click()
  const line = testRow('T1').getByTestId('test-result')
  await expect(line).toContainText('not tested again: The change is in the export email; this test only opens the Members page · ran on commit 1a2b3c4')
  await expect(testRow('T2').getByTestId('test-result')).not.toContainText('not tested again')
  await testRow('T1').scrollIntoViewIfNeeded()
  await shot('kept')

  // In a narrow window the line is cut, never pushed off the card; its title keeps the whole of it.
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(760, 900))
  await page.setViewportSize({ width: 760, height: 900 })
  const box = await line.boundingBox()
  const row = await testRow('T1').boundingBox()
  expect(box && row && box.x + box.width <= row.x + row.width + 1).toBe(true)
  await expect(line).toHaveAttribute('title', /ran on commit 1a2b3c4/)
  await shot('kept-narrow')
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1280, 900))
  await page.setViewportSize({ width: 1280, height: 900 })

  // Test again on it: it runs on the code as it is, and is no longer kept.
  await testRow('T1').getByTestId('test-again').click()
  await expect(testRow('T1')).toHaveAttribute('data-result', 'pass', { timeout: 15_000 })
  await expect(testRow('T1').getByTestId('test-result')).not.toContainText('not tested again', { timeout: 15_000 })
})
