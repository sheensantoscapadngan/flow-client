// The Behaviour page of a change seen running in dozens of places (FLOW_APP_DEMO_MANY, main/fixtures-many.ts: 53 items,
// most of them terminal recordings, half with their Before beside them) is there at once and takes a click at once
// (design.md section 47, "A page of many is light"): its structure paints in the click's first frames, the main thread
// is never held (long tasks, measured in the renderer), only the frames near the part in view are drawn (ui/near.tsx),
// and no recording is read until one is played (a terminal at rest is its commands as text, CastPlayer.tsx). An item
// opened and closed comes back from memory: nothing read again, no frame drawn again, scrolled where it was. Another
// tab or another card and back: the page shows at once with nothing read again, as it was left, scrolled where it was
// with its groups open as they were, and an item's checklist with its "Show more" and its line open (ui/kept.ts).
// Before 0.5.9 the first open held the page for over a second on half these items and for over a minute on all of
// them, and each way back drew every recording again.
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeApp } from '../helpers/close-app.mts'
import { timeClick } from '../helpers/timing.mts'

const root = join(import.meta.dirname, '..', '..')
const CARD = 'Export orders in every format'
// A click's first frame, as tabs-speed.spec allows one on a busy test machine.
const FIRST = 150
// The main thread held, in all, from a click until the page is still.
const HELD = 300
let app: ElectronApplication
let page: Page
let userData: string

test.describe.configure({ mode: 'serial' })

test.beforeAll(async () => {
  userData = mkdtempSync(join(tmpdir(), 'flow-app-page-speed-'))
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ repos: ['/fixture/repo'] }))
  app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root], cwd: root,
    env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '20', FLOW_APP_DEMO_MANY: '1' } as Record<string, string>
  })
  page = await app.firstWindow()
  page.on('pageerror', (e) => console.log('pageerror:', (e.stack ?? e.message).slice(0, 1500)))
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1200, 900))
  await page.setViewportSize({ width: 1200, height: 900 })
  await expect(page.getByTestId('board')).toBeVisible({ timeout: 15_000 })
  // Every long task the renderer has, and every file of the card Flow is asked for.
  await page.evaluate(() => {
    const w = window as unknown as { __long: { start: number; ms: number }[] }
    w.__long = []
    new PerformanceObserver((l) => l.getEntries().forEach((e) => w.__long.push({ start: e.startTime, ms: e.duration }))).observe({ type: 'longtask', buffered: true })
  })
  await app.evaluate(() => {
    const g = globalThis as unknown as { __flowFixtures: { file: (name: string, path: string) => Promise<Response> }; __reads: string[] }
    g.__reads = []
    const file = g.__flowFixtures.file.bind(g.__flowFixtures)
    g.__flowFixtures.file = (name, path) => (name === 'shop-cli-many' && g.__reads.push(path), file(name, path))
  })
})

test.afterAll(async () => {
  await closeApp(app)
  rmSync(userData, { recursive: true, force: true })
})

const grid = () => page.getByTestId('seen-grid')
/** What a frame box holds once drawn (ui/near.tsx `Near`). */
const DRAWN = '[data-near="drawn"] > *'
const rows = () => grid().locator('[data-testid="page-item"]')
/** The files of the card read since the last call. */
const reads = () => app.evaluate(() => (globalThis as unknown as { __reads: string[] }).__reads.splice(0))
const now = () => page.evaluate(() => performance.now())
const scrollTop = () => page.evaluate(() => document.querySelector('.content')!.scrollTop)
/** The main thread held since `from` (ms, the renderer's clock), once the page has been still for a second. */
async function held(from: number): Promise<number> {
  await page.waitForTimeout(1000)
  return page.evaluate((from) => (window as unknown as { __long: { start: number; ms: number }[] }).__long
    .filter((t) => t.start + t.ms > from).reduce((a, t) => a + t.ms, 0), from)
}
/** The page's frame boxes (ui/near.tsx): drawn, all, and in view but not drawn yet. */
const boxes = () => page.getByTestId('page-list').evaluate((el) => ({
  drawn: el.querySelectorAll('[data-near="drawn"]').length,
  all: el.querySelectorAll('[data-near]').length,
  waiting: [...el.querySelectorAll('[data-near="waiting"]')].filter((b) => {
    const r = b.getBoundingClientRect()
    return r.bottom > 0 && r.top < innerHeight
  }).length
}))

async function openCard() {
  await page.getByTestId('nav-build').click()
  await page.getByTestId('tile').filter({ hasText: CARD }).locator('.tile-title').click()
  await expect(page.getByTestId('head-row')).toBeVisible()
}

test('the page of a change seen in dozens of places paints at once, takes a click at once, and draws only what is near', async () => {
  await reads()
  await openCard()
  await page.getByTestId('tab-conversation').click()
  const from = await now()
  const open = await timeClick(page, () => page.getByTestId('tab-behaviour').click(), '[data-testid="seen-grid"]')
  expect(open.ms, 'the page paints').not.toBeNull()
  expect(open.ms!).toBeLessThanOrEqual(FIRST)
  // A click while the frames near the part in view are still being drawn: its item shows at once.
  const item = await timeClick(page, () => page.locator('[data-testid="broken-list"] [data-testid="page-item"]').first().click(), '[data-testid="item-pane"]')
  expect(item.ms).not.toBeNull()
  expect(item.ms!).toBeLessThanOrEqual(FIRST)
  await page.getByTestId('item-back').click()
  await expect(grid()).toBeVisible()
  expect(await held(from), 'the main thread held (ms)').toBeLessThanOrEqual(HELD)
  // Only what is near is drawn, and no recording is read: the terminals are at rest.
  await expect.poll(async () => (await boxes()).waiting, { message: 'every frame in view drawn' }).toBe(0)
  const b = await boxes()
  expect(b.all).toBeGreaterThan(40)
  expect(b.drawn).toBeLessThan(b.all / 2)
  expect((await reads()).filter((p) => p.endsWith('.cast')), 'recordings read at rest').toEqual([])
})

test('an item opened and closed comes back from memory: nothing read or drawn again, scrolled where it was', async () => {
  await rows().nth(20).scrollIntoViewIfNeeded()
  await expect.poll(async () => (await boxes()).waiting).toBe(0)
  // Every frame drawn now (what a frame box holds, ui/near.tsx) is marked: the way back must find the same ones, with
  // none drawn again.
  await page.getByTestId('page-list').evaluate((el, drawn) => {
    for (const f of el.querySelectorAll(drawn)) (f as unknown as { __kept: boolean }).__kept = true
    const w = window as unknown as { __added: number }
    w.__added = 0
    new MutationObserver((list) => list.forEach((m) => m.addedNodes.forEach((n) => {
      if (n instanceof Element) w.__added += n.querySelectorAll(drawn).length + (n.matches(drawn) ? 1 : 0)
    }))).observe(el, { subtree: true, childList: true })
  }, DRAWN)
  const kept = await page.getByTestId('page-list').evaluate((el, drawn) => el.querySelectorAll(drawn).length, DRAWN)
  expect(kept).toBeGreaterThan(0)
  const top = await page.evaluate(() => document.querySelector('.content')!.scrollTop)
  expect(top).toBeGreaterThan(0)
  const from = await now()
  const open = await timeClick(page, () => rows().nth(20).click(), '[data-testid="item-pane"]')
  expect(open.ms!).toBeLessThanOrEqual(FIRST)
  // The item from its top, right under the tab bar, the bar in view.
  const bar = (await page.locator('.tabs').boundingBox())!
  const head = (await page.getByTestId('item-back').boundingBox())!
  expect(head.y - (bar.y + bar.height)).toBeGreaterThanOrEqual(0)
  expect(head.y - (bar.y + bar.height)).toBeLessThan(40)
  await page.waitForTimeout(500)
  await reads()
  const back = await timeClick(page, () => page.getByTestId('item-back').click(), '[data-testid="seen-grid"]')
  expect(back.ms).not.toBeNull()
  expect(back.ms!).toBeLessThanOrEqual(FIRST)
  expect(await held(from), 'the main thread held (ms)').toBeLessThanOrEqual(HELD)
  expect(await page.evaluate(() => document.querySelector('.content')!.scrollTop)).toBe(top)
  expect(await page.evaluate(() => (window as unknown as { __added: number }).__added), 'frames drawn again').toBe(0)
  expect(await page.getByTestId('page-list').evaluate((el, drawn) => [...el.querySelectorAll(drawn)]
    .filter((f) => (f as unknown as { __kept?: boolean }).__kept).length, DRAWN)).toBe(kept)
  expect(await reads(), 'files read again').toEqual([])
})

test('another tab or another card and back: the page shows at once, with nothing read again', async () => {
  await page.evaluate(() => document.querySelector('.content')!.scrollTo(0, 0))
  await expect.poll(async () => (await boxes()).waiting).toBe(0)
  await page.getByTestId('tab-conversation').click()
  await reads()
  let from = await now()
  const tab = await timeClick(page, () => page.getByTestId('tab-behaviour').click(), '[data-testid="seen-grid"]')
  expect(tab.ms!).toBeLessThanOrEqual(FIRST)
  await expect.poll(async () => (await boxes()).waiting, { timeout: 1000 }).toBe(0)
  expect(await held(from), 'the main thread held (ms)').toBeLessThanOrEqual(HELD)
  expect((await reads()).filter((p) => p.endsWith('.cast')), 'recordings read again').toEqual([])
  // Another card, and back to this one from the board.
  await page.getByTestId('nav-build').click()
  await page.getByTestId('tile').filter({ hasText: 'Export members as CSV' }).locator('.tile-title').click()
  await expect(page.getByTestId('head-row')).toBeVisible()
  await page.getByTestId('nav-build').click()
  await reads()
  from = await now()
  const card = await timeClick(page, () => page.getByTestId('tile').filter({ hasText: CARD }).locator('.tile-title').click(), '[data-testid="seen-grid"]')
  // A card opens within half a second each time (open-speed.spec's ceiling), this one with its page.
  expect(card.ms).not.toBeNull()
  expect(card.ms!).toBeLessThanOrEqual(500)
  await expect.poll(async () => (await boxes()).waiting, { timeout: 1000 }).toBe(0)
  expect(await held(from), 'the main thread held (ms)').toBeLessThanOrEqual(HELD)
  expect((await reads()).filter((p) => p.endsWith('.cast')), 'recordings read again').toEqual([])
})

test('another tab or another card and back: the page is as it was left, scrolled where it was, its groups as they were', async () => {
  // A folded group opened, low on the page, and the page scrolled a little above it.
  const toggle = page.getByTestId('unchanged-toggle')
  await toggle.scrollIntoViewIfNeeded()
  await toggle.click()
  await expect(page.getByTestId('unchanged-list')).toBeVisible()
  await page.evaluate(() => document.querySelector('.content')!.scrollBy(0, -150))
  const top = await scrollTop()
  expect(top).toBeGreaterThan(500)
  // Another tab, gone to from where the page is, as a link on it does (the tab bar is above, and scrolling up to it
  // would be where the page was left), and back.
  await page.getByTestId('tab-conversation').evaluate((b) => (b as HTMLElement).click())
  await expect(grid()).toHaveCount(0)
  await page.getByTestId('tab-behaviour').click()
  await expect(page.getByTestId('unchanged-list')).toBeVisible()
  expect(Math.abs((await scrollTop()) - top)).toBeLessThanOrEqual(1)
  // Another card, and back to this one from the board.
  await page.getByTestId('nav-build').click()
  await page.getByTestId('tile').filter({ hasText: 'Export members as CSV' }).locator('.tile-title').click()
  await expect(page.getByTestId('change-title')).toContainText('Export members as CSV')
  await page.getByTestId('nav-build').click()
  await page.getByTestId('tile').filter({ hasText: CARD }).locator('.tile-title').click()
  await expect(grid()).toBeVisible()
  await expect(page.getByTestId('unchanged-list')).toBeVisible()
  expect(Math.abs((await scrollTop()) - top)).toBeLessThanOrEqual(1)
})

test('another tab or another card and back: a checklist is as it was left, its "Show more" open and its line open at rest', async () => {
  // A behaviour proven by six commands (fixtures-many.ts): four lines, then "Show 2 more".
  await page.evaluate(() => document.querySelector('.content')!.scrollTo(0, 0))
  await page.locator('[data-testid="page-item"][data-key="item:A37"]').click()
  const lines = page.getByTestId('check-line')
  await expect(lines).toHaveCount(4)
  await page.getByTestId('checklist-more').click()
  await expect(lines).toHaveCount(6)
  // A line only "Show more" shows, opened: it plays, its recording read once.
  await reads()
  await lines.nth(5).getByTestId('check-line-open').click()
  await expect(lines.nth(5).locator('[data-testid="terminal"]')).toHaveAttribute('data-state', /playing|ended/)
  await expect(lines.nth(5).locator('[data-testid="terminal-screen"][data-ready]')).toHaveCount(1)
  expect((await reads()).filter((p) => p.endsWith('.cast'))).toHaveLength(1)
  const same = async () => {
    await expect(page.getByTestId('item-pane')).toBeVisible()
    await expect(lines).toHaveCount(6)
    await expect(page.getByTestId('checklist-more')).toHaveText('Show fewer')
    await expect(lines.nth(5)).toHaveAttribute('data-open', 'true')
    // Open at rest: a terminal played once does not play again by itself.
    await expect(lines.nth(5).locator('[data-testid="terminal"]')).toHaveAttribute('data-state', 'rest')
    expect((await reads()).filter((p) => p.endsWith('.cast')), 'recordings read again').toEqual([])
  }
  await page.getByTestId('tab-conversation').click()
  await expect(page.getByTestId('item-pane')).toHaveCount(0)
  await page.getByTestId('tab-behaviour').click()
  await same()
  await page.getByTestId('nav-build').click()
  await page.getByTestId('tile').filter({ hasText: 'Export members as CSV' }).locator('.tile-title').click()
  await expect(page.getByTestId('change-title')).toContainText('Export members as CSV')
  await page.getByTestId('nav-build').click()
  await page.getByTestId('tile').filter({ hasText: CARD }).locator('.tile-title').click()
  await same()
  await page.getByTestId('item-back').click()
  await expect(grid()).toBeVisible()
})
