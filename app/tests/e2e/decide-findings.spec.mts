// Deciding a build card's serious findings never blocks (design.md section 19, "Deciding never blocks"), on the demo
// card that waits on three (FLOW_APP_DEMO_FINDINGS): Fix it records the choice only and the row says "Fix pending";
// the stop says the fixes start once the rest are decided and offers them now; a decision made while Flow is busy is
// saved and applied when it is free; a save that fails keeps what was typed; once the last one is decided the fixes
// start by themselves, one pass for all of them. Views go to docs/ux/decide-*.png, light and dark, and narrow.
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeApp } from '../helpers/close-app.mts'

const root = join(import.meta.dirname, '..', '..')
const shots = process.env.FLOW_APP_UX_SHOTS || join(root, 'docs', 'ux')
const CARD = 'Make average handle empty lists'
let app: ElectronApplication
let page: Page
let userData: string

test.beforeEach(async () => {
  userData = mkdtempSync(join(tmpdir(), 'flow-app-decide-'))
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ repos: ['/fixture/repo'] }))
  app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root], cwd: root,
    env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '20',
      FLOW_APP_DEMO_FINDINGS: 'average-empty-lists' } as Record<string, string>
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
    await page.screenshot({ path: join(shots, `${name}-${theme}.png`) })
  }
  await page.emulateMedia({ colorScheme: 'light' })
  await app.evaluate(({ nativeTheme }) => { nativeTheme.themeSource = 'light' })
}

const setFlag = (name: '__flowDemoBusy' | '__flowDemoDecideFails', on: boolean) =>
  app.evaluate((_e, [n, v]) => { (globalThis as Record<string, unknown>)[n as string] = v }, [name, on] as const)

const row = (title: string) => page.getByTestId('finding').filter({ hasText: title })

/** Every Make the fixes now on the screen, wherever it is: there is never more than one. */
const fixNow = () => page.getByRole('button', { name: /^Make the (\d+ )?fix(es)? now$/ })
async function oneFixNow(where: 'notice' | 'none') {
  await expect(fixNow()).toHaveCount(where === 'none' ? 0 : 1)
  await expect(page.getByTestId('fix-now')).toHaveCount(0)
  if (where === 'notice') await expect(page.getByTestId('next').getByTestId('next-secondary')).toHaveText('Make the fixes now')
}

/** The demo card's Decisions tab, with its three serious findings. */
async function decisions() {
  await page.getByTestId('nav-build').click()
  await page.getByTestId('tile').filter({ hasText: CARD }).first().click()
  await expect(page.getByTestId('head-row')).toBeVisible()
  await expect(page.getByTestId('next')).toContainText('3 serious findings need your decision.')
  await page.getByTestId('next').getByTestId('primary').click()
  await expect(page.getByTestId('tab-decisions')).toHaveAttribute('aria-current', 'page')
  await expect(page.getByTestId('finding')).toHaveCount(3)
}

async function open(title: string) {
  const r = row(title)
  if (!(await r.getByTestId('finding-thread').isVisible())) await r.locator('button[aria-expanded]').first().click()
  return r
}

test('Fix it records the choice, the rest are decided without waiting, and the fixes start once all are decided', async () => {
  await decisions()
  // Fix it on the first: recorded, nothing started, the row says so and the others can be decided straight away.
  const first = await open('Off by one in average()')
  await first.getByTestId('decide-fix').click()
  await expect(first.getByTestId('finding-fix-pending')).toBeVisible()
  await expect(page.getByTestId('next')).toContainText('2 serious findings need your decision. Flow makes the fix you chose once they are decided.')
  // Offered once: on the notice, so not again over the list.
  await oneFixNow('notice')
  await shot('decide-pending')

  // The thread settled how to fix the second: the row shows it, and Say how starts from it.
  const second = await open('Rounding drops the last digit')
  await expect(second.getByTestId('fix-note')).toContainText('How it would be fixed')
  await expect(second.getByTestId('fix-how-text')).toHaveText('Keep two decimals and round half up')
  await expect(second.getByTestId('fix-note')).toContainText('As agreed in the thread below.')
  await second.getByTestId('decide-fix-how').click()
  await expect(second.getByLabel('How to fix it')).toHaveValue('Keep two decimals and round half up')
  await second.getByLabel('How to fix it').press('Escape')

  // Flow busy on the change: the decision is saved, not refused, and the row shows it made.
  await setFlag('__flowDemoBusy', true)
  await second.getByTestId('decide-drop').click()
  await second.getByLabel('Reason').fill('The report rounds it again anyway')
  await second.getByTestId('decide-save').click()
  await expect(page.getByTestId('toast')).toContainText('Saved. Flow applies it when its current work ends.')
  await expect(second.getByTestId('finding-saved')).toHaveText('Saved')
  await expect(second.getByTestId('finding-saved-line')).toHaveText('Saved: Drop. Flow applies it when its current work ends.')
  expect(await fixNow().count()).toBeLessThanOrEqual(1)
  await expect(page.getByTestId('fix-now')).toHaveCount(0)
  await second.scrollIntoViewIfNeeded()
  await shot('decide-saved')
  await page.setViewportSize({ width: 720, height: 860 })
  await second.scrollIntoViewIfNeeded()
  await shot('decide-saved-narrow')
  await page.setViewportSize({ width: 1240, height: 860 })
  await setFlag('__flowDemoBusy', false)
  // Applied once Flow is free: the finding is decided, and nothing starts while the third waits.
  await expect(row('Rounding drops the last digit')).toHaveCount(0, { timeout: 10_000 })
  await expect(page.getByTestId('next')).toContainText('A serious finding needs your decision.')
  await oneFixNow('notice')

  // The last one decided: the fixes start by themselves, one pass, and the run goes on.
  const third = await open('The averages page skips the sign-in check')
  await third.getByTestId('decide-defer').click()
  await third.getByLabel('Reason').fill('A separate change covers the sign-in check')
  await third.getByTestId('decide-save').click()
  await expect(page.getByTestId('finding').filter({ hasText: 'Off by one in average()' })).toHaveCount(0, { timeout: 10_000 })
  await expect(page.getByTestId('decision').filter({ has: page.locator('[data-outcome=change]') })).toContainText('Off by one in average()')
})

test('a save that fails keeps the field open with what was typed', async () => {
  await decisions()
  const r = await open('The averages page skips the sign-in check')
  await setFlag('__flowDemoDecideFails', true)
  await r.getByTestId('decide-drop').click()
  await r.getByLabel('Reason').fill('Covered by the gateway')
  await r.getByTestId('decide-save').click()
  await expect(page.getByTestId('toast')).toContainText("Couldn't save the decision")
  await expect(r.getByLabel('Reason')).toHaveValue('Covered by the gateway')
  await setFlag('__flowDemoDecideFails', false)
  await r.getByTestId('decide-save').click()
  await expect(row('The averages page skips the sign-in check')).toHaveCount(0, { timeout: 10_000 })
})

test('Make the fixes now makes the fixes chosen so far, and the rest still wait for a decision', async () => {
  await decisions()
  const first = await open('Off by one in average()')
  await first.getByTestId('decide-fix').click()
  await expect(first.getByTestId('finding-fix-pending')).toBeVisible()
  await oneFixNow('notice')
  await page.getByTestId('next').getByTestId('next-secondary').click()
  await expect(row('Off by one in average()')).toHaveCount(0, { timeout: 10_000 })
  await expect(page.getByTestId('finding')).toHaveCount(2)
  await expect(page.getByTestId('next')).toContainText('2 serious findings need your decision.')
  // Made: nothing left to offer, anywhere.
  await oneFixNow('none')
})
