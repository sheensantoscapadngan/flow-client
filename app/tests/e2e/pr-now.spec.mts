// Open the PR now (design.md section 24), on the demo data's stand-in engine (src/main/fixtures-prnow.ts): a built
// change whose reviews still run and with a checked finding undecided says in one line what isn't done, and offers Open
// the PR now as a button in the Next panel, that line its tooltip, from every tab; one click opens a normal PR with no second question; the stepper moves on to
// In review with the stages it passed over skipped, and one quiet line says the reviews still run. Views go to
// docs/ux/pr-now-*.png in light and dark, and the opened card in a narrow window.
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeApp } from '../helpers/close-app.mts'

const root = join(import.meta.dirname, '..', '..')
const shots = join(root, 'docs', 'ux')
const LINE = '2 reviews still running · 1 checked finding undecided · tests not run'
let app: ElectronApplication
let page: Page
let userData: string

test.beforeAll(async () => {
  userData = mkdtempSync(join(tmpdir(), 'flow-app-pr-now-'))
  app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root],
    cwd: root,
    env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '1',
      FLOW_APP_DEMO_PR_NOW: '1' } as Record<string, string>
  })
  await app.evaluate(({ shell }) => {
    shell.openExternal = async () => {}
  })
  page = await app.firstWindow()
  page.on('pageerror', (e) => console.log('pageerror:', (e.stack ?? e.message).slice(0, 1500)))
  await size(1280, 860)
})

test.afterAll(async () => {
  await closeApp(app)
  rmSync(userData, { recursive: true, force: true })
})

async function size(width: number, height: number) {
  await app.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setContentSize(w, h), [width, height])
  await page.setViewportSize({ width, height })
}

async function shot(name: string) {
  for (const theme of ['light', 'dark'] as const) {
    await app.evaluate(({ nativeTheme }, t) => (nativeTheme.themeSource = t), theme)
    await page.emulateMedia({ colorScheme: theme })
    await page.waitForTimeout(250)
    const png = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].capturePage()).toPNG().toString('base64'))
    writeFileSync(join(shots, `pr-now-${name}-${theme}.png`), Buffer.from(png, 'base64'))
  }
  await app.evaluate(({ nativeTheme }) => (nativeTheme.themeSource = 'light'))
  await page.emulateMedia({ colorScheme: 'light' })
}

const offer = () => page.getByTestId('next').getByTestId('pr-now')

test('reviews still running: one line of what isn’t done, then one click opens the PR, which goes forward', async () => {
  await page.getByTestId('nav-build').click()
  await page.getByTestId('tile').filter({ hasText: 'Export orders as CSV' }).locator('.tile-title').click()
  await expect(page.getByTestId('head-row')).toBeVisible()
  // Beside the chat the Next panel is compact, without its notes; any other tab shows them.
  await page.getByTestId('tab-behaviour').click()
  await expect(page.getByTestId('next')).toHaveAttribute('data-state', 'running')
  // What it passes over is the panel's line, a plain note now that the button is the panel's own.
  await expect(page.getByTestId('next-note').filter({ hasText: LINE })).toHaveText(LINE)
  await expect(offer()).toHaveText('Open the PR now')
  await expect(offer()).toHaveAttribute('title', LINE)
  // Not in ⋯: it is the card's own, in sight over the chat too, where the panel has no notes.
  await page.getByTestId('more').click()
  await expect(page.getByTestId('menu-pr-now')).toHaveCount(0)
  await page.keyboard.press('Escape')
  await page.getByTestId('tab-conversation').click()
  await expect(offer()).toHaveAttribute('title', LINE)
  await page.getByTestId('tab-behaviour').click()
  await shot('offered')

  // One click, no modal, no second question.
  await offer().click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(page.getByTestId('next-says')).toHaveText('Opening the pull request. Nothing needed from you.', { timeout: 5_000 })
  await expect(page.getByTestId('next-says')).toHaveText('The pull request is open.', { timeout: 10_000 })
  await expect(page.getByTestId('next-note')).toHaveText('Reviews still running; what they find shows here.')
  await expect(page.getByTestId('primary')).toHaveText('Open the pull request')
  // The stepper went forward: In review now, the stages it passed over skipped, never back.
  const step = (id: string) => page.getByTestId('step').and(page.locator(`[data-step="${id}"]`))
  await expect(step('in_review')).toHaveAttribute('data-status', 'now')
  await expect(step('discussion')).toHaveAttribute('data-status', 'skipped')
  await expect(step('planning')).toHaveAttribute('data-status', 'done')
  // Nothing it passed over asks for the person, and it is not offered again.
  await expect(offer()).toHaveCount(0)
  await shot('opened')
  await size(760, 860)
  await page.waitForTimeout(300)
  await shot('opened-narrow')
  await size(1280, 860)
})
