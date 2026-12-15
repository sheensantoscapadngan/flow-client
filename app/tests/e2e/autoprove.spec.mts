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

async function openEvidence() {
  await page.getByTestId('nav-build').click()
  await page.getByTestId('tile').filter({ hasText: 'Export members as CSV' }).locator('.tile-title').click()
  await expect(page.getByTestId('head-row')).toBeVisible()
  await page.getByTestId('tab-evidence').click()
  return page.getByTestId('evidence-view')
}

const row = (id: string) => page.locator(`[data-testid=evidence-behaviour][data-entity="${id}"]`)

test('Prove it on one behaviour spins on that row alone; the others its test proves say the run rechecks them', async () => {
  await launch({ FLOW_APP_DEMO_STALE_TESTS: 'members-csv' })
  await setTheme('light')
  await openEvidence()
  // T1 shows A1, A3, A4 and R5: each is out of date, each with its own Prove it.
  for (const id of ['A1', 'A3', 'A4', 'R5']) await expect(row(id)).toHaveAttribute('data-state', 'stale')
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
  for (const id of ['A1', 'A3', 'A4']) await expect(row(id)).toHaveAttribute('data-state', 'proven')
  await expect(page.getByTestId('also-rechecked')).toHaveCount(0)
})

test('a whole test pass is one line at the top of the list, not a spinner on every row', async () => {
  await launch({ FLOW_APP_DEMO_STALE_TESTS: 'members-csv' })
  await setTheme('light')
  await openEvidence()
  await page.getByTestId('evidence-by-test').click()
  await page.getByTestId('evidence-view').getByTestId('retest-all').click()
  await page.getByTestId('evidence-by-behaviour').click()
  const line = page.getByTestId('evidence-run-line')
  await expect(line).toHaveText(/^Testing all behaviours again \(\d+ of \d+ done\)\.$/)
  await expect(page.getByTestId('proving')).toHaveCount(0)
  await expect(page.getByTestId('also-rechecked')).toHaveCount(0)
  await expect(page.getByTestId('evidence-group').locator('[data-testid=evidence-behaviour] .animate-spin')).toHaveCount(0)
  await expect(line).toHaveCount(0, { timeout: 20_000 })
})

test('Flow tests what is not proven by itself once the code settles, and hands over what it could not run', async () => {
  await launch({ FLOW_APP_DEMO_AUTOPROVE: 'members-csv', FLOW_DOC_SETTLE_SECONDS: '12' })
  await setTheme('light')
  await openEvidence()
  // Before the window passes: a row Flow will test offers nothing and says nothing of when; its state chip is quiet,
  // with that in its tooltip alone (design.md section 30).
  await expect(row('A1').getByTestId('prove-it')).toHaveCount(0)
  await expect(row('A1').getByTestId('prove-said')).toHaveCount(0)
  const chip = row('A1').getByTestId('evidence-state')
  await expect(chip).toHaveAttribute('data-auto', 'soon')
  await expect(chip).toHaveAttribute('title', /Flow tests it( again)? by itself\.$/)
  await expect(chip).not.toHaveClass(/bg-needs-soft/)
  // Nothing amber where Flow sees to it: the out of date proof under such a row is quiet too.
  for (const id of ['A1', 'A3', 'A4']) await expect(row(id).locator('.bg-needs-soft')).toHaveCount(0)
  await expect(page.getByTestId('evidence-view')).not.toContainText(/quiet for|by itself|in \d+ (min|sec)/)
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
    await page.getByTestId('evidence-group').evaluate((el) => el.scrollIntoView({ block: 'start' }))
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
  for (const id of ['A1', 'A3', 'A4']) await expect(row(id)).toHaveAttribute('data-state', 'proven')
  // Once per change: it does not start again, and the one it could not run is still the person's.
  await page.waitForTimeout(2000)
  await expect(line).toHaveCount(0)
  await expect(row('A2').getByTestId('prove-try-it')).toBeVisible()
})
