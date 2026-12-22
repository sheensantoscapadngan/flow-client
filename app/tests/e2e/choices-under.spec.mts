// A point worth raising that restates a risk is asked once (design.md "Answered once"): when the engine places a
// walkthrough choice under another (the record's `choices`, bin/flow fold_choices), the To decide list leaves it out,
// the risk it restates says so in a line, and it counts nowhere. On the demo build card, the engine's placement laid
// over its record. Saved in light and dark to docs/ux/choices-under-*.png. All invented demo data.
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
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
  userData = mkdtempSync(join(tmpdir(), 'flow-app-choices-under-'))
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ repos: ['/fixture/repo'] }))
  app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root],
    cwd: root,
    env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '20' } as Record<string, string>
  })
  page = await app.firstWindow()
  await page.setViewportSize({ width: 1100, height: 900 })
})

test.afterAll(async () => {
  await closeApp(app)
  rmSync(userData, { recursive: true, force: true })
})

async function setTheme(theme: 'light' | 'dark') {
  await app.evaluate(({ nativeTheme }, t) => (nativeTheme.themeSource = t), theme)
  await page.emulateMedia({ colorScheme: theme })
  await page.waitForTimeout(250)
}

/** The demo card's record with the engine's standing of each choice: the third point worth raising (the link lasts
 * 24 hours) placed under the risk it restates (a member list leaves the product, for 24 hours). */
async function placeUnderRisk() {
  await expect(page.getByTestId('nav-build')).toBeVisible()
  const record = JSON.parse(readFileSync(join(root, 'fixtures', 'record', 'members-csv.json'), 'utf8')) as Record<string, unknown>
  const choices = {
    cards: { 'risk:RK1': {}, 'risk:RK2': {}, 'raise:1': {}, 'raise:2': {}, 'raise:3': { under: { choice: 'risk:RK1' } } },
    orphans: []
  }
  await app.evaluate((_e, rec) => {
    const f = (globalThis as unknown as { __flowFixtures: { records: Map<string, unknown> } }).__flowFixtures
    f.records.set('members-csv', rec)
  }, { ...record, choices })
}

test('a point worth raising placed under the risk it restates is not asked on its own', async () => {
  await placeUnderRisk()
  await setTheme('light')
  await page.getByTestId('nav-build').click()
  await page.getByTestId('tile').filter({ hasText: 'Export members as CSV' }).locator('.tile-title').click()
  await expect(page.getByTestId('change-title')).toBeVisible()
  await page.getByTestId('tab-decisions').click()
  const risk = page.locator('[data-testid="change-choice"][data-entity="risk:RK1"]')
  await expect(risk).toBeVisible()
  // Placed under the risk: no card of its own, said once on the risk's card.
  await expect(page.locator('[data-testid="change-choice"][data-entity="raise:3"]')).toHaveCount(0)
  await expect(page.locator('[data-testid="change-choice"][data-entity="raise:1"]')).toBeVisible()
  await expect(risk.getByTestId('choice-also')).toContainText('Also a point worth raising: The link lasts 24 hours, not the 7 days invoices give')
  for (const theme of ['light', 'dark'] as const) {
    await setTheme(theme)
    await risk.scrollIntoViewIfNeeded()
    await screenshot(page, join(shots, `choices-under-${theme}.png`))
  }
  await setTheme('light')
  // A narrow window: nothing crosses the page's edge.
  await page.setViewportSize({ width: 720, height: 900 })
  await risk.getByTestId('choice-also').scrollIntoViewIfNeeded()
  await expect(risk.getByTestId('choice-also')).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true)
})
