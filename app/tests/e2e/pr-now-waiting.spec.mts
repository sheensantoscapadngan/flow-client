// A pull request that waits its turn (design.md section 43, "A wait is not a step"), on the demo data's stand-in engine
// (src/main/fixtures-prnow.ts, FLOW_APP_DEMO_PR_NOW=waiting): Open the PR now while the run re-reviews a round of fixes
// and an edit is made in the chat. The card goes on showing both, with how many of the reviews are done; the pull
// request is one quiet line, what it waits for and Cancel, with no step and no clock. Once the edit ends its own steps
// show, timed from then, and the run keeps a line. Views go to docs/ux/pr-now-waiting-*.png.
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
  userData = mkdtempSync(join(tmpdir(), 'flow-app-pr-now-waiting-'))
  app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root],
    cwd: root,
    env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '1',
      FLOW_APP_DEMO_PR_NOW: 'waiting' } as Record<string, string>
  })
  await app.evaluate(({ shell }) => {
    shell.openExternal = async () => {}
  })
  page = await app.firstWindow()
  page.on('pageerror', (e) => console.log('pageerror:', (e.stack ?? e.message).slice(0, 1500)))
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1280, 860))
  await page.setViewportSize({ width: 1280, height: 860 })
})

test.afterAll(async () => {
  await closeApp(app)
  rmSync(userData, { recursive: true, force: true })
})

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

const next = () => page.getByTestId('next')
const says = () => page.getByTestId('next-says')
const offer = () => next().getByTestId('pr-now')
const waits = () => next().getByTestId('work-waiting')
const rows = () => next().getByTestId('work-entry')
// The card is in Discussion: its run re-checks the edits made there.
const RUNS = 'Re-checking your edits. Nothing needed from you.'
const WAITS = 'Opening the pull request · Waiting for edits to finish (about 4 min)'

test('while an edit holds the code, the fixes and reviews stay in sight and the pull request is one line that waits', async () => {
  await page.getByTestId('nav-build').click()
  await page.getByTestId('tile').filter({ hasText: 'Export orders as CSV' }).locator('.tile-title').click()
  await page.getByTestId('tab-behaviour').click()
  await expect(says()).toHaveText(RUNS)

  await offer().click()
  await expect(waits()).toContainText(WAITS)
  await expect(waits()).toHaveCount(1)
  // What goes on is still the sentence and its progress: the round of fixes, and how many of its reviews are done.
  await expect(says()).toHaveText(RUNS)
  await expect(next().getByTestId('progress-line')).toContainText('Fixing what the reviews found, round 2: re-reviewing 3 fixes · 6 of 10 reviews done')
  await expect(rows()).toHaveText([/^Making edits in the chat$/])
  // Nothing of the pull request's own shows before it starts: no step, and no clock on its line.
  await expect(next()).not.toContainText('Write the PR description')
  await expect(next()).not.toContainText(/1 of 3/)
  await expect(next().getByTestId('progress-clock')).toHaveCount(1)
  await expect(waits()).not.toContainText(/\d:\d\d/)
  await expect(page.getByTestId('starting-line')).toHaveCount(0)
  await expect(offer()).toHaveCount(0)
  await shot('waiting')
})

test('Cancel takes it back while it waits, and it can be asked for again', async () => {
  await waits().getByTestId('work-cancel-waiting').click()
  await expect(waits()).toHaveCount(0)
  await expect(says()).toHaveText(RUNS)
  await offer().click()
  await expect(waits()).toContainText(WAITS)
})

test('once the edit ends its own steps show, from zero, and the run keeps a line with its reviews', async () => {
  await app.evaluate(() => (globalThis as unknown as { __flowPrNowEditEnds: () => void }).__flowPrNowEditEnds())
  await expect(says()).toHaveText('Opening the pull request. Nothing needed from you.')
  await expect(next().getByTestId('progress-line')).toContainText('1 of 3: write the PR description')
  await expect(next().getByTestId('progress-clock')).toHaveText(/^0:0\d$/)
  await expect(waits()).toHaveCount(0)
  await expect(rows()).toHaveCount(1)
  await expect(rows()).toContainText('Fixing what the reviews found · 6 of 10 reviews done')
  await expect(says()).toHaveText('The pull request is open.', { timeout: 15_000 })
})
