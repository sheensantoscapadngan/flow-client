// Run their code asked while a round runs (design.md section 26, "Never hidden for what is missing"): the approval is
// saved until the round lets go of the code, and both places that offer Run their code, Behaviour's notice and the pane
// Try it opens, say so with Cancel instead of offering the button again. On a busy demo card (FLOW_APP_DEMO_BUSY: a
// test pass reads the code meanwhile) whose author Flow does not trust (FLOW_APP_DEMO_UNTRUSTED).
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeApp } from '../helpers/close-app.mts'

const root = join(import.meta.dirname, '..', '..')
let app: ElectronApplication
let page: Page
let userData: string

test.beforeAll(async () => {
  userData = mkdtempSync(join(tmpdir(), 'flow-app-run-code-saved-'))
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ repos: ['/fixture/repo'] }))
  app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root], cwd: root,
    env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '20',
      FLOW_APP_DEMO_BUSY: '1', FLOW_APP_DEMO_UNTRUSTED: 'review-billing-retries' } as Record<string, string>
  })
  page = await app.firstWindow()
  page.on('pageerror', (e) => console.log('pageerror:', (e.stack ?? e.message).slice(0, 1500)))
  await page.setViewportSize({ width: 1360, height: 860 })
  await expect(page.getByTestId('board')).toBeVisible({ timeout: 15_000 })
})

test.afterAll(async () => {
  await closeApp(app)
  rmSync(userData, { recursive: true, force: true })
})

test('Run their code saved behind a running round: the pane and the notice say what it waits for, with Cancel', async () => {
  await page.getByTestId('nav-review').click()
  await page.getByTestId('tile').filter({ hasText: 'Retry failed card payments' }).locator('.tile-title').click()
  await expect(page.getByTestId('change-title')).toHaveText('Retry failed card payments')
  await page.getByTestId('tab-read').click()
  const tryIt = page.getByTestId('try-it-header')
  await expect(tryIt).toHaveAttribute('data-state', 'not_allowed')
  await tryIt.click()
  const held = page.getByTestId('browser-pane').getByTestId('try-held')
  const notice = page.getByTestId('run-code')
  await held.getByTestId('run-code-button').click()

  // Saved, not refused: what it waits for, in both places, with Cancel in place of a second button.
  const saved = held.getByTestId('run-code-saved')
  await expect(saved).toContainText('Starting their code · Saved: starts when the test pass finishes')
  await expect(saved.getByTestId('run-code-cancel')).toHaveText('Cancel')
  await expect(page.getByTestId('run-code-button')).toHaveCount(0)
  await expect(notice.getByTestId('run-code-saved')).toContainText('Saved: starts when the test pass finishes')
  await expect(tryIt).toHaveAttribute('data-state', 'not_allowed')

  // Taken back from the pane: both offer Run their code again.
  await saved.getByTestId('run-code-cancel').click()
  await expect(page.getByTestId('run-code-saved')).toHaveCount(0)
  await expect(held.getByTestId('run-code-button')).toBeVisible()
  await expect(notice.getByTestId('run-code-button')).toBeVisible()
})
