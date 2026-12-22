// One list of what needs you (design.md "Answered once", "One list of what needs you"): the Decisions tab's count,
// the Reviews label and the Next panel all read the card's open list (`open` in its status, fixtures-open.ts stands in
// for the engine's open_items), so they say the same number, before and after a finding is decided. Demo data, the
// card that waits on three serious findings (FLOW_APP_DEMO_FINDINGS). Saved to docs/ux/open-list-*.png.
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeApp } from '../helpers/close-app.mts'
import { screenshot } from '../helpers/screenshot.mts'

const root = join(import.meta.dirname, '..', '..')
const shots = process.env.FLOW_APP_UX_SHOTS || join(root, 'docs', 'ux')
const CARD = 'Make average handle empty lists'
let app: ElectronApplication
let page: Page
let userData: string

test.beforeAll(async () => {
  userData = mkdtempSync(join(tmpdir(), 'flow-app-open-'))
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ repos: ['/fixture/repo'] }))
  app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root], cwd: root,
    env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '20',
      FLOW_APP_DEMO_FINDINGS: 'average-empty-lists', FLOW_APP_DEMO_OPEN: 'average-empty-lists' } as Record<string, string>
  })
  page = await app.firstWindow()
  await page.setViewportSize({ width: 1240, height: 860 })
  mkdirSync(shots, { recursive: true })
})

test.afterAll(async () => {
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

const badge = () => page.getByTestId('tab-decisions').locator('.badge')
const reviews = () => page.getByTestId('findings')
const row = (title: string) => page.getByTestId('finding').filter({ hasText: title })

test('the tab count, the Reviews label and the Next panel say the same, before and after a decision', async () => {
  await page.getByTestId('nav-build').click()
  await page.getByTestId('tile').filter({ hasText: CARD }).first().click()
  await expect(page.getByTestId('head-row')).toBeVisible()
  await page.getByTestId('tab-decisions').click()
  await expect(reviews()).toBeVisible()

  // Three serious findings: the Next panel, the Reviews label and the tab's count all say three.
  await expect(page.getByTestId('next-says')).toContainText('3 serious findings need your decision.')
  await expect(reviews()).toContainText(/Reviews · 3 need you/)
  await expect(badge()).toHaveText('3')
  await shot('open-list')

  // Fix it on one: it is decided, a fix to make, so all three now say two.
  const first = row('Off by one in average()')
  if (!(await first.getByTestId('finding-thread').isVisible())) await first.locator('button[aria-expanded]').first().click()
  await first.getByTestId('decide-fix').click()
  await first.getByTestId('decide-save').click()
  await expect(first.getByTestId('finding-fix-pending')).toBeVisible()
  await expect(page.getByTestId('next-says')).toContainText('2 serious findings need your decision.')
  await expect(reviews()).toContainText(/Reviews · 2 need you/)
  await expect(badge()).toHaveText('2')
})
