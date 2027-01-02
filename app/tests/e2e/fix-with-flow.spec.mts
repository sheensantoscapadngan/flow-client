// Fix it with Flow (design.md section 13), on demo data (FLOW_APP_DEMO_NOT_STARTED, src/main/fixtures-repair.ts): the
// "Export members as CSV" card's app didn't start for the tests. Beside Try again, Fix it with Flow opens the repair
// conversation over the card, titled with what it fixes and quoting the stop; it starts at once (the click is the
// request), and the stand-in reads the log, fixes Flow's stack profile and rebuilds with the data kept, then says it
// is fixed. Try again closes the panel and runs the tests; the stop goes and the card carries on. Closing without Try
// again leaves the stop. Saved in light, dark and a narrow window to docs/ux/fix-with-flow-*.png.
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
  userData = mkdtempSync(join(tmpdir(), 'flow-app-fix-with-flow-'))
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ repos: ['/fixture/repo'] }))
  app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root],
    cwd: root,
    env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '6',
      FLOW_APP_DEMO_NOT_STARTED: 'members-csv' } as Record<string, string>
  })
  await app.evaluate(({ shell }) => {
    shell.openExternal = async () => {}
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
    await page.waitForTimeout(250)
    await screenshot(page, join(shots, `fix-with-flow-${name}-${theme}.png`))
  }
  await app.evaluate(({ nativeTheme }) => (nativeTheme.themeSource = 'light'))
  await page.emulateMedia({ colorScheme: 'light' })
}

async function size(width: number) {
  await app.evaluate(({ BrowserWindow }, w) => BrowserWindow.getAllWindows()[0].setContentSize(w, 860), width)
  await page.setViewportSize({ width, height: 860 })
  await page.waitForTimeout(300)
}

const panel = () => page.getByTestId('next')
const convo = () => page.getByTestId('inline-ask')
const SAYS = "It didn't start for the tests: web can't find date-fns, even after a rebuild."

test("Fix it with Flow on an app that didn't start: the conversation fixes it, Try again runs the tests, the card goes on", async () => {
  await page.getByTestId('nav-build').click()
  await page.getByTestId('tile').filter({ hasText: 'Export members as CSV' }).locator('.tile-title').click()
  await expect(page.getByTestId('change-title')).toHaveText('Export members as CSV')

  // The stop, with its own Try again and Fix it with Flow beside it.
  await expect(panel()).toHaveAttribute('data-state', 'needs_you')
  await expect(panel().getByTestId('next-says')).toHaveText(SAYS)
  await expect(panel().getByTestId('primary')).toHaveText('Try again')
  const fix = panel().getByTestId('fix-with-flow')
  await expect(fix).toHaveText('Fix it with Flow')
  await expect(fix).toHaveAttribute('data-stop', 'app_not_started')
  await shoot('stop')

  // The click is the request: the conversation starts from the stop, and the stand-in fixes it.
  await fix.click()
  await expect(convo()).toBeVisible()
  await expect(convo().getByTestId('inline-title')).toHaveText("Fixing: the app didn't start")
  await expect(convo().getByTestId('inline-quote')).toHaveText(SAYS)
  await expect(convo()).toContainText('Find out why this stopped, and fix what you can.')
  await expect(convo().getByTestId('repair-try-again')).toBeVisible({ timeout: 20_000 })
  await expect(convo()).toContainText('read 1 file, ran 2 commands, edited 1 file')
  await expect(convo().getByTestId('repair-line')).toHaveText('Fixed, Flow says. Try again runs the step that stopped.')
  await expect(convo()).toContainText('Nothing in your code or branch changed.')
  await expect(convo().getByTestId('repair-undo')).toBeVisible()
  await shoot('fixed')

  // A narrow window: the panel is a sheet at the bottom, its buttons stay inside it, nothing scrolls sideways.
  await size(760)
  await expect(convo()).toHaveAttribute('data-mode', 'sheet')
  const sheet = await convo().boundingBox()
  const again = await convo().getByTestId('repair-try-again').boundingBox()
  expect(sheet && again && again.x + again.width <= sheet.x + sheet.width + 1).toBe(true)
  // The stop's three buttons wrap inside the Next panel.
  const next = await panel().boundingBox()
  for (const id of ['fix-with-flow', 'primary']) {
    const b = await panel().getByTestId(id).boundingBox()
    expect(next && b && b.x >= next.x && b.x + b.width <= next.x + next.width + 1, id).toBe(true)
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
  await screenshot(page, join(shots, 'fix-with-flow-narrow-light.png'))
  await size(1200)

  // Closing it without Try again ends the conversation and leaves the card at its stop.
  await convo().getByTestId('inline-close').click()
  await expect(convo()).toHaveCount(0)
  await page.waitForTimeout(500)
  await expect(panel().getByTestId('next-says')).toHaveText(SAYS)
  await expect(panel().getByTestId('primary')).toHaveText('Try again')

  // Opened again, it is a new conversation (a new backup), which fixes it again.
  await panel().getByTestId('fix-with-flow').click()
  await expect(convo().getByTestId('repair-try-again')).toBeVisible({ timeout: 20_000 })

  // Nothing here is refused while Flow answers (design.md section 43): Try again clicked during a reply says it goes
  // when the reply ends, with Cancel; Cancel takes the click back. (The demo holds the reply a moment, `__flowNet`.)
  const holdReply = () => app.evaluate(() => {
    const g = globalThis as { __flowNet?: Record<string, { delay?: number; times?: number }> }
    g.__flowNet = { ...g.__flowNet, turn: { delay: 2500, times: 1 } }
  })
  const ask = async (text: string) => {
    await convo().locator('textarea').fill(text)
    await convo().locator('textarea').press('Enter')
  }
  await holdReply()
  await ask('Is anything else missing?')
  await expect(convo().getByTestId('repair-try-again')).toBeEnabled()
  await convo().getByTestId('repair-try-again').click()
  const waiting = convo().getByTestId('repair-waiting')
  await expect(waiting).toContainText('Try again: goes when Flow’s reply ends.')
  await waiting.getByTestId('repair-waiting-cancel').click()
  await expect(waiting).toHaveCount(0)
  // With another message waiting behind that reply, it goes when both are answered, never between them.
  await expect(convo().locator('[data-busy]').first()).toHaveAttribute('data-busy', 'false', { timeout: 10_000 })
  await holdReply()
  await ask('Does it start on Linux too?')
  await ask('And on a fresh clone?')
  await convo().getByTestId('repair-try-again').click()
  await expect(waiting).toContainText('Try again: goes when Flow’s reply ends.')
  await expect(convo().getByTestId('queued')).toHaveCount(1)
  await holdReply()
  await expect(convo().getByTestId('queued')).toHaveCount(0, { timeout: 10_000 })
  await expect(convo().getByTestId('user-message').last()).toContainText('And on a fresh clone?')
  await expect(waiting).toContainText('Try again: goes when Flow’s reply ends.')
  await waiting.getByTestId('repair-waiting-cancel').click()
  await expect(waiting).toHaveCount(0)
  await expect(convo().locator('[data-busy]').first()).toHaveAttribute('data-busy', 'false', { timeout: 10_000 })
  // Undo during a reply stops it first (undoing throws its work away), then puts the settings back.
  await holdReply()
  await ask('And the lockfile?')
  await expect(convo().getByTestId('repair-undo')).toBeEnabled()
  await convo().getByTestId('repair-undo').click()
  await expect(waiting).toContainText('Undo: stopping Flow’s reply first, then putting the settings back.')
  await waiting.getByTestId('repair-waiting-cancel').click()
  await expect(waiting).toHaveCount(0)
  await expect(convo().getByTestId('repair-undo')).toBeVisible()
  await expect(convo().getByTestId('repair-line')).toHaveText('Fixed, Flow says. Try again runs the step that stopped.', { timeout: 10_000 })

  // Try again: the panel closes and the conversation ends (its `done`, as closing does), the tests run; the stop goes
  // and the card carries on.
  await app.evaluate(({ ipcMain }) => {
    const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...a: unknown[]) => Promise<unknown>> })._invokeHandlers
    const done = handlers.get('done')!
    const g = globalThis as unknown as { repairEnded?: string[] }
    g.repairEnded = []
    handlers.set('done', (...a: unknown[]) => (g.repairEnded!.push(String(a[3])), done(...a)))
  })
  await convo().getByTestId('repair-try-again').click()
  await expect(convo()).toHaveCount(0)
  await expect.poll(() => app.evaluate(() => (globalThis as unknown as { repairEnded?: string[] }).repairEnded)).toEqual(['repair'])
  await expect(panel().getByTestId('next-says')).not.toHaveText(SAYS, { timeout: 15_000 })
  await expect(panel().getByTestId('fix-with-flow')).toHaveCount(0)
  await expect(panel()).not.toHaveAttribute('data-state', 'running', { timeout: 30_000 })
  await expect(panel().getByTestId('next-says')).not.toContainText("didn't start")
})
