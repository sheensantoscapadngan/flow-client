// Re-plan from scratch from the card's ⋯ (design.md section 25: rare once built), on the demo data's stand-in engine, on a change in
// Discussion with a test step waiting for the person (FLOW_APP_DEMO_STOPS): it reads as an adjustment, not starting
// over. The stepper stays in Discussion, where the card reached; the banner "You're changing the
// plan" stands in for the Next panel with Done changing and Cancel, and the old build's stop waits; Claude speaks
// first, with what the plan does now and "What should change?"; the box asks what should change. Cancel puts it all
// back. Shots in dark and light at 1100 and 1440.
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeApp } from '../helpers/close-app.mts'
import { screenshot } from '../helpers/screenshot.mts'

const root = join(import.meta.dirname, '..', '..')
const shots = join(process.env.FLOW_APP_SHOTS || join(root, 'test-results', 'shots'), 'replan')
let app: ElectronApplication
let page: Page
let userData: string

test.beforeAll(async () => {
  userData = mkdtempSync(join(tmpdir(), 'flow-app-replan-'))
  app = await electron.launch({ args: [process.env.FLOW_APP_E2E_APP || root], cwd: root,
    env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '4',
      FLOW_APP_DEMO_STOPS: 'members-csv' } as Record<string, string> })
  await app.evaluate(({ shell }) => {
    shell.openExternal = async () => {}
  })
  page = await app.firstWindow()
  await page.setViewportSize({ width: 1100, height: 800 })
  mkdirSync(shots, { recursive: true })
})

test.afterAll(async () => {
  await closeApp(app)
  rmSync(userData, { recursive: true, force: true })
})

async function shot(name: string) {
  for (const [width, height] of [[1100, 800], [1440, 900]]) {
    await page.setViewportSize({ width, height })
    for (const theme of ['dark', 'light'] as const) {
      await app.evaluate(({ nativeTheme }, t) => {
        nativeTheme.themeSource = t
      }, theme)
      await page.emulateMedia({ colorScheme: theme })
      await page.waitForTimeout(150)
      await screenshot(page, join(shots, `${theme}-${width}-${name}.png`))
    }
  }
  await page.setViewportSize({ width: 1100, height: 800 })
}

const step = (id: string) => page.locator(`[data-testid=step][data-step=${id}]`)

test('before: in Discussion, with a test step waiting for the person', async () => {
  await page.getByText('Export members as CSV', { exact: true }).first().click()
  await page.getByTestId('tab-conversation').click()
  await expect(page.getByTestId('chat')).toBeVisible()
  await expect(page.getByTestId('next-says')).toHaveText('Flow needs you to finish a test.')
  await expect(step('discussion')).toHaveAttribute('data-status', /now|needs/)
  // The discussion's Done is there once something is said, a stop waiting or not: Claude names it to end the talk.
  await page.getByTestId('composer-input').fill('How does the export order the members?')
  await page.getByTestId('composer-input').press('Enter')
  await expect(page.getByTestId('chat-done')).toHaveText('Done discussing', { timeout: 15_000 })
})

test('Re-plan from scratch: what was built stays ticked, the banner says what to do, and Claude asks what should change', async () => {
  // Built, so the card offers Change what’s built, never Change the plan; re-planning is the rare way, in ⋯.
  await expect(page.getByTestId('change-plan')).toHaveCount(0)
  await expect(page.getByTestId('change-what-open')).toBeVisible()
  await page.getByTestId('more').click()
  await page.getByTestId('menu-replan').click()
  const banner = page.getByTestId('replan-banner')
  await expect(banner).toBeVisible({ timeout: 15_000 })
  await expect(banner).toContainText("You're changing the plan")
  await expect(banner.getByTestId('replan-says')).toHaveText("Say what should be different. Flow keeps what's built and redoes only the parts your change touches.")
  // Nothing changed yet: Done changing waits; Cancel is there.
  await expect(banner.getByTestId('replan-done')).toBeDisabled()
  await expect(banner.getByTestId('replan-cancel')).toBeEnabled({ timeout: 15_000 })
  // The old build's stop waits until the change ends: no "See what it needs" while the plan is being changed.
  await expect(page.getByTestId('next')).toHaveCount(0)
  await expect(page.getByText('Flow needs you to finish a test.')).toHaveCount(0)
  // Adjusting, not starting over: the strip stays in Discussion, where the card reached (it never goes back: design.md
  // section 24).
  for (const id of ['planning', 'building']) await expect(step(id)).toHaveAttribute('data-status', 'done')
  await expect(step('discussion')).toHaveAttribute('data-status', /now|needs/)
  await expect(step('in_review')).toHaveAttribute('data-status', 'later')
  // Claude speaks first: what the plan does now, and what should change.
  await expect(page.locator('[data-testid=chat-divider][data-label="Changing the plan"]')).toBeVisible()
  const last = page.getByTestId('turn').last()
  await expect(last).toContainText('I want to change the plan.')
  await expect(last).toContainText('Right now the plan is to export members as CSV.')
  await expect(last).toContainText('What should change?')
  await expect(page.getByTestId('composer-input')).toHaveAttribute('placeholder', 'What should change in the plan?')
  await expect(page.getByTestId('change-plan')).toHaveCount(0)
  await page.waitForTimeout(300)
  await shot('1-changing')
  // On every tab.
  await page.getByTestId('tab-behaviour').click()
  await expect(banner).toBeVisible()
  await page.getByTestId('tab-conversation').click()
})

test('Cancel: back where it was, nothing changed', async () => {
  await page.getByTestId('replan-cancel').click()
  await expect(page.getByTestId('replan-banner')).toHaveCount(0, { timeout: 10_000 })
  await expect(page.getByTestId('next-says')).toHaveText('Flow needs you to finish a test.')
  await expect(step('building')).toHaveAttribute('data-status', 'done')
  await expect(step('discussion')).toHaveAttribute('data-status', /now|needs/)
  await expect(page.getByTestId('composer-input')).toHaveAttribute('placeholder', 'Message Flow')
  await expect(page.getByTestId('change-what-open')).toBeVisible()
})
