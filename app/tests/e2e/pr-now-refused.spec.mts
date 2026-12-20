// A request the engine ends shows ended (design.md "Clicks answer at once"), on the demo data's stand-in owner
// (src/main/fixtures-prnow.ts, FLOW_APP_DEMO_PR_NOW=refused): Open the PR now on a card whose push the git host refuses
// because it wants its sign-in renewed. The owner answers started and lists the request failed a moment later, before
// any work of it shows: the Next panel says why in plain words with Try again within a couple of seconds, and nothing
// is left spinning. Pressed twice, it is one request and one row; while it is on its way, Cancel takes it back at once.
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeApp } from '../helpers/close-app.mts'

const root = join(import.meta.dirname, '..', '..')
const SIGN_IN = 'GitHub refused the push: sign in to GitHub again for this repository’s organization, then try again.'
let app: ElectronApplication
let page: Page
let userData: string

test.beforeAll(async () => {
  userData = mkdtempSync(join(tmpdir(), 'flow-app-pr-now-refused-'))
  app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root],
    cwd: root,
    env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '1',
      FLOW_APP_DEMO_PR_NOW: 'refused' } as Record<string, string>
  })
  page = await app.firstWindow()
  page.on('pageerror', (e) => console.log('pageerror:', (e.stack ?? e.message).slice(0, 1500)))
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1280, 860))
  await page.setViewportSize({ width: 1280, height: 860 })
})

test.afterAll(async () => {
  await closeApp(app)
  rmSync(userData, { recursive: true, force: true })
})

async function openCard() {
  await page.getByTestId('nav-build').click()
  await page.getByTestId('tile').filter({ hasText: 'Export orders as CSV' }).locator('.tile-title').click()
  await expect(page.getByTestId('head-row')).toBeVisible()
  // Beside the chat the Next panel is compact, without its notes; any other tab shows them.
  await page.getByTestId('tab-behaviour').click()
  await expect(offer()).toBeVisible()
}

// Open the PR now, the Next panel's button beside its own (card-actions.spec).
const offer = () => page.getByTestId('next').getByTestId('pr-now')
const line = () => page.getByTestId('starting-line')
const spinners = () => page.getByTestId('next').locator('.animate-spin')

test('a refused push shows failed at once, in plain words, with Try again; pressed twice it is one row', async () => {
  await openCard()

  // While the press is on its way the button is busy, so it can't send a second request; one line, no second row
  // stacked beside it. (A second press from ⌘K joins the first: intent.test.ts.)
  await offer().click()
  await expect(offer()).toBeDisabled()
  await expect(line()).toHaveCount(1)
  await expect(line()).toHaveAttribute('data-action', 'pr-now')
  await expect(page.getByTestId('work-entry')).toHaveCount(0)
  await expect(page.getByTestId('starting-cancel')).toBeVisible()

  // The owner lists it failed: said once, plainly, with Try again, and nothing of it spins.
  await expect(line()).toHaveAttribute('data-phase', 'late', { timeout: 4_000 })
  await expect(page.getByTestId('starting-words')).toHaveText(SIGN_IN)
  await expect(page.getByTestId('starting-retry')).toBeVisible()
  await expect(page.getByTestId('starting-cancel')).toHaveCount(0)
  await expect(spinners()).toHaveCount(0)
  await expect(page.getByTestId('work-entry')).toHaveCount(0)
  await expect(page.getByText('Flow hasn’t picked it up yet')).toHaveCount(0)
  // The two presses were one request.
  expect(await app.evaluate(() => (globalThis as { __flowPrNowSent?: number }).__flowPrNowSent ?? -1)).toBe(1)

  // Try again is a new request, which fails the same way.
  await page.getByTestId('starting-retry').click()
  await expect(line()).toHaveAttribute('data-phase', /starting|slow/)
  await expect(line()).toHaveAttribute('data-phase', 'late', { timeout: 4_000 })
  await expect(page.getByTestId('starting-words')).toHaveText(SIGN_IN)
  await page.getByTestId('starting-dismiss').click()
  await expect(line()).toHaveCount(0)
})

test('a request on its way has Cancel, which takes it back at once', async () => {
  await openCard()
  await offer().click()
  await expect(line()).toHaveCount(1)
  await page.getByTestId('starting-cancel').click()
  // Gone in the same frame: no line, no row, nothing spinning.
  await expect(line()).toHaveCount(0, { timeout: 300 })
  await expect(page.getByTestId('work-entry')).toHaveCount(0)
  await expect(spinners()).toHaveCount(0)
  // Taken back at the owner: no failure comes for it later.
  await page.waitForTimeout(2_500)
  await expect(line()).toHaveCount(0)
  await expect(offer()).toBeVisible()
})
