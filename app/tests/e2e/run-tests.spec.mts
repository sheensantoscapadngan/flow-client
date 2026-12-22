// Run the tests, by themselves (design.md section 24, "The Next panel offers what the card owes"; shared/owes.ts). On
// demo data (FLOW_APP_DEMO_OWES, fixtures-owes.ts) the reviews of "Export members as CSV" are current and its
// end-to-end pass is owed: the results are of older code, one test fails and one was not seen on this code. The pass
// runs from the top of Behaviour (every test, or only the failing ones, or only the ones not seen on this code), from
// one behaviour's page (just its tests), and from the Try it pane; one asked while another runs waits its turn, with
// Cancel. On a review that owes only its pass, the Next panel's button runs the tests, and Review again says what it
// runs again before it does. View: docs/ux/run-tests-row-*.png (the row at the top of Behaviour, the pass owed).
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

test.describe.configure({ mode: 'serial' })

test.beforeAll(async () => {
  userData = mkdtempSync(join(tmpdir(), 'flow-app-run-tests-'))
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ repos: ['/fixture/repo'] }))
  app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root], cwd: root,
    // Each demo scenario takes 2.5 s, so a run going on can be seen.
    env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '20',
      FLOW_APP_DEMO_SPEED: '3', FLOW_APP_DEMO_TEST_MS: '2500', FLOW_APP_DEMO_RETEST: 'members-csv', FLOW_APP_DEMO_STALE_TESTS: 'members-csv',
      FLOW_APP_DEMO_OWES: 'members-csv,review-onboarding-copy:not_started' } as Record<string, string>
  })
  page = await app.firstWindow()
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1360, 900))
  await page.setViewportSize({ width: 1360, height: 900 })
  await page.evaluate(() => localStorage.clear())
})

test.afterAll(async () => {
  await closeApp(app)
  rmSync(userData, { recursive: true, force: true })
})

async function openCard(board: 'build' | 'review', title: string) {
  await page.getByTestId(`nav-${board}`).click()
  await page.getByTestId('tile').filter({ hasText: title }).locator('.tile-title').click()
  await expect(page.getByTestId('head-row')).toBeVisible()
}

const row = () => page.getByTestId('evidence-page').getByTestId('run-tests')
const scope = (id: string) => row().locator(`[data-testid="run-tests-scope"][data-scope="${id}"]`)

test('Behaviour says the pass is owed and runs it: only the failing ones, then every test, one waiting its turn with Cancel', async () => {
  await openCard('build', 'Export members as CSV')
  // The Next panel offers it too, in one line, beside the change's own next step.
  const note = page.getByTestId('next').getByTestId('next-note').filter({ hasText: 'The test results are of older code' })
  await expect(note).toHaveAttribute('data-intent', 'test.again')
  // Once: the row that offers a last full retest before the pull request steps aside for it.
  await expect(page.getByTestId('next').getByTestId('retest-all')).toHaveCount(0)
  await page.getByTestId('tab-behaviour').click()
  await expect(row()).toHaveAttribute('data-owed', 'older_code')
  await expect(row().getByTestId('run-tests-line')).toHaveText('The test results are of older code.')
  await expect(row().getByTestId('run-tests-all')).toHaveText('Test everything again')
  await expect(row().getByTestId('run-tests-all')).toBeEnabled()
  await expect(scope('failing')).toHaveText('Only the one that fails')
  await expect(scope('unseen')).toHaveText('Only the one not seen on this code')
  for (const t of ['light', 'dark'] as const) {
    await app.evaluate(({ nativeTheme }, x) => (nativeTheme.themeSource = x), t)
    await page.emulateMedia({ colorScheme: t })
    await page.waitForTimeout(250)
    await screenshot(page, join(shots, `run-tests-row-${t}.png`))
  }
  await app.evaluate(({ nativeTheme }) => (nativeTheme.themeSource = 'light'))
  await page.emulateMedia({ colorScheme: 'light' })

  // Only the failing one: it runs at once, as its own run of the tests, and nothing else of the card runs again.
  await scope('failing').click()
  await expect(scope('failing')).toHaveAttribute('data-state', 'testing')
  const work = page.getByTestId('next')
  await expect(work).toContainText(/try each scenario/i, { timeout: 10_000 })
  // Every test asked meanwhile waits its turn, said in words with Cancel, and Cancel takes it back.
  await row().getByTestId('run-tests-all').click()
  await expect(row().getByTestId('run-tests-queued')).toBeVisible({ timeout: 5000 })
  await row().getByTestId('run-tests-cancel').click()
  await expect(row().getByTestId('run-tests-queued')).toHaveCount(0)
  // Its result replaced the failure: nothing fails now, so that way is no longer offered; the pass is still owed.
  await expect(scope('failing')).toHaveCount(0, { timeout: 20_000 })
  await expect(row()).toHaveAttribute('data-owed', 'older_code')
  await expect(scope('unseen')).toBeVisible()
})

test('one behaviour’s page runs just the tests that prove it', async () => {
  await openItem(page, 'scenario:T1')
  const pane = page.getByTestId('item-pane-body')
  // The row for the whole card is the page's, not an opened item's: hidden with the page.
  await expect(page.getByTestId('run-tests')).toBeHidden()
  await pane.getByTestId('test-again').click()
  await expect(pane.getByTestId('retesting')).toHaveText('Testing again…')
  await expect(pane.getByTestId('retesting')).toHaveCount(0, { timeout: 20_000 })
  await page.getByTestId('item-back').click()
  // It was the one not seen on this code: seen now, so only the whole pass is left to offer, and it is still owed.
  await expect(scope('unseen')).toHaveCount(0, { timeout: 10_000 })
  await expect(row()).toHaveAttribute('data-owed', 'older_code')
  await expect(row().getByTestId('run-tests-all')).toBeVisible()
})

test('the Try it pane offers the pass and runs every test; then nothing is owed', async () => {
  await page.getByTestId('try-it-header').click()
  const pane = page.getByTestId('browser-pane')
  const bar = pane.getByTestId('run-tests')
  await expect(bar).toHaveAttribute('data-place', 'pane')
  await expect(bar.getByTestId('run-tests-line')).toHaveText('The test results are of older code.')
  await bar.getByTestId('run-tests-all').click()
  // Running: the pane's row steps aside, and Behaviour's says every test runs.
  await expect(bar).toHaveCount(0, { timeout: 10_000 })
  await expect(row().getByTestId('run-tests-running')).toBeVisible()
  // Every test ran on the code as it is: nothing is owed, the pane says nothing, and Behaviour still offers a pass.
  await expect(row().getByTestId('run-tests-all')).toBeVisible({ timeout: 40_000 })
  await expect(row()).not.toHaveAttribute('data-owed', /.+/)
  await expect(page.getByTestId('next').getByTestId('next-note').filter({ hasText: 'The test results are of older code' })).toHaveCount(0)
  await expect(bar).toHaveCount(0)
  await page.getByTestId('try-it-header').click()
})

test('a review that owes only its tests: the Next panel’s button runs them, never Review again', async () => {
  await openCard('review', 'Rewrite the onboarding emails')
  const next = page.getByTestId('next')
  const primary = next.getByTestId('primary')
  await expect(primary).toHaveAttribute('data-intent', 'test.again')
  await expect(primary).not.toHaveText('Review again')
  await expect(next.getByTestId('next-says')).toContainText('The app didn’t start for the tests, so they haven’t run on this code.')
  await expect(next.getByTestId('next-says')).not.toContainText('didn’t finish')
  // What the panel offered before is still there, beside it.
  await expect(next.getByTestId('next-secondary')).toHaveText('Go through findings')
  await primary.click()
  await expect(next).toContainText(/try each scenario/i, { timeout: 10_000 })
  // The pass done, the panel is back to the review's own next step.
  await expect(next.getByTestId('primary')).toHaveText('Go through findings', { timeout: 40_000 })
})

test('Review again says what it runs again, and that your decisions are kept, before it does', async () => {
  // A review whose reviewers all finished on code that changed since: the status on its way to the window.
  await app.evaluate(({ ipcMain }) => {
    const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...a: unknown[]) => Promise<unknown>> })._invokeHandlers
    const task = handlers.get('task')!
    handlers.set('task', async (...a: unknown[]) => {
      const r = (await task(...a)) as { ok: boolean; value?: Record<string, unknown> & { task?: { name?: string }; stages?: { name: string; status: string }[] } }
      const s = r.value
      if (s?.task?.name !== 'review-search-filters') return r
      return { ...r, value: { ...s, phase: 'reviewing', running: [], working: null, entries: [],
        stages: (s.stages ?? []).map((st) => (st.status === 'running' ? { ...st, status: 'pending' } : st)),
        owes: { reviews: ['security', 'impact'], reviews_changed: true, test: { why: 'older_code', needs: null, said: null }, scopes: { all: 0, failing: [], unseen: [] } } } }
    })
  })
  await openCard('review', 'Add filters to search')
  const next = page.getByTestId('next')
  await expect(next.getByTestId('next-says')).toHaveText("The code changed since Flow's review, so the review is of older code.", { timeout: 15_000 })
  await expect(next.getByTestId('primary')).toHaveText('Review again')
  await next.getByTestId('primary').click()
  const confirm = page.getByTestId('confirm-review-again')
  await expect(confirm.getByTestId('review-again-runs')).toHaveText('Flow runs the 2 reviews that are not current for this code again, then the end-to-end tests, and writes the walkthrough again for the code as it is.')
  await expect(confirm.getByTestId('review-again-keeps')).toContainText('The decisions you made on findings are kept.')
  await expect(confirm).not.toContainText(/minute|hour|seconds/)
  // Nothing started yet: Cancel leaves the card as it was.
  await confirm.getByRole('button', { name: 'Cancel' }).click()
  await expect(confirm).toHaveCount(0)
  await expect(next.getByTestId('primary')).toHaveText('Review again')
})
