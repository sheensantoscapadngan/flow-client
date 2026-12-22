// A review that did not finish (design.md section 24), on demo data (FLOW_APP_DEMO_REVIEW_FAILED, fixtures-failed.ts):
// on "Fix average", the security and usability reviews failed because Claude refused to run as root on the machine.
// The Next panel names both and says why in plain words, with Try again and Show details; Show details opens each
// one's log with Copy, one at a time by name; Try again runs the reviews again and the stop goes once they finish.
// Saved in light and dark to docs/ux/review-failed-*.png, and checked in a narrow window.
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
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
  userData = mkdtempSync(join(tmpdir(), 'flow-app-review-failed-'))
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ repos: ['/fixture/repo'] }))
  app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root],
    cwd: root,
    env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '4',
      FLOW_APP_DEMO_REVIEW_FAILED: 'review-fix-average' } as Record<string, string>
  })
  // What the app copies is recorded, so the person's own clipboard is left alone.
  await app.evaluate(({ clipboard }) => {
    const g = globalThis as { __copied?: string[] }
    g.__copied = []
    clipboard.writeText = async (text: string) => void g.__copied!.push(text)
  })
  page = await app.firstWindow()
  page.on('pageerror', (e) => console.log('pageerror:', (e.stack ?? e.message).slice(0, 1500)))
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1200, 860))
  await page.setViewportSize({ width: 1200, height: 860 })
  await page.evaluate(() => localStorage.clear())
  await expect(page.getByTestId('board')).toBeVisible({ timeout: 15_000 })
})

test.afterAll(async () => {
  await closeApp(app)
  rmSync(userData, { recursive: true, force: true })
})

async function shoot(name: string) {
  for (const theme of ['light', 'dark'] as const) {
    await app.evaluate(({ nativeTheme }, t) => (nativeTheme.themeSource = t), theme)
    await page.emulateMedia({ colorScheme: theme })
    await page.waitForTimeout(200)
    await screenshot(page, join(shots, `review-failed-${name}-${theme}.png`))
  }
  await app.evaluate(({ nativeTheme }) => (nativeTheme.themeSource = 'light'))
  await page.emulateMedia({ colorScheme: 'light' })
}

const panel = () => page.getByTestId('next')
const copied = () => app.evaluate(() => (globalThis as { __copied?: string[] }).__copied ?? [])
const ROOT = "Claude won't run as root, and Flow runs as root on that machine. Update Flow there: newer versions let Claude run on a server as root."
const LINE = '--dangerously-skip-permissions cannot be used with root/sudo privileges for security reasons'

test('the panel names the reviews that did not finish and why, Show details opens each log, Try again reruns them', async () => {
  await page.getByTestId('nav-review').click()
  await page.getByTestId('tile').filter({ hasText: 'Fix average' }).locator('.tile-title').click()
  await expect(page.getByTestId('change-title')).toHaveText('Fix average')

  await expect(panel()).toHaveAttribute('data-state', 'needs_you')
  await expect(panel().getByTestId('next-says')).toHaveText(`The security and usability reviews didn't finish. ${ROOT}`)
  await expect(panel().getByTestId('primary')).toHaveText('Try again')
  await expect(panel().getByTestId('next-secondary')).toHaveText('Show details')
  await shoot('panel')

  await panel().getByTestId('next-secondary').click()
  await expect(panel().getByTestId('next-secondary')).toHaveText('Hide details')
  const details = panel().getByTestId('failed-reviews')
  await expect(details.getByTestId('failed-review')).toHaveText(['Security review', 'Usability review'])
  await expect(details.getByTestId('failed-review').first()).toHaveAttribute('aria-selected', 'true')
  await expect(details.getByTestId('failed-review-log-reason')).toHaveText(`Security review: ${ROOT}`)
  await expect(details.getByTestId('failed-review-log')).toContainText('review-security-20261217-101500.log')
  await expect(details.getByTestId('failed-review-log-text')).toContainText(LINE)
  await shoot('details')

  await details.getByTestId('failed-review-log-copy').click()
  await expect(details.getByTestId('failed-review-log-copy')).toHaveText('Copied')
  expect((await copied()).at(-1)).toContain(LINE)

  await details.getByTestId('failed-review').nth(1).click()
  await expect(details.getByTestId('failed-review-log-reason')).toHaveText(`Usability review: ${ROOT}`)
  await expect(details.getByTestId('failed-review-log')).toContainText('review-usability-20261217-101500.log')
  await expect(details.getByTestId('failed-review-log-text')).toContainText(LINE)

  // A narrow window: the sentence wraps, the buttons and the log stay inside the panel, nothing scrolls sideways.
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(760, 860))
  await page.setViewportSize({ width: 760, height: 860 })
  await page.waitForTimeout(300)
  const box = await panel().boundingBox()
  const log = await details.getByTestId('failed-review-log').boundingBox()
  expect(box && log && log.x + log.width <= box.x + box.width + 1).toBe(true)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1200, 860))
  await page.setViewportSize({ width: 1200, height: 860 })

  await panel().getByTestId('next-secondary').click()
  await expect(panel().getByTestId('failed-reviews')).toHaveCount(0)

  await panel().getByTestId('primary').click()
  await expect(panel()).toHaveAttribute('data-state', 'running', { timeout: 10_000 })
  await expect(panel().getByTestId('next-says')).not.toContainText("didn't finish", { timeout: 10_000 })
  await expect(panel()).not.toHaveAttribute('data-state', 'running', { timeout: 10_000 })
  await expect(panel().getByTestId('next-says')).not.toContainText("didn't finish")
})
