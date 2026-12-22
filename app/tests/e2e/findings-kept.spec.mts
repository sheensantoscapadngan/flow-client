// Confirmed findings are never hidden (design.md section 32). A review that started again and stopped part-way, and a
// push by the author, both leave the reviews of older code: every finding the finished review confirmed is still
// listed on Findings and decided as before; only the findings whose own code changed are said to be so, once, above the
// list. A newer review that finished on the newer code takes over its own findings: one it no longer finds goes to No
// longer found, with why. Demo data (fixtures-kept.ts). View: docs/ux/findings-kept-*.png (the kept list, the note on
// changed code, and No longer found, opened).
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeApp } from '../helpers/close-app.mts'
import { screenshot } from '../helpers/screenshot.mts'

const root = join(import.meta.dirname, '..', '..')
const shots = join(root, 'docs', 'ux')
const CARD = 'review-fix-average'
let app: ElectronApplication
let page: Page
let userData: string

const launch = async (state: 'stopped' | 'pushed' | 'again') => {
  userData = mkdtempSync(join(tmpdir(), 'flow-app-kept-'))
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ repos: ['/fixture/repo'] }))
  app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root],
    cwd: root,
    env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '20',
      FLOW_APP_DEMO_KEPT: `${CARD}:${state}` } as Record<string, string>
  })
  page = await app.firstWindow()
  await page.setViewportSize({ width: 1360, height: 880 })
  await page.getByTestId('nav-review').click()
  await page.getByTestId('tile').filter({ hasText: 'Fix average' }).first().locator('.tile-title').click()
  await expect(page.getByTestId('head-row')).toBeVisible()
  await page.getByTestId('tab-decisions').click()
  await expect(page.getByTestId('findings')).toBeVisible()
}

const close = async () => {
  await closeApp(app)
  rmSync(userData, { recursive: true, force: true })
}

const needs = () => page.locator('[data-testid=findings-needs] [data-testid=finding-row]')
const row = (id: string) => page.locator(`[data-testid=finding-row][data-entity^="${id}@"]`)

test.describe('a review stopped part-way', () => {
  test.beforeAll(() => launch('stopped'))
  test.afterAll(close)

  test('every confirmed finding is still listed, and none is said to be out of date', async () => {
    await expect(page.getByTestId('findings-needs-label')).toHaveText('Needs you · 5')
    await expect(needs()).toHaveCount(5)
    await expect(page.getByTestId('findings-none')).toHaveCount(0)
    await expect(page.getByTestId('findings')).not.toContainText('still running')
    await expect(page.getByTestId('findings-changed')).toHaveCount(0)
    await expect(page.locator('[data-testid=finding-row][data-changed]')).toHaveCount(0)
    // What waits for its check is nowhere on the tab.
    await expect(page.getByTestId('run-gate')).toHaveCount(0)
    // The tab counts what is still to decide: the five rows and the two tidy-ups.
    await expect(page.getByTestId('tab-decisions')).toHaveText('Findings7')
  })

  test('and each is decided as before', async () => {
    const sec = row('SEC-1')
    await expect(sec.getByTestId('finding-comment')).toBeVisible()
    await sec.getByTestId('finding-drop').click()
    await sec.getByTestId('finding-choose-go').click()
    await expect(page.getByTestId('findings-needs-label')).toHaveText('Needs you · 4')
    await expect(page.getByTestId('findings-dropped-toggle')).toHaveText('Dropped · 1')
  })
})

test.describe('the author pushed', () => {
  test.beforeAll(() => launch('pushed'))
  test.afterAll(close)

  test('the findings stay listed; the ones about changed code are said once and read last', async () => {
    await expect(needs()).toHaveCount(5)
    await expect(page.getByTestId('findings-none')).toHaveCount(0)
    await expect(page.getByTestId('findings-changed')).toHaveText('2 findings are about code that changed since Flow checked them. They are last in the list.')
    await expect(page.getByTestId('findings-changed')).toHaveCount(1)
    const marked = await needs().evaluateAll((els) => els.map((el) => `${el.getAttribute('data-entity')!.split('@')[0]}${el.hasAttribute('data-changed') ? '*' : ''}`))
    expect(marked.slice(-2).sort()).toEqual(['ROB-1*', 'SEC-1*'])
    expect(marked.slice(0, 3).some((x) => x.endsWith('*'))).toBe(false)
    // No row repeats the note.
    await expect(row('SEC-1')).not.toContainText('changed since')
  })

  test('one about changed code is decided like any other, and the note counts what is left', async () => {
    const sec = row('SEC-1')
    await sec.getByTestId('finding-comment').click()
    await sec.getByTestId('finding-choose-go').click()
    await expect(page.getByTestId('findings-needs-label')).toHaveText('Needs you · 4')
    await expect(page.getByTestId('findings-changed')).toHaveText('1 finding is about code that changed since Flow checked it. It is last in the list.')
    await expect(page.getByTestId('findings-comments-toggle')).toContainText('Your comments · 2')
  })
})

test.describe('after the push, the review started again and was stopped once one review had finished', () => {
  test.beforeAll(() => launch('again'))
  test.afterAll(close)

  test('the finding that review no longer finds is under No longer found, with why; the rest stay listed', async () => {
    await expect(needs()).toHaveCount(4)
    await expect(row('ROB-1')).toHaveCount(0)
    // The security review did not run again: its finding is still about code that changed since, and said so once.
    await expect(page.getByTestId('findings-changed')).toHaveText('1 finding is about code that changed since Flow checked it. It is last in the list.')
    await expect(row('SEC-1')).toHaveAttribute('data-changed', /.*/)
    // Off the list to decide, in one closed fold at the foot, each with why.
    const gone = page.getByTestId('findings-resolved')
    await expect(gone.getByTestId('findings-resolved-toggle')).toHaveText('No longer found · 1')
    await expect(gone.getByTestId('finding-resolved')).toHaveCount(0)
    await gone.getByTestId('findings-resolved-toggle').click()
    const was = gone.getByTestId('finding-resolved')
    await expect(was).toHaveCount(1)
    await expect(was).toContainText('A very long list can lose precision in the running sum')
    await expect(was).toContainText('The robustness review ran again on the newer code and no longer finds it.')
    for (const t of ['light', 'dark'] as const) {
      await app.evaluate(({ nativeTheme }, x) => (nativeTheme.themeSource = x), t)
      await page.emulateMedia({ colorScheme: t })
      await page.waitForTimeout(250)
      await screenshot(page.getByTestId('findings'), join(shots, `findings-kept-${t}.png`))
    }
    await app.evaluate(({ nativeTheme }) => (nativeTheme.themeSource = 'light'))
    await page.emulateMedia({ colorScheme: 'light' })
  })
})
