// Test again, whenever the person likes (design.md section 19, shared/retest.ts): on demo data
// (FLOW_APP_DEMO_RETEST, fixtures-retest.ts) the test "A failed export tells the admin" (T2) of "Export members as CSV"
// failed on its last run, as a flaky test does, and the code changed since the last full test. Test again on its row
// (opened, on Behaviour) reruns just that test: the row says it is being tested again and updates by itself to proven. Test everything again,
// asked while another run holds the card, waits its turn (with Cancel), starts by itself once the card is free, and the
// rows update as results come in; a single Test again asked meanwhile waits too and can be cancelled. The Next panel
// offers it before opening the pull request; a review card has the same buttons. Views go to docs/ux/retest-*.png,
// light and dark.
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
  userData = mkdtempSync(join(tmpdir(), 'flow-app-retest-'))
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ repos: ['/fixture/repo'] }))
  app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root], cwd: root,
    // Each demo scenario takes 1.5 s, so a run going on can be seen and pictured.
    // Test again on the old Behaviour view's rows, which a record from before 0.5.0 still gets.
    env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_DEMO_OLD_VIEW: '1', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '20',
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
    await page.screenshot({ path: join(shots, `retest-${name}-${theme}.png`) })
  }
  await app.evaluate(({ nativeTheme }) => (nativeTheme.themeSource = 'light'))
  await page.emulateMedia({ colorScheme: 'light' })
}

async function openCard(board: 'build' | 'review', title: string) {
  await page.getByTestId(`nav-${board}`).click()
  await page.getByTestId('tile').filter({ hasText: title }).locator('.tile-title').click()
  await expect(page.getByTestId('head-row')).toBeVisible()
}

// A behaviour's row on Behaviour, and what proves it inside it once open (its state is the record's EvidenceState).
const row = (id: string) => page.locator(`[data-testid=behaviour-item][data-entity="${id}"]`)
const proof = (id: string) => page.locator(`[data-testid=row-proof][data-entity-proof="${id}"]`)
const item = (id: string) => page.locator(`[data-testid=evidence-item][data-entity="test:${id}"]`)
const testRow = (id: string) => page.getByTestId('test-row').and(page.locator(`[data-id="${id}"]`))
// The tab's header line: Test everything again, its quiet line, and the run going on.
const evidence = () => page.getByTestId('proof-header')

/** A behaviour's row, shown (out of the proven fold or "+N more") and opened to its proof. */
async function openRow(id: string) {
  const list = page.getByTestId('what-it-does')
  await expect(list.getByTestId('behaviour-item').first()).toBeVisible()
  if (!(await row(id).count()) && (await list.getByTestId('show-more').count())) await list.getByTestId('show-more').click()
  if (!(await row(id).count()) && (await list.locator('[data-testid=proven-fold][aria-expanded=false]').count())) await list.getByTestId('proven-fold').click()
  if ((await row(id).getAttribute('data-open')) === null) await row(id).getByTestId('behaviour-open').click()
  await expect(proof(id)).toBeVisible()
  return row(id)
}

/** "All N tests Flow ran", at the end of Behaviour, opened (it opens by itself when a test failed). */
async function openTests() {
  const fold = page.getByTestId('tests-fold')
  if ((await fold.getAttribute('data-open')) === null) await fold.getByTestId('tests-fold-toggle').click()
  await expect(fold).toHaveAttribute('data-open', '')
}

/** And closed again, as the tab first showed it. */
async function closeTests() {
  const fold = page.getByTestId('tests-fold')
  if ((await fold.getAttribute('data-open')) !== null) await fold.getByTestId('tests-fold-toggle').click()
}

test('Test again on a failed behaviour reruns just its test; the row says so, then updates by itself', async () => {
  await openCard('build', 'Export members as CSV')
  // Before opening the pull request: a last Test everything again, saying the code changed since the last full test.
  const next = page.getByTestId('next')
  await expect(next.getByTestId('retest-all')).toHaveText('Test everything again')
  await expect(next.getByTestId('retest-line')).toHaveText('The code changed since the last full test')
  await shot('next')

  await page.getByTestId('tab-behaviour').click()
  const a2 = await openRow('A2')
  await expect(proof('A2')).toHaveAttribute('data-state', 'fails')
  // The failed row's button says what it does; every test also has its own, quieter one.
  await expect(a2.getByTestId('prove-it')).toHaveText('Test again')
  await expect(item('T2').getByTestId('test-again')).toHaveText('Test again')
  // A proven row has Test again too, quietly.
  await expect((await openRow('A6')).getByTestId('test-again').first()).toHaveText('Test again')
  // The list's header: Test everything again, with the same quiet line.
  await expect(evidence().getByTestId('retest-all')).toHaveText('Test everything again')
  await expect(evidence().getByTestId('retest-line')).toHaveText('The code changed since the last full test.')
  await a2.evaluate((el) => el.scrollIntoView({ block: 'center' }))
  await shot('failed')

  await a2.getByTestId('prove-it').click()
  await expect(a2.getByTestId('proving')).toHaveText('Testing it again…')
  // The test it reruns says so where it shows; the rows that test also proves say it quietly.
  await expect(item('T2').getByTestId('retesting')).toHaveText('Testing again…')
  await expect((await openRow('A5')).getByTestId('also-rechecked')).toBeVisible()
  await shot('retesting')
  // Its result lands: the row is proven, with no click to refresh.
  await expect(proof('A2')).toHaveAttribute('data-state', 'proven', { timeout: 15_000 })
  await expect(page.getByTestId('proving')).toHaveCount(0)
  await expect(item('T2').getByTestId('test-again')).toBeVisible()
})

test('Test everything again while the card is busy waits its turn, then runs, and every row updates', async () => {
  // Every row open, so each test's line is in view.
  for (let i = 0; i < 60; i++) {
    const closed = page.getByTestId('what-it-does').locator('[data-testid=show-more], [data-testid=proven-fold][aria-expanded=false], [data-testid=behaviour-open][aria-expanded=false]')
    if (!(await closed.count())) break
    await closed.first().click()
  }
  // A single test runs again: the card is busy.
  await item('T1').getByTestId('test-again').click()
  await expect(item('T1').getByTestId('retesting')).toBeVisible()
  // Asked now, every test waits its turn instead of being refused, and can be cancelled.
  await evidence().getByTestId('retest-all').click()
  await expect(evidence().getByTestId('retest-full-queued')).toContainText('Testing everything again once what is running ends.')
  await expect(evidence().getByTestId('retest-full-cancel')).toBeVisible()
  // A behaviour whose tests all wait behind it says so on its row.
  // (The row's own, first; each test's line in it says so too.)
  await expect(row('A6').getByTestId('retest-queued').first()).toContainText('Up next')
  await shot('queued')

  // Once the single test ends, every test runs by itself: one line at the top of the list, not a spinner on each row.
  const line = page.getByTestId('evidence-run-line')
  await expect(line).toHaveText(/^Testing all behaviours again/, { timeout: 15_000 })
  await expect(evidence().getByTestId('retest-full-queued')).toHaveCount(0)
  // In "All N tests Flow ran", each test says how far it got as results come in.
  await openTests()
  await expect(page.getByTestId('tests-summary')).toHaveText(/Testing… \d of \d+ done/)
  await expect(testRow('T5')).toHaveAttribute('data-result', 'running')
  // A single Test again asked during it is already covered: it does not wait for a second run.
  await expect(testRow('T5').getByTestId('test-again')).toHaveCount(0)
  await shot('running')
  await expect(page.getByTestId('tests-summary')).toHaveText(/^Tested \d+ cases: \d+ passed$/, { timeout: 30_000 })
  await expect(testRow('T5')).toHaveAttribute('data-result', 'pass')
  // Every test ran on the code as it is: the quiet line has nothing to say.
  await expect(evidence().getByTestId('retest-line')).toHaveCount(0)
  await closeTests()
  await expect(line).toHaveCount(0)
  await openRow('A7')
  await expect(proof('A7')).not.toHaveAttribute('data-state', 'fails')
  // No row fails (the row's own status, `failed`, is the record's `fails`), opened or not.
  await expect(page.locator('[data-testid=behaviour-item][data-state=failed]')).toHaveCount(0)
  await expect(page.locator('[data-testid=row-proof][data-state=fails]')).toHaveCount(0)
})

test('a single Test again asked while the card is busy waits its turn, and Cancel takes it back', async () => {
  await openTests()
  await testRow('T3').getByTestId('test-again').click()
  await expect(testRow('T3')).toHaveAttribute('data-result', 'running', { timeout: 5000 })
  await testRow('T4').getByTestId('test-again').click()
  const waiting = testRow('T4').getByTestId('retest-queued')
  await expect(waiting).toContainText('Up next')
  await waiting.getByTestId('retest-cancel').click()
  await expect(testRow('T4').getByTestId('retest-queued')).toHaveCount(0)
  await expect(testRow('T4').getByTestId('test-again')).toBeVisible()
  await expect(testRow('T3')).toHaveAttribute('data-result', 'pass', { timeout: 15_000 })
  // Cancelled, it never ran: nothing starts once the card is free.
  await page.waitForTimeout(2500)
  await expect(testRow('T4')).not.toHaveAttribute('data-result', 'running')
})

test('a review card has the same Test again, in the PR slot', async () => {
  await openCard('review', 'Rewrite the onboarding emails')
  await page.getByTestId('tab-read').click()
  await openTests()
  const first = page.getByTestId('test-row').first()
  await first.getByTestId('test-again').click()
  await expect(first).toHaveAttribute('data-result', 'running', { timeout: 5000 })
  await expect(page.getByTestId('proof-header').getByTestId('retest-all')).toHaveCount(1)
  await expect(first).toHaveAttribute('data-result', 'pass', { timeout: 15_000 })
})
