// An opened behaviour is its own view (design.md section 17; ui/tab-view.tsx): its detail takes the whole Behaviour
// tab, on a review and on a change alike. Whatever the card renders above the page (the author's words, in full; the
// line that says a round is running) belongs to the page and is not shown above the detail, whose header (the way
// back and the title) starts right under the tab bar. Back returns to the page where it was scrolled, as it was; the
// arrow keys still move between behaviours. On the evidence page's demo review ("Search your orders" in acme's shop,
// FLOW_APP_DEMO_SHOP) while a later round runs, and on a change (FLOW_APP_DEMO_CLI).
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
  userData = mkdtempSync(join(tmpdir(), 'flow-app-item-view-'))
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ repos: ['/fixture/repo'] }))
  app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root], cwd: root,
    env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '20', FLOW_APP_DEMO_SHOP: '1', FLOW_APP_DEMO_CLI: '1' } as Record<string, string>
  })
  page = await app.firstWindow()
  page.on('pageerror', (e) => console.log('pageerror:', (e.stack ?? e.message).slice(0, 1500)))
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1200, 860))
  await page.setViewportSize({ width: 1200, height: 860 })
  await expect(page.getByTestId('board')).toBeVisible({ timeout: 15_000 })
})

test.afterAll(async () => {
  await closeApp(app)
  rmSync(userData, { recursive: true, force: true })
})

const view = () => page.getByTestId('evidence-page')
const pane = () => page.getByTestId('item-pane')
const says = () => page.getByTestId('author-says')
const updating = () => page.getByTestId('run-gate-updating')
const scrollTop = () => page.evaluate(() => document.querySelector<HTMLElement>('.content')!.scrollTop)

/** What shows in the tab, top down: each of the tab's own blocks that takes room, by what it is. */
const shown = () => page.getByTestId('tab-view').evaluate((el) => [...el.children].filter((c) => (c as HTMLElement).getClientRects().length > 0)
  .map((c) => (c.querySelector('[data-testid="item-pane"]') ? 'item' : c.getAttribute('data-testid') ?? c.querySelector('[data-testid]')?.getAttribute('data-testid') ?? c.tagName)))

/** How far under the tab bar the detail's header starts, in px. */
const underTabs = async () => {
  const tabs = (await page.locator('.tabs').boundingBox())!
  const back = (await pane().getByTestId('item-back').boundingBox())!
  return back.y - (tabs.y + tabs.height)
}

async function settled() {
  await view().evaluate(async (el) => {
    for (const img of el.querySelectorAll('img')) {
      img.loading = 'eager'
      if (!img.complete) await new Promise((r) => ((img.onload = r), (img.onerror = r)))
    }
  })
}

test('on a review, an opened behaviour takes the whole tab: nothing of the list above it, and Back finds the list where it was', async () => {
  await page.getByTestId('nav-review').click()
  await page.getByTestId('tile').filter({ hasText: 'Search your orders' }).locator('.tile-title').click()
  await expect(page.getByTestId('change-title')).toBeVisible()
  // A later round runs: the last round's page stays, under the line that says so.
  await app.evaluate(() => {
    const f = (globalThis as unknown as { __flowFixtures: { cards: Map<string, { title: string; busy?: string | null }> } }).__flowFixtures
    ;[...f.cards.values()].find((c) => c.title === 'Search your orders')!.busy = 'followup'
  })
  await page.getByTestId('tab-read').click()
  await expect(updating()).toContainText('Reviewing the new commits.', { timeout: 10_000 })
  await expect(view()).toBeVisible()
  // The author's description, in full.
  await says().getByTestId('author-words-toggle').click()
  await expect(says().locator('[data-folded]')).toHaveAttribute('data-folded', 'false')
  await expect(says()).toContainText('The search keeps its word when you come back')
  await settled()
  expect(await shown()).toEqual(['author-says', 'run-gate-updating', 'read'])

  // The list, scrolled down to a row.
  const row = view().locator('[data-testid="page-item"]').nth(3)
  const key = (await row.getAttribute('data-key'))!
  await row.evaluate((el) => el.scrollIntoView({ block: 'center' }))
  const was = await scrollTop()
  expect(was).toBeGreaterThan(100)
  await row.click()

  // Only the behaviour under the tabs: its header right under the tab bar, then its evidence.
  await expect(pane().getByTestId('item-pane-body')).toHaveAttribute('data-item', key)
  await expect(says()).toBeHidden()
  await expect(updating()).toBeHidden()
  expect(await shown()).toEqual(['item'])
  expect((await page.getByTestId('tab-view').innerText()).trimStart()).toMatch(/^Behaviour\n/)
  await expect(pane().getByTestId('item-back')).toBeInViewport()
  await expect(pane().getByTestId('item-pane-title')).toBeInViewport()
  const gap = await underTabs()
  expect(gap).toBeGreaterThanOrEqual(0)
  expect(gap).toBeLessThan(40)

  // The arrow keys still move between behaviours, each from its top, still the whole tab.
  const sub = pane().getByTestId('item-pane-sub')
  const at = Number(/(\d+) of \d+/.exec((await sub.textContent()) ?? '')![1])
  await page.keyboard.press('ArrowDown')
  await expect(sub).toContainText(`${at + 1} of`)
  await expect(pane().getByTestId('item-back')).toBeInViewport()
  expect(await shown()).toEqual(['item'])
  await page.keyboard.press('ArrowUp')
  await expect(pane().getByTestId('item-pane-body')).toHaveAttribute('data-item', key)

  // Back: the list as it was left, at the same place, the author's words still open, the line still there.
  await page.evaluate(() => document.querySelector<HTMLElement>('.content')!.scrollBy(0, 120))
  await pane().getByTestId('item-back').click()
  await expect(pane()).toHaveCount(0)
  expect(Math.abs((await scrollTop()) - was)).toBeLessThanOrEqual(1)
  expect(await shown()).toEqual(['author-says', 'run-gate-updating', 'read'])
  await expect(says().locator('[data-folded]')).toHaveAttribute('data-folded', 'false')
  await expect(updating()).toBeVisible()
  await expect(view().locator(`[data-testid="page-item"][data-key="${key}"]`)).toHaveAttribute('data-open', 'true')
  await expect(view().locator(`[data-testid="page-item"][data-key="${key}"]`)).toBeInViewport()

  // Esc goes back the same way.
  await row.click()
  expect(await shown()).toEqual(['item'])
  await page.keyboard.press('Escape')
  await expect(pane()).toHaveCount(0)
  expect(Math.abs((await scrollTop()) - was)).toBeLessThanOrEqual(1)
  await page.getByTestId('back').click()
})

test('on a change, an opened behaviour takes the whole tab the same way', async () => {
  await page.getByTestId('nav-build').click()
  await page.getByTestId('tile').filter({ hasText: 'Export orders as JSON from the command line' }).locator('.tile-title').click()
  await expect(page.getByTestId('change-title')).toBeVisible()
  await page.getByTestId('tab-behaviour').click()
  await expect(view()).toBeVisible()
  const row = view().locator('[data-testid="page-item"]').first()
  const key = (await row.getAttribute('data-key'))!
  await row.click()
  await expect(pane().getByTestId('item-pane-body')).toHaveAttribute('data-item', key)
  expect(await shown()).toEqual(['item'])
  expect((await page.getByTestId('tab-view').innerText()).trimStart()).toMatch(/^Behaviour\n/)
  const gap = await underTabs()
  expect(gap).toBeGreaterThanOrEqual(0)
  expect(gap).toBeLessThan(40)
  await pane().getByTestId('item-back').click()
  await expect(pane()).toHaveCount(0)
  await expect(view().locator(`[data-testid="page-item"][data-key="${key}"]`)).toHaveAttribute('data-open', 'true')
})
