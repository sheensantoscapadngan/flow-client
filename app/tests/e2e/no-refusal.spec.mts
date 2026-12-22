// Nothing is refused because something else runs (design.md section 43, "Nothing waits on a lock you can see"): on
// demo cards that are busy (a write-up and a test pass running on each, FLOW_APP_DEMO_BUSY), what the person asks
// for is done beside them, or saved until what it needs is free, said with what it waits for and Cancel. No line
// anywhere says Flow is busy, that something already runs, to wait until it ends, or to stop it first.
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeApp } from '../helpers/close-app.mts'
import { timeAnswer } from '../helpers/timing.mts'
import { screenshot } from '../helpers/screenshot.mts'

const root = join(import.meta.dirname, '..', '..')
const shots = process.env.FLOW_APP_UX_SHOTS || join(root, 'docs', 'ux')
const REFUSED = /\bbusy\b|already running|once it (ends|finishes)|stop it first|try again (when|once) it/i
let app: ElectronApplication
let page: Page
let userData: string

test.beforeEach(async () => {
  userData = mkdtempSync(join(tmpdir(), 'flow-app-norefusal-'))
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ repos: ['/fixture/repo'] }))
  app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root], cwd: root,
    env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '20',
      FLOW_APP_DEMO_BUSY: '1', FLOW_APP_DEMO_FINDINGS: 'average-empty-lists' } as Record<string, string>
  })
  page = await app.firstWindow()
  page.on('pageerror', (e) => console.log('pageerror:', (e.stack ?? e.message).slice(0, 1500)))
  await page.setViewportSize({ width: 1240, height: 900 })
  // Every text the page shows from here on, to look for a refusal in.
  await page.evaluate(() => {
    const w = window as unknown as { __said: string[] }
    w.__said = []
    new MutationObserver(() => {
      const t = document.body.innerText
      if (t) w.__said.push(t)
    }).observe(document.body, { subtree: true, childList: true, characterData: true })
  })
})

test.afterEach(async () => {
  await closeApp(app)
  rmSync(userData, { recursive: true, force: true })
})

/** The Next panel, light and dark: what runs under the sentence, and what waits with Cancel. */
async function shot(name: string) {
  mkdirSync(shots, { recursive: true })
  for (const theme of ['light', 'dark'] as const) {
    await app.evaluate(({ nativeTheme }, t) => { nativeTheme.themeSource = t }, theme)
    await page.emulateMedia({ colorScheme: theme })
    await page.waitForTimeout(150)
    await screenshot(page.getByTestId('next'), join(shots, `${name}-${theme}.png`))
  }
  await app.evaluate(({ nativeTheme }) => { nativeTheme.themeSource = 'light' })
  await page.emulateMedia({ colorScheme: 'light' })
}

const refusals = () => page.evaluate((re) => [...new Set((window as unknown as { __said: string[] }).__said.flatMap((t) => t.split('\n'))
  .filter((l) => new RegExp(re, 'i').test(l)))], REFUSED.source)

async function openCard(title: string) {
  await page.getByTestId('nav-build').click()
  await page.getByTestId('tile').filter({ hasText: title }).locator('.tile-title').click()
  await expect(page.getByTestId('head-row')).toBeVisible()
}

test('while two things run, what needs the app is saved with what it waits for and Cancel, and nothing is refused', async () => {
  await openCard('Make average handle empty lists')
  // What runs is listed under the panel's sentence, each with its own Stop.
  await expect(page.getByTestId('work-entry')).toHaveCount(2)
  await expect(page.getByTestId('work-list')).toContainText('writing up the review')
  await expect(page.getByTestId('work-list')).toContainText('testing it')
  // How long each has left, never a refusal.
  await expect(page.getByTestId('work-entry').first()).toContainText(/left/)

  // Test again needs the app, which the test pass holds: saved, with what it waits for, and Cancel.
  await page.getByTestId('tab-behaviour').click()
  // On the evidence page (0.5.0), Test again is in a test's pane.
  await page.getByTestId('evidence-page').getByTestId('seen-grid').getByTestId('page-item').first().click()
  const again = page.getByTestId('item-pane-body').getByTestId('test-again').first()
  await expect(again).toBeVisible()
  await expect(again).toBeEnabled()
  await again.click()
  // The pane sits over the Next panel: closed, the saved request and its Cancel show there.
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('item-pane-body')).toHaveCount(0)
  const saved = page.locator('[data-testid="work-saved"][data-kind="test.again"]')
  await expect(saved.first()).toBeVisible()
  await expect(saved.first()).toContainText(/Saved: starts when the test pass finishes/)
  await expect(saved.first()).toContainText(/about 6 min/)
  await shot('next-busy-saved')

  // Cancel takes it back at once.
  const t = await timeAnswer(page, () => saved.first().getByTestId('work-cancel').click())
  expect(t.ms).not.toBeNull()
  await expect(page.locator('[data-testid="work-saved"][data-kind="test.again"]')).toHaveCount(0)

  // A decision is recorded beside both, at once.
  await page.getByTestId('tab-decisions').click()
  const row = page.getByTestId('finding').filter({ hasText: 'The averages page skips the sign-in check' })
  if (!(await row.getByTestId('decide-defer').isVisible())) await row.locator('button[aria-expanded]').first().click()
  await row.getByTestId('decide-defer').click()
  await row.getByLabel('Reason').fill('A separate change covers it')
  await row.getByTestId('decide-save').click()
  await expect(row.getByTestId('finding-decided')).toHaveText('Left for later')

  // Stop on one entry ends that one only, shown stopping from the click.
  const stop = page.getByTestId('work-entry').filter({ hasText: 'writing up the review' }).getByTestId('work-stop')
  if (await stop.count()) {
    await stop.click()
    await expect(page.getByTestId('work-entry').filter({ hasText: 'writing up the review' })).toHaveCount(0, { timeout: 5000 })
    await expect(page.getByTestId('work-entry').filter({ hasText: 'testing it' })).toHaveCount(1)
  }
  expect(await refusals()).toEqual([])
})
