// The browser pane has no Mocks section, as it is not needed there (2026-12-14), even with a stack whose
// stand-ins caught things (FLOW_APP_DEMO_MOCKS=1: Mailpit with two emails, an HTTP mock of a payments API, and AWS):
// what the app's own stand-ins catch is a page like any other, and Claude reads them behind the scenes. A job's
// Try it pane still lists what it made (tryit.spec).
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeApp } from '../helpers/close-app.mts'

const root = join(import.meta.dirname, '..', '..')
let app: ElectronApplication
let page: Page
let userData: string

test.beforeAll(async () => {
  userData = mkdtempSync(join(tmpdir(), 'flow-app-mocks-'))
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ repos: ['/fixture/repo'] }))
  app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root],
    cwd: root,
    env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '20',
      FLOW_APP_DEMO_SPEED: '3', FLOW_APP_DEMO_MOCKS: '1' } as Record<string, string>
  })
  page = await app.firstWindow()
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.evaluate(() => localStorage.clear())
})

test.afterAll(async () => {
  await closeApp(app)
  rmSync(userData, { recursive: true, force: true })
})



const pane = () => page.getByTestId('browser-pane')

test('once the app runs, the pane offers no Mocks, though the stack has stand-ins', async () => {
  await page.getByTestId('nav-build').click()
  await page.getByText('Export members as CSV', { exact: true }).first().click()
  await expect(page.getByTestId('try-it-header')).toBeVisible()
  if ((await page.getByTestId('try-it-header').getAttribute('aria-pressed')) !== 'true') await page.getByTestId('try-it-header').click()
  await expect(pane().getByTestId('start-app').or(pane().getByTestId('browser-view')).first()).toBeVisible({ timeout: 15_000 })
  if (await pane().getByTestId('start-app').isVisible()) await pane().getByTestId('start-app').click()
  await expect(pane()).toHaveAttribute('data-state', 'running', { timeout: 15_000 })
  await expect(pane().getByTestId('browser-view').first()).toBeVisible()
  await expect(pane().getByTestId('mocks-button')).toHaveCount(0)
  await expect(pane()).not.toContainText('Mocks')
})
