// A test that passed only with a stand-in (design.md section 19) on demo data (FLOW_APP_DEMO_STANDIN, fixtures-step.ts):
// its row says both things together, what it passed with and that the real check waits; its detail has Your step, which
// asks for exactly what the real check needs (a sign-in on this computer, a project, a bucket); giving it runs that one
// test again, and the row is then an ordinary one. Views go to docs/ux/your-step-real-*.png, light and dark.
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeApp } from '../helpers/close-app.mts'
import { settle } from '../helpers/settle.mts'

const root = join(import.meta.dirname, '..', '..')
const shots = process.env.FLOW_APP_UX_SHOTS || join(root, 'docs', 'ux')
const SAYS = 'Passed with the Acme Cloud stand-in; the real check waits for setup'
let app: ElectronApplication
let page: Page
let userData: string

test.beforeAll(async () => {
  userData = mkdtempSync(join(tmpdir(), 'flow-app-real-'))
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ repos: ['/fixture/repo'] }))
  app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root], cwd: root,
    env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '20',
      FLOW_APP_DEMO_SPEED: '3', FLOW_APP_DEMO_STANDIN: 'members-csv' } as Record<string, string>
  })
  page = await app.firstWindow()
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1440, 900))
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.evaluate(() => localStorage.clear())
  mkdirSync(shots, { recursive: true })
})

test.afterAll(async () => {
  await closeApp(app)
  rmSync(userData, { recursive: true, force: true })
})

async function shot(name: string) {
  for (const theme of ['light', 'dark'] as const) {
    await app.evaluate(({ nativeTheme }, t) => (nativeTheme.themeSource = t), theme)
    await page.emulateMedia({ colorScheme: theme })
    await page.waitForFunction((dark) => matchMedia('(prefers-color-scheme: dark)').matches === dark, theme === 'dark')
    await settle(page)
    const png = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].capturePage()).toPNG().toString('base64'))
    writeFileSync(join(shots, `your-step-real-${name}-${theme}.png`), Buffer.from(png, 'base64'))
  }
  await app.evaluate(({ nativeTheme }) => (nativeTheme.themeSource = 'light'))
  await page.emulateMedia({ colorScheme: 'light' })
}

const line = () => page.getByTestId('evidence-page').locator('[data-testid="page-item"][data-key="scenario:T3"]')

test('from its row to what it needs, to that one test run again', async () => {
  await page.getByTestId('nav-build').click()
  await page.getByTestId('tile').filter({ hasText: 'Export members as CSV' }).locator('.tile-title').click()
  await expect(page.getByTestId('next-says')).toHaveText('A test passed with a stand-in for Acme Cloud; the real check waits on you.')
  await page.getByTestId('tab-behaviour').click()
  // One row, in sight without opening the group, and not among what was seen working.
  await expect(line()).toHaveCount(1)
  await expect(line().getByTestId('unseen-tag')).toHaveText(SAYS)
  await expect(page.getByTestId('seen-grid').locator('[data-key="scenario:T3"]')).toHaveCount(0)
  await line().scrollIntoViewIfNeeded()
  await shot('row')

  await line().click()
  const pane = page.getByTestId('item-pane')
  await expect(pane.getByTestId('your-step-why')).toHaveText('Flow isn’t signed in to Acme Cloud.')
  await expect(pane.getByTestId('pane-held').getByTestId('pane-case')).toHaveCount(2)
  await pane.getByTestId('your-step-unblock').click()
  await expect(pane.getByTestId('your-step-signin-command')).toHaveText('acme auth login')
  // Given with something still empty, it says so and nothing runs.
  await pane.getByTestId('your-step-access-give').click()
  await expect(pane.getByTestId('your-step-access-missing')).toBeVisible()
  await pane.locator('[data-testid="your-step-detail"][data-id="project"]').fill('shop-dev')
  await pane.locator('[data-testid="your-step-detail"][data-id="bucket"]').fill('exports')
  await expect(pane.getByTestId('your-step-access-missing')).toHaveCount(0)
  await shot('access')

  // Its command is typed in a terminal of this change that comes to the front, even with another one already up there;
  // never run: the prompt still holds it.
  await page.getByTestId('card-terminal-button').click()
  const panel = page.getByTestId('card-terminal-panel')
  const inFront = panel.locator('[data-testid=terminal][data-visible] .xterm-rows')
  await expect(panel.locator('.xterm-rows')).toHaveCount(1)
  await pane.getByTestId('your-step-signin-terminal').click()
  await expect(panel.locator('.xterm-rows')).toHaveCount(2)
  await expect(inFront).toHaveCount(1)
  await expect(inFront).toContainText('acme auth login')
  await expect(inFront).not.toContainText('not found')
  await page.getByTestId('card-terminal-button').click()
  await expect(panel).toHaveCount(0)

  // The one test runs again; once the real check ran, its row is an ordinary one.
  await pane.getByTestId('your-step-access-give').click()
  await expect(page.getByTestId('your-step')).toHaveCount(0, { timeout: 15_000 })
  const back = page.getByTestId('item-back')
  if (await back.count()) await back.click()
  await expect(page.getByTestId('unseen-tag').filter({ hasText: SAYS })).toHaveCount(0)
  await expect(page.getByTestId('seen-grid').locator('[data-key="scenario:T3"]')).toHaveCount(1)
})
