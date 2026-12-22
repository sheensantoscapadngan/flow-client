// Test again, whenever the person likes (design.md section 19, shared/retest.ts): on demo data
// (FLOW_APP_DEMO_RETEST, fixtures-retest.ts) the code changed since the last full test of "Export members as CSV". Test
// again in a test's pane on the evidence page reruns just that test, says so there, and offers it again once the result
// lands. Test everything again, in the Next panel before opening the pull request, runs every test; a
// single Test again asked while another run holds the card waits its turn and can be cancelled. A review card has the same. Views go to docs/ux/retest-*.png, light and dark.
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeApp } from '../helpers/close-app.mts'
import { openItem } from '../helpers/item.mts'
import { screenshot } from '../helpers/screenshot.mts'

const root = join(import.meta.dirname, '..', '..')
const shots = process.env.FLOW_APP_UX_SHOTS || join(root, 'docs', 'ux')
let app: ElectronApplication
let page: Page
let userData: string

test.describe.configure({ mode: 'serial' })

test.beforeAll(async () => {
  userData = mkdtempSync(join(tmpdir(), 'flow-app-retest-'))
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ repos: ['/fixture/repo'] }))
  app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root], cwd: root,
    // Each demo scenario takes 1.5 s, so a run going on can be seen and pictured.
    env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '20',
      FLOW_APP_DEMO_SPEED: '3', FLOW_APP_DEMO_RETEST: 'members-csv', FLOW_APP_DEMO_TEST_MS: '1500' } as Record<string, string>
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
    await screenshot(page, join(shots, `retest-${name}-${theme}.png`))
  }
  await app.evaluate(({ nativeTheme }) => (nativeTheme.themeSource = 'light'))
  await page.emulateMedia({ colorScheme: 'light' })
}

async function openCard(board: 'build' | 'review', title: string) {
  await page.getByTestId(`nav-${board}`).click()
  await page.getByTestId('tile').filter({ hasText: title }).locator('.tile-title').click()
  await expect(page.getByTestId('head-row')).toBeVisible()
}

// A test on the evidence page, and the pane it opens in.
const pageItem = (key: string) => page.getByTestId('evidence-page').locator(`[data-testid="page-item"][data-key="${key}"]`)
const pane = () => page.getByTestId('item-pane-body')

test('Test again on a test reruns just that test: its pane says so, then offers it again', async () => {
  await openCard('build', 'Export members as CSV')
  // Before opening the pull request: a last Test everything again, saying the code changed since the last full test.
  const next = page.getByTestId('next')
  await expect(next.getByTestId('retest-all')).toHaveText('Test everything again')
  await expect(next.getByTestId('retest-line')).toHaveText('The code changed since the last full test')
  await shot('next')

  await page.getByTestId('tab-behaviour').click()
  await pageItem('scenario:T2').click()
  await expect(pane().getByTestId('test-again')).toHaveText('Test again')
  await shot('failed')
  await pane().getByTestId('test-again').click()
  await expect(pane().getByTestId('retesting')).toHaveText('Testing again…')
  await shot('retesting')
  // Its result lands with no click to refresh: the pane offers it again.
  await expect(pane().getByTestId('retesting')).toHaveCount(0, { timeout: 15_000 })
  await expect(pane().getByTestId('test-again')).toBeVisible()
})

test('Test everything again, in the Next panel, runs every test, then is offered again', async () => {
  const next = page.getByTestId('next')
  await next.getByTestId('retest-all').click()
  // Running, the panel says what Flow is doing instead of offering it.
  await expect(next.getByTestId('retest-all')).toHaveCount(0, { timeout: 15_000 })
  await shot('running')
  // Every test ran on the code as it is: offered again, and the line no longer says the code changed since.
  await expect(next.getByTestId('retest-all')).toBeVisible({ timeout: 30_000 })
  await expect(next.getByTestId('retest-line')).not.toHaveText('The code changed since the last full test')
})

test('a single Test again asked while the card is busy waits its turn, and Cancel takes it back', async () => {
  await openItem(page, 'scenario:T3')
  await pane().getByTestId('test-again').click()
  await expect(pane().getByTestId('retesting')).toBeVisible({ timeout: 5000 })
  await openItem(page, 'scenario:T4')
  await pane().getByTestId('test-again').click()
  const waiting = pane().getByTestId('retest-queued')
  await expect(waiting).toContainText('Up next')
  await waiting.getByTestId('retest-cancel').click()
  await expect(pane().getByTestId('retest-queued')).toHaveCount(0)
  await expect(pane().getByTestId('test-again')).toBeVisible()
  // Cancelled, it never ran: nothing starts once the card is free.
  await openItem(page, 'scenario:T3')
  await expect(pane().getByTestId('retesting')).toHaveCount(0, { timeout: 15_000 })
  await openItem(page, 'scenario:T4')
  await page.waitForTimeout(2500)
  await expect(pane().getByTestId('retesting')).toHaveCount(0)
  await page.keyboard.press('Escape')
})

test('a review card has the same Test again, in a test’s pane', async () => {
  await openCard('review', 'Rewrite the onboarding emails')
  await page.getByTestId('tab-read').click()
  await page.getByTestId('evidence-page').getByTestId('seen-grid').getByTestId('page-item').first().click()
  await pane().getByTestId('test-again').click()
  await expect(pane().getByTestId('retesting')).toBeVisible({ timeout: 5000 })
  await expect(pane().getByTestId('retesting')).toHaveCount(0, { timeout: 15_000 })
})
