// Change on anything a card shows of the person's own change (design.md section 49; shared/changethis.ts,
// fixtures-changethis.ts), on demo data. Wherever a build card offers Ask it offers Change: a row, an opened behavior, a
// highlight, a part of a diagram. Change asks what should be different; Flow shows the same thing back, changed, with
// Make this change and Not now, and saying more adjusts it. A question proposes nothing; settling on a change in the same
// conversation does. Made, the item says so at once, while other work runs too. Before the build it goes into the plan.
// A review offers Ask and Raise instead, a finished change Ask alone. Saved in light and dark to
// docs/ux/change-anything-*.png.
import { _electron as electron, expect, test, type ElectronApplication, type Locator, type Page } from '@playwright/test'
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
  userData = mkdtempSync(join(tmpdir(), 'flow-app-change-anything-'))
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ repos: ['/fixture/repo'] }))
  app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root], cwd: root,
    env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '20',
      FLOW_APP_DEMO_REMOVE: 'planned', FLOW_APP_DEMO_CLI: '1', FLOW_APP_DEMO_SHOP: '1' } as Record<string, string>
  })
  page = await app.firstWindow()
  page.on('pageerror', (e) => console.log('pageerror:', (e.stack ?? e.message).slice(0, 1500)))
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1280, 860))
  await page.setViewportSize({ width: 1280, height: 860 })
  await expect(page.getByTestId('board')).toBeVisible({ timeout: 15_000 })
})

test.afterAll(async () => {
  await closeApp(app)
  rmSync(userData, { recursive: true, force: true })
})

async function shoot(name: string) {
  for (const theme of ['light', 'dark'] as const) {
    await app.evaluate(({ nativeTheme }, t) => (nativeTheme.themeSource = t), theme)
    await page.emulateMedia({ colorScheme: theme })
    await expect(page.locator('[data-testid="diagram"][aria-busy="true"]').filter({ visible: true })).toHaveCount(0, { timeout: 15_000 })
    await page.waitForTimeout(250)
    await screenshot(page, join(shots, `change-anything-${name}-${theme}.png`))
  }
  await app.evaluate(({ nativeTheme }) => (nativeTheme.themeSource = 'light'))
  await page.emulateMedia({ colorScheme: 'light' })
}

async function open(board: 'build' | 'review', title: string, tab: string) {
  await page.getByTestId(`nav-${board}`).click()
  await page.getByTestId('tile').filter({ hasText: title }).locator('.tile-title').click()
  await expect(page.getByTestId('change-title')).toBeVisible()
  await page.getByTestId(`tab-${tab}`).click()
}

const panel = () => page.getByTestId('inline-ask')
const offer = () => panel().getByTestId('change-offer')
const input = () => panel().getByTestId('composer-input')
const answered = () => expect(panel().getByTestId('turn').last()).toHaveAttribute('data-state', 'done', { timeout: 20_000 })

async function say(text: string) {
  await input().fill(text)
  await input().press('Enter')
  await answered()
}
async function closePanel() {
  await panel().getByTestId('inline-close').click()
  await expect(panel()).toHaveCount(0)
}

/** However tall the offer: its buttons and the message box are both in sight, inside the panel. */
async function allInSight() {
  await expect(offer().getByTestId('change-make')).toBeInViewport({ ratio: 1 })
  const p = (await panel().boundingBox())!
  for (const el of [offer().getByTestId('change-make'), input()]) {
    const b = (await el.boundingBox())!
    expect(b.y).toBeGreaterThanOrEqual(p.y)
    expect(b.y + b.height).toBeLessThanOrEqual(p.y + p.height)
  }
}

const BUILT = 'Export members as CSV'

test('everything that can be asked about on a build can be changed, on every tab', async () => {
  for (const tab of ['behaviour', 'built']) {
    await open('build', BUILT, tab)
    const asks = page.getByTestId('ask-actions')
    await expect(asks.first()).toBeAttached({ timeout: 15_000 })
    const pairs = await asks.evaluateAll((all) => all.map((a) => ({ ask: Boolean(a.querySelector('[data-testid=ask-this]')), change: Boolean(a.querySelector('[data-testid=change-this]')), raise: Boolean(a.querySelector('[data-testid=comment-this]')) })))
    expect(pairs.length, tab).toBeGreaterThan(0)
    expect(pairs.every((p) => p.ask && p.change && !p.raise), tab).toBe(true)
  }
  // Inside an opened behavior too: itself, and each choice made about it.
  await page.getByTestId('tab-behaviour').click()
  const items = page.getByTestId('page-item')
  let choices = 0
  for (let i = 0; i < Math.min(await items.count(), 6); i++) {
    await items.nth(i).click()
    const pane = page.getByTestId('item-pane')
    await expect(pane.getByTestId('pane-change')).toBeVisible()
    choices += await pane.getByTestId('choice-ask').count()
    await expect(pane.getByTestId('choice-change')).toHaveCount(await pane.getByTestId('choice-ask').count())
    await pane.getByTestId('item-back').click()
  }
  expect(choices).toBeGreaterThan(0)
})

test('Change asks what should be different, shows the same thing back changed, and is made in one click', async () => {
  await open('build', BUILT, 'built')
  const row = page.getByTestId('deviation').first()
  await row.getByTestId('change-this').click()
  await expect(panel().getByTestId('inline-change')).toHaveText('Change this')
  await expect(input()).toBeFocused()
  await expect(input()).toHaveAttribute('placeholder', 'What should be different?')
  await expect(panel().getByTestId('chat-suggestions')).toHaveCount(0)
  await say('Read the members in one query')
  await expect(panel().getByTestId('turn').first()).toContainText('Change this: Read the members in one query')
  await expect(offer()).toHaveAttribute('data-state', 'open')
  await expect(offer().getByTestId('change-summary')).toHaveText('Read the members in one query')
  await expect(offer().getByTestId('diff-before')).toContainText('1,000 at a time')
  await expect(offer().getByTestId('diff-after')).toContainText('Read the members in one query.')
  await expect(offer().getByTestId('change-also')).toBeVisible()
  await expect(offer().getByTestId('change-stays')).toBeVisible()
  // Built already: nothing is planned or approved again, so nothing says it is.
  await expect(offer().getByTestId('change-note')).toHaveCount(0)
  // The row says it waits for an answer.
  await expect(row.getByTestId('item-change')).toHaveAttribute('data-state', 'offer')
  await allInSight()
  await shoot('offer')
  // Saying more adjusts it: the newer offer takes its place.
  await expect(input()).toHaveAttribute('placeholder', 'Say how to adjust it')
  await say('Read the members in one query, up to 10,000')
  await expect(offer().getByTestId('change-summary')).toHaveText('Read the members in one query, up to 10,000')
  await expect(row.getByTestId('item-change')).toHaveCount(1)
  // Made in one click, said at once on the offer and on its row; the first render after the click has it.
  await offer().getByTestId('change-make').click()
  await expect(offer().getByTestId('item-change')).toHaveAttribute('data-state', 'making', { timeout: 500 })
  await expect(row.getByTestId('item-change')).toHaveAttribute('data-state', 'making', { timeout: 500 })
  await expect(row.getByTestId('item-change')).toContainText('Changing to: Read the members in one query, up to 10,000')
  await expect(offer().getByTestId('change-make')).toHaveCount(0)
  await offer().getByTestId('change-show').click()
  await expect(offer().getByTestId('diff-after')).toBeVisible()
  await closePanel()
  await shoot('making')
  // The decision it became is on Decisions, as every change after the build.
  await page.getByTestId('tab-decisions').click()
  await expect(page.getByTestId('decision-change-status').first()).toBeVisible({ timeout: 10_000 })
  // Back on the row, its conversation is one click away.
  await page.getByTestId('tab-built').click()
  await page.getByTestId('deviation').first().getByTestId('item-change-open').click()
  await expect(offer()).toBeVisible()
  await closePanel()
})

test('asking proposes nothing; settling on a change in the same conversation does', async () => {
  await open('build', BUILT, 'built')
  const row = page.getByTestId('deviation').nth(1)
  await row.getByTestId('ask-this').click()
  await expect(panel().getByTestId('inline-change')).toHaveCount(0)
  await say('What if it kept the old name?')
  await expect(offer()).toHaveCount(0)
  await expect(row.getByTestId('item-change')).toHaveCount(0)
  await say('Yes, let’s do that')
  await expect(offer()).toHaveAttribute('data-state', 'open')
  await offer().getByTestId('change-not-now').click()
  await expect(offer()).toHaveCount(0)
  await expect(row.getByTestId('item-change')).toHaveCount(0)
  await closePanel()
})

test('a part of a diagram: Ask or Change at the part; the offer is the diagram, drawn as it would be', async () => {
  await open('build', BUILT, 'built')
  const flow = page.getByTestId('how-built').getByTestId('flow').first()
  await flow.getByTestId('show-row').click()
  const diagram = flow.getByTestId('diagram').first()
  await expect(diagram).toHaveAttribute('aria-busy', 'false', { timeout: 15_000 })
  // The whole diagram, from the row's Change.
  await flow.locator('.askable').filter({ has: page.getByTestId('diagram') }).first().getByTestId('change-this').click()
  await say('Say who it is for')
  await expect(offer()).toHaveAttribute('data-form', 'diagram')
  await expect(offer().getByTestId('diagram')).toBeVisible()
  await expect(offer().getByTestId('change-diagram')).toHaveAttribute('data-side', 'after')
  await allInSight()
  await shoot('diagram')
  await offer().getByTestId('change-diagram-flip').click()
  await expect(offer().getByTestId('change-diagram')).toHaveAttribute('data-side', 'now')
  await offer().getByTestId('change-not-now').click()
  await closePanel()
  // One part of it, in its full-size view.
  await diagram.click()
  const full = page.getByTestId('diagram-full')
  await expect(full.getByTestId('diagram-hint')).toContainText('ask about or change')
  await full.locator('svg text.messageText').first().click()
  await expect(full.getByTestId('selection-ask').getByRole('button')).toHaveText(['Ask', 'Change'])
  await full.getByTestId('change-selection').click()
  await expect(panel().getByTestId('inline-change')).toBeVisible()
  await expect(panel().getByTestId('inline-source')).toContainText('sequence diagram')
  await closePanel()
  await page.keyboard.press('Escape')
  await expect(full).toHaveCount(0)
})

test('an opened behavior, and any words highlighted, can be changed; its tile says so', async () => {
  await open('build', 'Export orders as JSON from the command line', 'behaviour')
  const list = page.getByTestId('evidence-page')
  await expect(list).toBeVisible()
  const tile = list.getByTestId('page-item').first()
  const title = (await tile.getByTestId('item-title').innerText()).trim()
  await tile.click()
  const pane = page.getByTestId('item-pane')
  await expect(pane.getByTestId('pane-ask')).toBeVisible()
  await expect(pane.getByTestId('pane-raise')).toHaveCount(0)
  await pane.getByTestId('pane-change').click()
  await say('Say how many orders it wrote')
  await expect(offer()).toHaveAttribute('data-state', 'open')
  await offer().getByTestId('change-make').click()
  await expect(pane.getByTestId('item-change').first()).toHaveAttribute('data-state', 'making', { timeout: 500 })
  await closePanel()
  await pane.getByTestId('item-back').click()
  await expect(list.getByTestId('page-item').filter({ hasText: title }).first().getByTestId('item-changing')).toHaveText('Changing')
  await shoot('page')
  // Any words highlighted: Ask or Change.
  await page.getByTestId('page-headline').or(page.getByTestId('shift-now')).first().selectText()
  await page.getByTestId('page-headline').or(page.getByTestId('shift-now')).first().dispatchEvent('mouseup', { bubbles: true })
  await expect(page.getByTestId('selection-ask').getByRole('button')).toHaveText(['Ask', 'Change'])
  await page.getByTestId('change-selection').click()
  await expect(panel().getByTestId('inline-change')).toBeVisible()
  await closePanel()
  // A line of The change: what its row says of the change asked of it is never under the conversation.
  const shift = page.getByTestId('shift').first()
  await shift.scrollIntoViewIfNeeded()
  await shift.getByTestId('change-this').click()
  await say('Say how long it took')
  const said = shift.getByTestId('item-change')
  await expect(said).toHaveAttribute('data-state', 'offer')
  await expect.poll(async () => {
    const [p, l] = [(await panel().boundingBox())!, (await said.boundingBox())!]
    return p.y >= l.y + l.height || p.y + p.height <= l.y || p.x >= l.x + l.width
  }).toBe(true)
  await offer().getByTestId('change-not-now').click()
  await closePanel()
})

test('before the build it goes into the plan, by the plan’s own conversation', async () => {
  await open('build', 'Let admins remove a member', 'behaviour')
  const row = page.getByTestId('q-plan').getByTestId('criterion').first()
  await row.getByTestId('change-this').click()
  await say('Only owners can remove an admin')
  await expect(offer()).toHaveAttribute('data-state', 'open')
  await allInSight()
  await shoot('plan')
  await offer().getByTestId('change-make').click()
  await expect(row.getByTestId('item-change')).toHaveAttribute('data-state', /making|made/, { timeout: 1000 })
  await expect(row.getByTestId('item-change')).toContainText('In the plan now: Only owners can remove an admin', { timeout: 20_000 })
  await closePanel()
  await page.getByTestId('tab-conversation').click()
  await expect(page.getByTestId('chat')).toContainText('Change the plan: Only owners can remove an admin')
})

test('Change what’s built opens where the person is, never another tab', async () => {
  for (const tab of ['behaviour', 'built']) {
    await open('build', BUILT, tab)
    await page.getByTestId('change-what-open').click()
    await expect(page.getByTestId('change-what')).toHaveAttribute('data-state', 'asking')
    await expect(page.getByTestId(`tab-${tab}`)).toHaveAttribute('aria-current', 'page')
    await expect(page.getByTestId('change-what-box')).toBeFocused()
    await page.getByTestId('change-what-cancel').click()
    await expect(page.getByTestId('change-what')).toHaveCount(0)
  }
})

test('on a review: Ask or Raise, never Change, an opened behavior included', async () => {
  await open('review', 'Search your orders', 'read')
  await expect(page.getByTestId('evidence-page')).toBeVisible({ timeout: 10_000 })
  await expect(page.getByTestId('change-this')).toHaveCount(0)
  await page.getByTestId('page-item').first().click()
  const pane = page.getByTestId('item-pane')
  await expect(pane.getByTestId('pane-change')).toHaveCount(0)
  await pane.getByTestId('pane-raise').click()
  await expect(page.getByTestId('comment-sheet').or(page.getByRole('complementary', { name: 'Comment on this' }))).toBeVisible()
})

test('Change stays Change until something is said, minimized or not; pressed again it is ready to type in', async () => {
  await open('build', BUILT, 'built')
  const row = page.getByTestId('build-choice').first()
  await row.getByTestId('change-this').click()
  await expect(panel().getByTestId('inline-change')).toBeVisible()
  await panel().getByTestId('ask-minimize').click()
  await expect(panel()).toHaveCount(0)
  await page.getByTestId('ask-dock-chip').first().locator('button').first().click()
  await expect(panel().getByTestId('inline-change')).toBeVisible()
  await expect(input()).toHaveAttribute('placeholder', 'What should be different?')
  await say('Keep the file on the server for a day')
  await expect(panel().getByTestId('inline-change')).toHaveCount(0)
  await row.getByTestId('change-this').click()
  await expect(panel().getByTestId('inline-change')).toBeVisible()
  await expect(input()).toBeFocused()
  // Another part of the page has the focus, and Change is pressed once more: the box takes it back.
  await panel().getByTestId('inline-close').focus()
  await row.getByTestId('change-this').click()
  await expect(input()).toBeFocused()
  await offer().getByTestId('change-not-now').click()
  await closePanel()
})

test('a row folded as read, and one folded shut, still say what becomes of a change asked of them', async () => {
  await open('build', BUILT, 'built')
  const row = page.getByTestId('deviation').first()
  await expect(row.getByTestId('item-change')).toBeVisible()
  await row.getByTestId('read-mark').getByRole('checkbox').check()
  await expect(row).toHaveAttribute('data-read-collapsed', '')
  await expect(row.getByTestId('deviation-why')).toBeHidden()
  await expect(row.getByTestId('item-change')).toBeVisible()
  await shoot('read')
  await row.getByTestId('read-mark').getByRole('checkbox').uncheck()
  // An API: changed where its request and response show, and still said once the row is closed.
  const route = page.getByTestId('underneath-route').first()
  if (!(await route.isVisible())) await page.getByTestId('underneath-fold').getByTestId('show-row').first().click()
  await route.scrollIntoViewIfNeeded()
  await route.getByTestId('show-row').click()
  await route.getByTestId('change-this').first().click()
  await say('Send back how many members it has')
  await expect(offer()).toHaveAttribute('data-form', 'code')
  await expect(offer().getByTestId('change-breaks')).toBeVisible()
  await allInSight()
  await shoot('api')
  await offer().getByTestId('change-make').click()
  await expect(route.getByTestId('item-change')).toHaveCount(1)
  await closePanel()
  await route.getByTestId('show-row').click()
  await expect(route.getByTestId('change-this')).toHaveCount(0)
  await expect(route.getByTestId('item-change')).toHaveCount(1)
  await expect(route.getByTestId('item-change')).toContainText('Send back how many members it has')
})

test('a risk to decide can be changed too, where none of its answers says what the person wants', async () => {
  await open('build', BUILT, 'decisions')
  const choice = page.getByTestId('change-choice').and(page.locator('[data-kind="risk"]')).first()
  await choice.scrollIntoViewIfNeeded()
  await choice.getByTestId('choice-change-flow').click()
  await say('Only admins can export')
  await expect(offer()).toHaveAttribute('data-state', 'open')
  await expect(choice.getByTestId('item-change')).toHaveAttribute('data-state', 'offer')
  await offer().getByTestId('change-not-now').click()
  await expect(choice.getByTestId('item-change')).toHaveCount(0)
  await closePanel()
})

test('the diagram an offer shows opens full size over the panel, to look at only; Esc closes it and the panel stays', async () => {
  await open('build', BUILT, 'built')
  const flow = page.getByTestId('how-built').getByTestId('flow').first()
  if (!(await flow.getByTestId('diagram').count())) await flow.getByTestId('show-row').click()
  await flow.locator('.askable').filter({ has: page.getByTestId('diagram') }).first().getByTestId('change-this').click()
  await say('Say when it ends')
  await expect(offer().getByTestId('diagram')).toHaveAttribute('aria-busy', 'false', { timeout: 15_000 })
  await offer().getByTestId('diagram-expand').click()
  const full = page.getByTestId('diagram-full')
  await expect(full).toBeVisible()
  await expect(full.getByTestId('diagram-hint')).not.toContainText('ask about')
  // On top: a click in the middle of it reaches it, not the panel under it.
  expect(await full.evaluate((el) => {
    const b = document.querySelector('[data-testid="inline-ask"]')!.getBoundingClientRect()
    return el.contains(document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2))
  })).toBe(true)
  await full.locator('svg text.messageText').first().click()
  await expect(page.getByTestId('selection-ask')).toHaveCount(0)
  await page.keyboard.press('Escape')
  await expect(full).toHaveCount(0)
  await expect(offer()).toBeVisible()
  await offer().getByTestId('change-not-now').click()
  await closePanel()
})

const noSideways = (at: Locator) => at.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)
test('narrow: the buttons stay beside their row, and nothing scrolls sideways', async () => {
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(720, 820))
  await page.setViewportSize({ width: 720, height: 820 })
  await open('build', BUILT, 'built')
  await page.getByTestId('deviation').first().getByTestId('change-this').click()
  await expect(panel()).toHaveAttribute('data-mode', 'sheet')
  await say('Read them in one query')
  await expect(offer()).toBeVisible()
  expect(await noSideways(panel())).toBe(true)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
  await allInSight()
  await shoot('narrow')
})
