// Fix it on a build card's finding, on the demo data: it opens one line for how to fix it, which Enter sends with the
// fix, and Enter with the line empty is the plain fix; there is no Say how beside it (0.5.10). The decided row shows
// the line after (design.md section 19). Views go to docs/ux/fix-how-*.png, light and dark, and narrow.
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeApp } from '../helpers/close-app.mts'
import { screenshot } from '../helpers/screenshot.mts'

const root = join(import.meta.dirname, '..', '..')
const shots = process.env.FLOW_APP_UX_SHOTS || join(root, 'docs', 'ux')
const NOTE = 'Return 0 for an empty list, and keep the old rounding'
let app: ElectronApplication
let page: Page
let userData: string

// Each test fixes the demo card's one finding, so each starts the demo afresh.
test.beforeEach(async () => {
  userData = mkdtempSync(join(tmpdir(), 'flow-app-fix-how-'))
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ repos: ['/fixture/repo'] }))
  app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root], cwd: root,
    env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '20' } as Record<string, string>
  })
  page = await app.firstWindow()
  await page.setViewportSize({ width: 1240, height: 860 })
  mkdirSync(shots, { recursive: true })
})

test.afterEach(async () => {
  await closeApp(app)
  rmSync(userData, { recursive: true, force: true })
})

async function shot(name: string) {
  for (const theme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: theme })
    await app.evaluate(({ nativeTheme }, t) => { nativeTheme.themeSource = t }, theme)
    await page.waitForTimeout(150)
    await screenshot(page, join(shots, `${name}-${theme}.png`))
  }
  await page.emulateMedia({ colorScheme: 'light' })
  await app.evaluate(({ nativeTheme }) => { nativeTheme.themeSource = 'light' })
}

/** The demo card that waits on a serious finding, on its Decisions tab, with the finding's row open. */
async function finding() {
  await page.getByTestId('nav-build').click()
  await page.getByTestId('tile').filter({ hasText: 'Make average handle empty lists' }).first().click()
  await expect(page.getByTestId('head-row')).toBeVisible()
  await page.getByTestId('next').getByTestId('primary').click()
  await expect(page.getByTestId('tab-decisions')).toHaveAttribute('aria-current', 'page')
  const row = page.getByTestId('finding').filter({ hasText: 'Off by one in average()' })
  await expect(row.getByTestId('decide-fix')).toBeEnabled()
  return row
}

/** The decided row for the finding once the fix is made. */
const decided = () => page.getByTestId('decision').filter({ has: page.locator('[data-outcome=change]') })

/** The person's call, on the record once the finding is settled (0.5.1): its one line opened, and the row. */
async function openDecided() {
  await page.getByTestId('decisions-record-line').click()
  await decided().getByTestId('decision-fold').click()
}

test('Fix it takes a line on how to fix it, Enter starts the fix with it, and the decided row shows it', async () => {
  const row = await finding()
  // One Fix it, then Drop and Later; nothing else to say how.
  await expect(row.getByTestId('decide').getByRole('button')).toHaveText(['Fix it', 'Drop', 'Later'])
  await expect(row.getByTestId('decide-fix-how')).toHaveCount(0)
  await shot('fix-how-row')
  await row.getByTestId('decide-fix').click()
  const field = row.getByLabel('How to fix it')
  await expect(field).toBeFocused()
  await expect(field).toHaveValue('')
  await expect(row.getByTestId('decide-save')).toHaveText('Fix it')
  // Escape goes back to the choices, as with a reason.
  await field.press('Escape')
  await expect(row.getByTestId('decide-fix')).toBeVisible()
  await row.getByTestId('decide-fix').click()
  await row.getByLabel('How to fix it').fill(NOTE)
  await shot('fix-how-field')
  await page.setViewportSize({ width: 720, height: 860 })
  await row.scrollIntoViewIfNeeded()
  await shot('fix-how-field-narrow')
  await page.setViewportSize({ width: 1240, height: 860 })
  await row.getByLabel('How to fix it').press('Enter')
  // The fix is made and checked; the finding is settled, and its decision says how the person wanted it fixed.
  await expect(page.getByTestId('finding').filter({ hasText: 'Off by one in average()' })).toHaveCount(0, { timeout: 10_000 })
  await openDecided()
  await expect(decided()).toContainText(NOTE)
  await expect(decided().getByTestId('decision-chosen')).toHaveText('Changed in the code')
  await decided().scrollIntoViewIfNeeded()
  await shot('fix-how-decided')
})

test('Fix it with its line left empty is the plain fix, and the decided row says the finding', async () => {
  const row = await finding()
  await row.getByTestId('decide-fix').click()
  await row.getByLabel('How to fix it').press('Enter')
  await expect(page.getByTestId('finding').filter({ hasText: 'Off by one in average()' })).toHaveCount(0, { timeout: 10_000 })
  await openDecided()
  await expect(decided()).toContainText('Off by one in average()')
  await expect(decided()).not.toContainText(NOTE)
})
