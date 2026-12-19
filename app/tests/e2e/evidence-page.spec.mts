// The evidence-led Behaviour page (0.5.0, issue #85; shared/page.ts, components/behaviour/page/): a review whose record
// carries `page` (FLOW_APP_DEMO_SHOP, "Search your orders" in acme's shop, whose page is the engine's own:
// fixtures/record/shop-orders-page.json, from tests/page_test.py --write-app-fixture) shows what was seen working, what doesn't
// work, what was never seen running and the unchanged line, counted in one strip that equals the groups. One pane
// shows one item at a time: opening another replaces it, the page never grows, the arrow keys move through the items.
// A finding a seen failure shows is decided in that pane and is not on Findings. Before and after boxes wrap their
// long lines, mark the words that differ, and put a condition comment on its own line, in the pane and in the old
// view alike. Saved in light and dark to docs/ux/evidence-page-*.png.
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeApp } from '../helpers/close-app.mts'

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
    env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '20', FLOW_APP_DEMO_SHOP: '1' } as Record<string, string>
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
const item = (key: string) => view().locator(`[data-testid="page-item"][data-key="${key}"]`)

async function openPage() {
  await openCard('review', 'Search your orders')
  await page.getByTestId('tab-read').click()
  await expect(view()).toBeVisible()
  await page.evaluate(() => document.querySelector('.content')?.scrollTo(0, 0))
}

/** Every picture in view loaded, so a screenshot or a height is the settled one. */
async function settled() {
  await view().evaluate(async (el) => {
    for (const img of el.querySelectorAll('img')) {
      img.loading = 'eager'
      if (!img.complete) await new Promise((r) => ((img.onload = r), (img.onerror = r)))
    }
  })
  await page.evaluate(() => Promise.all(document.getAnimations().map((a) => a.finished.catch(() => null))))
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
    await expect(page.getByTestId('page-headline')).toHaveText('Lets a shopper search their own orders by a word, ten at a time, newest first')
    // The strip is the groups' own lengths, in the page's order.
    await expect(page.getByTestId('strip-count')).toHaveText(['8 seen working', "1 doesn't work", '5 never seen running', 'nothing else changed (5 checks)'])
    expect(await view().locator('section[data-group]').evaluateAll((xs) => xs.map((x) => x.getAttribute('data-group')))).toEqual(['working', 'broken', 'unseen', 'unchanged'])
    await expect(page.getByTestId('seen-grid').getByTestId('page-item')).toHaveCount(8)
    await expect(page.getByTestId('broken-list').getByTestId('page-item')).toHaveCount(1)
    const broken = item(`problem:${BUG}`)
    await expect(broken.getByTestId('item-saw')).toHaveText('Saw: Older was still there on page 2 and opened an empty page 3')
    await expect(broken.getByTestId('item-expected')).toHaveText('Expected: Older is hidden on the last full page')
    // The change in action: its key frames left to right, the recording one click away.
    await expect(page.getByTestId('action-frame')).toHaveCount(2)
    await expect(page.getByTestId('watch-action')).toBeVisible()
    await settled()
    await page.screenshot({ path: join(shots, `evidence-page-${theme}.png`) })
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

test('three items open in one pane, replaced each time, and the page never grows', async () => {
  await setTheme('light')
  await openPage()
  await settled()
  // The pane sits beside the page: every item stays clear of it, one click away, and opening the next one replaces
  // what the pane shows without the page growing.
  let before = 0
  for (const key of ['scenario:T1', 'scenario:T4', `problem:${BUG}`]) {
    await item(key).click()
    await expect(item(key)).toBeVisible()
    const box = (await item(key).boundingBox())!
    const side = (await pane().boundingBox())!
    expect(box.x + box.width).toBeLessThanOrEqual(side.x)
    await expect(pane()).toHaveCount(1)
    await expect(pane().getByTestId('item-pane-body')).toHaveAttribute('data-item', key)
    await expect(item(key)).toHaveAttribute('data-open', 'true')
    await expect(view().locator('[data-testid="page-item"][data-open]')).toHaveCount(1)
    before ||= await height()
    expect(await height()).toBe(before)
  }
  // No fetch on a click: the pane shows the next item in the frame the click lands in (well under 100 ms).
  const took = await page.evaluate(() => new Promise<number>((done) => {
    const body = () => document.querySelector('[data-testid="item-pane-body"]')
    const t0 = performance.now()
    const seen = new MutationObserver(() => body()?.getAttribute('data-item') === 'scenario:T1' && (seen.disconnect(), done(performance.now() - t0)))
    seen.observe(document.body, { subtree: true, attributes: true, childList: true })
    ;(document.querySelector('[data-testid="evidence-page"] [data-testid="page-item"][data-key="scenario:T1"]') as HTMLElement).click()
  }))
  expect(took).toBeLessThan(100)
  await item(`problem:${BUG}`).click()
  // The broken row: what was seen and expected, each check, and its finding's choices.
  await expect(pane().getByTestId('pane-saw')).toContainText('Expected: Older is hidden on the last full page')
  await expect(pane().getByTestId('pane-case')).toHaveCount(2)
  await expect(pane().getByTestId('pane-frame')).toHaveCount(2)
  // The arrow keys move through the items, in the page's order, in the same pane.
  await page.keyboard.press('ArrowUp')
  await expect(pane().getByTestId('item-pane-body')).toHaveAttribute('data-item', 'you:obs:1')
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('ArrowDown')
  await expect(pane().getByTestId('item-pane-body')).toHaveAttribute('data-item', 'scenario:H1')
  await expect(pane()).toHaveCount(1)
  expect(await height()).toBe(before)
  await page.keyboard.press('Escape')
  await expect(pane()).toHaveCount(0)
})

test('the recording plays in the pane, only when asked', async () => {
  await setTheme('light')
  await openPage()
  await item('scenario:T1').click()
  await expect(pane().getByTestId('pane-video')).toHaveCount(0)
  await pane().getByTestId('watch-recording').click()
  await expect(pane().getByTestId('pane-video')).toBeVisible()
  await page.keyboard.press('Escape')
  await page.getByTestId('watch-action').click()
  await expect(pane().getByTestId('item-pane-body')).toHaveAttribute('data-item', 'scenario:T1')
  await expect(pane().getByTestId('pane-video')).toBeVisible()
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
    await page.screenshot({ path: join(shots, `evidence-page-pane-${theme}.png`) })
    await page.keyboard.press('Escape')
    // Findings lists what was only read in the code; the paging finding is the page's.
    await page.getByTestId('tab-decisions').click()
    const rows = page.getByTestId('findings').getByTestId('finding-row')
    await expect(rows.filter({ hasText: "A search without a shop id reads every shop's orders" })).toHaveCount(1)
    await expect(page.getByTestId('findings').locator(`[data-entity="${BUG}"]`)).toHaveCount(0)
    await page.getByTestId('tab-read').click()
  })
}

test('deciding the finding in the pane shows at once', async () => {
  await setTheme('light')
  await openPage()
  await item(`problem:${BUG}`).click()
  const finding = pane().locator(`[data-testid="pane-finding"][data-key="${BUG}"]`)
  await finding.getByTestId('finding-drop').click()
  // Drop it asks for an optional note in the row first; Enter decides.
  await page.keyboard.press('Enter')
  await expect(finding.getByTestId('finding-row')).toHaveAttribute('data-state', 'drop')
  await finding.getByTestId('finding-undo').click()
  await expect(finding.getByTestId('finding-row')).toHaveAttribute('data-state', 'open')
  await page.keyboard.press('Escape')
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
  // The old view's contract cards (How it's built on a build card) draw the same boxes.
  await openCard('build', 'Export members as CSV')
  await page.getByTestId('tab-built').click()
  const built = page.getByTestId('how-built')
  for (let i = 0; i < 20; i++) {
    const closed = built.locator('[data-testid="show-row"][aria-expanded="false"]')
    if (!(await closed.count()) || (await built.getByTestId('contract-diff').count())) break
    await closed.first().click()
  }
  const changed = built.getByTestId('contract-diff').first()
  await expect(changed).toBeVisible()
  await expect(changed.getByTestId('diff-after').getByTestId('diff-word').first()).toBeVisible()
  await expect(changed.getByTestId('diff-after')).toContainText('"members"')
  expect(await sideways('[data-testid="how-built"]')).toEqual([])
  await expect(built.getByTestId('sibling').first()).toContainText('Compared with the most similar one that already exists')
})
