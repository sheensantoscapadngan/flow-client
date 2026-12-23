// Everyday actions sit where the eye already is; ⋯ keeps only the rare ones (design.md section 24), on the demo data
// with the Open the PR now stand-in engine (src/main/fixtures-prnow.ts). On a built change: Plan and Changes in the head
// row, Change what's built beside the tabs, Open the PR now in the Next panel, each one click from the card, and ⋯
// holding only Re-plan from scratch and Delete card…; on a review, Changes (the PR's size) in the head row and ⋯ holding
// only Add a related PR, Mark done… and Delete card…. Every one of them is in ⌘K, once.
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeApp } from '../helpers/close-app.mts'
import { expectWhole } from '../helpers/whole.mts'

const root = join(import.meta.dirname, '..', '..')
let app: ElectronApplication
let page: Page
let userData: string

test.beforeAll(async () => {
  userData = mkdtempSync(join(tmpdir(), 'flow-app-card-actions-'))
  app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root],
    cwd: root,
    env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '1',
      FLOW_APP_DEMO_PR_NOW: '1' } as Record<string, string>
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

const head = () => page.getByTestId('head-row')

/** What ⌘K offers whose label is exactly `label`. */
async function inPalette(label: string): Promise<number> {
  await page.keyboard.press('ControlOrMeta+k')
  await page.getByTestId('palette-input').fill(label)
  const n = await page.getByTestId('palette-item').filter({ hasText: new RegExp(`^${label}$`) }).count()
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('palette')).toHaveCount(0)
  return n
}

test('a built change: Plan, Changes, Change what’s built and Open the PR now are on the card; ⋯ holds only the rare ones', async () => {
  await page.getByTestId('nav-build').click()
  await page.getByTestId('tile').filter({ hasText: 'Export orders as CSV' }).locator('.tile-title').click()
  await expect(head()).toBeVisible()
  await page.getByTestId('tab-behaviour').click()

  // ⋯: re-planning from scratch and deleting, nothing everyday.
  await page.getByTestId('more').click()
  await expect(page.getByRole('menuitem')).toHaveText(['Re-plan from scratch', 'Delete card…'])
  await expectWhole(page.getByRole('menu'))
  await page.keyboard.press('Escape')

  // The plan, one click from the head row.
  await head().getByTestId('read-plan').click()
  await expect(page.getByTestId('plan-sheet')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('plan-sheet')).toHaveCount(0)

  // The changes, one click from the head row (no PR yet, so no size: a quiet Changes).
  await expect(head().getByTestId('view-changes')).toHaveText('Changes')
  await head().getByTestId('view-changes').click()
  await expect(page.getByTestId('changes')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('changes')).toHaveCount(0)

  // Open the PR now, a button of the Next panel's, what it passes over its tooltip.
  const prNow = page.getByTestId('next').getByTestId('pr-now')
  await expect(prNow).toHaveText('Open the PR now')
  await expect(prNow).toHaveAttribute('title', /still running/)

  // Change what's built, beside the tabs: one click opens it under them, on the tab the person is on.
  await page.getByTestId('change-what-open').click()
  await expect(page.getByTestId('change-what')).toHaveAttribute('data-state', 'asking')
  await expect(page.getByTestId('tab-behaviour')).toHaveAttribute('aria-current', 'page')
  await page.getByTestId('change-what-cancel').click()
  await expect(page.getByTestId('change-what')).toHaveCount(0)

  // Every one of them in ⌘K, once.
  await page.getByTestId('tab-behaviour').click()
  for (const label of ['Read the plan', 'View changes', 'Change what’s built', 'Open the PR now']) expect(await inPalette(label), label).toBe(1)
  await page.getByTestId('back').click()
})

test('a review: the changes are the head row’s; ⋯ holds only the rare ones', async () => {
  await page.getByTestId('nav-review').click()
  await page.getByTestId('tile').filter({ hasText: 'Fix average' }).locator('.tile-title').click()
  await expect(head()).toBeVisible()

  await page.getByTestId('more').click()
  await expect(page.getByRole('menuitem')).toHaveText(['Add a related PR', 'Mark done…', 'Delete card…'])
  await page.keyboard.press('Escape')

  // The PR's size opens View changes, one click.
  await head().getByTestId('pr-size').click()
  await expect(page.getByTestId('changes')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('changes')).toHaveCount(0)
  expect(await inPalette('View changes')).toBe(1)
  await page.getByTestId('back').click()
})
