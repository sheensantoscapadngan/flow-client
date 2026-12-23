// What Flow chose while building shows as soon as the simplicity check has let the build stand, while the reviews still
// run (design.md section 50): one quiet line on the Next panel opens Decisions at it, and each can be changed from
// there and from How it's built. Nothing waits on it: the panel still says nothing is needed. On demo data
// (fixtures-reviewing.ts, FLOW_APP_DEMO_REVIEWING), all invented. Saved in light and dark to docs/ux/flow-choices-*.png.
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
  userData = mkdtempSync(join(tmpdir(), 'flow-app-choices-'))
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ repos: ['/fixture/repo'] }))
  app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root], cwd: root,
    env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '20', FLOW_APP_DEMO_REVIEWING: '1' } as Record<string, string>
  })
  page = await app.firstWindow()
  page.on('pageerror', (e) => console.log('pageerror:', (e.stack ?? e.message).slice(0, 1500)))
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1280, 860))
  await page.setViewportSize({ width: 1280, height: 860 })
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
    await screenshot(page, join(shots, `flow-choices-${name}-${theme}.png`))
  }
  await app.evaluate(({ nativeTheme }) => (nativeTheme.themeSource = 'light'))
  await page.emulateMedia({ colorScheme: 'light' })
}

test('while the reviews run, a quiet line opens what Flow chose, and each can be changed', async () => {
  await page.getByTestId('nav-build').click()
  await page.getByTestId('tile').filter({ hasText: 'Rate limit the login endpoint' }).locator('.tile-title').click()
  const next = page.getByTestId('next')
  await expect(next).toHaveAttribute('data-state', 'running')
  await expect(next.getByTestId('next-says')).toContainText('Nothing needed from you')
  const note = next.getByTestId('next-note')
  await expect(note).toHaveText('Flow made 2 choices worth a second look')
  await note.click()
  const look = page.getByTestId('decisions-look')
  await expect(look.getByTestId('decision')).toHaveCount(2)
  await expect(look.getByTestId('decision-reason').first()).toHaveText('Flow chose this')
  for (const row of await look.getByTestId('decision').all()) await expect(row.getByTestId('decision-change')).toBeVisible()
  await expect(look.locator('[data-focused=true]')).toHaveCount(0, { timeout: 5_000 })
  await shoot('decisions')

  // On How it's built every one of them, those nobody would see too, with Ask and Change as anything there has.
  await page.getByTestId('tab-built').click()
  const rows = page.getByTestId('deviation')
  await expect(rows).toHaveCount(3)
  await expect(page.getByTestId('build-choices')).toHaveCount(0)
  await rows.first().hover()
  await expect(rows.first().getByTestId('change-this')).toBeVisible()
  await shoot('built')
})

test('kept, a choice leaves the line, and with none left the line goes', async () => {
  await page.getByTestId('tab-decisions').click()
  const look = page.getByTestId('decisions-look')
  await look.getByTestId('decision').first().getByTestId('decision-keep').click()
  await expect(page.getByTestId('next').getByTestId('next-note')).toHaveText(/^Flow made a choice worth a second look \(The page says how many minutes are left\)/)
  await look.getByTestId('decision').first().getByTestId('decision-keep').click()
  await expect(look).toHaveCount(0)
  await expect(page.getByTestId('next').getByTestId('next-note')).toHaveCount(0)
})
