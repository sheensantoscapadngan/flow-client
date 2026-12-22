// A finding decided once is not asked again when a later check words it anew (design.md section 19, "Decided
// once"): ones whose code is unchanged list apart under "Found again, decided before", needing nothing; one the code
// changed under is open again with what was decided before and Keep that decision; the serious one reads in plain
// words, the review's own on hover and in the open row. While the reviews still run, what shows is early: no Needs
// you, no count, no stop. Demo data (fixtures-carried.ts). Saved to docs/ux/findings-carried-*.png.
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeApp } from '../helpers/close-app.mts'
import { screenshot } from '../helpers/screenshot.mts'

const root = join(import.meta.dirname, '..', '..')
const shots = join(root, 'docs', 'ux')
const CARD = 'Make average handle empty lists'
let app: ElectronApplication
let page: Page
let userData: string

test.beforeAll(async () => {
  userData = mkdtempSync(join(tmpdir(), 'flow-app-carried-'))
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ repos: ['/fixture/repo'] }))
  app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root],
    cwd: root,
    env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '20',
      FLOW_APP_DEMO_CARRIED: 'average-empty-lists' } as Record<string, string>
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

const open = async () => {
  await page.getByTestId('nav-build').click()
  await page.getByTestId('tile').filter({ hasText: CARD }).first().click()
  await expect(page.getByTestId('head-row')).toBeVisible()
  await page.getByTestId('tab-decisions').click()
  await expect(page.getByTestId('findings')).toBeVisible()
}

test('found again: decided before lists apart, a changed one asks again with the earlier answer, titles read plainly', async () => {
  await open()
  const section = page.getByTestId('findings')
  // The serious one: a plain title, the review's words on hover and in the open row.
  const serious = section.getByTestId('finding').filter({ hasText: 'Accounts with one order see an average of 0' })
  await expect(serious.getByTestId('finding-title')).toHaveAttribute('title', /The review's words: off by one in average\(\)/)
  // Found again, the code there unchanged: not a row to decide, not counted; listed under a closed fold.
  await expect(section.getByTestId('finding').filter({ hasText: 'A list of a million orders' })).toHaveCount(0)
  await expect(section.getByTestId('carried-toggle')).toHaveText('Found again, decided before · 2')
  await expect(section).toContainText(/Reviews · 1 needs you, 2 more to look at/)
  await section.getByTestId('carried-toggle').click()
  await expect(section.getByTestId('finding-carried')).toHaveCount(2)
  await expect(section.getByTestId('finding-carried').first()).toContainText('Decided before: Later')
  // The code changed under one decided before: open, with what was decided and one click to keep it.
  const again = section.getByTestId('finding').filter({ hasText: "The monthly report's average no longer matches" })
  // Asked again (tier c), never the carried rows' "Decided before".
  await expect(again.getByTestId('finding-asked-again')).toHaveText('Asked again')
  await again.getByRole('button', { expanded: false }).first().click()
  await expect(again.getByTestId('finding-earlier-line')).toHaveText('You answered this before as: Drop, Finance reads the dashboard, not the monthly report.')
  await expect(again.getByTestId('finding-earlier-why')).toHaveText('The code it points at changed since, so Flow asks again.')
  // Found by other sources too and restated by the walkthrough: said once on this row, never a row of its own.
  await expect(again.getByTestId('finding-found-by')).toHaveText(
    'Also found by the robustness review on older code and the failing test “Monthly report matches the dashboard”.')
  await expect(again.getByTestId('finding-restated')).toHaveText(
    'The walkthrough also raises this as a risk: The monthly report can disagree with the dashboard.')
  await expect(section.getByTestId('finding').filter({ hasText: 'Monthly report matches the dashboard' })).toHaveCount(1)
  // Only reworded, the code the same: it says so, never that the code changed.
  const reworded = section.getByTestId('finding').filter({ hasText: 'The export button gives no sign that it worked' })
  await expect(reworded.getByTestId('finding-asked-again')).toHaveText('Asked again')
  await reworded.getByRole('button', { expanded: false }).first().click()
  await expect(reworded.getByTestId('finding-earlier-why')).toHaveText('Reworded since you decided it. It read then: Clicking Export shows nothing until the email comes')
  await expect(reworded).not.toContainText('changed since')
  await reworded.getByRole('button', { expanded: true }).first().click()
  await expect(again.getByTestId('finding-review-title')).toContainText('report.js still calls average()')
  for (const t of ['light', 'dark'] as const) {
    await theme(t)
    await again.scrollIntoViewIfNeeded()
    await screenshot(page, join(shots, `findings-carried-${t}.png`))
  }
  await theme('light')
  await page.setViewportSize({ width: 640, height: 880 })
  await again.getByTestId('finding-keep-earlier').scrollIntoViewIfNeeded()
  await expect(again.getByTestId('finding-keep-earlier')).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
  await screenshot(page, join(shots, 'findings-carried-narrow.png'))
  await page.setViewportSize({ width: 1360, height: 880 })
  // Keep that decision records it again: the row folds to its line, which says so, and asks nothing again.
  await again.getByTestId('finding-keep-earlier').click()
  await expect(again.getByTestId('finding-decided')).toHaveText('Won’t fix')
  await expect(again.getByRole('button', { expanded: false }).first()).toBeVisible()
  await expect(again.getByTestId('finding-asked-again')).toHaveCount(0)
})

test('while the reviews still run, what shows is early: no Needs you, no count, no stop', async () => {
  await app.evaluate(() => ((globalThis as { __flowDemoEarly?: boolean }).__flowDemoEarly = true))
  await open()
  const section = page.getByTestId('findings')
  await expect(section.getByTestId('findings-checking')).toContainText('The reviews are still running')
  await expect(section).toContainText('Reviews · still running')
  const serious = section.getByTestId('finding').filter({ hasText: 'Accounts with one order see an average of 0' })
  await expect(serious.getByTestId('finding-early')).toHaveText('Early')
  await expect(section.getByText('Needs you', { exact: true })).toHaveCount(0)
  await expect(page.locator('[data-testid=stop]')).toHaveCount(0)
  for (const t of ['light', 'dark'] as const) {
    await theme(t)
    await section.scrollIntoViewIfNeeded()
    await screenshot(page, join(shots, `findings-carried-early-${t}.png`))
  }
  await theme('light')
  await app.evaluate(() => ((globalThis as { __flowDemoEarly?: boolean }).__flowDemoEarly = false))
})
