// Behaviours proven by Flow itself, and a click that spins only where it was clicked (design.md section 18,
// shared/autoprove.ts). On the demo data (src/main/fixtures-autoprove.ts): FLOW_APP_DEMO_STALE_TESTS makes the test
// "An owner exports the members" (T1) out of date on "Export members as CSV", so the four behaviours it shows share it;
// FLOW_APP_DEMO_AUTOPROVE does that too, has Flow test what is not proven by itself once FLOW_DOC_SETTLE_SECONDS have
// passed, and makes the failed-export test (T2) one Flow could not run: the person's to try (tried-step.spec.mts).
// Screenshots go to docs/ux/autoprove-*.png.
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeApp } from '../helpers/close-app.mts'

const root = join(import.meta.dirname, '..', '..')
const shots = join(root, 'docs', 'ux')
let app: ElectronApplication | undefined
let page: Page
let userData: string

async function launch(env: Record<string, string>) {
  userData = mkdtempSync(join(tmpdir(), 'flow-app-autoprove-'))
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ repos: ['/fixture/repo'] }))
  app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root], cwd: root,
    env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '1', ...env } as Record<string, string>
  })
  page = await app.firstWindow()
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1100, 860))
  await page.setViewportSize({ width: 1100, height: 860 })
}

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

test('Prove it on one behaviour spins on that row alone; the others its test proves say the run rechecks them', async () => {
  await launch({ FLOW_APP_DEMO_STALE_TESTS: 'members-csv' })
  await setTheme('light')
  await openBehaviour()
  // T1 shows A1, A3, A4 and R5: each is out of date, each with its own Prove it.
  await openRows('A1', 'A3', 'A4', 'R5', 'A7')
  for (const id of ['A1', 'A3', 'A4', 'R5']) await expect(proof(id)).toHaveAttribute('data-state', 'stale')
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
  for (const theme of ['light', 'dark'] as const) {
    await setTheme(theme)
    await page.waitForTimeout(150)
    await row('A1').evaluate((el) => el.scrollIntoView({ block: 'start' }))
    await page.screenshot({ path: join(shots, `autoprove-clicked-${theme}.png`) })
  }
  await setTheme('light')
  await expect(page.getByTestId('proving')).toHaveCount(0, { timeout: 15_000 })
  for (const id of ['A1', 'A3', 'A4']) await expect(proof(id)).toHaveAttribute('data-state', 'proven')
  await expect(page.getByTestId('also-rechecked')).toHaveCount(0)
})

test('a whole test pass is one line at the top of the list, not a spinner on every row', async () => {
  await launch({ FLOW_APP_DEMO_STALE_TESTS: 'members-csv' })
  await setTheme('light')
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

test('Flow tests what is not proven by itself once the code settles, and hands over what it could not run', async () => {
  await launch({ FLOW_APP_DEMO_AUTOPROVE: 'members-csv', FLOW_DOC_SETTLE_SECONDS: '12' })
  await setTheme('light')
  const view = await openBehaviour()
  await openRows('A1', 'A3', 'A4', 'A2')
  // Before the window passes: a row Flow will test offers nothing and says nothing of when; its state chip (the row's
  // own: what proves it adds no chip of its own for what is not proven) is quiet, with that in its tooltip alone
  // (design.md section 30).
  await expect(row('A1').getByTestId('prove-it')).toHaveCount(0)
  await expect(row('A1').getByTestId('prove-said')).toHaveCount(0)
  await expect(proof('A1').getByTestId('row-proof-head').getByTestId('evidence-state')).toHaveCount(0)
  const chip = row('A1').getByTestId('criterion').getByTestId('evidence-chip')
  await expect(chip).toHaveAttribute('title', /Flow tests it( again)? by itself\.$/)
  await expect(chip).not.toHaveClass(/bg-needs-soft/)
  // Nothing amber where Flow sees to it: the out of date proof under such a row is quiet too.
  for (const id of ['A1', 'A3', 'A4']) await expect(row(id).locator('.bg-needs-soft')).toHaveCount(0)
  await expect(view).not.toContainText(/quiet for|by itself|in \d+ (min|sec)/)
  // The test Flow could not run is the person's to try, in plain words, with Try again for Flow's other go: never a
  // dead end.
  await expect(row('A2').getByTestId('prove-try-it')).toHaveText('Needs you to try it: Flow can’t reach a real inbox to read the email.')
  await expect(row('A2').getByTestId('prove-it')).toHaveCount(0)
  await expect(row('A2').getByTestId('prove-retry')).toHaveText('Try again')
  // The Next panel asks only that: no Prove it, and no note about what Flow will do later.
  const next = page.getByTestId('next')
  await expect(next.getByText('Prove it', { exact: true })).toHaveCount(0)
  await expect(next).not.toContainText(/Flow tests|proven yet|quiet for/)
  await expect(next.getByTestId('next-note').filter({ hasText: /needs? you to try/ })).toHaveCount(1)
  for (const theme of ['light', 'dark'] as const) {
    await setTheme(theme)
    await page.waitForTimeout(150)
    await page.getByTestId('behaviours').evaluate((el) => el.scrollIntoView({ block: 'start' }))
    await page.screenshot({ path: join(shots, `autoprove-waiting-${theme}.png`) })
  }
  await setTheme('light')
  // Nobody clicks: the test starts by itself.
  const line = page.getByTestId('evidence-run-line')
  await expect(line).toHaveText(/^Flow is testing 6 behaviours that aren't proven yet/, { timeout: 20_000 })
  await expect(next.getByTestId('next-says')).toHaveText("Flow is testing 6 behaviours that aren't proven yet. Nothing needed from you.")
  await expect(row('A1').getByTestId('proving-auto')).toHaveText('Testing…')
  await expect(row('A1').locator('.bg-needs-soft')).toHaveCount(0)
  await expect(page.getByTestId('proving')).toHaveCount(0)
  await page.getByTestId('head-row').evaluate((el) => el.scrollIntoView({ block: 'start' }))
  await page.screenshot({ path: join(shots, 'autoprove-testing-light.png') })
  await line.evaluate((el) => el.scrollIntoView({ block: 'start' }))
  for (const theme of ['light', 'dark'] as const) {
    await setTheme(theme)
    await page.waitForTimeout(100)
    await page.screenshot({ path: join(shots, `autoprove-testing-list-${theme}.png`) })
  }
  await setTheme('light')
  await expect(line).toHaveCount(0, { timeout: 20_000 })
  for (const id of ['A1', 'A3', 'A4']) await expect(proof(id)).toHaveAttribute('data-state', 'proven')
  // Once per change: it does not start again, and the one it could not run is still the person's.
  await page.waitForTimeout(2000)
  await expect(line).toHaveCount(0)
  await expect(row('A2').getByTestId('prove-try-it')).toBeVisible()
})
