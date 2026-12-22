// Why a test can't be replayed (design.md section 41, "In the app"; shared/replay.ts CANT_REPLAY): on the demo's
// "Export members as CSV", its test "An export that fails says so" was recorded but answers a dialog the page opened
// (src/main/fixtures-replay.ts, the engine's reason code cant_replay.dialog). Its detail on Behaviour says so in words
// where Replay would be, never only on hover, then what the person can do: Test again, the detail's own, beside it,
// which takes the click at once.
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
  userData = mkdtempSync(join(tmpdir(), 'flow-app-replay-cant-'))
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ repos: ['/fixture/repo'] }))
  app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root],
    cwd: root,
    env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '20',
      FLOW_APP_DEMO_REPLAY: 'manual' } as Record<string, string>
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

async function openTest(id: string) {
  await page.getByTestId('nav-build').click()
  await page.getByTestId('tile').filter({ hasText: 'Export members as CSV' }).locator('.tile-title').click()
  await page.getByTestId('tab-behaviour').click()
  await page.getByTestId('evidence-page').locator(`[data-testid="page-item"][data-key="scenario:${id}"]`).click()
  await expect(detail().getByTestId('item-pane-body')).toHaveAttribute('data-item', `scenario:${id}`)
}

test('while Flow can’t say whether a test can be replayed, its place says so, with Try again', async () => {
  await expect(page.getByTestId('tile').first()).toBeVisible()
  await app.evaluate(() => (globalThis as unknown as { flowDemoReplay: (op: string) => unknown }).flowDemoReplay('silent'))
  await openTest('T1')
  await expect(detail().getByTestId('replay-unread-why')).toHaveText('Couldn’t check whether this test can be replayed.')
  await app.evaluate(() => (globalThis as unknown as { flowDemoReplay: (op: string) => unknown }).flowDemoReplay('answers'))
  await detail().getByTestId('replay-retry').click()
  await expect(detail().getByTestId('replay')).toHaveText('Replay it')
  await expect(detail().getByTestId('replay-unread')).toHaveCount(0)
  await page.getByTestId('item-back').click()
})

test('a test that can’t be replayed says why on its detail, in words, and what to do: Test again, beside it', async () => {
  await openTest('T2')
  const cant = detail().getByTestId('replay-cant')
  // The engine's reason, in plain words on the page, then what the person can do.
  await expect(cant).toHaveAttribute('data-reason', 'cant_replay.dialog')
  await expect(cant.getByTestId('replay-cant-why')).toHaveText('Can’t replay this test: it answers a dialog the page opened.')
  await expect(cant.getByTestId('replay-cant-then')).toHaveText('Test again records it anew, avoiding that where the test allows.')
  expect(await cant.getAttribute('title')).toBeNull()
  await expect(detail().getByTestId('replay')).toHaveCount(0)
  // Its fix is the detail's own Test again, beside it, not a second one; the click is taken at once.
  const again = detail().getByTestId('pane-actions').getByTestId('test-again')
  await expect(again).toHaveCount(1)
  await expect(cant.getByTestId('test-again')).toHaveCount(0)
  await again.click()
  await expect(detail().getByTestId('retesting').or(detail().getByTestId('retest-queued'))).toBeVisible()
})

test('a test that can be replayed has Replay it, and its recording first', async () => {
  await page.getByTestId('item-back').click()
  await openTest('T1')
  await expect(detail().getByTestId('replay')).toHaveText('Replay it')
  await expect(detail().getByTestId('replay-cant')).toHaveCount(0)
  await expect(detail().getByTestId('pane-video-video')).toBeVisible()
})
