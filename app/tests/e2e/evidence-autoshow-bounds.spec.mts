// What Flow starts by itself to show rows found only in the code is bounded (design.md section 19, lib/flowautoshow.py):
// more rows than it starts unasked are offered on the card, with about how long they take, for one click; Settings,
// Testing turns it off; and after the person stops Flow's own run, the card says it won't start again until the code
// changes. Demo: the search review (FLOW_APP_DEMO_SEARCH=1), with FLOW_APP_DEMO_AUTOSHOW=offer (its cap made small, so
// its 8 rows are offered) or =1. Saved in light and dark to docs/ux/evidence-auto-offer-*.png,
// docs/ux/evidence-auto-stopped-*.png and docs/ux/settings-auto-show-*.png, and the offer in a narrow window to
// docs/ux/evidence-auto-offer-narrow-*.png.
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeApp } from '../helpers/close-app.mts'

const root = join(import.meta.dirname, '..', '..')
const shots = join(root, 'docs', 'ux')

async function launch(mode: string) {
  const userData = mkdtempSync(join(tmpdir(), 'flow-app-autoshow-bounds-'))
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ repos: ['/fixture/repo'] }))
  const app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root],
    cwd: root,
    env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '20',
      FLOW_APP_DEMO_SEARCH: '1', FLOW_APP_DEMO_AUTOSHOW: mode } as Record<string, string>
  })
  const page = await app.firstWindow()
  page.on('pageerror', (e) => console.log('pageerror:', (e.stack ?? e.message).slice(0, 1500)))
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1100, 1000))
  await page.setViewportSize({ width: 1100, height: 1000 })
  return { app, page, userData }
}

async function shoot(app: ElectronApplication, page: Page, name: string) {
  for (const theme of ['light', 'dark'] as const) {
    await app.evaluate(({ nativeTheme }, t) => (nativeTheme.themeSource = t), theme)
    await page.emulateMedia({ colorScheme: theme })
    await page.waitForTimeout(150)
    await page.screenshot({ path: join(shots, `${name}-${theme}.png`), animations: 'disabled' })
  }
  await app.evaluate(({ nativeTheme }) => (nativeTheme.themeSource = 'light'))
  await page.emulateMedia({ colorScheme: 'light' })
}

async function openSearch(page: Page) {
  await page.getByTestId('nav-review').click()
  await page.getByTestId('tile').filter({ hasText: 'Search your notes' }).locator('.tile-title').click()
  await expect(page.getByTestId('change-title')).toBeVisible()
  await page.getByTestId('tab-read').click()
}

/** Every behaviour's row shown (the proven ones, "+N more") and opened to its proof, so what each says is in view. */
async function openRows(page: Page) {
  const list = page.getByTestId('what-it-does')
  await expect(list.getByTestId('behaviour-item').first()).toBeVisible()
  for (let i = 0; i < 60; i++) {
    const closed = list.locator('[data-testid=show-more], [data-testid=proven-fold][aria-expanded=false], [data-testid=behaviour-open][aria-expanded=false]')
    if (!(await closed.count())) return
    await closed.first().click()
  }
}

test.describe('more than Flow starts unasked', () => {
  let app: ElectronApplication
  let page: Page
  let userData: string
  test.beforeAll(async () => ({ app, page, userData } = await launch('offer')))
  test.afterAll(async () => {
    await closeApp(app)
    rmSync(userData, { recursive: true, force: true })
  })

  test('is offered on the card with about how long it takes, and one click starts it', async () => {
    await openSearch(page)
    const offer = page.getByTestId('auto-show-offer')
    await expect(offer).toHaveText("8 behaviours are only found in the code. Showing them working in the app takes about 12 minutes, so Flow didn't start it without you.", { timeout: 15_000 })
    await expect(page.getByTestId('auto-show-start')).toHaveText('Show 8 behaviours working')
    // Nothing is being captured, and nothing starts by itself.
    await page.waitForTimeout(1500)
    await expect(page.getByTestId('capturing')).toHaveCount(0)
    await expect(page.getByTestId('gather-line')).toHaveCount(0)
    await page.getByTestId('behaviour').evaluate((el) => el.closest('main, [data-scroll], .overflow-y-auto')?.scrollTo?.(0, 0))
    await shoot(app, page, 'evidence-auto-offer')
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(560, 900))
    await page.setViewportSize({ width: 560, height: 900 })
    await expect(offer).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true)
    await shoot(app, page, 'evidence-auto-offer-narrow')
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1100, 1000))
    await page.setViewportSize({ width: 1100, height: 1000 })
  })

  test('Settings turns it off: the card then has only Gather evidence', async () => {
    await page.getByTestId('nav-settings').click()
    const row = page.getByTestId('testing-auto-show')
    await expect(row).toContainText('Show behaviours working by itself')
    await expect(row).toContainText('Up to 8 at a time; for more, it asks you first.')
    const toggle = page.getByTestId('testing-auto-show-toggle')
    await expect(toggle).toBeChecked()
    await row.scrollIntoViewIfNeeded()
    await shoot(app, page, 'settings-auto-show')
    await toggle.click()
    await expect(toggle).not.toBeChecked()
    await expect(page.getByTestId('testing-auto-setup-toggle')).toBeChecked()
    await openSearch(page)
    await expect(page.getByTestId('gather-evidence')).toBeVisible({ timeout: 15_000 })
    await expect(page.getByTestId('auto-show-offer')).toHaveCount(0)
    await page.getByTestId('nav-settings').click()
    await page.getByTestId('testing-auto-show-toggle').click()
    await expect(page.getByTestId('testing-auto-show-toggle')).toBeChecked()
    await openSearch(page)
    await expect(page.getByTestId('auto-show-offer')).toBeVisible({ timeout: 15_000 })
  })

  test('the offer, clicked, runs as the person\'s own Gather evidence', async () => {
    await page.getByTestId('auto-show-start').click()
    await expect(page.getByTestId('gather-line')).toContainText(/Writing a test for each of 8 behaviours|Showing \d of 8/)
    await expect(page.getByTestId('auto-show-offer')).toHaveCount(0)
  })
})

test.describe("Flow's own run, stopped", () => {
  let app: ElectronApplication
  let page: Page
  let userData: string
  test.beforeAll(async () => ({ app, page, userData } = await launch('1')))
  test.afterAll(async () => {
    await closeApp(app)
    rmSync(userData, { recursive: true, force: true })
  })

  test('is not started again for this code, and the card says so', async () => {
    await openSearch(page)
    await openRows(page)
    await expect(page.getByTestId('capturing').first()).toBeVisible({ timeout: 15_000 })
    await page.getByTestId('stop-run').click()
    await page.getByTestId('confirm-stop-ok').click()
    await expect(page.getByTestId('auto-show-stopped')).toHaveText("You stopped Flow showing these. It won't start again until the code changes.", { timeout: 15_000 })
    await expect(page.getByTestId('gather-evidence')).toBeVisible()
    await page.waitForTimeout(2000)
    await expect(page.getByTestId('capturing')).toHaveCount(0)
    await expect(page.getByTestId('gather-line')).toHaveCount(0)
    await page.getByTestId('behaviour').evaluate((el) => el.closest('main, [data-scroll], .overflow-y-auto')?.scrollTo?.(0, 0))
    await shoot(app, page, 'evidence-auto-stopped')
  })
})
