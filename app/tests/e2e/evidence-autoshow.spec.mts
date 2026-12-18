// Flow shows by itself what is only found in the code (design.md section 19, lib/flowautoshow.py), on the review shaped
// like the sandbox's "Search your notes" (FLOW_APP_DEMO_SEARCH=1, FLOW_APP_DEMO_AUTOSHOW=1): once the card has been quiet
// a moment, every row only found in the code goes into one run in the app, a test per screen; meanwhile those rows say
// "Flow is capturing this" and one line counts them off, and Gather evidence is not offered (Flow is already doing it).
// Once it ends, each row shows its screenshot and recording like any row shown working, and nothing is left only found in
// the code. Saved in light and dark to docs/ux/evidence-capturing-*.png and docs/ux/evidence-auto-captured-*.png.
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeApp } from '../helpers/close-app.mts'

const root = join(import.meta.dirname, '..', '..')
const shots = join(root, 'docs', 'ux')
let app: ElectronApplication
let page: Page
let userData: string

test.beforeAll(async () => {
  userData = mkdtempSync(join(tmpdir(), 'flow-app-autoshow-'))
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ repos: ['/fixture/repo'] }))
  app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root],
    cwd: root,
    env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '20',
      FLOW_APP_DEMO_SEARCH: '1', FLOW_APP_DEMO_AUTOSHOW: '1' } as Record<string, string>
  })
  page = await app.firstWindow()
  page.on('pageerror', (e) => console.log('pageerror:', (e.stack ?? e.message).slice(0, 1500)))
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1100, 1000))
  await page.setViewportSize({ width: 1100, height: 1000 })
})

test.afterAll(async () => {
  await closeApp(app)
  rmSync(userData, { recursive: true, force: true })
})

async function shoot(name: string) {
  for (const theme of ['light', 'dark'] as const) {
    await app.evaluate(({ nativeTheme }, t) => (nativeTheme.themeSource = t), theme)
    await page.emulateMedia({ colorScheme: theme })
    await page.waitForTimeout(150)
    await page.screenshot({ path: join(shots, `${name}-${theme}.png`), animations: 'disabled' })
  }
  await app.evaluate(({ nativeTheme }) => (nativeTheme.themeSource = 'light'))
  await page.emulateMedia({ colorScheme: 'light' })
}

// A behaviour's row on Behaviour, or one of a screen's parts inside its row (its words, a state, a wait), by id.
const row = (id: string) => page.locator(`[data-testid=behaviour-item][data-entity="${id}"], [data-testid=evidence-behaviour][data-entity="${id}"]`)
// How it is known: a row's beside what proves it once it is open, a part's beside its title.
const chip = (id: string) => page.locator(`[data-testid=row-proof][data-entity-proof="${id}"] > [data-testid=row-proof-head] [data-testid=evidence-state], [data-testid=evidence-behaviour][data-entity="${id}"] > [data-testid=evidence-head] [data-testid=evidence-state]`)

/** Every behaviour's row shown (the proven ones, "+N more") and opened to its proof: Behaviour as Evidence showed it. */
async function openRows() {
  const list = page.getByTestId('what-it-does')
  await expect(list.getByTestId('behaviour-item').first()).toBeVisible()
  for (let i = 0; i < 60; i++) {
    const closed = list.locator('[data-testid=show-more], [data-testid=proven-fold][aria-expanded=false], [data-testid=behaviour-open][aria-expanded=false]')
    if (!(await closed.count())) return
    await closed.first().click()
  }
}

/** "All N tests Flow ran", at the end of Behaviour, opened (it opens by itself when a test failed). */
async function openTests() {
  const fold = page.getByTestId('tests-fold')
  if ((await fold.getAttribute('data-open')) === null) await fold.getByTestId('tests-fold-toggle').click()
  await expect(fold).toHaveAttribute('data-open', '')
}

/** And closed again, as the tab first showed it. */
async function closeTests() {
  const fold = page.getByTestId('tests-fold')
  if ((await fold.getAttribute('data-open')) !== null) await fold.getByTestId('tests-fold-toggle').click()
}

/** A screen's part (its words, a state, a wait) is one line inside the screen's row until it is opened (2026-12-15). */
async function open(id: string) {
  if ((await row(id).getAttribute('data-open')) === 'false') await row(id).getByTestId('evidence-part-toggle').click()
  await expect(row(id)).toHaveAttribute('data-open', 'true')
}

test('Flow captures every row only found in the code by itself, a test per screen, and each row then shows it', async () => {
  await page.getByTestId('nav-review').click()
  await page.getByTestId('tile').filter({ hasText: 'Search your notes' }).locator('.tile-title').click()
  await expect(page.getByTestId('change-title')).toBeVisible()
  await page.getByTestId('tab-read').click()
  await openRows()

  // Flow's own run: the rows it takes say so quietly, one line counts them off, and nothing asks for a click.
  await expect(row('FC1').getByTestId('capturing')).toHaveText('Flow is capturing this', { timeout: 15_000 })
  await expect(row('FC4').getByTestId('capturing')).toBeVisible()
  await expect(page.getByTestId('gather-line')).toContainText(/^Flow is capturing \d+ behaviours in the app/)
  await expect(page.getByTestId('gather-evidence')).toHaveCount(0)
  await expect(row('FC1').getByTestId('show-it')).toHaveCount(0)
  // While it runs, the row still shows the line that says it.
  await open('FC1')
  await expect(row('FC1').getByTestId('code-snippet')).toBeVisible()
  await page.getByTestId('behaviour').evaluate((el) => el.closest('main, [data-scroll], .overflow-y-auto')?.scrollTo?.(0, 0))
  await shoot('evidence-capturing')

  // Done: nothing is left only found in the code; each row shows what was captured, its screen's screenshot included.
  await expect(page.locator('[data-testid=evidence-state][data-proof=code]')).toHaveCount(0, { timeout: 40_000 })
  await expect(page.getByTestId('capturing')).toHaveCount(0)
  await expect(chip('FC1')).toHaveText('Shown working')
  const fc1 = row('FC1')
  // The note list and the words on it were one test: the screen's row shows it, its words' rows name it.
  const item = row('S1').locator('[data-testid=evidence-item][data-kind=scenario]')
  await expect(item).toHaveCount(1)
  // Its line opens to what it captured.
  if ((await item.getAttribute('data-open')) === 'false') await item.getByTestId('evidence-item-toggle').click()
  await expect(item.getByTestId('evidence-video')).toBeVisible()
  await expect(item.locator('img[src*="show-notes.png"]')).toHaveCount(1)
  await expect(fc1.getByTestId('evidence-also-line')).toContainText('Also shown by:')
  await open('FC2')
  await expect(row('FC2').getByTestId('evidence-also-line')).toContainText('Also shown by:')
  await expect(fc1.getByTestId('code-snippet')).toHaveCount(0)
  // Not tried again for this code.
  await page.waitForTimeout(1500)
  await expect(page.getByTestId('capturing')).toHaveCount(0)
  await expect(fc1.getByTestId('evidence-also-name')).toHaveText('Note list, in the app')
  await row('S1').scrollIntoViewIfNeeded()
  await shoot('evidence-auto-captured')
  // The tests it wrote are Flow's, not the person's.
  await openTests()
  const written = page.locator('[data-testid=test-row]').filter({ hasText: 'Note list, in the app' }).getByTestId('test-added')
  await expect(written).toHaveText('Written by Flow')
  await expect(page.locator('[data-testid=test-added][data-by=you]')).toHaveCount(0)
  await closeTests()
})
