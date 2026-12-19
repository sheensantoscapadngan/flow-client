// The walkthrough written again by itself once the code has settled (design.md sections 18 and 30, shared/autodoc.ts):
// a stale walkthrough is a quiet mark beside its headline, never a banner with the window or a countdown, Update now is
// a quiet icon that writes the whole walkthrough again (`flow doc --force`), and once the window passes the update
// (only what changed) starts by itself while the Next panel keeps the person's own next step. On the demo data:
// FLOW_APP_DEMO_STALE makes "Export members as CSV" out of date from the start, and FLOW_DOC_SETTLE_SECONDS is the
// window (src/main/fixtures-autodoc.ts), so nothing waits 30 real minutes. Screenshots go to docs/ux/autodoc-*.png.
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeApp } from '../helpers/close-app.mts'

const root = join(import.meta.dirname, '..', '..')
const shots = join(root, 'docs', 'ux')
let app: ElectronApplication | undefined
let page: Page
let userData: string

async function launch(settle: number) {
  userData = mkdtempSync(join(tmpdir(), 'flow-app-autodoc-'))
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ repos: ['/fixture/repo'] }))
  app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root], cwd: root,
    // The walkthrough's stale mark on the old Behaviour view, which a record from before 0.5.0 still gets.
    env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_DEMO_OLD_VIEW: '1', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData,
      // The stand-in rewrite takes 3 s at speed 1, long enough to see it under way.
      FLOW_APP_SPEED: '1',
      FLOW_APP_DEMO_STALE: 'members-csv', FLOW_DOC_SETTLE_SECONDS: String(settle) } as Record<string, string>
  })
  page = await app.firstWindow()
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1100, 860))
  await page.setViewportSize({ width: 1100, height: 860 })
}

test.afterEach(async () => {
  await closeApp(app)
  app = undefined
  rmSync(userData, { recursive: true, force: true })
})

async function setTheme(theme: 'light' | 'dark') {
  await app!.evaluate(({ nativeTheme }, t) => (nativeTheme.themeSource = t), theme)
  await page.emulateMedia({ colorScheme: theme })
}

/** The demo's walkthrough runs so far, each with whether it wrote every part again (src/main/behaviour.ts). */
const docRuns = () => app!.evaluate(() => (globalThis as { __flowDocRuns?: { name: string; force: boolean }[] }).__flowDocRuns ?? [])

async function openBehaviour() {
  await page.getByTestId('nav-build').click()
  await page.getByTestId('tile').filter({ hasText: 'Export members as CSV' }).locator('.tile-title').click()
  await expect(page.getByTestId('change-title')).toBeVisible()
  await page.getByTestId('tab-behaviour').click()
  return page.getByTestId('behaviour')
}

test('a stale walkthrough is a quiet mark beside its headline, with when in its tooltip and Update now an icon', async () => {
  await launch(1800)
  const view = await openBehaviour()
  const stale = view.getByTestId('stale')
  const mark = stale.getByTestId('stale-mark')
  // Flow updates it by itself: a word or two, never a banner, the window or a countdown (design.md section 30).
  await expect(mark).toContainText(/^Updating soon/)
  await expect(mark).toHaveAttribute('title', /^Written before the latest changes \(\d+[mhd] ago\)\.$/)
  await expect(view).not.toContainText(/quiet for|by itself|in \d+ min/)
  await expect(view.locator('[role=status].bg-needs-soft')).toHaveCount(0)
  // It sits on the headline's line, in the lead.
  await expect(view.getByTestId('lead').getByTestId('stale')).toBeVisible()
  // Update now: one quiet icon button, named for screen readers and in its tooltip.
  await expect(stale.getByRole('button')).toHaveCount(1)
  await expect(stale.getByTestId('update')).toHaveAttribute('aria-label', 'Update now')
  await expect(stale.getByTestId('update')).toHaveAttribute('title', 'Write the whole walkthrough again')
  expect(await stale.getByTestId('update').evaluate((el) => getComputedStyle(el).borderTopWidth)).toBe('0px')
  for (const theme of ['light', 'dark'] as const) {
    await setTheme(theme)
    await page.waitForTimeout(150)
    await view.getByTestId('lead').screenshot({ path: join(shots, `autodoc-waiting-${theme}.png`) })
  }
  await setTheme('light')
  expect(await docRuns()).toEqual([])
  await stale.getByTestId('update').click()
  await expect(view.getByTestId('updating')).toHaveText('Updating…')
  // Update now writes every part again, not only what changed.
  expect(await docRuns()).toEqual([{ name: 'members-csv', force: true }])
  await expect(view.getByTestId('updating')).toBeHidden({ timeout: 10_000 })
  await expect(stale).toHaveCount(0)
})

test("How it's built carries the same mark, so it never shows an older version as current", async () => {
  await launch(1800)
  await page.getByTestId('nav-build').click()
  await page.getByTestId('tile').filter({ hasText: 'Export members as CSV' }).locator('.tile-title').click()
  await expect(page.getByTestId('change-title')).toBeVisible()
  await page.getByTestId('tab-built').click()
  const view = page.getByTestId('how-built')
  const stale = view.getByTestId('stale')
  await expect(stale.getByTestId('stale-mark')).toContainText('Updating soon')
  await expect(stale.getByTestId('stale-mark')).toHaveAttribute('title', /^Written before /)
  await stale.getByTestId('update').click()
  await expect(view.getByTestId('updating')).toHaveText('Updating…')
  expect(await docRuns()).toEqual([{ name: 'members-csv', force: true }])
  await expect(view.getByTestId('updating')).toBeHidden({ timeout: 10_000 })
  await expect(view.getByTestId('stale')).toHaveCount(0)
})

test('once the code has been quiet for the window, the update starts by itself and the Next panel keeps the next step', async () => {
  await launch(4)
  const view = await openBehaviour()
  await expect(view.getByTestId('stale-mark')).toContainText('Updating soon')
  // Nobody clicks: the update starts once the window passes, a muted "Updating…" where the mark was.
  await expect(view.getByTestId('updating')).toBeVisible({ timeout: 15_000 })
  await expect(view.getByTestId('updating')).toHaveText('Updating…')
  // The automatic update rewrites only what changed: never --force.
  expect(await docRuns()).toEqual([{ name: 'members-csv', force: false }])
  await expect(view.getByTestId('lead').getByTestId('updating')).toBeVisible()
  // The person's own next step stays in the Next panel, with no note about the writing.
  const next = page.getByTestId('next')
  await expect(next.getByTestId('next-says')).not.toContainText('Updating Behaviour')
  await expect(next.getByTestId('primary')).toBeVisible()
  await expect(next).not.toContainText('walkthrough')
  for (const theme of ['light', 'dark'] as const) {
    await setTheme(theme)
    await page.waitForTimeout(100)
    await view.getByTestId('lead').screenshot({ path: join(shots, `autodoc-writing-${theme}.png`) })
  }
  await setTheme('light')
  await expect(view.getByTestId('updating')).toBeHidden({ timeout: 10_000 })
  await expect(view.getByTestId('stale')).toHaveCount(0)
  // Once, not again.
  await page.waitForTimeout(1000)
  await expect(view.getByTestId('updating')).toHaveCount(0)
})
