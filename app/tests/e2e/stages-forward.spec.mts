// The stage strip only moves forward (design.md section 24): on the demo data (FLOW_APP_DEMO_FORWARD=1,
// src/main/fixtures-forward.ts), a change in Discussion whose edits are being re-checked stays in Discussion, on its
// page and on the board, with the re-check and its round in the Next panel and the progress line; a change whose
// build the simplicity check sent back says which attempt it is on, and why. Shots: docs/ux/stages-forward-*.png in
// light and dark, and a narrow window.
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeApp } from '../helpers/close-app.mts'

const root = join(import.meta.dirname, '..', '..')
const shots = join(root, 'docs', 'ux')
let app: ElectronApplication
let page: Page
let userData: string

test.beforeAll(async () => {
  userData = mkdtempSync(join(tmpdir(), 'flow-app-forward-'))
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ repos: ['/fixture/repo'] }))
  app = await electron.launch({ args: [process.env.FLOW_APP_E2E_APP || root], cwd: root,
    env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '4',
      FLOW_APP_DEMO_FORWARD: '1' } as Record<string, string> })
  page = await app.firstWindow()
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1280, 820))
  await page.setViewportSize({ width: 1280, height: 820 })
  await page.evaluate(() => localStorage.clear())
  mkdirSync(shots, { recursive: true })
})

test.afterAll(async () => {
  await closeApp(app)
  rmSync(userData, { recursive: true, force: true })
})

async function shot(name: string, narrow = false) {
  for (const theme of ['light', 'dark'] as const) {
    await app.evaluate(({ nativeTheme }, t) => (nativeTheme.themeSource = t), theme)
    await page.emulateMedia({ colorScheme: theme })
    await page.waitForTimeout(250)
    const png = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].capturePage()).toPNG().toString('base64'))
    writeFileSync(join(shots, `stages-forward-${name}-${theme}.png`), Buffer.from(png, 'base64'))
    if (narrow) break
  }
  await app.evaluate(({ nativeTheme }) => (nativeTheme.themeSource = 'light'))
  await page.emulateMedia({ colorScheme: 'light' })
}

const tile = (title: string) => page.getByTestId('tile').filter({ hasText: title })
const step = (id: string) => page.locator(`[data-testid=step][data-step=${id}]`)

test('the board: a change whose edits are being re-checked stays in Discussion', async () => {
  await page.getByTestId('nav-build').click()
  await expect(page.getByTestId('column-discussion').getByTestId('tile').filter({ hasText: 'Export members as CSV' })).toBeVisible()
  await expect(page.getByTestId('column-building').getByTestId('tile').filter({ hasText: 'Export members as CSV' })).toHaveCount(0)
  await expect(tile('Export members as CSV').getByTestId('tile-progress'))
    .toHaveAttribute('title', /^Re-checking your edits · Fixing what the reviews found, round 2: re-reviewing 3 fixes/)
})

test('the card: the strip stays in Discussion, and the re-check says its round inside it', async () => {
  await tile('Export members as CSV').click()
  await expect(step('discussion')).toHaveAttribute('data-status', 'now')
  await expect(step('building')).toHaveAttribute('data-status', 'done')
  await expect(page.getByTestId('next-says')).toHaveText('Re-checking your edits. Nothing needed from you.')
  const line = page.getByTestId('next').getByTestId('progress-line')
  // The round, what it is doing, the reviews inside it, and the time left against this round's own estimate: not
  // "longer than usual" though the step has run for 50 minutes.
  await expect(line).toHaveText(/^Fixing what the reviews found, round 2: re-reviewing 3 fixes · 2 of 4 reviews done · .+ · about \d+ min left$/)
  await line.click()
  await expect(page.getByTestId('progress-step').filter({ hasText: 'Fix what the reviews found · round 2' })).toHaveAttribute('data-state', 'current')
  await shot('recheck')
  await line.click()
})

test('another build attempt says which one, and why', async () => {
  await page.getByTestId('nav-build').click()
  await tile('Rate limit the login endpoint').click()
  await expect(step('building')).toHaveAttribute('data-status', 'now')
  await expect(page.getByTestId('next-says')).toHaveText('Building. Nothing needed from you.')
  await expect(page.getByTestId('next').getByTestId('progress-line'))
    .toHaveText(/^Attempt 3: the simplicity check asked for a simpler change · about \d+ min left$/)
  await shot('attempt')
})

test('a narrow window keeps the strip and the round line readable', async () => {
  await page.getByTestId('nav-build').click()
  await tile('Export members as CSV').click()
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(760, 820))
  await page.setViewportSize({ width: 760, height: 820 })
  await expect(step('discussion')).toHaveAttribute('data-status', 'now')
  await expect(page.getByTestId('next').getByTestId('progress-line')).toBeVisible()
  await shot('narrow', true)
})
