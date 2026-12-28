// A row's detail on the Behaviour page (behaviour/page/ItemPane.tsx), shown in the page's place in the card's column,
// and what it does since the evidence page replaced the old Behaviour view: Replay it on a test with a browser
// recording, which opens in the browser pane beside the card, the detail staying in the card's column;
// "Also check that…", a check in the person's words that Flow drafts onto the row's test; Show it working, which
// answers its click at once; See what it needs, which opens the pane on the step; and Esc in one of the pane's fields,
// which leaves the field, never closing the pane under it. Opening or closing the browser pane never rebuilds the card:
// the row's pane, a check being written and how far the page was scrolled all stay.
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
  userData = mkdtempSync(join(tmpdir(), 'flow-app-row-pane-'))
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ repos: ['/fixture/repo'] }))
  app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root],
    cwd: root,
    // The review's test waits on a login (fixtures-step.ts); the members export's tests ran, its first one recorded.
    env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '20',
      FLOW_APP_DEMO_REPLAY: 'manual', FLOW_APP_BROWSER_ENDPOINT: '', FLOW_APP_DEMO_STEP: 'review-fix-average' } as Record<string, string>
  })
  page = await app.firstWindow()
  page.on('pageerror', (e) => console.log('pageerror:', (e.stack ?? e.message).slice(0, 1500)))
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1440, 900))
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.evaluate(() => localStorage.clear())
})

test.afterAll(async () => {
  await closeApp(app)
  rmSync(userData, { recursive: true, force: true })
})

const view = () => page.getByTestId('evidence-page')
const pane = () => page.getByTestId('item-pane')
const item = (key: string) => view().locator(`[data-testid="page-item"][data-key="${key}"]`)
const browser = () => page.getByTestId('browser-pane')
const replayTab = () => browser().locator('[data-testid=pane-tab][data-kind=replay]')

async function openCard(board: 'build' | 'review', title: string) {
  await page.getByTestId(`nav-${board}`).click()
  await page.getByTestId('tile').filter({ hasText: title }).locator('.tile-title').click()
  await expect(page.getByTestId('head-row')).toBeVisible()
}

async function openRow(key: string) {
  await page.getByTestId('tab-behaviour').or(page.getByTestId('tab-read')).click()
  await expect(view()).toBeVisible()
  if (key.startsWith('item:') && (await page.getByTestId('never-seen-toggle').getAttribute('aria-expanded')) === 'false')
    await page.getByTestId('never-seen-toggle').click()
  await item(key).click()
  await expect(pane().getByTestId('item-pane-body')).toHaveAttribute('data-item', key)
}

/** The item's detail is in the card's own column, beside the browser pane, never over it. */
async function besideBrowser() {
  await expect(page.locator('.browser-left').getByTestId('item-pane')).toHaveCount(1)
  const a = (await pane().boundingBox())!
  const column = (await page.locator('.browser-left').boundingBox())!
  const b = (await browser().boundingBox())!
  expect(a.x + a.width).toBeLessThanOrEqual(column.x + column.width + 1)
  expect(a.x + a.width).toBeLessThanOrEqual(b.x + 1)
}

test('Replay it, in the pane of a row whose test was recorded, opens the replay beside the pane', async () => {
  await openCard('build', 'Export members as CSV')
  await openRow('scenario:T1')
  const replay = pane().getByTestId('replay')
  await expect(replay).toHaveText('Replay it')
  // While it starts, the button shows one loader, in its icon's place, and keeps its width. Starting can be over in a
  // moment, so the page itself notes what the button showed.
  const width = (await replay.boundingBox())!.width
  await replay.evaluate((el) => {
    const seen: { marks: number; width: number }[] = []
    Object.assign(window, { busySeen: seen })
    new MutationObserver(() => {
      if (el.getAttribute('aria-busy') !== 'true') return
      seen.push({ marks: [...el.querySelectorAll('svg')].filter((x) => x.getClientRects().length).length, width: el.getBoundingClientRect().width })
    }).observe(el, { attributes: true, childList: true, subtree: true })
  })
  await replay.click()
  await expect.poll(() => page.evaluate(() => (window as unknown as { busySeen: unknown[] }).busySeen.length)).toBeGreaterThan(0)
  for (const seen of await page.evaluate(() => (window as unknown as { busySeen: { marks: number; width: number }[] }).busySeen)) {
    expect(seen.marks).toBe(1)
    expect(Math.abs(seen.width - width)).toBeLessThan(1)
  }
  await expect(replayTab()).toHaveAttribute('aria-selected', 'true')
  await expect(browser().getByTestId('replay-toolbar')).toBeVisible()
  // The row's pane stays open as the browser pane opens beside the card, and sits beside it, not over it.
  await expect(pane().getByTestId('item-pane-body')).toHaveAttribute('data-item', 'scenario:T1')
  await expect(pane().getByTestId('replay')).toHaveText('Show the replay')
  await besideBrowser()
  // A test seen working with no recording offers no Replay.
  await page.keyboard.press('Escape')
  await expect(pane()).toHaveCount(0)
  await openRow('scenario:T3')
  await expect(pane().getByTestId('replay')).toHaveCount(0)
  await page.keyboard.press('Escape')
  await expect(pane()).toHaveCount(0)
  await replayTab().getByTestId('close-tab').click()
  await expect(replayTab()).toHaveCount(0)
})

test('Also check that…, at the bottom of the pane: drafted from the words, kept in one click', async () => {
  await openCard('build', 'Export members as CSV')
  await openRow('scenario:T1')
  const also = pane().getByTestId('also-check')
  await also.getByTestId('also-check-open').click()
  const input = also.getByTestId('also-check-input')
  await expect(input).toBeFocused()
  // Esc in the box takes the box back; the pane stays.
  await input.fill('no second email is sent')
  await page.keyboard.press('Escape')
  await expect(input).toHaveCount(0)
  await expect(pane()).toBeVisible()
  await also.getByTestId('also-check-open').click()
  await input.fill('also check that no second email is sent')
  await input.press('Enter')
  // At once: the box closes and the words show as drafting.
  await expect(input).toHaveCount(0)
  await expect(also.getByTestId('also-check-drafting')).toContainText('Drafting “also check that no second email is sent”…')
  const draft = also.getByTestId('also-check-draft')
  await expect(draft).toContainText('Also check: No second email is sent', { timeout: 10_000 })
  await draft.getByTestId('also-check-keep').click()
  await expect(draft).toHaveCount(0)
  await expect(also.getByTestId('also-check-kept')).toContainText('No second email is sent')
  await expect(also.getByTestId('also-check-kept')).toContainText('Checked on the next run')
  // It is the pane's, not the page's.
  await expect(page.getByTestId('also-check')).toHaveCount(1)
  await expect(pane().getByTestId('also-check')).toHaveCount(1)
  await page.keyboard.press('Escape')
})

test('Show it working answers its click at once, and the row says how it goes', async () => {
  await openCard('build', 'Export members as CSV')
  await openRow('item:U1')
  await pane().getByTestId('show-it').click()
  await expect(pane().getByTestId('showing')).toHaveText('Testing…')
  // Still under way once Flow reports the run: it was taken, not refused (a refusal used to put the button back,
  // silently).
  await expect(pane().getByTestId('showing')).toHaveAttribute('data-running', 'true', { timeout: 10_000 })
  // The demo run writes the test, runs it, and the row offers it again; nothing went wrong, so no reason is given.
  await expect(pane().getByTestId('show-it')).toBeVisible({ timeout: 15_000 })
  await expect(pane().getByTestId('show-why')).toHaveCount(0)
  await page.keyboard.press('Escape')
})

test('See what it needs opens the pane on the step, and Esc in its login field leaves the field, not the pane', async () => {
  await openCard('review', 'Fix average')
  await expect(page.getByTestId('primary')).toHaveText('See what it needs')
  await page.getByTestId('primary').click()
  // No click on the line: the pane opens on it, Your step in view.
  await expect(pane().getByTestId('item-pane-body')).toHaveAttribute('data-item', 'scenario:T1')
  const step = pane().getByTestId('your-step')
  await expect(step).toBeInViewport()
  await step.getByTestId('your-step-unblock').click()
  const login = step.getByTestId('your-step-login')
  await expect(login).toBeFocused()
  await login.fill('example-login')
  await page.keyboard.press('Escape')
  await expect(login).toHaveCount(0)
  await expect(pane()).toBeVisible()
  // Out of the field, Esc closes the pane.
  await page.keyboard.press('Escape')
  await expect(pane()).toHaveCount(0)
})

test('opening and closing the browser pane keeps the card as it was: the row open, the check being written, the scroll', async () => {
  await openCard('build', 'Export members as CSV')
  // From the card alone: the card remembers its browser pane open from Replay it.
  const split = page.getByTestId('browser-split')
  if (await split.count()) await page.keyboard.press('ControlOrMeta+b')
  await expect(split).toHaveCount(0)
  await openRow('scenario:T1')
  const body = pane().getByTestId('item-pane-body')
  const input = pane().getByTestId('also-check-input')
  await pane().getByTestId('also-check-open').click()
  await input.fill('the file names the shop')
  await input.blur()
  // The same elements before and after, not ones built again in their place.
  await body.evaluate((el) => ((el as unknown as { kept?: boolean }).kept = true))
  const kept = () => body.evaluate((el) => (el as unknown as { kept?: boolean }).kept === true)
  const scrolled = await page.evaluate(() => {
    const c = document.querySelector<HTMLElement>('.content')!
    c.scrollTop = Math.min(160, c.scrollHeight - c.clientHeight)
    return c.scrollTop
  })
  expect(scrolled).toBeGreaterThan(0)
  await page.keyboard.press('ControlOrMeta+b')
  await expect(split).toHaveAttribute('data-layout', 'split')
  await expect(body).toHaveAttribute('data-item', 'scenario:T1')
  await expect(input).toHaveValue('the file names the shop')
  expect(await kept()).toBe(true)
  await besideBrowser()
  // Still where it was, give or take the page reflowing to the narrower column: not back at the top.
  await expect.poll(() => page.evaluate(() => document.querySelector<HTMLElement>('.browser-left')!.scrollTop)).toBeGreaterThan(scrolled / 2)
  await page.keyboard.press('ControlOrMeta+b')
  await expect(split).toHaveCount(0)
  await expect(body).toHaveAttribute('data-item', 'scenario:T1')
  await expect(input).toHaveValue('the file names the shop')
  expect(await kept()).toBe(true)
  await expect.poll(() => page.evaluate(() => document.querySelector<HTMLElement>('.content')!.scrollTop)).toBeGreaterThan(scrolled / 2)
  await input.press('Escape')
  await page.keyboard.press('Escape')
  await expect(pane()).toHaveCount(0)
})
