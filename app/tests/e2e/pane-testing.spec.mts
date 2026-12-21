// The browser pane while Flow tests, and while it only looks as if it does (design.md section 16): a test stage left
// saying "running" by a pass whose process is gone shows the person's own view, never "Flow is trying it"; a pass
// that really runs says which scenario it is on, with Stop, and says so when it has no page open yet. On the demo
// data, with the card's status changed on its way to the window; Flow's browser is a throwaway headless Chrome.
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeApp } from '../helpers/close-app.mts'
import { findChrome, launchChrome, type TestChrome } from '../helpers/chrome.mts'

const root = join(import.meta.dirname, '..', '..')
let app: ElectronApplication
let page: Page
let userData: string
let chrome: TestChrome | null = null
const chromeExe = findChrome()

type Mode = 'dead' | 'testing'

/** What the card's status says from now on: a test stage saved as running with nothing alive behind it (`dead`), or a
 * test pass that runs (`testing`). */
async function say(mode: Mode) {
  await app.evaluate(({ ipcMain }, mode) => {
    const g = globalThis as unknown as { paneMode?: string; panePatched?: boolean; stopAsked?: string[] }
    g.paneMode = mode
    if (g.panePatched) return
    g.panePatched = true
    g.stopAsked = []
    const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...a: unknown[]) => Promise<unknown>> })._invokeHandlers
    const task = handlers.get('task')!
    const items = [
      { id: 'T1', name: 'Export every member', state: 'pass' },
      { id: 'T2', name: 'A name with a comma stays in one column', state: 'trying' },
      { id: 'T3', name: 'An empty team exports only the header', state: 'waiting' }
    ]
    const working = { command: 'test', phase: 'test', step: 1, of: 2, label: 'Try it end to end', steps: ['Try it end to end', 'Write it up'],
      state: 'running', pid: 1, detail: { unit: 'scenarios', now: 'trying', listed: true, items } }
    // A poll answers {ok, value} (index.ts `polled`).
    handlers.set('task', async (...a: unknown[]) => {
      const r = (await task(...a)) as { ok: boolean; value?: Record<string, unknown> & { task?: { name?: string }; stages?: { name: string; status: string }[]; test?: Record<string, unknown> } }
      const s = r.value
      if (s?.task?.name !== 'members-csv') return r
      const stages = (s.stages ?? []).map((st) => (st.name === 'test' ? { ...st, status: 'running' } : st))
      if (g.paneMode === 'dead')
        return { ...r, value: { ...s, stages, running: [{ lock: 'chat', command: 'chat', pid: 7 }], entries: [], test: { ...s.test, status: 'running', running: null } } }
      return { ...r, value: { ...s, stages, running: [{ lock: 'run', command: 'test', pid: 1 }], working,
        entries: [{ id: 'w-test', what: { code: 'running.test' }, holds: { browser: 'tab' }, by: 'you', working }],
        test: { ...s.test, status: 'running', running: { only: null, progress: { T1: 'pass' } } } } }
    })
    // Stop is asked and never answered here: the pane says it is stopping from the click alone.
    handlers.set('stop-entry', async (_e: unknown, _name: unknown, entry: unknown) => {
      g.stopAsked!.push(String(entry))
      return new Promise(() => {})
    })
  }, mode)
}

test.beforeAll(async () => {
  userData = mkdtempSync(join(tmpdir(), 'flow-app-pane-testing-'))
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ repos: ['/fixture/repo'] }))
  // Flow's browser, up with no page open in it.
  if (chromeExe) chrome = await launchChrome(chromeExe, 'about:blank')
  app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root],
    cwd: root,
    env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '20',
      FLOW_APP_BROWSER_ENDPOINT: chrome?.endpoint ?? '' } as Record<string, string>
  })
  page = await app.firstWindow()
  await page.setViewportSize({ width: 1360, height: 880 })
})

test.afterAll(async () => {
  await closeApp(app)
  chrome?.close()
  rmSync(userData, { recursive: true, force: true })
})

test('a test stage left running with nothing alive: the pane is the person’s own, and nothing says Flow is testing', async () => {
  test.skip(!chrome, 'no Chrome on this Mac')
  await say('dead')
  await page.getByTestId('nav-build').click()
  await page.getByText('Export members as CSV').click()
  await page.keyboard.press('ControlOrMeta+b')
  const pane = page.getByTestId('browser-pane')
  await expect(pane).toHaveAttribute('data-state', 'running', { timeout: 15_000 })
  // Their own view of the app, with its address and no live view of Flow's browser over it.
  await expect(pane.getByTestId('browser-view')).toBeVisible()
  await expect(pane.getByTestId('address')).toHaveValue('/')
  // Long enough for the pane to have asked whether Flow's browser is open, had it thought a test ran.
  await page.waitForTimeout(4000)
  await expect(pane.getByTestId('claude-driving')).toHaveCount(0)
  await expect(pane.getByTestId('live-surface')).toHaveCount(0)
  await expect(pane.getByTestId('takeover')).toHaveCount(0)
  await expect(pane.getByTestId('stop-test')).toHaveCount(0)
  await expect(page.getByTestId('try-it-state')).not.toHaveText(/Flow is testing/)
})

test('a test that runs: the toolbar says the scenario it is on, with Stop, and says when no page is open yet', async () => {
  test.skip(!chrome, 'no Chrome on this Mac')
  await say('testing')
  const pane = page.getByTestId('browser-pane')
  await expect(pane.getByTestId('claude-driving')).toHaveText('Testing 2 of 3: A name with a comma stays in one column', { timeout: 15_000 })
  await expect(page.getByTestId('try-it-state')).toHaveText(/Flow is testing/)
  // Flow's browser has no page open yet: said in words, never a blank frame.
  await expect(pane.getByTestId('live-blank')).toContainText('Flow hasn’t opened a page yet')
  await expect(pane.getByTestId('live-frame')).toHaveCount(0)
  // Take over stays beside it, and Stop ends the pass: taken at once, said at once.
  await expect(pane.getByTestId('takeover')).toBeVisible()
  const stop = pane.getByTestId('stop-test')
  await expect(stop).toHaveText('Stop')
  await stop.click()
  await expect(pane.locator('[data-testid=stop-test][data-state=stopping]')).toHaveText('Stopping')
  expect(await app.evaluate(() => (globalThis as unknown as { stopAsked: string[] }).stopAsked)).toEqual(['w-test'])
  // The pass ends (its process is gone, the stage still says running): the person's own view is back.
  await say('dead')
  await expect(pane.getByTestId('claude-driving')).toHaveCount(0, { timeout: 15_000 })
  await expect(pane.getByTestId('browser-view')).toBeVisible()
})
