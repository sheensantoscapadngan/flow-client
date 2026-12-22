// Change what's built (design.md section 25), on demo data (FLOW_APP_DEMO_CHANGE=1, fixtures-change.ts): "Export orders
// as CSV" for the shop acme is built. Nobody changes its plan now: the chat's tools, ⋯ and ⌘K offer Change what's built,
// never Change the plan. The person says "Leave out archived orders"; Flow records it as a decision, and its fix waits,
// then is made, with the plan brought in line, and the stage never goes back. Any other decision recorded on the built
// card (Record a decision, a proposal accepted) is made the same way, its row saying where it stands; one the code
// already follows (CSV, in the demo) makes nothing. A change that changes what the change is for (invoices, in the demo)
// suggests a new card, which opens New change holding its words. Re-planning from scratch stays, rare, in ⋯. Saved in
// light and dark, and in a narrow window, to docs/ux/change-what-it-does-*.png.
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
  userData = mkdtempSync(join(tmpdir(), 'flow-app-change-what-'))
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ repos: ['/fixture/repo'] }))
  app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root],
    cwd: root,
    env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '4',
      FLOW_APP_DEMO_CHANGE: '1' } as Record<string, string>
  })
  page = await app.firstWindow()
  page.on('pageerror', (e) => console.log('pageerror:', (e.stack ?? e.message).slice(0, 1500)))
  await size(1200, 860)
  await page.evaluate(() => localStorage.clear())
  await expect(page.getByTestId('board')).toBeVisible({ timeout: 15_000 })
})

test.afterAll(async () => {
  await closeApp(app)
  rmSync(userData, { recursive: true, force: true })
})

async function size(width: number, height: number) {
  await app.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setContentSize(w, h), [width, height])
  await page.setViewportSize({ width, height })
}

async function shoot(name: string) {
  for (const theme of ['light', 'dark'] as const) {
    await app.evaluate(({ nativeTheme }, t) => (nativeTheme.themeSource = t), theme)
    await page.emulateMedia({ colorScheme: theme })
    await page.waitForTimeout(200)
    await screenshot(page, join(shots, `change-what-it-does-${name}-${theme}.png`))
  }
  await app.evaluate(({ nativeTheme }) => (nativeTheme.themeSource = 'light'))
  await page.emulateMedia({ colorScheme: 'light' })
}

const panel = () => page.getByTestId('change-what')
const step = (id: string) => page.locator(`[data-testid=step][data-step=${id}]`)
const noSideways = async () => expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)

test('built: Change what’s built is offered, never Change the plan', async () => {
  await page.getByTestId('nav-build').click()
  await page.getByTestId('tile').filter({ hasText: 'Export orders as CSV' }).locator('.tile-title').click()
  await expect(page.getByTestId('change-title')).toHaveText('Export orders as CSV')
  await page.getByTestId('tab-conversation').click()
  await expect(page.getByTestId('chat')).toBeVisible()
  await expect(page.getByTestId('change-plan')).toHaveCount(0)
  await expect(page.getByTestId('change-what-open')).toHaveText('Change what’s built')
  // ⋯: only the rare Re-plan from scratch; Change what’s built is the card's own, and no Change the plan.
  await page.getByTestId('more').click()
  await expect(page.getByTestId('menu-change-what')).toHaveCount(0)
  await expect(page.getByTestId('menu-replan')).toHaveText('Re-plan from scratch')
  await expect(page.getByRole('menuitem', { name: 'Change the plan' })).toHaveCount(0)
  await page.keyboard.press('Escape')
  // In sight from every tab, beside the tabs, once.
  for (const t of ['behaviour', 'decisions', 'built', 'conversation']) {
    await page.getByTestId(`tab-${t}`).click()
    await expect(page.getByTestId('change-what-open'), t).toHaveCount(1)
  }
  // ⌘K from another tab: the same.
  await page.getByTestId('tab-behaviour').click()
  await page.keyboard.press('ControlOrMeta+k')
  await expect(page.getByTestId('palette')).toContainText('Change what’s built')
  await expect(page.getByTestId('palette')).not.toContainText('Change the plan')
  await page.keyboard.press('Escape')
  await page.getByTestId('tab-conversation').click()
})

test('every chat, the Decisions tab and ⌘K on the Chat tab offer it; a chat that says so offers it under the reply', async () => {
  // A new chat of its own has it beside the tabs too (79.14: it was only in the Main chat).
  await page.getByTestId('chat-new').click()
  await expect(page.getByTestId('chat-chip').last()).toHaveAttribute('data-active', 'true')
  await expect(page.getByTestId('change-what-open')).toHaveText('Change what’s built')
  // Said in that chat, it is offered under the reply, in one click.
  await page.getByTestId('composer-input').fill('Leave out archived orders, they only clutter the file')
  await page.getByTestId('composer-input').press('Enter')
  await expect(page.getByTestId('turn').last()).toHaveAttribute('data-state', 'done', { timeout: 20_000 })
  const offer = page.locator('[data-testid=chat-proposal][data-kind=behaviour_change]')
  await expect(offer).toContainText('This changes what’s built', { timeout: 10_000 })
  await expect(offer.getByTestId('change-what-proposal')).toHaveText('Change what’s built')
  // Offered once: the tab row's steps aside while the reply's offer shows.
  await expect(page.getByTestId('change-what-open')).toHaveCount(0)
  await offer.getByTestId('just-discuss').click()
  await expect(page.getByTestId('change-what-open')).toBeVisible()
  await expect(offer).toHaveCount(0)
  // ⌘K on the Chat tab, not only on the others.
  await page.keyboard.press('ControlOrMeta+k')
  await page.getByTestId('palette-input').fill('change what')
  await expect(page.getByTestId('palette-item').filter({ hasText: 'Change what’s built' })).toHaveCount(1)
  await page.keyboard.press('Escape')
  // The Decisions tab: Change what’s built beside the tabs and Record a decision at its foot, both in sight; the first
  // opens at the foot, without leaving the tab.
  await page.getByTestId('tab-decisions').click()
  const foot = page.getByTestId('decisions-foot')
  await expect(page.getByTestId('change-what-open')).toBeVisible()
  await expect(foot.getByTestId('record-decision-open')).toBeVisible()
  await expect(foot.getByTestId('record-decision-open')).toHaveText('Record a decision')
  await page.getByTestId('change-what-open').click()
  await expect(foot.getByTestId('change-what')).toHaveAttribute('data-state', 'asking')
  await expect(page.getByTestId('tab-decisions')).toHaveAttribute('aria-current', 'page')
  await foot.getByTestId('change-what').scrollIntoViewIfNeeded()
  await shoot('decisions')
  await foot.getByTestId('change-what-cancel').click()
  await expect(foot.getByTestId('change-what')).toHaveCount(0)
  await page.getByTestId('tab-conversation').click()
})

test('Leave out archived orders: recorded as a decision, its fix waits, then is made; the stage stays', async () => {
  const before = await step('discussion').getAttribute('data-status')
  await page.getByTestId('change-what-open').click()
  await expect(panel()).toHaveAttribute('data-state', 'asking')
  await expect(page.getByTestId('change-what-box')).toBeFocused()
  // One question for both kinds of change: an example of each.
  await expect(page.getByTestId('change-what-box')).toHaveAttribute('placeholder', /Leave out archived orders.*background job instead of polling/)
  await page.getByTestId('change-what-box').fill('Leave out archived orders')
  await expect(panel()).toContainText('Nothing is planned or approved again.')
  await shoot('ask')
  // A narrow window: the box and its buttons wrap inside the chat, nothing scrolls sideways.
  await size(760, 860)
  await page.waitForTimeout(300)
  await noSideways()
  await shoot('narrow')
  await size(1200, 860)

  await page.getByTestId('change-what-record').click()
  // Recorded: Flow makes the code do it (the fix is due, nothing serious waits), and says so.
  await expect(panel()).toHaveAttribute('data-state', 'recorded', { timeout: 10_000 })
  await expect(page.getByTestId('change-what-text')).toHaveText('Leave out archived orders')
  await expect(page.getByTestId('change-what-says')).toHaveText('Recorded. Flow is making the code do it, and bringing the plan in line.')
  await shoot('pending')
  // Made: the code does it and the plan says so; no plan session, nothing to approve, the stage where it was.
  await expect(panel()).toHaveAttribute('data-state', 'made', { timeout: 20_000 })
  await expect(page.getByTestId('change-what-says')).toHaveText('Done: the code does it now, and the plan says so.')
  await expect(page.getByTestId('replan-banner')).toHaveCount(0)
  await expect(step('discussion')).toHaveAttribute('data-status', before ?? 'now')
  await expect(step('planning')).toHaveAttribute('data-status', 'done')
  await shoot('made')
  // It is a decision on the record, on Decisions, its row saying the same.
  await page.getByTestId('tab-decisions').click()
  const row = page.getByTestId('decisions-changes').getByTestId('decision').filter({ hasText: 'Leave out archived orders' })
  await expect(row.getByTestId('decision-change-status')).toHaveText('Done', { timeout: 10_000 })
  await page.getByTestId('tab-conversation').click()
  await page.getByTestId('change-what-close').click()
  await expect(panel()).toHaveCount(0)
})

test('Record a decision on the built card: Flow makes the code follow it, said on the decision’s own row', async () => {
  // Every draft asked of the fixture, to see that the Decisions tab never drafts from a conversation.
  await app.evaluate(() => {
    type F = { draftRecord: (n: string, a: Record<string, unknown>) => Promise<unknown> }
    const g = globalThis as unknown as { __drafts: Record<string, unknown>[]; __flowFixtures: F }
    g.__drafts = []
    const f = g.__flowFixtures
    const draft = f.draftRecord.bind(f)
    f.draftRecord = async (n, a) => (g.__drafts.push(a), draft(n, a))
  })
  const drafts = () => app.evaluate(() => (globalThis as unknown as { __drafts: Record<string, unknown>[] }).__drafts)
  await page.getByTestId('tab-decisions').click()
  const foot = page.getByTestId('decisions-foot')
  // No conversation in view: the box opens at once, nothing read first, and no proposal from the chat.
  await foot.getByTestId('record-decision-open').click()
  await expect(foot.getByTestId('record-say-form')).toBeVisible({ timeout: 500 })
  await expect(foot.getByTestId('record-say-form')).toContainText('Say what was decided, in your own words')
  await expect(page.getByTestId('record-drafting')).toHaveCount(0)
  await expect(foot.getByTestId('record-proposal')).toHaveCount(0)
  expect(await drafts()).toEqual([])
  // Cancel closes it; it opens again at once.
  await foot.getByRole('button', { name: 'Cancel' }).click()
  await expect(foot.getByTestId('record-say-form')).toHaveCount(0)
  await foot.getByTestId('record-decision-open').click()
  await expect(foot.getByTestId('record-say-form')).toBeVisible({ timeout: 500 })
  // In the person's words: Flow drafts the decision from them alone, ready to record.
  await foot.getByTestId('record-say').fill('Name the file after the shop, because people keep exports from several shops')
  await foot.getByTestId('record-say-submit').click()
  const proposal = foot.getByTestId('record-proposal')
  await expect(proposal).toHaveCount(1, { timeout: 10_000 })
  await expect(proposal.getByTestId('record-proposal-main')).toHaveText('Name the file after the shop')
  expect((await drafts()).map((a) => a.said ?? null)).toEqual(['Name the file after the shop, because people keep exports from several shops'])
  await proposal.getByTestId('record-proposal-accept').click()
  await expect(page.getByTestId('record-drafting')).toHaveCount(0)
  // At once, on its row: Flow is making the code follow it; then done, with nothing else to click.
  const row = page.getByTestId('decisions-changes').getByTestId('decision').filter({ hasText: 'Name the file after the shop' })
  await expect(row.getByTestId('decision-change-status')).toHaveText('Making the code follow this…', { timeout: 2_000 })
  await expect(row.getByTestId('decision-change-status')).toHaveText('Done', { timeout: 30_000 })
  await shoot('row')
  await page.getByTestId('tab-conversation').click()
})

test('a change the code already makes: nothing is rebuilt, and the row says so', async () => {
  await page.getByTestId('change-what-open').click()
  await page.getByTestId('change-what-box').fill('Write the orders as CSV')
  await page.getByTestId('change-what-box').press('Enter')
  await expect(panel()).toHaveAttribute('data-state', 'already', { timeout: 10_000 })
  await expect(page.getByTestId('change-what-says')).toHaveText('The code already does this.')
  await page.getByTestId('change-what-close').click()
  await page.getByTestId('tab-decisions').click()
  const row = page.getByTestId('decisions-changes').getByTestId('decision').filter({ hasText: 'Write the orders as CSV' })
  await expect(row.getByTestId('decision-change-status')).toHaveText('The code already does this')
  await page.getByTestId('tab-conversation').click()
})

test('a change that changes what the change is for suggests a new card, which opens New change with its words', async () => {
  await page.getByTestId('change-what-open').click()
  await page.getByTestId('change-what-box').fill('Export invoices instead of orders')
  await page.getByTestId('change-what-box').press('Enter')
  await expect(panel()).toHaveAttribute('data-state', 'held', { timeout: 10_000 })
  await expect(page.getByTestId('change-what-says')).toHaveText('This changes what the change is for. Start a new card for it, or make it here anyway.')
  await expect(page.getByTestId('change-what-here')).toBeVisible()
  await shoot('direction')
  await page.getByTestId('change-what-new-card').click()
  await expect(page.getByText('New change', { exact: true }).first()).toBeVisible({ timeout: 10_000 })
  await expect(page.locator('textarea').filter({ hasText: 'Export invoices instead of orders' }).first()).toBeVisible()
  await page.keyboard.press('Escape')
  // Closed without starting the new card: the change stays held on this one (it leaves only once the new card exists),
  // its note on the Next panel (in full away from the chat).
  await page.waitForTimeout(2500)
  await page.getByTestId('tab-decisions').click()
  await expect(page.getByTestId('next-notes')).toContainText('changes what this change is for')
})
