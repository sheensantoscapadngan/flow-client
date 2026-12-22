// A click that starts work on a card moves the card on the boards and in the sidebar in the same frame as on its page
// (design.md "Clicks answer at once"): on the two-round demo (src/main/fixtures-rounds.ts), with Flow slowed to five
// seconds for the round, Review what changed takes the review out of Your turn at once. The sidebar's Review count
// drops by it in the first frame after the click, and the board's first frame has its tile in Reviewing, Running,
// never Needs you, all while Flow has not answered yet.
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeApp } from '../helpers/close-app.mts'

const root = join(import.meta.dirname, '..', '..')
const TITLE = 'Dark mode for the dashboard'
let app: ElectronApplication
let page: Page
let userData: string

test.beforeAll(async () => {
  userData = mkdtempSync(join(tmpdir(), 'flow-app-board-click-'))
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ repos: ['/fixture/repo'] }))
  app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root], cwd: root,
    env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '20',
      FLOW_APP_DEMO_REVIEWERS: 'rounds' } as Record<string, string>
  })
  await app.evaluate(({ shell }) => {
    shell.openExternal = async () => {}
  })
  page = await app.firstWindow()
  page.on('pageerror', (e) => console.log('pageerror:', (e.stack ?? e.message).slice(0, 1500)))
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1200, 900))
  await page.setViewportSize({ width: 1200, height: 900 })
})

test.afterAll(async () => {
  await closeApp(app)
  rmSync(userData, { recursive: true, force: true })
})

/** What the next frame shows after the next click anywhere: the sidebar's Review count, and the review's tile (its
 * column and its badges) when the board shows it. */
async function nextFrame() {
  await page.evaluate((title) => {
    const g = globalThis as { __frame?: { count: number; column: string | null; badges: string[] } | null }
    g.__frame = null
    document.addEventListener('click', () => requestAnimationFrame(() => {
      const tile = [...document.querySelectorAll('[data-testid=tile]')].find((t) => t.textContent?.includes(title))
      g.__frame = {
        count: Number(document.querySelector('[data-testid=nav-review] .count')?.textContent ?? 0),
        column: tile?.closest('[data-testid^=column-]')?.getAttribute('data-testid') ?? null,
        badges: tile ? [...tile.querySelectorAll('[data-testid^=tile-needs], [data-testid^=tile-running]')].map((b) => b.textContent ?? '') : []
      }
    }), { capture: true, once: true })
  }, TITLE)
}
const frame = () => page.evaluate(() => (globalThis as { __frame?: { count: number; column: string | null; badges: string[] } | null }).__frame)
const reviewCount = async () => Number((await page.getByTestId('nav-review').locator('.count').textContent({ timeout: 1000 }).catch(() => '0')) || 0)

test('a click that starts work on a review takes it out of Your turn on the board and in the sidebar at once', async () => {
  await page.getByTestId('nav-review').click()
  const tile = page.getByTestId('tile').filter({ hasText: TITLE })
  await expect(page.getByTestId('column-your_turn').getByTestId('tile').filter({ hasText: TITLE })).toBeVisible()
  await expect(tile.getByTestId('tile-needs')).toBeVisible()
  const before = await reviewCount()
  expect(before).toBeGreaterThan(0)
  await tile.locator('.tile-title').click()
  await expect(page.getByTestId('primary')).toHaveText('Review what changed')

  // Flow takes five seconds to answer the round: everything below happens before it does.
  await app.evaluate(() => {
    const g = globalThis as { __flowNet?: Record<string, unknown> }
    g.__flowNet ??= {}
    g.__flowNet['intent:start.followup'] = { delay: 5000, times: 1 }
  })
  await nextFrame()
  await page.getByTestId('primary').click()
  await expect.poll(frame).not.toBeNull()
  expect((await frame())!.count).toBe(before - 1)

  // The board's first frame: the review is in Reviewing, Running, and says nothing of needing you.
  await nextFrame()
  await page.getByTestId('nav-review').click()
  await expect.poll(frame).not.toBeNull()
  expect(await frame()).toEqual({ count: before - 1, column: 'column-reviewing', badges: ['Running'] })
  expect(await app.evaluate(() => (globalThis as { __flowNetCalls?: Record<string, number> }).__flowNetCalls?.['intent:start.followup'])).toBe(1)
})
