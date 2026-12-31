// What an earlier run of a test left stays until a later run made its own (design.md section 19): on the demo's "Export
// members as CSV", with FLOW_APP_DEMO_REPLAY_EARLIER=1, "An admin exports 2,400 members and gets the link" last ran in a
// terminal, which took no video, pictures or steps. Its detail shows the run's before, dated and as no proof of the
// last result; Replay says why the last run can't be played and offers that one, whose broken step marks nothing.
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
  userData = mkdtempSync(join(tmpdir(), 'flow-app-replay-earlier-'))
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ repos: ['/fixture/repo'] }))
  app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root],
    cwd: root,
    env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '20',
      FLOW_APP_DEMO_REPLAY: 'manual', FLOW_APP_DEMO_REPLAY_EARLIER: '1' } as Record<string, string>
  })
  page = await app.firstWindow()
  page.on('pageerror', (e) => console.log('pageerror:', (e.stack ?? e.message).slice(0, 1500)))
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1360, 860))
  await page.setViewportSize({ width: 1360, height: 860 })
})

test.afterAll(async () => {
  await closeApp(app)
  rmSync(userData, { recursive: true, force: true })
})

const detail = () => page.getByTestId('item-pane')
// The demo's earlier run is of Dec 10, 2026, and a day of another year than today's is said with its year.
const DAY = new Date().getFullYear() === 2026 ? 'Dec 10' : 'Dec 10, 2026'
const demo = (op: string) => app.evaluate((_e, o) => (globalThis as unknown as { flowDemoReplay: (op: string) => unknown }).flowDemoReplay(o), op)

test('the detail keeps the earlier run’s recording and pictures, as that run’s and under the last one’s', async () => {
  await page.getByTestId('nav-build').click()
  await page.getByTestId('tile').filter({ hasText: 'Export members as CSV' }).locator('.tile-title').click()
  await page.getByTestId('tab-behaviour').click()
  await page.getByTestId('evidence-page').locator('[data-testid="page-item"][data-key="scenario:T1"]').click()
  await expect(detail().getByTestId('item-pane-body')).toHaveAttribute('data-item', 'scenario:T1')
  const earlier = detail().getByTestId('pane-earlier')
  await expect(earlier).toHaveCount(1)
  await expect(earlier.getByTestId('earlier-title')).toHaveText(`From an earlier run, ${DAY}`)
  await expect(earlier.getByTestId('earlier-why')).toContainText('from before, and don’t prove its result.')
  await expect(earlier.getByTestId('earlier-video')).toBeVisible()
  // Nothing of it is where the last run's own proof shows.
  await expect(detail().getByTestId('pane-recordings')).toHaveCount(0)
  // Its pictures open in the viewer, saying whose they are.
  await earlier.getByTestId('earlier-shots').getByRole('button').first().click()
  await expect(page.getByTestId('viewer-caption')).toContainText(`From an earlier run, ${DAY}`)
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('media-viewer')).toHaveCount(0)
})

test('Replay says why the last run can’t be played, and plays the earlier one, which marks nothing when it breaks', async () => {
  const cant = detail().getByTestId('replay-cant')
  await expect(cant.getByTestId('replay-cant-why')).toHaveText('Can’t replay this test: its last run, in a terminal, recorded no steps.')
  await expect(cant.getByTestId('replay-cant-then')).toHaveText('Testing it again may record them.')
  await expect(detail().getByTestId('replay')).toHaveCount(0)
  const press = detail().getByTestId('replay-earlier')
  await expect(press).toHaveText(`Replay the run of ${DAY}`)
  await press.click()
  await expect(page.getByTestId('replay-toolbar')).toBeVisible()
  await expect(page.getByTestId('replay-left-out')).toHaveText(`This plays the test’s run of ${DAY}: its last run left no steps to replay.`)
  await demo('next')
  await demo('next')
  await demo('next')
  await expect(page.getByTestId('replay-steps').getByTestId('replay-step')).toHaveCount(5)
  await demo('break')
  await expect(page.getByTestId('replay-toolbar')).toHaveAttribute('data-why', 'broke')
  await expect(page.getByTestId('replay-note')).toContainText('These are an earlier run’s steps, so this doesn’t mark the test.')
  // Nothing asks the person to look at the test: only a replay of the last run's own steps does (replay.spec.mts).
  await expect(page.getByText('A replay couldn’t do a step')).toHaveCount(0)
  await expect(press).toHaveText(`Replay the run of ${DAY}`)
})
