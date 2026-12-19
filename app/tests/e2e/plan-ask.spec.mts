// Opening the PR while the plan has changes you haven't approved (design.md section 25, 0.4.3): asked once, never
// refused. On the demo data's stand-in engine (src/main/fixtures-prnow.ts, FLOW_APP_DEMO_PR_NOW=replan), the built
// card "Export orders as CSV" has its plan open to change and changed since it was approved. Open the PR now shows one
// prompt, "The plan has changes you haven't approved. Open the PR with what's built?": Open it anyway opens it with
// what's built (`flow pr --now --anyway`); Approve the plan first approves the new plan, and Open the PR now then asks
// nothing. Escape asks nothing and sends nothing. Views go to docs/ux/plan-ask-*.png in light and dark.
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeApp } from '../helpers/close-app.mts'

const root = join(import.meta.dirname, '..', '..')
const shots = join(root, 'docs', 'ux')
let app: ElectronApplication
let page: Page
let userData: string

async function launch() {
  userData = mkdtempSync(join(tmpdir(), 'flow-app-plan-ask-'))
  app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root],
    cwd: root,
    env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '1',
      FLOW_APP_DEMO_PR_NOW: 'replan' } as Record<string, string>
  })
  await app.evaluate(({ shell }) => {
    shell.openExternal = async () => {}
  })
  page = await app.firstWindow()
  page.on('pageerror', (e) => console.log('pageerror:', (e.stack ?? e.message).slice(0, 1500)))
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1280, 860))
  await page.setViewportSize({ width: 1280, height: 860 })
}

async function close() {
  await closeApp(app)
  rmSync(userData, { recursive: true, force: true })
}

async function shot(name: string) {
  for (const theme of ['light', 'dark'] as const) {
    await app.evaluate(({ nativeTheme }, t) => (nativeTheme.themeSource = t), theme)
    await page.emulateMedia({ colorScheme: theme })
    await page.waitForTimeout(250)
    const png = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].capturePage()).toPNG().toString('base64'))
    writeFileSync(join(shots, `plan-ask-${name}-${theme}.png`), Buffer.from(png, 'base64'))
  }
  await app.evaluate(({ nativeTheme }) => (nativeTheme.themeSource = 'light'))
  await page.emulateMedia({ colorScheme: 'light' })
}

const ask = () => page.getByTestId('plan-unapproved')

async function openCard() {
  await page.getByTestId('nav-build').click()
  await page.getByTestId('tile').filter({ hasText: 'Export orders as CSV' }).locator('.tile-title').click()
  await expect(page.getByTestId('head-row')).toBeVisible()
  await page.getByTestId('tab-behaviour').click()
}

async function openPrNow() {
  await page.getByTestId('more').click()
  await page.getByTestId('menu-pr-now').click()
}

test.describe('Open it anyway', () => {
  test.beforeAll(launch)
  test.afterAll(close)

  test('asks once instead of refusing; Escape sends nothing; Open it anyway opens the PR with what is built', async () => {
    await openCard()
    // The plan is open to change, and Open the PR now is still offered.
    await expect(page.getByTestId('next-says')).not.toContainText('Opening the pull request')
    await openPrNow()
    await expect(ask()).toBeVisible()
    await expect(ask().locator('h2')).toHaveText("The plan has changes you haven't approved")
    await expect(ask()).toContainText("Open the PR with what's built?")
    await expect(ask().getByTestId('plan-unapproved-anyway')).toHaveText('Open it anyway')
    await expect(ask().getByTestId('plan-unapproved-approve')).toHaveText('Approve the plan first')
    // Never a refusal, never the engine's words.
    await expect(page.getByTestId('toast')).toHaveCount(0)
    await shot('prompt')

    // Escape asks nothing and sends nothing.
    await page.keyboard.press('Escape')
    await expect(ask()).toHaveCount(0)
    await expect(page.getByTestId('next-says')).not.toContainText('Opening the pull request')

    await openPrNow()
    await ask().getByTestId('plan-unapproved-anyway').click()
    await expect(ask()).toHaveCount(0)
    await expect(page.getByTestId('next-says')).toHaveText('Opening the pull request. Nothing needed from you.', { timeout: 5_000 })
    await expect(page.getByTestId('next-says')).toHaveText('The pull request is open.', { timeout: 10_000 })
    await expect(page.getByTestId('toast')).toHaveCount(0)
  })
})

test.describe('Approve the plan first', () => {
  test.beforeAll(launch)
  test.afterAll(close)

  test('approves the new plan, and Open the PR now then asks nothing', async () => {
    await openCard()
    await openPrNow()
    await expect(ask()).toBeVisible()
    await ask().getByTestId('plan-unapproved-approve').click()
    await expect(ask()).toHaveCount(0)
    // Approving opens nothing.
    await expect(page.getByTestId('next-says')).not.toContainText('Opening the pull request')
    await expect(page.getByTestId('toast')).toHaveCount(0)
    // Approved: the plan has no unapproved changes left, so Open the PR now asks nothing.
    await openPrNow()
    await expect(ask()).toHaveCount(0)
    await expect(page.getByTestId('next-says')).toHaveText('Opening the pull request. Nothing needed from you.', { timeout: 5_000 })
  })
})
