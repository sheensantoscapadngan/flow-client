// A change on the engine's side reaches the open card (design.md section 29, "Push first, poll as the fallback"):
// pushed, within 300 ms, where this app's Flow has a feed (a `card` line laid over the status at once, a `stale` line
// read again); and where it has none, as on the demo data (an older Flow, or before the feed), by the card's own
// reads, within two seconds. Both on a busy card (FLOW_APP_DEMO_BUSY).
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeApp } from '../helpers/close-app.mts'

const root = join(import.meta.dirname, '..', '..')
const CARD = 'Make average handle empty lists'
let app: ElectronApplication
let page: Page
let userData: string

test.beforeEach(async () => {
  userData = mkdtempSync(join(tmpdir(), 'flow-app-push-'))
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ repos: ['/fixture/repo'] }))
  app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root], cwd: root,
    env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '20',
      FLOW_APP_DEMO_BUSY: '1' } as Record<string, string>
  })
  page = await app.firstWindow()
  await page.setViewportSize({ width: 1240, height: 900 })
})

test.afterEach(async () => {
  await closeApp(app)
  rmSync(userData, { recursive: true, force: true })
})

/** Opens the card, and keeps the name the app reads its status by. */
async function openCard(): Promise<string> {
  await app.evaluate(() => {
    const g = globalThis as { __flowNet?: Record<string, unknown>; __flowSeen?: string }
    g.__flowNet ??= {}
    g.__flowNet.task = { change: (v: unknown, name: unknown) => ((g.__flowSeen = String(name)), v) }
  })
  await page.getByTestId('nav-build').click()
  await page.getByTestId('tile').filter({ hasText: CARD }).locator('.tile-title').click()
  await expect(page.getByTestId('head-row')).toBeVisible()
  await expect.poll(() => app.evaluate(() => (globalThis as { __flowSeen?: string }).__flowSeen ?? null)).not.toBeNull()
  return app.evaluate(() => (globalThis as { __flowSeen?: string }).__flowSeen!)
}

test('without a feed, a change on the engine’s side shows within two seconds by the card’s own reads', async () => {
  await openCard()
  await expect(page.getByTestId('work-entry')).toHaveCount(2)
  // The engine's side changes: the write-up ends.
  await app.evaluate(() => {
    const g = globalThis as { __flowNet?: Record<string, unknown> }
    g.__flowNet!.task = { change: (v: { entries?: { id: string }[] }) => ({ ...v, entries: (v.entries ?? []).filter((e) => !e.id.endsWith('-writeup')) }) }
  })
  const at = Date.now()
  await expect(page.getByTestId('work-entry')).toHaveCount(1, { timeout: 2000 })
  console.log(`Seen by the card's reads in ${Date.now() - at} ms`)
})

test('with a feed, a pushed line shows within 300 ms', async () => {
  const name = await openCard()
  const feed = await page.evaluate(() => typeof (window as unknown as { flow?: { onCardPush?: unknown } }).flow?.onCardPush === 'function')
  test.skip(!feed, 'this build has no feed yet: the card polls (the test above)')
  await expect(page.getByTestId('work-entry')).toHaveCount(2)
  const at = Date.now()
  await app.evaluate(({ BrowserWindow }, key) => {
    for (const w of BrowserWindow.getAllWindows())
      w.webContents.send('card-push', { key, machine: null, line: { type: 'card', card: key, rev: 1_000_000, sections: { entries: [] } } })
  }, name)
  await expect(page.getByTestId('work-entry')).toHaveCount(0, { timeout: 300 })
  console.log(`Pushed and shown in ${Date.now() - at} ms`)
})
