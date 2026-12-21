// Up to date with main, where Flow's resolution deletes a file or stops (design.md section 36), on the demo data's
// stand-in engine (src/main/fixtures-base.ts). While Flow resolves, the card says which step it is at. Main deleted a
// file the change edited: Flow deletes it too, and the update waits with that file listed first and why. A resolution
// Flow won't take by itself stops the update, but what it resolved is kept: the card says why it stopped and shows
// each file's reasons, with Use it (it then waits for Push like any update), Resolve again and Discard. Views go to
// docs/ux/update-base-removed-*.png and update-base-stopped-*.png in light and dark.
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeApp } from '../helpers/close-app.mts'

const root = join(import.meta.dirname, '..', '..')
const shots = join(root, 'docs', 'ux')
const PLAN = { 'report-timezones': 'removed', 'members-csv': 'refused', 'average-empty-lists': 'refused' }
let app: ElectronApplication
let page: Page
let userData: string

test.beforeAll(async () => {
  userData = mkdtempSync(join(tmpdir(), 'flow-app-update-base-kept-'))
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
const note = () => page.getByTestId('base-note')

async function open(title: string) {
  await page.getByTestId('nav-build').click()
  await page.getByTestId('tile').filter({ hasText: title }).locator('.tile-title').click()
  await expect(page.getByTestId('head-row')).toBeVisible()
}

test('main deleted a file the change edited: the card says Flow is resolving, then lists the deleted file first with why', async () => {
  await open('Show reports in the viewer’s timezone')
  await expect(line()).toHaveAttribute('data-state', 'conflicts')
  await page.getByTestId('base-line-act').click()
  // While it works, the card says so: the update runs, and its step is resolving the conflicts.
  await expect(line()).toHaveAttribute('data-state', 'running', { timeout: 5_000 })
  await expect(page.getByTestId('next')).toContainText('Bringing in the base branch')
  await expect(page.getByTestId('next')).toContainText('2 of 3: resolve the conflicts')
  // It reaches the person's stop instead of failing, and what Flow deleted is said before anything is opened.
  await expect(line()).toHaveAttribute('data-state', 'waiting', { timeout: 10_000 })
  await expect(page.getByTestId('base-line-text')).toHaveText('Flow resolved 2 conflicts with main')
  await expect(page.getByTestId('next')).toContainText('Flow resolved 2 conflicts with main. Flow deleted 1 file')
  await page.getByTestId('next').getByRole('button', { name: 'Review the update' }).click()
  await expect(sheet()).toBeVisible()
  const look = sheet().getByTestId('base-look')
  await expect(look).toContainText('Flow deleted 1 file. Read this first.')
  const item = look.getByTestId('base-look-item')
  await expect(item).toHaveCount(1)
  await expect(item).toContainText('src/reports/LegacyReport.tsx · deleted')
  await expect(item).toContainText('Deleted with the old report page main removed; the timezone’s short name it showed is in src/reports/ReportRow.tsx.')
  // Listed first: above every file Flow resolved.
  const files = sheet().getByTestId('base-file')
  await expect(files).toHaveCount(2)
  expect((await look.boundingBox())!.y).toBeLessThan((await files.first().boundingBox())!.y)
  await expect(files.nth(1).getByTestId('base-file-deleted')).toBeVisible()
  await expect(files.nth(1)).toContainText('Main removed the old report page.')
  await expect(files.nth(1).getByTestId('base-file-kept')).toContainText('Deleted: nothing opens the old page any more')
  await expect(files.first().getByTestId('base-file-deleted')).toHaveCount(0)
  await shot('removed')
  await sheet().getByTestId('base-push').click()
  await expect(sheet()).toHaveCount(0)
  await expect(line()).toHaveAttribute('data-state', 'current', { timeout: 5_000 })
})

test('a resolution Flow won’t take by itself: the update stops, says why, and what it resolved is kept to use', async () => {
  await open('Export members as CSV')
  await page.getByTestId('base-line-act').click()
  await expect(line()).toHaveAttribute('data-state', 'running', { timeout: 5_000 })
  // It stops: the conflicts are still there to resolve, and the line says why once, with what Flow resolved behind it.
  await expect(note()).toContainText("The last update stopped: Flow's resolution deleted src/reports/ReportRow.tsx, which the change and main both still have", { timeout: 10_000 })
  await expect(line()).toHaveAttribute('data-state', 'conflicts')
  await expect(page.getByTestId('base-line-act')).toHaveText('Resolve')
  await expect(page.getByTestId('next')).toContainText('The update from main stopped. Flow deleted 1 file')
  await note().getByTestId('base-note-open').click()
  await expect(sheet()).toContainText('The update from main stopped')
  await expect(sheet().getByTestId('base-stop-reason')).toContainText("Flow doesn't delete the change's work by itself.")
  await expect(sheet().getByTestId('base-sheet-lead')).toContainText('The branch is as it was before the update, and what Flow resolved is kept. Read it, then use it or discard it.')
  await expect(sheet().getByTestId('base-look-item')).toContainText('src/reports/ReportRow.tsx · deleted')
  const files = sheet().getByTestId('base-file')
  await expect(files).toHaveCount(2)
  await expect(files.first().getByTestId('base-file-kept')).toHaveText('The shared helper with the week number, called with the viewer’s timezone.')
  await expect(sheet().getByTestId('base-accept')).toHaveText('Use it')
  await expect(sheet().getByTestId('base-again')).toHaveText('Resolve again')
  await expect(sheet().getByTestId('base-undo')).toHaveText('Discard')
  await expect(sheet().getByTestId('base-push')).toHaveCount(0)
  await shot('stopped')
  // Use it: what was kept goes on the branch, and waits for the person like any update Flow resolved.
  await sheet().getByTestId('base-accept').click()
  await expect(sheet()).toHaveCount(0)
  await expect(line()).toHaveAttribute('data-state', 'running', { timeout: 5_000 })
  await expect(line()).toHaveAttribute('data-state', 'waiting', { timeout: 10_000 })
  await expect(note()).toHaveCount(0)
  await page.getByTestId('base-line-act').click()
  await expect(sheet().getByTestId('base-look')).toContainText('Flow deleted 1 file. Read this first.')
  await expect(sheet().getByTestId('base-push')).toBeVisible()
  await expect(sheet().getByTestId('base-accept')).toHaveCount(0)
  await sheet().getByTestId('base-push').click()
  await expect(line()).toHaveAttribute('data-state', 'current', { timeout: 5_000 })
})

test('Discard asks once, then only what Flow kept goes; Resolve is offered as before', async () => {
  await open('Make average handle empty lists')
  await page.getByTestId('base-line-act').click()
  await expect(note()).toContainText('The last update stopped', { timeout: 10_000 })
  await note().getByTestId('base-note-open').click()
  await sheet().getByTestId('base-undo').click()
  const confirm = page.getByTestId('confirm-base-undo')
  await expect(confirm).toContainText('The branch is already as it was before the update. Only what Flow kept from it goes.')
  await confirm.getByRole('button', { name: 'Discard' }).click()
  await expect(sheet()).toHaveCount(0)
  await expect(note()).toHaveCount(0, { timeout: 5_000 })
  await expect(line()).toHaveAttribute('data-state', 'conflicts')
  await expect(page.getByTestId('base-line-act')).toHaveText('Resolve')
  await expect(page.getByTestId('toast')).toHaveCount(0)
})
