// Your step, one ask per blocker (design.md section 19) on demo data: on "Export members as CSV" two tests wait on the
// same inbox (FLOW_APP_DEMO_STEP_GROUPED, fixtures-step.ts; the engine's `test.steps`, lib/flowcarry.py step_groups).
// They are one box: why once, the two tests it holds up, and one Give Flow a test inbox, which runs both again; each
// test keeps its own way to check it by hand. Views go to docs/ux/your-step-grouped-*.png, light and dark.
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

test.beforeAll(async () => {
  userData = mkdtempSync(join(tmpdir(), 'flow-app-step-grouped-'))
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ repos: ['/fixture/repo'] }))
  app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root],
    cwd: root,
    // The person's step as the old Behaviour view shows it, which a record from before 0.5.0 still gets.
    env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_DEMO_OLD_VIEW: '1', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '20',
      FLOW_APP_DEMO_SPEED: '3', FLOW_APP_DEMO_STEP: 'members-csv', FLOW_APP_DEMO_STEP_GROUPED: 'members-csv' } as Record<string, string>
  })
  page = await app.firstWindow()
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1440, 900))
  await page.setViewportSize({ width: 1440, height: 900 })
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
    await page.waitForTimeout(300)
    const png = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].capturePage()).toPNG().toString('base64'))
    writeFileSync(join(shots, `your-step-grouped-${name}-${theme}.png`), Buffer.from(png, 'base64'))
  }
  await app.evaluate(({ nativeTheme }) => (nativeTheme.themeSource = 'light'))
  await page.emulateMedia({ colorScheme: 'light' })
}

const row = (id: string) => page.getByTestId('test-row').and(page.locator(`[data-id="${id}"]`))
const item = (id: string) => page.getByTestId('your-step-item').and(page.locator(`[data-id="${id}"]`))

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

test('two tests the same inbox holds up are one ask: why once, both named, one Give Flow a test inbox that runs both again', async () => {
  await page.getByTestId('nav-build').click()
  await page.getByTestId('tile').filter({ hasText: 'Export members as CSV' }).locator('.tile-title').click()
  await expect(page.getByTestId('head-row')).toBeVisible()
  await page.getByTestId('tab-behaviour').click()
  // T2 waits on a slot reset Flow can do: Let Flow do it runs it again (never unasked). A card runs one test pass at a
  // time (the engine answers 409 while one runs), so that run ends before the inbox is given.
  await item('T2').getByTestId('your-step-unblock').click()
  await openTests()
  await expect(row('T2')).toHaveAttribute('data-result', 'pass', { timeout: 15_000 })
  await closeTests()
  const group = page.getByTestId('your-step-group')
  await expect(group).toHaveCount(1)
  await expect(group).toHaveAttribute('data-count', '2')
  await expect(group).toHaveAttribute('data-blocker', 'inbox')
  // Why, once, for both; then the two tests it holds up.
  await expect(group.getByTestId('your-step-group-why')).toHaveText('Flow can’t reach a real inbox to read the email.')
  await expect(group.getByTestId('your-step-why')).toHaveCount(0)
  await expect(group.getByTestId('your-step-group-test')).toHaveText([
    'An admin exports 2,400 members and gets the link', 'An organisation with no members has nothing to export'])
  // One way to unblock both; each test keeps checking it by hand, behind its own link.
  await expect(group.getByTestId('your-step-unblock')).toHaveCount(1)
  await expect(group.getByTestId('your-step-unblock')).toHaveText('Give Flow a test inbox')
  await expect(group.getByTestId('your-step-item')).toHaveCount(2)
  await expect(group.getByTestId('your-step-manual-toggle')).toHaveText(['Check this one yourself', 'Check this one yourself'])
  await expect(group).not.toContainText(/Claude|Codex|slot|flow stack/)
  await page.getByTestId('your-step').evaluate((el) => el.scrollIntoView({ block: 'start' }))
  await shot('open')
  // In a narrow window too.
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(760, 900))
  await page.setViewportSize({ width: 760, height: 900 })
  const fits = await group.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)
  expect(fits, 'the group fits a narrow window').toBe(true)
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1440, 900))
  await page.setViewportSize({ width: 1440, height: 900 })
  // One click: both run again, and the step is gone.
  await group.getByTestId('your-step-unblock').click()
  await expect(page.getByTestId('your-step')).toHaveCount(0, { timeout: 15_000 })
  await openTests()
  await expect(row('T1')).toHaveAttribute('data-result', 'pass', { timeout: 15_000 })
  await expect(row('T3')).toHaveAttribute('data-result', 'pass', { timeout: 15_000 })
  await expect(page.getByTestId('next-says')).not.toContainText('Flow needs you')
})
