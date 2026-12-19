// Flow sets up a blocked test by itself (design.md section 19, shared/unblock.ts) on demo data
// (FLOW_APP_DEMO_STEP and FLOW_APP_DEMO_AUTOSETUP, fixtures-step.ts and fixtures.ts autoSetup): after its pass, a test
// whose blocker Flow can build (a stand-in inbox) is planned and set up by Flow on its own, with no go ahead. Your step
// says plainly what Flow is doing and what it is building, and the Next panel that Flow is setting it up (needs you
// again once the attempt ended); the person can stop it, open its chat (Flow's own turns,
// never words put in their mouth), or check it themselves, and Go ahead still works after a stop. Once set up, Flow
// stops there: it never tests it again by itself, and the step offers Test again (2026-12-19). Settings has the
// switch that turns it off. Views go to docs/ux/your-step-auto-*.png, light and dark, and a narrow window.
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

test.beforeAll(launch)

async function launch() {
  userData = mkdtempSync(join(tmpdir(), 'flow-app-auto-'))
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ repos: ['/fixture/repo'] }))
  app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root],
    cwd: root,
    // The person's step as the old Behaviour view shows it, which a record from before 0.5.0 still gets.
    env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_DEMO_OLD_VIEW: '1', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '20',
      FLOW_APP_DEMO_SPEED: '1', FLOW_APP_DEMO_STEP: 'members-csv', FLOW_APP_DEMO_AUTOSETUP: 'members-csv' } as Record<string, string>
  })
  page = await app.firstWindow()
  await size(1440, 900)
  await page.evaluate(() => localStorage.clear())
  mkdirSync(shots, { recursive: true })
}

test.afterAll(async () => {
  await closeApp(app)
  rmSync(userData, { recursive: true, force: true })
})

async function size(width: number, height: number) {
  await app.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setContentSize(w, h), [width, height])
  await page.setViewportSize({ width, height })
}

async function shot(name: string) {
  for (const theme of ['light', 'dark'] as const) {
    await app.evaluate(({ nativeTheme }, t) => (nativeTheme.themeSource = t), theme)
    await page.emulateMedia({ colorScheme: theme })
    await page.waitForTimeout(250)
    const png = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].capturePage()).toPNG().toString('base64'))
    writeFileSync(join(shots, `your-step-auto-${name}-${theme}.png`), Buffer.from(png, 'base64'))
  }
  await app.evaluate(({ nativeTheme }) => (nativeTheme.themeSource = 'light'))
  await page.emulateMedia({ colorScheme: 'light' })
}

const item = (id: string) => page.getByTestId('your-step-item').and(page.locator(`[data-id="${id}"]`))
const row = (id: string) => page.getByTestId('test-row').and(page.locator(`[data-id="${id}"]`))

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

async function openCard() {
  await page.getByTestId('nav-build').click()
  await page.getByTestId('tile').filter({ hasText: 'Export members as CSV' }).locator('.tile-title').click()
  await expect(page.getByTestId('head-row')).toBeVisible()
  await page.getByTestId('tab-behaviour').click()
}

test('after its pass, Flow sets a test it can build for up by itself, says so on Your step, and can be stopped', async () => {
  await openCard()
  // T2 waits on a slot reset, which Flow can do but never does unasked: Let Flow do it runs it, so only T1 is left.
  await item('T2').getByTestId('your-step-unblock').click()
  await openTests()
  await expect(row('T2')).toHaveAttribute('data-result', 'pass', { timeout: 15_000 })
  await closeTests()
  const self = item('T1').getByTestId('your-step-self-setup')
  // It plans first, then goes ahead with no go ahead: its plan needs nothing from the person.
  await expect(self).toHaveAttribute('data-state', 'setting-up', { timeout: 30_000 })
  await expect(self.getByTestId('your-step-self-setup-line')).toHaveText('Flow is setting this up by itself: a stand-in inbox beside this change’s copy of the app…')
  // The person's other ways stay: its chat, and checking it by hand.
  await expect(item('T1').getByTestId('your-step-setup')).toHaveText('Flow is setting it up…')
  await expect(item('T1').getByTestId('your-step-manual-toggle')).toBeVisible()
  await expect(self.getByTestId('your-step-self-setup-stop')).toBeEnabled()
  // The Next panel says Flow is on it, not that it needs the person: the only blocked test is the one it sets up.
  await expect(page.getByTestId('next-says')).toHaveText("Flow is setting up a test it couldn't finish by itself.")
  await page.getByTestId('next-says').scrollIntoViewIfNeeded()
  await shot('next')
  // The board shows the card working, as a running card is (its open decisions still need the person).
  await page.getByTestId('nav-build').click()
  const tile = page.getByTestId('tile').filter({ hasText: 'Export members as CSV' })
  await expect(tile.getByTestId('tile-running')).toBeVisible({ timeout: 10_000 })
  await tile.locator('.tile-title').click()
  await page.getByTestId('tab-behaviour').click()
  await expect(self).toHaveAttribute('data-state', 'setting-up')
  await item('T1').scrollIntoViewIfNeeded()
  await shot('working')
  await self.getByTestId('your-step-self-setup-stop').click()
  await expect(self).toHaveAttribute('data-state', 'stopped', { timeout: 20_000 })
  await expect(self.getByTestId('your-step-self-setup-line')).toHaveText('You stopped Flow setting this up. It won’t try again by itself until its next test pass.')
  await expect(self.getByTestId('your-step-self-setup-stop')).toHaveCount(0)
  // The button follows its chat too, whose transcript reloads every 10 seconds.
  await expect(item('T1').getByTestId('your-step-setup')).toHaveText('Open its chat', { timeout: 15_000 })
  // The attempt ended and the test still waits on the person: the panel says so again.
  await expect(page.getByTestId('next-says')).toHaveText('Flow needs you to finish a test.')
  await shot('stopped')
  await size(720, 900)
  await item('T1').scrollIntoViewIfNeeded()
  await shot('stopped-narrow')
  await size(1440, 900)
})

test('its chat shows Flow’s own turns, and Go ahead still sets it up and tests it again', async () => {
  await item('T1').getByTestId('your-step-setup').click()
  const chat = page.getByTestId('inline-ask')
  await expect(chat).toHaveAttribute('data-thread', 'step:T1')
  await expect(chat).toContainText('Flow couldn’t finish this test in its pass, so it is working out how to set it up by itself…', { timeout: 15_000 })
  await expect(chat).toContainText('Flow’s plan needs nothing from you, so it is going ahead by itself')
  await expect(chat).toContainText('Stopped.')
  // Nothing was said for the person: the click doesn't send their request beside Flow's own attempt.
  await expect(chat).not.toContainText('Can you set up what this test needs by yourself, and test it?')
  await expect(chat).not.toContainText(/Claude|Codex/)
  await expect(chat.getByTestId('setup-go')).toBeEnabled({ timeout: 15_000 })
  await chat.getByTestId('setup-go').click()
  await expect(chat).toContainText('Tested it again: it passed.', { timeout: 30_000 })
  await page.getByTestId('inline-close').click()
  await expect(page.getByTestId('your-step')).toHaveCount(0, { timeout: 15_000 })
  await openTests()
  await expect(row('T1')).toHaveAttribute('data-result', 'pass', { timeout: 15_000 })
})

test('Settings has the switch that turns it off', async () => {
  await page.getByTestId('nav-settings').click()
  const testing = page.getByTestId('testing')
  await expect(testing).toBeVisible()
  const toggle = testing.getByTestId('testing-auto-setup-toggle')
  await expect(toggle).toBeChecked()
  await expect(testing).toContainText('Set up a blocked test by itself')
  await testing.scrollIntoViewIfNeeded()
  await shot('settings')
  await toggle.click()
  await expect(toggle).not.toBeChecked()
  await page.getByTestId('nav-build').click()
  await page.getByTestId('nav-settings').click()
  await expect(page.getByTestId('testing-auto-setup-toggle')).not.toBeChecked()
  await page.getByTestId('testing-auto-setup-toggle').click()
  await expect(page.getByTestId('testing-auto-setup-toggle')).toBeChecked()
})

test('left to finish, Flow stops once it is set up: the step says so and offers Test again, and nothing runs it', async () => {
  // A fresh start, so Flow's attempt runs to its end.
  await closeApp(app)
  rmSync(userData, { recursive: true, force: true })
  await launch()
  await openCard()
  const self = item('T1').getByTestId('your-step-self-setup')
  await expect(self).toHaveAttribute('data-state', 'set-up', { timeout: 45_000 })
  await expect(self.getByTestId('your-step-self-setup-line')).toHaveText('Flow set up a stand-in inbox beside this change’s copy of the app. Test again to check it.')
  const again = self.getByTestId('your-step-self-setup-retest')
  await expect(again).toHaveText('Test again')
  // Flow did not test it again by itself: the test still waits on its step, and no run is going on.
  await openTests()
  await expect(row('T1')).toHaveAttribute('data-result', 'needs-you')
  await expect(page.getByTestId('tests-running')).toHaveCount(0)
  await closeTests()
  await expect(page.getByTestId('next-says')).toHaveText('Flow needs you to finish 2 tests.')
  await expect(item('T1')).not.toContainText(/by itself and tested|testing it again|Testing it again/)
  await item('T1').scrollIntoViewIfNeeded()
  await shot('set-up')
  // Its chat says the same, as Flow's own last line.
  await item('T1').getByTestId('your-step-setup').click()
  const chat = page.getByTestId('inline-ask')
  await expect(chat).toContainText('Set up: A stand-in inbox beside this change’s copy of the app. Test again to check it.', { timeout: 15_000 })
  await expect(chat.getByTestId('setup-line')).toHaveText('Set up. Test again to check it.')
  await expect(chat).not.toContainText('Testing it again')
  await page.getByTestId('inline-close').click()
  // The person's click runs it, and the step is gone once it passes.
  await again.click()
  await openTests()
  await expect(row('T1')).toHaveAttribute('data-result', 'pass', { timeout: 15_000 })
  await expect(item('T1')).toHaveCount(0)
})
