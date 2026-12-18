// Someone else's PR whose author is not a member of the repository (lib/flowtrust.py): Flow reviews it by reading the
// code and does not run it until the person allows it once for that PR. On demo data (FLOW_APP_DEMO_UNTRUSTED,
// fixtures-trust.ts) "Retry failed card payments" is priya's PR and priya is not a member: the Next panel says so in a
// line that leads to Behaviour, where one button, Run their code, allows it; Try it waits for it too. After the click
// the card reads as any other, and the test pass runs. "Fix average" is a member's PR and never asks. Shots in light
// and dark.
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeApp } from '../helpers/close-app.mts'

const root = join(import.meta.dirname, '..', '..')
const shots = join(process.env.FLOW_APP_SHOTS || join(root, 'test-results', 'shots'), 'run-code')
let app: ElectronApplication
let page: Page
let userData: string

test.beforeAll(async () => {
  userData = mkdtempSync(join(tmpdir(), 'flow-app-run-code-'))
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ repos: ['/fixture/repo'] }))
  app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root],
    cwd: root,
    env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '4',
      FLOW_APP_DEMO_UNTRUSTED: 'review-billing-retries' } as Record<string, string>
  })
  page = await app.firstWindow()
  await page.setViewportSize({ width: 1360, height: 860 })
  await page.evaluate(() => localStorage.clear())
  await expect(page.getByTestId('board')).toBeVisible({ timeout: 15_000 })
  await page.waitForTimeout(1000)
})

test.afterAll(async () => {
  await closeApp(app)
  rmSync(userData, { recursive: true, force: true })
})

async function shot(name: string) {
  mkdirSync(shots, { recursive: true })
  for (const theme of ['light', 'dark'] as const) {
    await app.evaluate(({ nativeTheme }, t) => (nativeTheme.themeSource = t), theme)
    await page.emulateMedia({ colorScheme: theme })
    await page.waitForTimeout(200)
    await page.screenshot({ path: join(shots, `${name}-${theme}.png`) })
  }
  await app.evaluate(({ nativeTheme }) => (nativeTheme.themeSource = 'light'))
  await page.emulateMedia({ colorScheme: 'light' })
}

async function openReview(title: string) {
  await page.getByTestId('nav-review').click()
  await page.getByTestId('tile').filter({ hasText: title }).locator('.tile-title').click()
  await expect(page.getByTestId('change-title')).toHaveText(title)
}

const why = "priya isn't a member of this repository, so Flow hasn't run their code."

test("a non-member's PR is reviewed without running it, and Run their code allows it for that PR", async () => {
  await openReview('Retry failed card payments')
  // The Next panel: the review goes on (Post review), with why Flow has not run it as a line that leads to Behaviour.
  const note = page.getByTestId('next').getByTestId('next-note').filter({ hasText: "priya isn't a member of this repository" })
  await expect(note).toHaveText(why.replace(/\.$/, ''))
  await expect(page.getByTestId('next').getByRole('button', { name: /Post review/ })).toBeVisible()
  // Nothing of theirs runs from here either: no Try it until it is allowed.
  await expect(page.getByTestId('try-it-header')).toHaveCount(0)
  await shot('1-next')

  await note.click()
  // Behaviour, where the proof is (the Evidence tab joined it, 2026-12-18): Run their code is at its top.
  await expect(page.getByTestId('tab-read')).toHaveAttribute('aria-current', 'page')
  const panel = page.getByTestId('run-code')
  await expect(panel.getByTestId('run-code-why')).toHaveText(why)
  await expect(panel).toContainText('Flow reviewed it from the code alone.')
  await expect(panel.getByTestId('run-code-button')).toHaveText('Run their code')
  await expect(page.getByTestId('run-code-button')).toHaveCount(1)
  await shot('2-behaviour')

  await panel.getByTestId('run-code-button').click()
  await expect(page.getByTestId('run-code')).toHaveCount(0, { timeout: 10_000 })
  await expect(page.getByTestId('next').getByTestId('next-note').filter({ hasText: 'member of this repository' })).toHaveCount(0)
  await expect(page.getByTestId('try-it-header')).toBeVisible()
  await shot('3-allowed')
})

test("a member's PR never asks", async () => {
  await openReview('Fix average')
  await expect(page.getByTestId('next')).toBeVisible()
  await expect(page.getByTestId('next').getByText('member of this repository')).toHaveCount(0)
  await page.getByTestId('tab-read').click()
  await expect(page.getByTestId('read').getByTestId('behaviour')).toBeVisible({ timeout: 15_000 })
  await expect(page.getByTestId('run-code')).toHaveCount(0)
})
