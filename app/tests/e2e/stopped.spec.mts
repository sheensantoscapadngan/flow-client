// A stop the person chose (design.md section 24), on demo data (FLOW_APP_DEMO_REVIEW_RUNNING, fixtures-stopped.ts): the
// review of "Fix average" is running, 6 of its 10 reviews in. Stop on the card ends it, and the card is back at its
// ordinary next step with no alert: one quiet line says the person stopped it and opens its log, another what
// starting again keeps, with Carry on and Start over. Carry on runs the review again, which says it carries on, and
// once it finishes nothing is said of the stopped attempt.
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
  userData = mkdtempSync(join(tmpdir(), 'flow-app-stopped-'))
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ repos: ['/fixture/repo'] }))
  app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root],
    cwd: root,
    env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '1',
      FLOW_APP_DEMO_REVIEW_RUNNING: 'review-fix-average' } as Record<string, string>
  })
  page = await app.firstWindow()
  page.on('pageerror', (e) => console.log('pageerror:', (e.stack ?? e.message).slice(0, 1500)))
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1200, 860))
  await page.setViewportSize({ width: 1200, height: 860 })
  await page.evaluate(() => localStorage.clear())
  await expect(page.getByTestId('board')).toBeVisible({ timeout: 15_000 })
})

test.afterAll(async () => {
  await closeApp(app)
  rmSync(userData, { recursive: true, force: true })
})

const panel = () => page.getByTestId('next')
const notes = () => panel().getByTestId('next-note')

test('Stop on a running review: the ordinary next step, one quiet line for the attempt, and carrying on', async () => {
  await page.getByTestId('nav-review').click()
  const tile = page.getByTestId('tile').filter({ hasText: 'Fix average' })
  await tile.locator('.tile-title').click()
  await expect(page.getByTestId('change-title')).toHaveText('Fix average')
  await expect(panel()).toHaveAttribute('data-state', 'running')
  await expect(panel().getByTestId('next-says')).toContainText('Reviewing.')

  await panel().getByTestId('stop-run').click()
  await page.getByTestId('confirm-stop-ok').click()

  // Back at what the review was at before: its findings to go through, in the tone of any card at that step.
  await expect(panel()).toHaveAttribute('data-state', 'needs_you')
  await expect(panel().getByTestId('next-says')).not.toContainText('stopped')
  await expect(panel().getByTestId('primary')).toHaveText('Go through findings')
  await expect(panel().getByText('Try again')).toHaveCount(0)
  await expect(panel().getByTestId('progress-line')).toHaveCount(0)
  await expect(notes().filter({ hasText: 'You stopped the last review after 12 min' })).toHaveText(/See what it did/)
  const kept = panel().locator('li').filter({ hasText: '6 of 10 reviews were done' })
  await expect(kept.getByTestId('next-note')).toHaveText(/Carry on/)
  await expect(kept.getByTestId('next-note-second')).toHaveText(/Start over/)

  // What it had got through: its log, under the panel, and away again.
  await notes().filter({ hasText: 'You stopped the last review' }).click()
  await expect(page.getByTestId('attempt-log')).toContainText('review-security')
  await expect(page.getByTestId('attempt-log')).toContainText('Interrupted.')
  await notes().filter({ hasText: 'You stopped the last review' }).click()
  await expect(page.getByTestId('attempt-log')).toHaveCount(0)

  // Carry on: the review runs again and says what it keeps; once it finishes, the attempt is not mentioned.
  await kept.getByTestId('next-note').click()
  await expect(panel()).toHaveAttribute('data-state', 'running')
  await expect(notes().filter({ hasText: 'Carrying on: 6 of 10 reviews were done' })).toBeVisible()
  await expect(panel()).toHaveAttribute('data-state', 'needs_you', { timeout: 20_000 })
  await expect(panel().getByText(/You stopped|Carrying on|reviews were done/)).toHaveCount(0)
  await expect(panel().getByTestId('primary')).toHaveText('Go through findings')
})
