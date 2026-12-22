// The evidence-led Behaviour page (0.5.0, issue #85; shared/page.ts, components/behaviour/page/): a review whose record
// carries `page` (FLOW_APP_DEMO_SHOP, "Search your orders" in acme's shop, whose page is the engine's own:
// fixtures/record/shop-orders-page.json, from tests/page_test.py --write-app-fixture) shows what was seen working, what doesn't
// work, what was never seen running and the unchanged line, counted in one strip that equals the groups. An item opens
// in the page's place, one at a time: the arrow keys move through the items, and Esc or "Behaviour" goes back to the
// page where it was scrolled, the item marked. A finding a seen failure shows is decided in that item's detail and is
// not on Findings, which says how many are left there and links to the row (docs/ux/findings-on-behaviour-*.png); the row
// says how many it waits on. Before and after boxes wrap their long lines, mark the words that differ, and put a condition
// comment on its own line; a changed contract toggles Before and After, the words marked. Saved in light and dark to docs/ux/evidence-page-*.png. A command-line test (FLOW_APP_DEMO_CLI, "Export
// orders as JSON from the command line", recorded by `flow rec`) is a terminal session: its prompt lines at rest, on its
// tile and in its detail, played on Play, Before and After over the same window (docs/ux/evidence-terminal-*.png).
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeApp } from '../helpers/close-app.mts'
import { screenshot } from '../helpers/screenshot.mts'

const root = join(import.meta.dirname, '..', '..')
const shots = join(root, 'docs', 'ux')
let app: ElectronApplication
let page: Page
let userData: string

test.beforeAll(async () => {
  userData = mkdtempSync(join(tmpdir(), 'flow-app-evidence-page-'))
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ repos: ['/fixture/repo'] }))
  app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root],
    cwd: root,
    env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '20', FLOW_APP_DEMO_SHOP: '1', FLOW_APP_DEMO_CLI: '1' } as Record<string, string>
  })
  await app.evaluate(({ shell }) => {
    shell.openExternal = async () => {}
  })
  page = await app.firstWindow()
  page.on('pageerror', (e) => console.log('pageerror:', (e.stack ?? e.message).slice(0, 1500)))
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1200, 860))
  await page.setViewportSize({ width: 1200, height: 860 })
})

test.afterAll(async () => {
  await closeApp(app)
  rmSync(userData, { recursive: true, force: true })
})

async function setTheme(theme: 'light' | 'dark') {
  await app.evaluate(({ nativeTheme }, t) => (nativeTheme.themeSource = t), theme)
  await page.emulateMedia({ colorScheme: theme })
}

async function openCard(board: 'build' | 'review', title: string) {
  await page.getByTestId(`nav-${board}`).click()
  await page.getByTestId('tile').filter({ hasText: title }).locator('.tile-title').click()
  await expect(page.getByTestId('change-title')).toBeVisible()
}

const view = () => page.getByTestId('evidence-page')
const pane = () => page.getByTestId('item-pane')
const BUG = 'BUG-1@a1b2c3'
/** Whether the demo fails to save a decision (fixtures.ts decideFails). */
const decideFails = (on: boolean) => app.evaluate((_e, v) => { (globalThis as { __flowDemoDecideFails?: boolean }).__flowDemoDecideFails = v }, on)
const item = (key: string) => view().locator(`[data-testid="page-item"][data-key="${key}"]`)

async function openPage() {
  await openCard('review', 'Search your orders')
  await page.getByTestId('tab-read').click()
  await expect(view()).toBeVisible()
  await page.evaluate(() => document.querySelector('.content')?.scrollTo(0, 0))
}

/** Every picture in view loaded and every animation that ends ended, so a screenshot or a height is the settled one.
 * One that never ends (a running card's pulse in the sidebar) is left as it is. */
async function settled() {
  await view().evaluate(async (el) => {
    for (const img of el.querySelectorAll('img')) {
      img.loading = 'eager'
      if (!img.complete) await new Promise((r) => ((img.onload = r), (img.onerror = r)))
    }
  })
  // Every frame in view has drawn: each mounts once it is near the part in view (ui/near.tsx).
  await page.waitForFunction(() => [...document.querySelectorAll('[data-near="waiting"]')].every((el) => {
    const r = el.getBoundingClientRect()
    return r.bottom <= 0 || r.top >= innerHeight || r.right <= 0 || r.left >= innerWidth
  }))
  await page.evaluate(() => Promise.all(document.getAnimations().filter((a) => a.effect?.getComputedTiming().iterations !== Infinity)
    .map((a) => a.finished.catch(() => null))))
}

/** How tall the page is: the scrolling content's height, which a pane on the right must never change. */
const height = () => page.evaluate(() => document.querySelector('.content')?.scrollHeight ?? document.documentElement.scrollHeight)

/** Elements of the page or the pane that stick out sideways, and boxes that scroll sideways. */
async function sideways(scope: string) {
  return page.evaluate((sel) => {
    const bad: string[] = []
    for (const box of document.querySelectorAll(`${sel} [data-testid="diff-box"]`)) {
      if (box.scrollWidth > box.clientWidth + 1) bad.push(`a before/after box scrolls: ${box.scrollWidth} > ${box.clientWidth}`)
    }
    const content = document.querySelector('.content')
    if (content && content.scrollWidth > content.clientWidth + 1) bad.push(`the page scrolls sideways: ${content.scrollWidth} > ${content.clientWidth}`)
    return bad
  }, scope)
}

for (const theme of ['light', 'dark'] as const) {
  test(`${theme}: the page shows what was seen, counted once, in its order`, async () => {
    await setTheme(theme)
    await openPage()
    // The change leads (0.5.3): its shifts, each Was and Now, where the headline was.
    await expect(page.getByTestId('page-headline')).toHaveCount(0)
    await expect(page.getByTestId('the-change').getByTestId('shift-now')).toHaveText([
      "They type a word from the order's note and see the orders that match, newest first, ten at a time.",
      'It prints ten matches at a time and says how to ask for the next page.',
      'Its title reads "Your orders".'
    ])
    // The strip is the groups' own lengths; the page draws what doesn't work first, then what was seen working.
    await expect(page.getByTestId('strip-count')).toHaveText(['6 seen working', "1 doesn't work", '5 never seen running', 'nothing else changed (5 checks)'])
    expect(await view().locator('section[data-group]').evaluateAll((xs) => xs.map((x) => x.getAttribute('data-group')))).toEqual(['broken', 'working', 'unseen', 'unchanged'])
    await expect(page.getByTestId('seen-grid').getByTestId('page-item')).toHaveCount(6)
    await expect(page.getByTestId('broken-list').getByTestId('page-item')).toHaveCount(1)
    const broken = item(`problem:${BUG}`)
    await expect(broken.getByTestId('item-saw')).toHaveText('Saw: Older was still there on page 2 and opened an empty page 3')
    await expect(broken.getByTestId('item-expected')).toHaveText('Expected: Older is hidden on the last full page')
    // The findings it shows, decided in its detail, still to decide: counted on the row and on the Behaviour tab.
    await expect(broken.getByTestId('item-waits')).toHaveText('3 findings to decide')
    await expect(page.getByTestId('tab-read').locator('.badge')).toHaveText('3')
    // The change in action: its key frames left to right, the recording one click away.
    await expect(page.getByTestId('action-frame')).toHaveCount(2)
    await expect(page.getByTestId('watch-action')).toBeVisible()
    await settled()
    await screenshot(page, join(shots, `evidence-page-${theme}.png`))
    // Never seen running and the unchanged line: one line each, opened in place.
    await expect(page.getByTestId('never-seen-list')).toHaveCount(0)
    await page.getByTestId('never-seen-toggle').click()
    await expect(page.getByTestId('never-seen-list').getByTestId('unseen-tag')).toHaveText(['Waits on your step', 'Read in the code', 'Read in the code', 'Read in the code', 'Changed code no test ran'])
    await expect(page.getByTestId('unchanged-toggle')).toContainText('Nothing else changed: 5 checks on existing behaviour, all work')
    // Nothing raw: no test ids, no finding keys, no file paths in what the page says.
    const words = await view().innerText()
    expect(words).not.toMatch(/\b(T\d|X\d|H\d|BUG-1|TEST-\d|SEC-1)\b|src\/|\.jsx?\b/)
    await page.getByTestId('never-seen-toggle').click()
  })
}

// The change (0.5.3): a few shifts, Was then Now, at the top. The rows stay evidence: each is only marked with the
// shift it shows, and a shift's "Seen in" marks its rows on the page, without opening anything or growing the page.
test('The change leads with Was and Now, and each shift marks the rows that show it', async () => {
  await setTheme('light')
  await openPage()
  const change = page.getByTestId('the-change')
  const shifts = change.getByTestId('shift')
  await expect(shifts).toHaveCount(3)
  await expect(shifts.first().getByTestId('shift-was')).toHaveText('A shopper found an old order by paging back through every order by date.from the code')
  await expect(shifts.first().getByTestId('shift-from')).toHaveText('from the code')
  // Each row says which shift it shows; a row about none says nothing. A failure shows a shift too: it is evidence.
  await expect(item('scenario:T1').getByTestId('item-shift')).toHaveText('Shows changes 1 and 3')
  await expect(item('scenario:T2').getByTestId('item-shift')).toHaveText('Shows changes 1 and 2')
  await expect(item(`problem:${BUG}`).getByTestId('item-shift')).toHaveText('Shows change 1')
  await expect(view().locator('[data-testid="page-item"] [data-testid="item-shift"]')).toHaveCount(4)
  const before = await height()
  const rowsOf = shifts.first().getByTestId('shift-rows')
  await expect(rowsOf).toHaveText('Seen in 3 places')
  await rowsOf.click()
  await expect(rowsOf).toHaveAttribute('aria-pressed', 'true')
  await expect(rowsOf).toHaveText('Showing where it was seen')
  expect(await view().locator('[data-shift="on"]').evaluateAll((xs) => xs.map((x) => x.getAttribute('data-key')))).toEqual([`problem:${BUG}`, 'scenario:T1', 'scenario:T2'])
  await expect(view().locator('[data-shift="off"]').first()).toBeVisible()
  await expect(pane()).toHaveCount(0)
  expect(await height()).toBe(before)
  // Another shift moves the marks; the same one again clears them.
  await shifts.nth(2).getByTestId('shift-rows').click()
  expect(await view().locator('[data-shift="on"]').evaluateAll((xs) => xs.map((x) => x.getAttribute('data-key')))).toEqual(['scenario:T1', 'copy:FC6'])
  await shifts.nth(2).getByTestId('shift-rows').click()
  await expect(view().locator('[data-shift]')).toHaveCount(0)
})

test('an item opens in the page’s place, back to the page in one step, each shown at once', async () => {
  await setTheme('light')
  await openPage()
  await settled()
  // The detail takes the page's place on the same tab: the page's groups are hidden, kept as they were for the way
  // back; the card's tabs stay; "Behaviour" goes back to the page, the item just seen marked.
  for (const key of ['scenario:T1', 'scenario:T5', `problem:${BUG}`]) {
    await item(key).click()
    await expect(pane()).toHaveCount(1)
    await expect(pane().getByTestId('item-pane-body')).toHaveAttribute('data-item', key)
    await expect(view().getByTestId('page-list')).toBeHidden()
    await expect(view().locator('section[data-group]').first()).toBeHidden()
    await expect(page.getByTestId('tab-read')).toBeVisible()
    await expect(pane().getByTestId('item-back')).toHaveText('Behaviour')
    await pane().getByTestId('item-back').click()
    await expect(pane()).toHaveCount(0)
    await expect(item(key)).toHaveAttribute('data-open', 'true')
    await expect(view().locator('[data-testid="page-item"][data-open]')).toHaveCount(1)
  }
  // No fetch on a click: the detail shows the item in the frame the click lands in (well under 100 ms).
  const took = await page.evaluate(() => new Promise<number>((done) => {
    const body = () => document.querySelector('[data-testid="item-pane-body"]')
    const t0 = performance.now()
    const seen = new MutationObserver(() => body()?.getAttribute('data-item') === 'scenario:T1' && (seen.disconnect(), done(performance.now() - t0)))
    seen.observe(document.body, { subtree: true, attributes: true, childList: true })
    ;(document.querySelector('[data-testid="evidence-page"] [data-testid="page-item"][data-key="scenario:T1"]') as HTMLElement).click()
  }))
  expect(took).toBeLessThan(100)
  await page.keyboard.press('Escape')
  await item(`problem:${BUG}`).click()
  // The broken row: what was seen and expected, each check, and its finding's choices.
  await expect(pane().getByTestId('pane-saw')).toContainText('Expected: Older is hidden on the last full page')
  // One behaviour, one row: its two failures first, then the checks the same tests passed.
  await expect(pane().getByTestId('pane-case')).toHaveCount(4)
  expect(await pane().getByTestId('pane-case').evaluateAll((xs) => xs.map((x) => x.getAttribute('data-result')))).toEqual(['broken', 'broken', 'works', 'works'])
  await expect(pane().getByTestId('pane-frame')).toHaveCount(4)
  // A frame takes the column's width, never past it.
  const [frame, column] = [(await pane().getByTestId('pane-frame').first().boundingBox())!, (await pane().boundingBox())!]
  expect(frame.width).toBeGreaterThan(column.width * 0.9)
  expect(frame.x + frame.width).toBeLessThanOrEqual(column.x + column.width + 1)
  // The arrow keys move through the items, in the page's order, in the same place.
  await page.keyboard.press('ArrowDown')
  await expect(pane().getByTestId('item-pane-body')).toHaveAttribute('data-item', 'scenario:T1')
  await page.keyboard.press('ArrowUp')
  await expect(pane().getByTestId('item-pane-body')).toHaveAttribute('data-item', `problem:${BUG}`)
  for (let i = 0; i < 7; i++) await page.keyboard.press('ArrowDown')
  await expect(pane().getByTestId('item-pane-body')).toHaveAttribute('data-item', 'scenario:H1')
  await expect(pane()).toHaveCount(1)
  // Back on the page, the item the keys reached is marked, its folded group opened to show it.
  await page.keyboard.press('Escape')
  await expect(pane()).toHaveCount(0)
  await expect(item('scenario:H1')).toHaveAttribute('data-open', 'true')
  await expect(item('scenario:H1')).toBeInViewport()
})

test('↓ moves to the next item from its top; Esc goes back to the page where it was scrolled, the item marked', async () => {
  await setTheme('light')
  await openPage()
  await settled()
  const scrollTop = () => page.evaluate(() => document.querySelector<HTMLElement>('.content')!.scrollTop)
  // The page scrolled down to the broken row, and the never-seen line opened (an earlier test may have left it open:
  // the page is as it was left): both as they were on the way back.
  const never = page.getByTestId('never-seen-toggle')
  if ((await never.getAttribute('aria-expanded')) !== 'true') await never.click()
  await view().getByTestId('broken-list').evaluate((el) => el.scrollIntoView({ block: 'start' }))
  const was = await scrollTop()
  expect(was).toBeGreaterThan(0)
  await item(`problem:${BUG}`).click()
  // The detail reads from its top, under the card's tabs.
  await expect(pane().getByTestId('item-back')).toBeInViewport()
  const sub = pane().getByTestId('item-pane-sub')
  const at = Number(/(\d+) of \d+/.exec((await sub.textContent()) ?? '')![1])
  await page.keyboard.press('ArrowDown')
  await expect(sub).toContainText(`${at + 1} of`)
  await expect(pane().getByTestId('item-pane-body')).not.toHaveAttribute('data-item', `problem:${BUG}`)
  await expect(pane().getByTestId('item-back')).toBeInViewport()
  await page.keyboard.press('ArrowUp')
  await expect(pane().getByTestId('item-pane-body')).toHaveAttribute('data-item', `problem:${BUG}`)
  // Scrolled down the detail, Esc still goes back to the page as it was.
  await page.evaluate(() => document.querySelector<HTMLElement>('.content')!.scrollBy(0, 200))
  await page.keyboard.press('Escape')
  await expect(pane()).toHaveCount(0)
  expect(Math.abs((await scrollTop()) - was)).toBeLessThanOrEqual(1)
  await expect(item(`problem:${BUG}`)).toHaveAttribute('data-open', 'true')
  await expect(item(`problem:${BUG}`)).toBeInViewport()
  await expect(page.getByTestId('never-seen-list')).toBeVisible()
  await page.getByTestId('never-seen-toggle').click()
})

test('the recording is the first thing a detail shows, ready to play; Watch the recording plays it', async () => {
  await setTheme('light')
  await openPage()
  await item('scenario:T1').click()
  // Video first: the player itself, above the actions and what the test showed, never behind a click.
  const box = pane().getByTestId('pane-video')
  const video = pane().getByTestId('pane-video-video')
  await expect(video).toBeVisible()
  await expect(pane().getByTestId('watch-recording')).toHaveCount(0)
  const top = async (id: string) => (await pane().getByTestId(id).first().boundingBox())!.y
  expect(await top('pane-video')).toBeLessThan(await top('pane-actions'))
  expect(await top('pane-actions')).toBeLessThan(await top('pane-frames'))
  // Ready, not playing: only its length and first frame read, never sound by itself.
  await expect(video).toHaveAttribute('preload', 'metadata')
  expect(await video.evaluate((v: HTMLVideoElement) => v.autoplay)).toBe(false)
  // Its box has a video's shape from the start, so nothing under it moves when it loads.
  const size = (await box.boundingBox())!
  expect(Math.abs(size.height - (size.width * 9) / 16)).toBeLessThanOrEqual(2)
  await page.keyboard.press('Escape')
  // Asked for from the page: the same player, playing.
  await page.getByTestId('watch-action').click()
  await expect(pane().getByTestId('item-pane-body')).toHaveAttribute('data-item', 'scenario:T1')
  expect(await video.evaluate((v: HTMLVideoElement) => v.autoplay)).toBe(true)
  await page.keyboard.press('Escape')
})

for (const theme of ['light', 'dark'] as const) {
  test(`${theme}: a finding a seen failure shows is decided on its row, and is not on Findings`, async () => {
    await setTheme(theme)
    await openPage()
    await item(`problem:${BUG}`).click()
    // The review's finding and the two the failing tests were written up as: one fault, each decided here.
    await expect(pane().getByTestId('pane-finding')).toHaveCount(3)
    const finding = pane().locator(`[data-testid="pane-finding"][data-key="${BUG}"]`)
    await expect(finding.getByTestId('finding-comment')).toBeVisible()
    await expect(finding.getByTestId('finding-drop')).toBeVisible()
    await expect(finding.getByTestId('finding-ask')).toBeVisible()
    await settled()
    await screenshot(page, join(shots, `evidence-page-pane-${theme}.png`))
    await page.keyboard.press('Escape')
    // Findings lists what was only read in the code; the paging finding is the page's.
    await page.getByTestId('tab-decisions').click()
    const rows = page.getByTestId('findings').getByTestId('finding-row')
    await expect(rows.filter({ hasText: "A search without a shop id reads every shop's orders" })).toHaveCount(1)
    await expect(page.getByTestId('findings').locator(`[data-entity="${BUG}"]`)).toHaveCount(0)
    await page.getByTestId('tab-read').click()
  })
}

test('deciding the finding in the pane folds it at once to what was decided, and a save that fails opens it again', async () => {
  await setTheme('light')
  await openPage()
  await item(`problem:${BUG}`).click()
  const finding = pane().locator(`[data-testid="pane-finding"][data-key="${BUG}"]`)
  const head = finding.getByTestId('finding-open')
  await head.click()
  await expect(head).toHaveAttribute('aria-expanded', 'true')
  await finding.getByTestId('finding-drop').click()
  // Drop it asks for an optional note in the row first; Enter decides, and the row folds to its line, which says so.
  await page.keyboard.press('Enter')
  await expect(finding.getByTestId('finding-row')).toHaveAttribute('data-state', 'drop')
  await expect(head).toHaveAttribute('aria-expanded', 'false')
  await expect(finding.getByTestId('finding-state')).toHaveText('Dropped')
  await finding.getByTestId('finding-undo').click()
  await expect(finding.getByTestId('finding-row')).toHaveAttribute('data-state', 'open')
  // Not saved: back and open, saying why on the row with Try again.
  await decideFails(true)
  await finding.getByTestId('finding-drop').click()
  await page.keyboard.press('Enter')
  await expect(finding.getByTestId('finding-line')).toContainText('Flow could not reach the change to save it.')
  await expect(finding.getByTestId('finding-row')).toHaveAttribute('data-state', 'open')
  await expect(head).toHaveAttribute('aria-expanded', 'true')
  await decideFails(false)
  await page.keyboard.press('Escape')
})

test('what is left on Behaviour is said on Findings, with the way to its row, and counted down as it is decided', async () => {
  await setTheme('light')
  await openPage()
  // Findings lists what was only read in the code, and says what is still to decide on the Doesn't work row.
  await page.getByTestId('tab-decisions').click()
  const left = page.getByTestId('findings-on-behaviour')
  await expect(left.getByTestId('findings-on-behaviour-line')).toHaveText("And 3 on Behaviour, under Doesn't work:")
  await expect(left.getByTestId('findings-behaviour-left')).toHaveText('3 findings to decide')
  await expect(page.getByTestId('findings-needs-none')).toHaveCount(0)
  // Needs you with the line under its own rows, in both themes (docs/ux/findings-on-behaviour-*.png).
  for (const theme of ['light', 'dark'] as const) {
    await setTheme(theme)
    await screenshot(page.getByTestId('findings-needs'), join(shots, `findings-on-behaviour-${theme}.png`))
  }
  await setTheme('light')
  // Its link opens the row's detail, where they are decided.
  await left.getByTestId('findings-behaviour-row').click()
  await expect(page.getByTestId('tab-read')).toHaveAttribute('aria-current', 'page')
  await expect(pane().getByTestId('item-pane-body')).toHaveAttribute('data-item', `problem:${BUG}`)
  // Deciding one there counts it down at once: on the row, on the tab, and on Findings.
  const finding = pane().locator(`[data-testid="pane-finding"][data-key="${BUG}"]`)
  await finding.getByTestId('finding-drop').click()
  await page.keyboard.press('Enter')
  await expect(finding.getByTestId('finding-row')).toHaveAttribute('data-state', 'drop')
  await page.keyboard.press('Escape')
  await expect(item(`problem:${BUG}`).getByTestId('item-waits')).toHaveText('2 findings to decide')
  await expect(page.getByTestId('tab-read').locator('.badge')).toHaveText('2')
  await page.getByTestId('tab-decisions').click()
  await expect(page.getByTestId('findings-behaviour-left')).toHaveText('2 findings to decide')
  // Undone, as it was.
  await page.getByTestId('findings-behaviour-row').click()
  await finding.getByTestId('finding-undo').click()
  await expect(finding.getByTestId('finding-row')).toHaveAttribute('data-state', 'open')
  await page.keyboard.press('Escape')
  await expect(item(`problem:${BUG}`).getByTestId('item-waits')).toHaveText('3 findings to decide')
})

test('a comment decided while findings are left waits for them, and the Comments tab says so with the way back', async () => {
  await setTheme('light')
  await openPage()
  await page.getByTestId('tab-decisions').click()
  const sec = page.locator('[data-testid="finding-row"][data-entity="SEC-1@9f8e7d"]')
  await sec.getByTestId('finding-comment').click()
  await sec.getByTestId('finding-choose-go').click()
  // It moves to Your comments; opened, it says why nothing is drafted yet.
  await page.getByTestId('findings-comments-toggle').click()
  await expect(sec).toHaveAttribute('data-state', 'comment')
  await sec.getByTestId('finding-open').click()
  await expect(sec.getByTestId('finding-comment-state')).toHaveAttribute('data-at', 'waits')
  await expect(sec.getByTestId('finding-comment-state')).toContainText('Flow drafts it once every finding is decided.')
  // The Comments tab is there, saying what it waits on, with the way to it.
  await page.getByTestId('tab-comments').click()
  await expect(page.getByTestId('comments-held')).toContainText('Flow drafts your comment once every finding is decided. 7 are still to decide.')
  await page.getByTestId('comments-held-go').click()
  await expect(page.getByTestId('tab-decisions')).toHaveAttribute('aria-current', 'page')
  // Undone, as it was.
  const yours = page.getByTestId('findings-comments-toggle')
  if ((await yours.getAttribute('aria-expanded')) === 'false') await yours.click()
  await sec.getByTestId('finding-undo').click()
  await expect(sec).toHaveAttribute('data-state', 'open')
  await expect(page.getByTestId('tab-comments')).toHaveCount(0)
})

test('changed since you looked: only on a row whose results changed after it was opened', async () => {
  await setTheme('light')
  await openPage()
  await expect(view().getByTestId('changed-since-look')).toHaveCount(0)
  // A look kept on an older result: the row says its results changed since.
  await page.evaluate(() => window.flow.markRead('review-shop-orders', 'p:scenario:T2', 'deadbeef', null))
  await openCard('review', 'Search your orders')
  await page.getByTestId('tab-read').click()
  await expect(item('scenario:T2').getByTestId('changed-since-look')).toHaveText('Changed since you looked')
  await expect(view().getByTestId('changed-since-look')).toHaveCount(1)
  // Opening it is looking at it: the mark goes.
  await item('scenario:T2').click()
  await expect(item('scenario:T2').getByTestId('changed-since-look')).toHaveCount(0)
  await page.keyboard.press('Escape')
})

test('before and after wrap, mark the words that differ, and give a condition its own line', async () => {
  await setTheme('light')
  await openPage()
  // In the pane: the search command, changed only at the end of a long line.
  await item('scenario:T2').click()
  const diff = pane().getByTestId('contract-diff').filter({ has: page.getByTestId('diff-comment') })
  await expect(diff).toBeVisible()
  // The command as it was called and answered, then and now: the usage line gains `--page <n>` and its condition.
  const added = await diff.getByTestId('diff-after').getByTestId('diff-word').allInnerTexts()
  expect(added.slice(0, 2)).toEqual(['--page <n>', '# only when there are more than ten results'])
  expect((await diff.getByTestId('diff-before').getByTestId('diff-word').allInnerTexts()).join(' ')).not.toContain('--page')
  await expect(diff.getByTestId('diff-after').getByTestId('diff-comment')).toHaveText('# only when there are more than ten results')
  // The long line wraps: the box is taller than one line and never scrolls sideways.
  const line = diff.getByTestId('diff-after').getByTestId('diff-line').first()
  expect((await line.boundingBox())!.height).toBeGreaterThan(30)
  expect(await sideways('[data-testid="item-pane"]')).toEqual([])
  await page.keyboard.press('Escape')
  // A changed contract (How it's built on a build card): Before and After over the same request and response, the
  // words that differ marked on each side.
  await openCard('build', 'Export members as CSV')
  await page.getByTestId('tab-built').click()
  const built = page.getByTestId('how-built')
  for (let i = 0; i < 20; i++) {
    const closed = built.locator('[data-testid="show-row"][aria-expanded="false"]')
    if (!(await closed.count()) || (await built.getByTestId('side-toggle').count())) break
    await closed.first().click()
  }
  const changed = built.getByTestId('contract').filter({ has: page.getByTestId('side-toggle') }).first()
  await expect(changed.getByTestId('contract-response').getByTestId('diff-word').first()).toBeVisible()
  await expect(changed.getByTestId('contract-response')).toContainText('"members"')
  await changed.locator('[data-testid="side-toggle"][data-side="before"]').click()
  await expect(changed.getByTestId('contract-response')).toContainText('"invoices"')
  expect(await sideways('[data-testid="how-built"]')).toEqual([])
  await expect(built.getByTestId('sibling').first()).toContainText('Compared with the most similar one that already exists')
})

/** The words marked as the one gone to: their text, whether they are in the window's sight, and whether in the pane. */
const marked = () => page.evaluate(() => {
  const h = (CSS as unknown as { highlights: Map<string, Set<Range>> }).highlights.get('flow-find-current')
  const r = h ? [...h][0] : null
  if (!r) return null
  const box = r.getBoundingClientRect()
  const el = r.startContainer.parentElement
  return { text: r.toString().toLowerCase(), seen: box.height > 0 && box.top >= 0 && box.bottom <= innerHeight, inPane: Boolean(el?.closest('[data-testid="item-pane"]')) }
})

test('⌘F finds every word of the page, the pane’s too, and opens the item in the pane with the words marked', async () => {
  await setTheme('light')
  await openPage()
  await page.keyboard.press('ControlOrMeta+f')
  await expect(page.getByTestId('find-bar')).toHaveAttribute('data-mode', 'card')
  const field = page.getByTestId('find-input')
  const hit = page.locator('[data-testid=find-hit][data-tab=behaviour]')
  // Words only the pane shows: what the change says of an item a cell shows.
  await field.fill('holds at most ten orders')
  await expect(hit).toHaveCount(1)
  await hit.click()
  await expect(pane().getByTestId('item-pane-body')).toHaveAttribute('data-item', 'scenario:T2')
  await expect.poll(marked).toEqual({ text: 'holds at most ten orders', seen: true, inPane: true })
  // A cell's title: the item opens, the words marked where the page shows them.
  await field.fill('typed markup shows as text in the results')
  await hit.first().click()
  await expect(pane().getByTestId('item-pane-body')).toHaveAttribute('data-item', 'scenario:T3')
  await expect.poll(marked).toMatchObject({ text: 'typed markup shows as text in the results', seen: true })
  // A line never seen running, folded away: its group opens, the line is marked, and its pane shows it.
  await expect(page.getByTestId('never-seen-list')).toHaveCount(0)
  await field.fill('only spaces lists every order')
  await hit.first().click()
  await expect(pane().getByTestId('item-pane-body')).toHaveAttribute('data-item', 'item:R8')
  await expect.poll(marked).toEqual({ text: 'only spaces lists every order', seen: true, inPane: true })
  // A check on existing behaviour that did not change, in its folded line.
  await field.fill('opened with its items and total')
  await hit.first().click()
  await expect(pane().getByTestId('item-pane-body')).toHaveAttribute('data-item', 'obs:X1/c1')
  await expect.poll(marked).toMatchObject({ text: 'opened with its items and total', seen: true })
  // Nothing raw is findable as the page's: a test's id finds nothing on Behaviour.
  await field.fill('T2')
  await expect(page.locator('[data-testid=find-hit][data-tab=behaviour]')).toHaveCount(0)
  await page.getByTestId('find-close').click()
  await expect(page.getByTestId('find-bar')).toHaveCount(0)
  await page.keyboard.press('Escape')
  await expect(pane()).toHaveCount(0)
  // Back on the page, the folded groups a hit opened are open, the last item gone to marked.
  await expect(page.getByTestId('never-seen-list')).toBeVisible()
  await expect(item('item:R8')).toBeVisible()
  await expect(item('obs:X1/c1')).toHaveAttribute('data-open', 'true')
  await page.getByTestId('never-seen-toggle').click()
  await page.getByTestId('unchanged-toggle').click()
})

test('Ask in the pane opens the item’s own thread, which is given everything the pane shows of it', async () => {
  await setTheme('light')
  await openPage()
  await item('scenario:T2').click()
  await pane().getByTestId('pane-ask').click()
  const thread = page.getByTestId('inline-ask')
  await expect(thread).toHaveAttribute('data-thread', /^ask:[0-9a-z]+$/)
  const key = (await thread.getAttribute('data-thread'))!
  await expect(thread.getByTestId('inline-quote')).toContainText('Results come ten at a time, newest first')
  const box = thread.locator('textarea')
  await expect(box).toBeFocused()
  await box.fill('Does Older ever lead nowhere?')
  await box.press('Enter')
  await expect(thread).toContainText('That passage says what the change does', { timeout: 10_000 })
  await expect(thread.getByTestId('chat')).toHaveAttribute('data-busy', 'false', { timeout: 10_000 })
  // The thread was told what the item is: its title, each check with what was seen, and what the change says of it.
  const first = await page.evaluate(async (k) => {
    const lines = await (window as unknown as { flow: { transcript: (n: string, s: string) => Promise<{ type: string; event?: string; text?: string }[]> } }).flow.transcript('review-shop-orders', `thread:${k}`)
    return lines.find((l) => l.type === 'flow' && l.event === 'turn_start')?.text ?? ''
  }, key)
  expect(first).toContain('About this passage (Behaviour · Seen working)')
  expect(first).toContain('> Results come ten at a time, newest first')
  expect(first).toContain('> Works: Page 1 showed orders 24 to 15, newest first')
  expect(first).toContain('> A page of results holds at most ten orders')
  expect(first).toContain('Does Older ever lead nowhere?')
  expect(first).not.toMatch(/\b(T\d|X\d|H\d|BUG-1|TEST-\d)\b|src\/|\.jsx?\b/)
  await page.keyboard.press('Escape')
  // The same item asks in the same thread, with what was said in it.
  await pane().getByTestId('pane-ask').click()
  await expect(thread).toHaveAttribute('data-thread', key)
  await expect(thread).toContainText('Does Older ever lead nowhere?')
  // Esc minimizes the thread first; the next goes back to the page.
  await page.keyboard.press('Escape')
  await expect(pane()).toHaveCount(1)
  await page.keyboard.press('Escape')
  await expect(pane()).toHaveCount(0)
  // A line never seen running that is one rule asks in that rule's own thread; a check on existing behaviour has one too.
  await page.getByTestId('never-seen-toggle').click()
  await item('item:R7').click()
  await pane().getByTestId('pane-ask').click()
  await expect(thread).toHaveAttribute('data-thread', /^ask:/)
  await expect(thread).not.toHaveAttribute('data-thread', key)
  await expect(thread.getByTestId('inline-quote')).toContainText('Only a signed-in shopper can search')
  await page.keyboard.press('Escape')
  await page.keyboard.press('Escape')
  await expect(pane()).toHaveCount(0)
  await page.getByTestId('never-seen-toggle').click()
})

test('a test waiting on your step: its never-seen line opens your step in the pane, with what you can do', async () => {
  await setTheme('light')
  await openPage()
  await page.getByTestId('never-seen-toggle').click()
  await item('scenario:H1').click()
  const body = pane().getByTestId('pane-unseen')
  await expect(body).toHaveAttribute('data-why', 'waits_on_you')
  const step = body.getByTestId('your-step-item')
  await expect(step).toHaveAttribute('data-id', 'H1')
  await expect(step.getByTestId('your-step-name')).toHaveText("Search works signed in with a real shopper's account")
  await expect(step.getByTestId('your-step-why')).toBeVisible()
  // What the person can do: give Flow what it lacks, let Flow set it up, walk through it with Flow, or check it
  // themselves, which says whether it worked.
  await expect(step.getByTestId('your-step-unblock-row')).toBeVisible()
  await expect(step.getByTestId('your-step-setup')).toBeVisible()
  await expect(step.getByTestId('your-step-walk')).toBeVisible()
  await expect(step.getByTestId('your-step-worked')).toHaveCount(0)
  await step.getByTestId('your-step-manual-toggle').click()
  await expect(step.getByTestId('your-step-worked')).toBeVisible()
  await expect(step.getByTestId('your-step-failed')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(pane()).toHaveCount(0)
  await page.getByTestId('never-seen-toggle').click()
})

test('a check the Before pass saw on the old app shows Before beside After: a screen, and an API answer', async () => {
  // A screen: the settings as they were, beside the change's, under the shift and on its row.
  await openCard('review', 'Rewrite the onboarding emails')
  await page.getByTestId('tab-read').click()
  await expect(view()).toBeVisible()
  const seen = page.getByTestId('the-change').getByTestId('shift-seen')
  await expect(seen).toHaveCount(1)
  await expect(seen.locator('[data-testid="frame"]')).toHaveAttribute('data-pair', 'true')
  await expect(seen.getByTestId('pair-label')).toHaveText(['Before', 'After'])
  await expect(page.getByTestId('the-change').getByTestId('shift-from')).toHaveCount(1)
  await settled()
  for (const img of await seen.locator('img').all()) expect(await img.evaluate((el: HTMLImageElement) => el.naturalWidth)).toBeGreaterThan(0)
  await item('scenario:T1').click()
  const frame = pane().locator('[data-testid="frame"][data-pair="true"]').first()
  await expect(frame.getByTestId('pair-caption').first()).toContainText('two emails')
  // Each side opens itself full size: the Before its own picture, then After next to it in the viewer.
  const sides = frame.getByTestId('pair-side')
  const src = (side: number) => sides.nth(side).getByTestId('pair-frame').getAttribute('src')
  await sides.nth(0).getByTestId('frame-open').click()
  const viewer = page.getByTestId('media-viewer')
  await expect(viewer.getByTestId('viewer-image')).toHaveAttribute('src', (await src(0))!)
  await viewer.getByTestId('viewer-next').click()
  await expect(viewer.getByTestId('viewer-image')).toHaveAttribute('src', (await src(1))!)
  await viewer.getByTestId('viewer-close').click()
  await expect(viewer).toHaveCount(0)
  await sides.nth(1).getByTestId('frame-open').click()
  await expect(viewer.getByTestId('viewer-image')).toHaveAttribute('src', (await src(1))!)
  // Esc closes the picture first; the item stays open under it, and the next Esc goes back to the page.
  await page.keyboard.press('Escape')
  await expect(viewer).toHaveCount(0)
  await expect(pane()).toHaveCount(1)
  await page.keyboard.press('Escape')
  await expect(pane()).toHaveCount(0)
  // An API answer: the old app's beside the change's, each as Flow sent and got it, no credential shown.
  await openCard('review', 'Retry failed card payments')
  await page.getByTestId('tab-read').click()
  await expect(view()).toBeVisible()
  // One line at rest, and opened, the request's line over the answer; Before over the same view, the words marked.
  const api = page.getByTestId('the-change').getByTestId('shift-seen').locator('[data-testid="frame"][data-kind="exchange"]')
  await expect(api).toHaveAttribute('data-pair', 'true')
  await expect(api.getByTestId('exchange-summary')).toHaveText(/GET\s*\/api\/invoices\/inv-1203\s*→\s*200 OK\s*· 140 ms/)
  await expect(api.getByTestId('exchange-panes')).toHaveCount(0)
  await api.getByTestId('exchange-open').click()
  await expect(api.getByTestId('exchange-request')).toHaveAttribute('data-body', 'none')
  await expect(api.getByTestId('exchange-response')).toContainText('retrying')
  await api.locator('[data-testid="side-toggle"][data-side="before"]').click()
  await expect(api).toHaveAttribute('data-side', 'before')
  await expect(api.getByTestId('exchange-response')).toContainText('unpaid')
  await expect(api.getByTestId('exchange-response').getByTestId('diff-word').first()).toBeVisible()
  // A behaviour shown by a command and a call is a checklist: a line each, opening one closes the other. The command
  // two checks name is one session with one command; the one call opens with its line.
  await item('item:U1').click()
  const lines = pane().getByTestId('check-line')
  await expect(lines).toHaveCount(2)
  await expect(pane().getByTestId('terminal')).toHaveCount(0)
  await lines.nth(0).getByTestId('check-line-open').click()
  await expect(pane().getByTestId('terminal')).toHaveCount(1)
  await expect(pane().getByTestId('terminal-facts')).toHaveText('Exited 0')
  await lines.nth(1).getByTestId('check-line-open').click()
  await expect(pane().getByTestId('terminal')).toHaveCount(0)
  await expect(lines.nth(1).getByTestId('exchange-response')).toContainText('retrying')
  await page.keyboard.press('Escape')
  await expect(view()).not.toContainText('flow-demo-token')
  expect(await sideways('[data-testid="evidence-page"]')).toEqual([])
})

for (const theme of ['light', 'dark'] as const) {
  test(`${theme}: a command-line test is a terminal session: its commands at rest, played on Play, Before and After over the same window`, async () => {
    await setTheme(theme)
    await openCard('build', 'Export orders as JSON from the command line')
    await page.getByTestId('tab-behaviour').click()
    await expect(view()).toBeVisible()
    // At rest every run is its prompt lines as text: no terminal is drawn and no recording read until one is played.
    await expect(view().getByTestId('terminal-command').first()).toBeVisible()
    await expect(view().locator('.xterm')).toHaveCount(0)
    // The change: each shift's Was was seen on the base branch, so its session has Before and After, and never says
    // "from the code".
    const change = page.getByTestId('the-change')
    await expect(change.getByTestId('shift')).toHaveCount(2)
    await expect(change.getByTestId('shift-seen')).toHaveCount(2)
    await expect(change.getByTestId('shift-from')).toHaveCount(0)
    const seenBox = change.getByTestId('shift-seen').first()
    const seen = seenBox.getByTestId('terminal')
    await expect(seen).toHaveAttribute('data-pair', 'true')
    await seen.locator('[data-testid="terminal-side"][data-side="before"]').click()
    // The facts sit in a quiet line under the window, never printed into it.
    await expect(seenBox.getByTestId('terminal-facts')).toHaveText(/^Before · Exited 2 · \d+\.\d s$/)
    await seen.getByTestId('terminal-play').click()
    await expect(seen).toHaveAttribute('data-state', 'ended', { timeout: 15_000 })
    await expect(seen.locator('.xterm-rows')).toContainText(/unknown\sformat\s'json'/)
    // The tile: the window at rest with its command, nothing to press, nothing played (drawn once near the view).
    const tile = item('scenario:T1').locator('[data-testid="terminal"][data-size="cell"]')
    await item('scenario:T1').scrollIntoViewIfNeeded()
    await expect(tile.getByTestId('terminal-command')).toHaveText('$ ./bin/shop orders export --format json')
    await expect(tile.locator('button, .xterm')).toHaveCount(0)
    // The pane: the command after its prompt, Play, and the facts in a quiet line under the window, not in it.
    await item('scenario:T1').click()
    const term = pane().locator('[data-testid="terminal"][data-size="full"]').first()
    await expect(term).toHaveAttribute('data-state', 'rest')
    await expect(term.getByTestId('terminal-command')).toHaveText('$ ./bin/shop orders export --format json')
    await expect(term.getByTestId('terminal-play')).toHaveAccessibleName('Play the command')
    const facts = pane().getByTestId('terminal-facts').first()
    await expect(facts).toHaveText(/^Exited 0 · \d+\.\d s$/)
    await expect(pane().locator('.xterm')).toHaveCount(0)
    await settled()
    await screenshot(page, join(shots, `evidence-terminal-rest-${theme}.png`))
    expect(await sideways('[data-testid="item-pane"]')).toEqual([])
    // Play answers at once: Pause in the same frame, the session typing and printing behind it.
    await term.getByTestId('terminal-play').click()
    await expect(term).toHaveAttribute('data-state', 'playing', { timeout: 300 })
    await expect(term.getByTestId('terminal-play')).toHaveText('Pause')
    await expect(term).toHaveAttribute('data-state', 'ended', { timeout: 15_000 })
    const screen = term.getByTestId('terminal-screen')
    await expect(screen).toHaveAttribute('data-fitted', 'true')
    await expect(term.locator('.xterm-rows')).toContainText('$ ./bin/shop orders export --format json')
    await expect(term.locator('.xterm-rows')).toContainText(/Exported\s3\sorders\sas\sJSON/)
    // It fits its column: no line is cut at the edge.
    const [box, drawn] = [await term.boundingBox(), await term.locator('.xterm-screen').boundingBox()]
    expect(drawn!.x + drawn!.width).toBeLessThanOrEqual(box!.x + box!.width + 1)
    await settled()
    await screenshot(page, join(shots, `evidence-terminal-played-${theme}.png`))
    // Replay, then Space on the focused terminal pauses and resumes.
    await term.getByTestId('terminal-play').click()
    await expect(term).toHaveAttribute('data-state', 'playing')
    await term.focus()
    await page.keyboard.press('Space')
    await expect(term).toHaveAttribute('data-state', /paused|ended/)
    if ((await term.getAttribute('data-state')) === 'paused') await page.keyboard.press('Space')
    await expect(term).toHaveAttribute('data-state', 'ended', { timeout: 15_000 })
    // Before over the same window, shown whole at once to compare, its facts in the line under it.
    await term.locator('[data-testid="terminal-side"][data-side="before"]').click()
    await expect(term).toHaveAttribute('data-side', 'before')
    await expect(term.locator('.xterm-rows')).toContainText(/unknown\sformat\s'json'/)
    await expect(facts).toHaveText(/^Before · Exited 2 · /)
    await page.keyboard.press('Escape')
    await expect(pane()).toHaveCount(0)
  })
}

for (const theme of ['light', 'dark'] as const) {
  test(`${theme}: a behaviour proven by many commands is a line a test, a few shown, one terminal open at a time`, async () => {
    await setTheme(theme)
    await openCard('build', 'Export orders as JSON from the command line')
    await page.getByTestId('tab-behaviour').click()
    // One behaviour, one row: the test that failed and every one that passed are under Doesn't work, together, and
    // nothing of it is also Seen working.
    await expect(page.getByTestId('broken-list').getByTestId('page-item')).toHaveCount(1)
    await expect(page.getByTestId('seen-grid').getByTestId('page-item')).toHaveCount(2)
    await item('problem:T9/c1').click()
    await expect(pane().getByTestId('item-pane-sub')).toContainText("Doesn't work")
    const list = pane().getByTestId('checklist')
    const lines = list.getByTestId('check-line')
    // At rest: the first four lines, what each saw and the option it tried, and the rest behind Show N more. The test
    // that failed leads, open, its terminal at rest; no terminal plays. (The light run leaves it so, and the dark run
    // finds it as left, its line played last at rest, ui/kept.ts.)
    await expect(lines).toHaveCount(4)
    await expect(list).toHaveAttribute('data-count', '8')
    await expect(list.getByTestId('checklist-more')).toHaveText('Show 4 more')
    await expect(lines.first()).toHaveAttribute('data-result', 'broken')
    await expect(lines.first()).toHaveAttribute('data-open', 'true')
    await expect(lines.first().getByTestId('check-line-ran')).toHaveText('… --fields order,total')
    await expect(lines.first().getByTestId('terminal')).toHaveAttribute('data-state', 'rest')
    await expect(lines.nth(1)).toHaveAttribute('data-result', 'works')
    await expect(lines.nth(1).getByTestId('check-line-ran')).toHaveText('… --status paid')
    await expect(lines.nth(1).getByTestId('check-line-ran')).toHaveAttribute('title', './bin/shop orders export --format json --status paid')
    await expect(pane().getByTestId('terminal')).toHaveCount(1)
    await expect(pane().locator('.xterm')).toHaveCount(0)
    await settled()
    await screenshot(page, join(shots, `evidence-checklist-${theme}.png`))
    // One click opens a line and plays its terminal at once; another closes it: one terminal at a time.
    await lines.nth(2).getByTestId('check-line-open').click()
    const term = lines.nth(2).getByTestId('terminal')
    await expect(term).toHaveAttribute('data-state', 'playing', { timeout: 300 })
    await expect(term).toHaveAttribute('data-state', 'ended', { timeout: 15_000 })
    await expect(term.locator('.xterm-rows')).toContainText('--since 2026-12-05')
    await expect(lines.nth(2).getByTestId('check-line-checks')).toContainText('Checked: --since keeps the orders placed on or after that day')
    // How long it took is said once, in the facts line under the window, never again by its step.
    await expect(lines.nth(2).getByTestId('terminal-facts')).toHaveText(/^Exited 0 · 0\.8 s$/)
    await expect(lines.nth(2).getByTestId('check-line-checks')).not.toContainText('Run the export')
    await expect(lines.first()).not.toHaveAttribute('data-open', 'true')
    await lines.nth(3).getByTestId('check-line-open').click()
    await expect(pane().getByTestId('terminal')).toHaveCount(1)
    await expect(lines.nth(2)).not.toHaveAttribute('data-open', 'true')
    await expect(lines.nth(3)).toHaveAttribute('data-open', 'true')
    // The rest, in place; the keys reach every line: Tab to one, Enter opens it.
    await list.getByTestId('checklist-more').click()
    await expect(lines).toHaveCount(8)
    await lines.last().getByTestId('check-line-open').focus()
    await page.keyboard.press('Enter')
    await expect(lines.last()).toHaveAttribute('data-open', 'true')
    await expect(pane().getByTestId('terminal')).toHaveCount(1)
    // Left as it was found: the first four, the failed test open (it plays, and comes back at rest).
    await list.getByTestId('checklist-more').click()
    await expect(lines).toHaveCount(4)
    await lines.first().getByTestId('check-line-open').click()
    await expect(lines.first()).toHaveAttribute('data-open', 'true')
    await page.keyboard.press('Escape')
  })
}

test('a terminal keeps the keys for the page: Enter plays it, the arrows still move between items, and one Esc closes the pane', async () => {
  await openCard('build', 'Export orders as JSON from the command line')
  await page.getByTestId('tab-behaviour').click()
  await expect(view()).toBeVisible()
  await item('scenario:T1').click()
  const body = pane().getByTestId('item-pane-body')
  await expect(body).toHaveAttribute('data-item', 'scenario:T1')
  const term = pane().locator('[data-testid="terminal"][data-size="full"]').first()
  await term.focus()
  await page.keyboard.press('Enter')
  await expect(term).toHaveAttribute('data-state', /playing|ended/)
  const screen = term.getByTestId('terminal-screen')
  await expect(screen).toHaveAttribute('data-fitted', 'true')
  // A click on the terminal gives xterm's hidden input the focus; read-only, it is not where the person types.
  await screen.click()
  await expect(pane().locator('.xterm-helper-textarea').first()).toHaveAttribute('readonly', '')
  await page.keyboard.press('ArrowDown')
  await expect(body).not.toHaveAttribute('data-item', 'scenario:T1')
  await page.keyboard.press('Escape')
  await expect(pane()).toHaveCount(0)
})

test('with reduced motion, Play shows the whole session at once, nothing typed', async () => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  try {
    await openCard('build', 'Export orders as JSON from the command line')
    await page.getByTestId('tab-behaviour').click()
    await item('scenario:T1').click()
    const term = pane().locator('[data-testid="terminal"][data-size="full"]').first()
    await term.getByTestId('terminal-play').click()
    await expect(term).toHaveAttribute('data-state', 'ended', { timeout: 3000 })
    await expect(term.locator('.xterm-rows')).toContainText(/Exported\s3\sorders\sas\sJSON/)
    await page.keyboard.press('Escape')
  } finally {
    await page.emulateMedia({ reducedMotion: null })
  }
})
