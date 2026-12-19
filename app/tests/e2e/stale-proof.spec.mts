// A behaviour whose test ran on older code (design.md section 18, shared/autoprove.ts): its row says Out of date, with
// Test again, and Flow never tests it again by itself; nothing on the tab says it does. A click on Test again spins on
// that row alone, the other rows the same test proves say the run rechecks them, and a whole pass is one line at the
// top of the list. On the demo data (src/main/fixtures-retest.ts staleDemo): FLOW_APP_DEMO_STALE_TESTS makes the test
// "An owner exports the members" (T1) out of date on "Export members as CSV", so the four behaviours it shows share it.
// FLOW_DOC_SETTLE_SECONDS=0 makes any wait for a quiet card over at once. Views go to docs/ux/stale-proof-*.png.
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeApp } from '../helpers/close-app.mts'

const root = join(import.meta.dirname, '..', '..')
const shots = process.env.FLOW_APP_UX_SHOTS || join(root, 'docs', 'ux')
let app: ElectronApplication | undefined
let page: Page
let userData: string

test.beforeEach(async () => {
  userData = mkdtempSync(join(tmpdir(), 'flow-app-stale-'))
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ repos: ['/fixture/repo'] }))
  app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root], cwd: root,
    // Test again on the old Behaviour view's rows, which a record from before 0.5.0 still gets.
    env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_DEMO_OLD_VIEW: '1', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '1',
      FLOW_APP_DEMO_STALE_TESTS: 'members-csv', FLOW_DOC_SETTLE_SECONDS: '0' } as Record<string, string>
  })
  page = await app.firstWindow()
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1100, 860))
  await page.setViewportSize({ width: 1100, height: 860 })
})

test.afterEach(async () => {
  await closeApp(app)
  app = undefined
  rmSync(userData, { recursive: true, force: true })
})

async function setTheme(theme: 'light' | 'dark') {
  await app!.evaluate(({ nativeTheme }, t) => (nativeTheme.themeSource = t), theme)
  await page.emulateMedia({ colorScheme: theme })
}

/** The card's Behaviour tab, where each behaviour's row opens to what proves it. */
async function openBehaviour() {
  await page.getByTestId('nav-build').click()
  await page.getByTestId('tile').filter({ hasText: 'Export members as CSV' }).locator('.tile-title').click()
  await expect(page.getByTestId('head-row')).toBeVisible()
  await page.getByTestId('tab-behaviour').click()
  return page.getByTestId('behaviour')
}

// A behaviour's row on Behaviour, and what proves it inside it once open (its state is the record's EvidenceState).
const row = (id: string) => page.locator(`[data-testid=behaviour-item][data-entity="${id}"]`)
const proof = (id: string) => page.locator(`[data-testid=row-proof][data-entity-proof="${id}"]`)
const testRow = (id: string) => page.getByTestId('test-row').and(page.locator(`[data-id="${id}"]`))

/** Each behaviour's row, shown (out of the proven fold or "+N more") and opened to its proof. */
async function openRows(...ids: string[]) {
  const list = page.getByTestId('what-it-does')
  await expect(list.getByTestId('behaviour-item').first()).toBeVisible()
  for (const id of ids) {
    if (!(await row(id).count()) && (await list.getByTestId('show-more').count())) await list.getByTestId('show-more').click()
    if (!(await row(id).count()) && (await list.locator('[data-testid=proven-fold][aria-expanded=false]').count())) await list.getByTestId('proven-fold').click()
    if ((await row(id).getAttribute('data-open')) === null) await row(id).getByTestId('behaviour-open').click()
    await expect(proof(id)).toBeVisible()
  }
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

test('a behaviour whose test ran on older code says Out of date, with Test again, and Flow never tests it by itself', async () => {
  const view = await openBehaviour()
  await openRows('A1', 'A3', 'A4', 'R5')
  for (const id of ['A1', 'A3', 'A4', 'R5']) {
    await expect(proof(id)).toHaveAttribute('data-state', 'stale')
    await expect(row(id).getByTestId('row-status').getByTestId('evidence-chip')).toHaveText('Out of date')
    await expect(row(id).getByTestId('prove-it')).toHaveText('Test again')
    await expect(row(id).getByTestId('prove-it')).toBeEnabled()
  }
  // The chip's tooltip says what to do, and nothing about Flow doing it.
  await expect(row('A1').getByTestId('row-status').getByTestId('evidence-chip')).toHaveAttribute('title', 'The code changed after this was proven. Test again to check it.')
  // Nothing tests it meanwhile, even with no wait for a quiet card: no run, no spinner, the test still out of date.
  await openTests()
  await expect(testRow('T1')).toBeVisible()
  await expect(page.getByTestId('tests-running')).toHaveCount(0)
  await closeTests()
  await expect(page.getByTestId('evidence-run-line')).toHaveCount(0)
  await expect(page.getByTestId('proving')).toHaveCount(0)
  await expect(view.locator('[data-testid=behaviour-item] .animate-spin')).toHaveCount(0)
  for (const id of ['A1', 'A3', 'A4', 'R5']) await expect(proof(id)).toHaveAttribute('data-state', 'stale')
  // No line anywhere on the tab, nor in the Next panel, says Flow tests or shows anything by itself.
  await expect(view).not.toContainText(/by itself/)
  await expect(page.getByTestId('next')).not.toContainText(/by itself/)
  for (const theme of ['light', 'dark'] as const) {
    await setTheme(theme)
    await page.waitForTimeout(150)
    await row('A1').evaluate((el) => el.scrollIntoView({ block: 'start' }))
    await page.screenshot({ path: join(shots, `stale-proof-${theme}.png`) })
  }
  await setTheme('light')
})

test('Test again on one behaviour spins on that row alone; the others its test proves say the run rechecks them', async () => {
  await openBehaviour()
  await openRows('A1', 'A3', 'A4', 'R5', 'A7')
  await row('A1').getByTestId('prove-it').click()
  await expect(row('A1').getByTestId('proving')).toHaveText('Testing it again…')
  // One spinner, on the row clicked; the rows the same test proves say so quietly, with no spinner and no button.
  await expect(page.getByTestId('proving')).toHaveCount(1)
  for (const id of ['A3', 'A4', 'R5']) {
    await expect(row(id).getByTestId('also-rechecked')).toHaveText('Also rechecked by this run')
    await expect(row(id).getByTestId('prove-it')).toHaveCount(0)
    await expect(row(id).locator('.animate-spin')).toHaveCount(0)
  }
  // A behaviour the run does not touch can still be asked: it waits its turn, saying so.
  await expect(row('A7').getByTestId('prove-it')).toBeEnabled()
  await expect(row('A7').getByTestId('prove-it')).toHaveAttribute('title', 'A test run is going on; this one starts after it')
  // No line at the top for a click: its row says it.
  await expect(page.getByTestId('evidence-run-line')).toHaveCount(0)
  await expect(page.getByTestId('proving')).toHaveCount(0, { timeout: 15_000 })
  for (const id of ['A1', 'A3', 'A4']) await expect(proof(id)).toHaveAttribute('data-state', 'proven')
  await expect(page.getByTestId('also-rechecked')).toHaveCount(0)
})

test('a whole test pass is one line at the top of the list, not a spinner on every row', async () => {
  await openBehaviour()
  // The rows its test proves, opened, so a spinner on any of them would show.
  await openRows('A1', 'A3', 'A4', 'R5')
  await openTests()
  await page.getByTestId('proof-header').getByTestId('retest-all').click()
  await closeTests()
  const line = page.getByTestId('evidence-run-line')
  await expect(line).toHaveText(/^Testing all behaviours again \(\d+ of \d+ done\)\.$/)
  await expect(page.getByTestId('proving')).toHaveCount(0)
  await expect(page.getByTestId('also-rechecked')).toHaveCount(0)
  await expect(page.getByTestId('behaviours').locator('[data-testid=behaviour-item] .animate-spin')).toHaveCount(0)
  await expect(line).toHaveCount(0, { timeout: 20_000 })
})
