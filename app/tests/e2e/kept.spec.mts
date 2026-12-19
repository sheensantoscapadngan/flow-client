// Out of date only on a real change, said once (design.md "Answered once"): on demo data (FLOW_APP_DEMO_KEPT,
// fixtures-retest.ts) the last pass of "Export members as CSV" reran only what the changes could affect and kept its
// first test's result, a fourth test ran on older code the change does not reach, and the fifth rests on code that
// changed. One line over each list (Behaviour's header, and "All N tests Flow ran") names only the fifth; no row carries a chip or a note, and a kept one says why on
// hover. A failure the person accepted (FLOW_APP_DEMO_ACCEPTED) reads "Failed · you accepted it" and is not one to
// run again. Views go to docs/ux/retest-kept-*.png, light and dark, and a narrow window.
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
    // Kept results on the old Behaviour view's rows, which a record from before 0.5.0 still gets.
    env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_DEMO_OLD_VIEW: '1', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '20',
      FLOW_APP_DEMO_SPEED: '3', FLOW_APP_DEMO_KEPT: 'members-csv', FLOW_APP_DEMO_ACCEPTED: 'members-csv', FLOW_APP_DEMO_TEST_MS: '1500' } as Record<string, string>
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

/** Every behaviour's row shown (the proven ones, "+N more") and opened to its proof, each test one line in it. */
async function openRows() {
  const list = page.getByTestId('what-it-does')
  await expect(list.getByTestId('behaviour-item').first()).toBeVisible()
  for (let i = 0; i < 60; i++) {
    const closed = list.locator('[data-testid=show-more], [data-testid=proven-fold][aria-expanded=false], [data-testid=behaviour-open][aria-expanded=false]')
    if (!(await closed.count())) return
    await closed.first().click()
  }
}

/** "All N tests Flow ran", at the end of Behaviour, opened (it opens by itself when a test failed). */
async function openTests() {
  const fold = page.getByTestId('tests-fold')
  if ((await fold.getAttribute('data-open')) === null) await fold.getByTestId('tests-fold-toggle').click()
  await expect(fold).toHaveAttribute('data-open', '')
}

test('out of date only on a real change, said once per list; a kept result is current and says why only on hover', async () => {
  await page.getByTestId('nav-build').click()
  await page.getByTestId('tile').filter({ hasText: 'Export members as CSV' }).locator('.tile-title').click()
  await expect(page.getByTestId('head-row')).toBeVisible()
  await page.getByTestId('tab-behaviour').click()
  await openRows()

  // By behaviour: one line for the tab, in its header, names only what rests on code that changed (T5); no chip on any
  // row or line of its proof.
  const line = page.getByTestId('evidence-stale')
  await expect(line).toHaveText('The code changed since 3 results; 1 of them rests on what changed: ‘A second export while one runs is refused’.')
  await expect(page.getByTestId('evidence-item').getByText(/^(Out of date|Earlier commit)$/)).toHaveCount(0)
  // A kept result is current: its time says why and the commit it ran on in its title, nothing on the row.
  await expect(item('T1').locator('[data-kept=true]')).toHaveAttribute('title', /Not tested again: The change is in the export email; this test only opens the Members page · ran on commit 1a2b3c4\./)
  await expect(item('T1').getByTestId('stale')).toHaveCount(0)
  await expect(item('T5').getByTestId('stale')).toHaveAttribute('title', /The code it rests on changed after this was checked/)

  // "All N tests Flow ran": the same one line over the list; each row says only its result.
  await openTests()
  await expect(page.getByTestId('tests-stale')).toHaveText('The code changed since 3 results; 1 of them rests on what changed: ‘A second export while one runs is refused’.')
  for (const id of ['T1', 'T4', 'T5']) await expect(testRow(id).getByTestId('test-result')).toHaveText('Passed')
  await expect(testRow('T1').getByTestId('test-result')).toHaveAttribute('title', /ran on commit 1a2b3c4/)

  // A failure the person accepted says so, in the muted tone, and is not one of the failed ones to run again.
  await expect(testRow('T3').getByTestId('test-result')).toHaveText('Failed · you accepted it')
  await expect(testRow('T3').getByTestId('test-result')).toHaveAttribute('data-accepted', 'true')
  await expect(testRow('T2').getByTestId('test-result')).toContainText('Failed: ')
  await expect(page.getByTestId('tests-run-failed')).toHaveText('Run the failed one')
  await expect(page.getByTestId('tests-summary')).toContainText('1 failed as you accepted')
  await testRow('T3').scrollIntoViewIfNeeded()
  await shot('kept')

  // In a narrow window the line wraps inside the card, never pushed off it.
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(760, 900))
  await page.setViewportSize({ width: 760, height: 900 })
  const box = await page.getByTestId('tests-stale').boundingBox()
  const list = await page.getByTestId('tests-list').boundingBox()
  expect(box && list && box.x + box.width <= list.x + list.width + 1).toBe(true)
  await shot('kept-narrow')
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1280, 900))
  await page.setViewportSize({ width: 1280, height: 900 })

  // Test again on the one that rests on what changed: it runs on the code as it is, and the line goes.
  await testRow('T5').getByTestId('test-again').click()
  await expect(page.getByTestId('tests-stale')).toHaveCount(0, { timeout: 15_000 })
})
