// Let Flow set it up (design.md section 19, shared/unblock.ts) on demo data (FLOW_APP_DEMO_STEP, fixtures-step.ts):
// a test Flow couldn't finish has a chat of its own. The click opens it beside the card with Flow's plan (what is
// missing, what it would add or run for this change only, what it needs); the person can talk it through, and Go ahead
// has Flow set it up and test it again, each step a line in the chat, the result on Behaviour. No word names
// the AI underneath. Views go to docs/ux/your-step-setup-*.png, light and dark.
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
  userData = mkdtempSync(join(tmpdir(), 'flow-app-setup-'))
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ repos: ['/fixture/repo'] }))
  app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root],
    cwd: root,
    // The person's step as the old Behaviour view shows it, which a record from before 0.5.0 still gets.
    env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_DEMO_OLD_VIEW: '1', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '20',
      FLOW_APP_DEMO_SPEED: '3', FLOW_APP_DEMO_STEP: 'members-csv' } as Record<string, string>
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
    writeFileSync(join(shots, `your-step-setup-${name}-${theme}.png`), Buffer.from(png, 'base64'))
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

test('Let Flow set it up opens the test’s own chat with Flow’s plan, to talk through', async () => {
  await page.getByTestId('nav-build').click()
  await page.getByTestId('tile').filter({ hasText: 'Export members as CSV' }).locator('.tile-title').click()
  await expect(page.getByTestId('head-row')).toBeVisible()
  await page.getByTestId('tab-behaviour').click()
  // T2 waits on a slot reset Flow can do: Let Flow do it runs it again (never unasked); that run ends first.
  await item('T2').getByTestId('your-step-unblock').click()
  await openTests()
  await expect(row('T2')).toHaveAttribute('data-result', 'pass', { timeout: 15_000 })
  await closeTests()
  const t1 = item('T1')
  // Beside the one thing that unblocks Flow (a test inbox) and Walk me through it.
  await expect(t1.getByTestId('your-step-unblock-row').getByRole('button')).toHaveText(['Give Flow a test inbox', 'Let Flow set it up', 'Walk me through it'])
  await t1.getByTestId('your-step-setup').click()
  const chat = page.getByTestId('inline-ask')
  await expect(chat).toHaveAttribute('data-thread', 'step:T1')
  await expect(chat.getByTestId('inline-quote')).toHaveText('An admin exports 2,400 members and gets the link')
  // The click is the request; Flow answers with its plan at once.
  await expect(chat).toContainText('Can you set up what this test needs by yourself, and test it?')
  await expect(chat).toContainText('What’s missing:', { timeout: 15_000 })
  await expect(chat).toContainText('start a stand-in inbox (a mail catcher) beside this change’s copy of the app')
  await expect(chat.getByTestId('setup-line')).toHaveText('Say go ahead and Flow sets it up for this change only, then tests it again.')
  await expect(chat.getByTestId('setup-go')).toBeEnabled()
  await expect(chat).not.toContainText(/Claude|Codex/)
  await shot('plan')
  // Talking it through is a turn like any other: nothing is set up.
  await chat.getByTestId('composer-input').fill('Would it touch my own mail settings?')
  await chat.getByTestId('composer-input').press('Enter')
  await expect(chat.getByTestId('setup-end')).toHaveAttribute('data-phase', 'planned', { timeout: 15_000 })
  await expect(chat.getByTestId('setup-go')).toBeEnabled({ timeout: 15_000 })
  await expect(item('T1')).toHaveCount(1)
})

test('Go ahead: Flow sets it up, says each step in the chat, and tests it again; the result lands on Behaviour', async () => {
  const chat = page.getByTestId('inline-ask')
  await chat.getByTestId('setup-go').click()
  await expect(chat).toContainText('Setting it up for this change only…')
  await expect(chat).toContainText('Set up: A stand-in inbox beside this change’s copy of the app. Testing it again…', { timeout: 15_000 })
  await expect(chat).toContainText('Tested it again: it passed.', { timeout: 20_000 })
  await expect(chat.getByTestId('setup-line')).toHaveText('Set up and tested again: it passed.')
  await expect(chat.getByTestId('setup-go')).toHaveCount(0)
  await shot('tested')
  await page.getByTestId('inline-close').click()
  await expect(page.getByTestId('your-step')).toHaveCount(0, { timeout: 15_000 })
  await openTests()
  await expect(row('T1')).toHaveAttribute('data-result', 'pass', { timeout: 15_000 })
  await expect(page.getByTestId('next-says')).not.toContainText('Flow needs you')
})
