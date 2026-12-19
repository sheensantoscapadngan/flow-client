// Up to date with main (design.md section 36), on the demo data's stand-in engine (src/main/fixtures-base.ts): the
// quiet line by the PR says how the branch stands against main; Update brings a clean merge in by itself; Resolve
// has Flow resolve the conflicts and wait, with each file it resolved in plain words, its code behind Details, and
// Push or Undo; and asking in the chat offers the update in one click, or, while the last update waits for the person,
// Push it and Undo it in its place (never a refusal). Views go to docs/ux/update-base-*.png in light and dark.
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeApp } from '../helpers/close-app.mts'

const root = join(import.meta.dirname, '..', '..')
const shots = join(root, 'docs', 'ux')
const PLAN = { 'members-csv': 'behind', 'report-timezones': 'conflict', 'average-empty-lists': 'conflict' }
let app: ElectronApplication
let page: Page
let userData: string

test.beforeAll(async () => {
  userData = mkdtempSync(join(tmpdir(), 'flow-app-update-base-'))
  app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root],
    cwd: root,
    env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '4',
      FLOW_APP_DEMO_BASE: JSON.stringify(PLAN) } as Record<string, string>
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
    writeFileSync(join(shots, `update-base-${name}-${theme}.png`), Buffer.from(png, 'base64'))
  }
  await app.evaluate(({ nativeTheme }) => (nativeTheme.themeSource = 'light'))
  await page.emulateMedia({ colorScheme: 'light' })
}

const line = () => page.getByTestId('base-line')
const sheet = () => page.getByTestId('base-sheet')

async function open(title: string) {
  await page.getByTestId('nav-build').click()
  await page.getByTestId('tile').filter({ hasText: title }).locator('.tile-title').click()
  await expect(page.getByTestId('head-row')).toBeVisible()
}

test('behind main: the line says how far, and Update brings it in by itself', async () => {
  await open('Export members as CSV')
  await expect(line()).toHaveAttribute('data-state', 'behind')
  await expect(page.getByTestId('base-line-text')).toHaveText('3 commits behind main')
  await expect(page.getByTestId('base-line-act')).toHaveText('Update')
  await shot('behind')
  await page.getByTestId('base-line-act').click()
  // Flow works on it as on any run: the line and the Next panel say so, and there is nothing to answer.
  await expect(line()).toHaveAttribute('data-state', 'running', { timeout: 5_000 })
  await expect(page.getByTestId('base-line-text')).toHaveText('Bringing in main…')
  await expect(page.getByTestId('next')).toContainText('Bringing in the base branch')
  await expect(line()).toHaveAttribute('data-state', 'current', { timeout: 10_000 })
  await expect(page.getByTestId('base-line-text')).toHaveText('Up to date with main')
  await expect(page.getByTestId('base-line-act')).toHaveCount(0)
})

test('conflicts with main: Resolve, then what Flow kept for each file, with Details, waits for Push', async () => {
  await open('Show reports in the viewer’s timezone')
  await expect(line()).toHaveAttribute('data-state', 'conflicts')
  await expect(page.getByTestId('base-line-text')).toHaveText('Conflicts with main')
  await expect(page.getByTestId('base-line-act')).toHaveText('Resolve')
  // GitHub agrees, and the Next panel offers the same step before opening the PR.
  await expect(page.getByTestId('next')).toContainText('It has conflicts with its base branch.')
  await expect(page.getByTestId('next').getByRole('button', { name: 'Resolve the conflicts' })).toBeVisible()
  await shot('conflicts')
  await page.getByTestId('base-line-act').click()
  await expect(line()).toHaveAttribute('data-state', 'running', { timeout: 5_000 })
  await expect(line()).toHaveAttribute('data-state', 'waiting', { timeout: 10_000 })
  await expect(page.getByTestId('base-line-text')).toHaveText('Flow resolved 2 conflicts with main')
  // The Next panel says it too, and its button opens the same sheet.
  await expect(page.getByTestId('next')).toContainText('Flow resolved 2 conflicts with main')
  await page.getByTestId('next').getByRole('button', { name: 'Review the update' }).click()
  await expect(sheet()).toBeVisible()
  await expect(sheet()).toContainText('Nothing is pushed until you say so.')
  const files = sheet().getByTestId('base-file')
  await expect(files).toHaveCount(2)
  await expect(files.first()).toContainText('src/reports/format.ts')
  await expect(files.first()).toContainText('Formats each report time in the viewer’s timezone.')
  await expect(files.first().getByTestId('base-file-kept')).toHaveText('The shared helper with the week number, called with the viewer’s timezone.')
  // The code stays behind Details until asked for.
  await expect(sheet().getByTestId('base-file-diff')).toHaveCount(0)
  await files.first().getByTestId('base-file-details').click()
  await expect(files.first().getByTestId('base-file-diff')).toContainText('formatDate(at, { week: true, timeZone: viewer.timezone })')
  await shot('resolved')
  await sheet().getByTestId('base-push').click()
  await expect(sheet()).toHaveCount(0)
  await expect(line()).toHaveAttribute('data-state', 'current', { timeout: 5_000 })
  await expect(page.getByTestId('next')).not.toContainText('Flow resolved')
})

test('Undo asks once, then the branch is back as it was and the line offers Resolve again', async () => {
  await open('Make average handle empty lists')
  await page.getByTestId('base-line-act').click()
  await expect(line()).toHaveAttribute('data-state', 'waiting', { timeout: 10_000 })
  await page.getByTestId('base-line-act').click()
  await sheet().getByTestId('base-undo').click()
  const confirm = page.getByTestId('confirm-base-undo')
  await expect(confirm).toContainText('The branch goes back to where it was before Flow brought in main.')
  await confirm.getByRole('button', { name: 'Undo' }).click()
  await expect(sheet()).toHaveCount(0)
  await expect(line()).toHaveAttribute('data-state', 'conflicts', { timeout: 5_000 })
  await expect(page.getByTestId('base-line-act')).toHaveText('Resolve')
})

test('asked in the chat: Flow offers the update in one click', async () => {
  await open('Make average handle empty lists')
  await page.getByTestId('tab-conversation').click()
  await page.getByTestId('composer-input').fill('Can you update this against main?')
  await page.getByTestId('composer-input').press('Enter')
  const card = page.getByTestId('chat-proposal').filter({ has: page.getByTestId('update-base') })
  await expect(card).toBeVisible({ timeout: 15_000 })
  await expect(card).toContainText('Bring this change up to date with main?')
  await shot('chat')
  await card.getByTestId('update-base').click()
  await expect(card).toHaveCount(0)
  await expect(line()).toHaveAttribute('data-state', /running|waiting/, { timeout: 5_000 })
})

test('asked again while that update waits: Push it and Undo it in its place, never a refusal', async () => {
  await expect(line()).toHaveAttribute('data-state', 'waiting', { timeout: 10_000 })
  await page.getByTestId('composer-input').fill('Can you update this against main again?')
  await page.getByTestId('composer-input').press('Enter')
  const card = page.getByTestId('chat-proposal').filter({ has: page.getByTestId('update-base-waiting') })
  await expect(card).toBeVisible({ timeout: 15_000 })
  await expect(card.getByTestId('chat-proposal-main')).toHaveText('The last update from main is waiting for you')
  await expect(card.getByTestId('update-base-waiting')).toHaveText('Flow resolved 2 conflicts with main. Push it or undo it, then bring in main again if you need to.')
  await expect(card.getByTestId('update-base-push')).toHaveText(/^(Push|Keep) it$/)
  await expect(card.getByTestId('update-base')).toHaveCount(0)
  await shot('chat-waiting')
  // Undo it asks once, then the branch is back and Update is offered again, in the same place.
  await card.getByTestId('update-base-undo').click()
  await page.getByTestId('confirm-base-undo').getByRole('button', { name: 'Undo' }).click()
  await expect(line()).toHaveAttribute('data-state', 'conflicts', { timeout: 5_000 })
  const again = page.getByTestId('chat-proposal').filter({ has: page.getByTestId('update-base') })
  await expect(again).toContainText('Bring this change up to date with main?')
  await expect(page.getByTestId('toast')).toHaveCount(0)
})
