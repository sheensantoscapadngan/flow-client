// Someone else's PR whose author is not a member of the repository (lib/flowtrust.py): Flow reviews it by reading the
// code and does not run it until the person allows it once for that PR. On demo data (FLOW_APP_DEMO_UNTRUSTED,
// fixtures-trust.ts) "Retry failed card payments" is priya's PR and priya is not a member: the Next panel says so in a
// line that leads to Behaviour, where one button, Run their code, allows it. Try it is in the top bar all the same,
// never hidden or disabled: it says Not allowed yet, and the pane it opens (⌘T and ⌘B too) says why and offers the same
// Run their code, starting nothing until then. After the click the card reads as any other, and the test pass runs.
// "Fix average" is a member's PR and never asks. Shots in light and dark.
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeApp } from '../helpers/close-app.mts'
import { screenshot } from '../helpers/screenshot.mts'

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
    await screenshot(page, join(shots, `${name}-${theme}.png`))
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
  // The Next panel: the review goes on (Read them, the drafts), with why Flow has not run it as a line that leads to Behaviour.
  const note = page.getByTestId('next').getByTestId('next-note').filter({ hasText: "priya isn't a member of this repository" })
  await expect(note).toHaveText(why.replace(/\.$/, ''))
  await expect(page.getByTestId('next').getByTestId('primary')).toHaveText('Read them')
  // Try it is there, saying why it has nothing to show yet in a word or two, and it takes the click.
  const tryIt = page.getByTestId('try-it-header')
  await expect(tryIt).toBeEnabled()
  await expect(tryIt).toHaveAttribute('data-state', 'not_allowed')
  await expect(tryIt).toHaveText(/^Try it\s*·\s*Not allowed yet/)
  await shot('1-next')
  // The pane it opens says why their code has not run and offers Run their code; nothing of theirs starts meanwhile.
  await tryIt.click()
  const held = page.getByTestId('browser-pane').getByTestId('try-held')
  await expect(held).toContainText('Not allowed yet')
  await expect(held).toContainText(why)
  await expect(held.getByTestId('run-code-button')).toHaveText('Run their code')
  await expect(tryIt).toHaveAttribute('aria-pressed', 'true')
  await page.waitForTimeout(800)
  await expect(page.getByTestId('browser-pane')).toHaveAttribute('data-state', /^(none|stopped)$/)
  await expect(page.getByTestId('app-starting')).toHaveCount(0)
  await shot('1b-pane')
  // The keys keep working: ⌘T closes it, ⌘B opens it again, and something else on the card that opens the pane
  // (a page in the app) starts nothing either.
  await page.keyboard.press('ControlOrMeta+t')
  await expect(page.getByTestId('browser-pane')).toHaveCount(0)
  await page.keyboard.press('ControlOrMeta+b')
  await expect(held).toBeVisible()
  await page.keyboard.press('ControlOrMeta+b')
  await expect(page.getByTestId('browser-pane')).toHaveCount(0)
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('flow:open-in-pane', { detail: { task: 'review-billing-retries', path: '/' } })))
  await expect(held).toBeVisible()
  await page.waitForTimeout(800)
  await expect(page.getByTestId('browser-pane')).toHaveAttribute('data-state', /^(none|stopped)$/)
  await page.keyboard.press('ControlOrMeta+t')
  await expect(page.getByTestId('browser-pane')).toHaveCount(0)

  await note.click()
  // Behaviour, where the proof is (the Evidence tab joined it, 2026-12-18): Run their code is at its top.
  await expect(page.getByTestId('tab-read')).toHaveAttribute('aria-current', 'page')
  const panel = page.getByTestId('run-code')
  await expect(panel.getByTestId('run-code-why')).toHaveText(why)
  await expect(panel).toContainText('Flow reviews it from the code alone.')
  await expect(panel.getByTestId('run-code-button')).toHaveText('Run their code')
  await expect(page.getByTestId('run-code-button')).toHaveCount(1)
  await shot('2-behaviour')

  // Allowed from the pane, the same action as the notice's: the notice goes, and the pane has the app to show.
  await tryIt.click()
  await held.getByTestId('run-code-button').click()
  await expect(page.getByTestId('run-code')).toHaveCount(0, { timeout: 10_000 })
  await expect(held).toHaveCount(0)
  await expect(page.getByTestId('next').getByTestId('next-note').filter({ hasText: 'member of this repository' })).toHaveCount(0)
  await expect(tryIt).not.toHaveAttribute('data-state', 'not_allowed')
  await expect(page.getByTestId('browser-pane')).toHaveAttribute('data-state', /^(starting|running)$/, { timeout: 15_000 })
  await shot('3-allowed')
  await page.keyboard.press('ControlOrMeta+t')
  await expect(page.getByTestId('browser-pane')).toHaveCount(0)
})

test("a member's PR never asks", async () => {
  await openReview('Fix average')
  await expect(page.getByTestId('next')).toBeVisible()
  await expect(page.getByTestId('next').getByText('member of this repository')).toHaveCount(0)
  await page.getByTestId('tab-read').click()
  await expect(page.getByTestId('read').getByTestId('behaviour')).toBeVisible({ timeout: 15_000 })
  await expect(page.getByTestId('run-code')).toHaveCount(0)
})
