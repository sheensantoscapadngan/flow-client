// A finding reads on its own for a reviewer with no context (design.md section 32, skills/confirm-findings "Words a
// person reads"): opened, it says first what this part of the product does, then what goes wrong; Who it hits says who
// and how often in plain words, and the steps to reach it wait under Details; The fix is plain before it names code.
// On a review card's Findings and on a build card's finding. Saved in light, dark and a narrow window to
// docs/ux/findings-plain-*.png.
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeApp } from '../helpers/close-app.mts'
import { screenshot } from '../helpers/screenshot.mts'

const root = join(import.meta.dirname, '..', '..')
const shots = join(root, 'docs', 'ux')
let app: ElectronApplication
let page: Page
let userData: string

test.beforeAll(async () => {
  userData = mkdtempSync(join(tmpdir(), 'flow-app-plain-'))
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ repos: ['/fixture/repo'] }))
  app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root],
    cwd: root,
    env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '20' } as Record<string, string>
  })
  page = await app.firstWindow()
  await page.setViewportSize({ width: 1360, height: 880 })
})

test.afterAll(async () => {
  await closeApp(app)
  rmSync(userData, { recursive: true, force: true })
})

const theme = async (t: 'light' | 'dark') => {
  await app.evaluate(({ nativeTheme }, x) => (nativeTheme.themeSource = x), t)
  await page.emulateMedia({ colorScheme: t })
  await page.waitForTimeout(250)
}

test('a review finding opens with what this part does, who it hits in plain words, and the fix plain first', async () => {
  await page.getByTestId('nav-review').click()
  await page.getByTestId('tile').filter({ hasText: 'Fix average' }).click()
  await page.getByTestId('tab-decisions').click()
  const rows = page.getByTestId('findings-list').getByTestId('finding-row')
  const row = rows.filter({ hasText: 'Two callers still pass the old precision argument' })
  if (!(await row.getByTestId('finding-detail').count())) await row.getByTestId('finding-open').click()
  const what = row.getByTestId('finding-what')
  // The one sentence a reader without context lacks comes first, then what goes wrong.
  await expect(what.getByTestId('finding-context')).toHaveText('The monthly report and the CSV export both ask for averages with two decimals.')
  await expect(what).toContainText('Both now show averages with four decimals')
  expect((await what.textContent())!.indexOf('both ask for')).toBeLessThan((await what.textContent())!.indexOf('four decimals'))
  await expect(row.getByTestId('finding-who')).toContainText('Everyone who reads the monthly report or downloads the export')
  await expect(row.getByTestId('finding-fix')).toContainText(/^The fix\s*Keep showing the number of decimals a caller asks for/)
  for (const t of ['light', 'dark'] as const) {
    await theme(t)
    await row.scrollIntoViewIfNeeded()
    await screenshot(page, join(shots, `findings-plain-review-${t}.png`))
  }
  await theme('light')
  await page.setViewportSize({ width: 640, height: 880 })
  await row.scrollIntoViewIfNeeded()
  await expect(row.getByTestId('finding-context')).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
  await screenshot(page, join(shots, 'findings-plain-review-narrow.png'))
  await page.setViewportSize({ width: 1360, height: 880 })
})

test('a build card’s finding says what this part does before what goes wrong, and who it hits', async () => {
  await page.getByTestId('nav-build').click()
  await page.getByTestId('tile').filter({ hasText: 'Make average handle empty lists' }).first().click()
  await expect(page.getByTestId('head-row')).toBeVisible()
  await page.getByTestId('next').getByTestId('primary').click()
  await expect(page.getByTestId('tab-decisions')).toHaveAttribute('aria-current', 'page')
  const row = page.getByTestId('finding').filter({ hasText: 'Off by one in average()' })
  await expect(row.getByTestId('finding-context')).toHaveText('The dashboard shows the average of an account’s order totals. ')
  await expect(row).toContainText('An account with one order sees an average of 0 instead of that order’s total.')
  await expect(row.getByTestId('finding-who')).toContainText('Every account with exactly one order')
  await expect(row).toContainText('Count every order in the average, the first one included.')
  // The fix names code only after its plain sentence, and that code reads as code.
  await expect(row.locator('code', { hasText: 'average' })).toHaveCount(1)
  for (const t of ['light', 'dark'] as const) {
    await theme(t)
    await screenshot(page, join(shots, `findings-plain-build-${t}.png`))
  }
  await theme('light')
})
