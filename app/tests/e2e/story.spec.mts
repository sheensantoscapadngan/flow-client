// The Behaviour tab tells what the change does, never what the last test pass ran (design.md section 19, "The story of
// the change"). The demo review "Search your orders" in acme's shop along one change's story (FLOW_APP_DEMO_STORY, the
// page as the engine builds it at each step): a first pass showed the page and the API working; a commit changed the
// page's files and a retest reran only the API's tests; then the page's tests ran again and a commit took one
// behaviour's code out of the PR. The rows are the same at every step: only the proof under them changes. A row whose
// code changed since it was last seen says so in one line and comes first; what left the PR is one closed line.
// Views: docs/ux/story-changed-*.png (the marks), docs/ux/story-gone-*.png (the closed line, opened).
import { _electron as electron, expect, test, type ElectronApplication, type Locator, type Page } from '@playwright/test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeApp } from '../helpers/close-app.mts'
import { screenshot } from '../helpers/screenshot.mts'

const root = join(import.meta.dirname, '..', '..')
const shots = join(root, 'docs', 'ux')
const MARK = 'Last seen working on a1b2c3d. Changed since.'
const ROWS = ['scenario:T1', 'scenario:T2', 'scenario:T3', 'scenario:T4', 'scenario:T5', 'scenario:T6', 'copy:FC6', 'you:obs:1']
const STRIP = ['8 seen working', "1 doesn't work", '5 never seen running', 'nothing else changed (5 checks)']
let app: ElectronApplication
let page: Page
let userData: string

/** The app on "Search your orders" at one step of the story, its Behaviour tab open. */
async function openAt(step: string) {
  userData = mkdtempSync(join(tmpdir(), 'flow-app-story-'))
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ repos: ['/fixture/repo'] }))
  app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root],
    cwd: root,
    env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '20', FLOW_APP_DEMO_SHOP: '1',
      FLOW_APP_DEMO_STORY: step } as Record<string, string>
  })
  page = await app.firstWindow()
  page.on('pageerror', (e) => console.log('pageerror:', (e.stack ?? e.message).slice(0, 1500)))
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1200, 860))
  await page.setViewportSize({ width: 1200, height: 860 })
  await page.getByTestId('nav-review').click()
  await page.getByTestId('tile').filter({ hasText: 'Search your orders' }).locator('.tile-title').click()
  await page.getByTestId('tab-read').click()
  await expect(view()).toBeVisible()
}

test.afterEach(async () => {
  await closeApp(app)
  rmSync(userData, { recursive: true, force: true })
})

/** The page as it is, in light and dark, with `at` scrolled into view. */
async function shot(name: string, at: Locator) {
  for (const t of ['light', 'dark'] as const) {
    await app.evaluate(({ nativeTheme }, x) => (nativeTheme.themeSource = x), t)
    await page.emulateMedia({ colorScheme: t })
    await page.waitForTimeout(250)
    await at.scrollIntoViewIfNeeded()
    await screenshot(page, join(shots, `${name}-${t}.png`))
  }
  await app.evaluate(({ nativeTheme }) => (nativeTheme.themeSource = 'light'))
  await page.emulateMedia({ colorScheme: 'light' })
}

const view = () => page.getByTestId('evidence-page')
const pane = () => page.getByTestId('item-pane')
const item = (key: string) => view().locator(`[data-testid="page-item"][data-key="${key}"]`)
const seenKeys = () => page.getByTestId('seen-grid').getByTestId('page-item').evaluateAll((els) => els.map((e) => e.getAttribute('data-key')))

test('after the first pass, every behaviour of the change is a row and none carries a mark', async () => {
  await openAt('first')
  await expect(page.getByTestId('strip-count')).toHaveText(STRIP)
  expect(await seenKeys()).toEqual(ROWS)
  await expect(view().getByTestId('item-older')).toHaveCount(0)
  await expect(view().getByTestId('gone')).toHaveCount(0)
  // What does not work is drawn before what was seen working.
  const [broken, seen] = await Promise.all([page.getByTestId('broken-list').boundingBox(), page.getByTestId('seen-grid').boundingBox()])
  expect(broken!.y).toBeLessThan(seen!.y)
})

test('a pass that reran only the API leaves the same rows, the page\'s ones marked changed since and first', async () => {
  await openAt('changed')
  // The same behaviours and the same counts: a pass changes the proof under a row, never which rows there are.
  await expect(page.getByTestId('strip-count')).toHaveText(STRIP)
  const keys = await seenKeys()
  expect([...keys].sort()).toEqual([...ROWS].sort())
  // The rows whose code changed since they were last seen come first, each with the one quiet mark.
  expect(keys.slice(0, 3)).toEqual(['scenario:T1', 'scenario:T2', 'scenario:T4'])
  for (const key of ['scenario:T1', 'scenario:T2', 'scenario:T4']) await expect(item(key).getByTestId('item-older')).toHaveText(MARK)
  // What the API's tests showed ran on this code: no mark.
  for (const key of ['scenario:T3', 'scenario:T5', 'scenario:T6', 'you:obs:1']) await expect(item(key).getByTestId('item-older')).toHaveCount(0)
  await expect(page.getByTestId('seen-grid').getByTestId('item-older')).toHaveCount(3)
  // The problem one of those tests showed was last seen on that commit too, and never says "working".
  await expect(page.getByTestId('broken-list').getByTestId('item-older')).toHaveText('Last seen on a1b2c3d. Changed since.')
  await shot('story-changed', page.getByTestId('seen-grid'))
  // Its proof is still under it, one click down: the pictures and the recording of the pass that saw it.
  await expect(item('scenario:T1').locator('img').first()).toBeVisible()
  await item('scenario:T1').click()
  await expect(pane().getByTestId('pane-older')).toHaveText(MARK)
  await expect(pane().getByTestId('pane-video')).toBeVisible()
  await expect(pane().locator('img').first()).toBeVisible()
  await page.keyboard.press('Escape')
})

test('a behaviour whose code left the PR is one closed line at the foot, with why and what was last seen', async () => {
  await openAt('gone')
  // Off the story and out of the counts; the page's rows ran again, so nothing carries a mark.
  await expect(page.getByTestId('strip-count')).toHaveText(['7 seen working', ...STRIP.slice(1)])
  expect(await seenKeys()).toEqual(ROWS.filter((k) => k !== 'scenario:T3'))
  await expect(view().getByTestId('item-older')).toHaveCount(0)
  // One closed line, after everything else.
  const gone = view().getByTestId('gone')
  await expect(gone.getByTestId('gone-toggle')).toContainText('1 no longer in this PR')
  await expect(gone.getByTestId('gone-list')).toHaveCount(0)
  const [line, seen] = await Promise.all([gone.boundingBox(), page.getByTestId('seen-grid').boundingBox()])
  expect(line!.y).toBeGreaterThan(seen!.y + seen!.height - 1)
  // It opens to each with why.
  await gone.getByTestId('gone-toggle').click()
  await expect(gone.getByTestId('page-item')).toHaveCount(1)
  await expect(gone.getByTestId('item-title')).toHaveText('Typed markup shows as text in the results heading')
  await expect(gone.getByTestId('gone-why')).toHaveText('The code it went through is no longer part of this change.')
  await shot('story-gone', gone)
  // Its proof was not erased: a click shows what was last seen of it.
  await gone.getByTestId('page-item').click()
  await expect(pane().getByTestId('pane-gone-why')).toHaveText('The code it went through is no longer part of this change.')
  await expect(pane().locator('img').first()).toBeVisible()
  await page.keyboard.press('Escape')
})
