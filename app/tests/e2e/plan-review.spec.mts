// The plan review asking for changes (design.md section 24), on demo data (FLOW_APP_DEMO_PLAN_REVIEW,
// fixtures-planreview.ts): on "Add retries to webhook delivery" the review of the plan left three findings open, two
// serious. Answer them opens Decisions at the Plan review section, a row per finding as the build's findings show,
// the first one open with what goes wrong and the suggested change. Each row's buttons show the answer on the row at
// once, and the next row opens (a toast only once every finding is answered); Keep the plan needs a reason. Once both serious ones are answered Flow revises
// the plan by itself (the rows take no answers while it does), then the plan review approves it and the card offers
// Approve plan. Nothing tells the person to run a terminal command. Saved in light and dark to
// docs/ux/plan-review-*.png, and checked in a narrow window. After the build, findings the change had already settled
// are one quiet line with their source, never rows (docs/ux/plan-review-built-*.png).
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
  userData = mkdtempSync(join(tmpdir(), 'flow-app-plan-review-'))
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ repos: ['/fixture/repo'] }))
  app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root],
    cwd: root,
    env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '4',
      FLOW_APP_DEMO_PLAN_REVIEW: 'webhook-retries', FLOW_APP_DEMO_PLAN_REVIEW_BUILT: 'members-csv',
      FLOW_APP_DEMO_PLAN_REVIEW_AGAIN: 'invoices-empty-state' } as Record<string, string>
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
    await screenshot(page, join(shots, `plan-review-${name}-${theme}.png`))
  }
  await app.evaluate(({ nativeTheme }) => (nativeTheme.themeSource = 'light'))
  await page.emulateMedia({ colorScheme: 'light' })
}

const panel = () => page.getByTestId('next')
const section = () => page.getByTestId('plan-review-rows')
const rows = () => section().getByTestId('plan-review-row')
const row = (id: string) => section().locator(`[data-testid="plan-review-row"][data-id="${id}"]`)
const toast = () => page.getByTestId('toast')

test('each plan review finding is a row on Decisions, answered there; the plan is revised once the serious ones are', async () => {
  await page.getByTestId('nav-build').click()
  await page.getByTestId('tile').filter({ hasText: 'Add retries to webhook delivery' }).locator('.tile-title').click()
  await expect(page.getByTestId('change-title')).toHaveText('Add retries to webhook delivery')

  // The stop: Answer them, to Decisions, not the chat; the findings are no longer listed under the sentence.
  await expect(panel()).toHaveAttribute('data-state', 'needs_you')
  await expect(panel().getByTestId('next-says')).toHaveText('The plan review asked for changes to the plan.')
  await expect(panel().getByTestId('primary')).toHaveText('Answer them')
  await expect(panel().getByTestId('plan-review-finding')).toHaveCount(0)
  await panel().getByTestId('primary').click()
  await expect(page.getByTestId('tab-decisions')).toHaveAttribute('aria-current', 'page')

  // A row per finding, the serious ones first, each with its severity and whether it needs the person.
  await expect(rows()).toHaveCount(3)
  expect(await rows().evaluateAll((els) => els.map((e) => [e.getAttribute('data-id'), e.getAttribute('data-state')]))).toEqual(
    [['PLAN-1', 'open'], ['PLAN-2', 'open'], ['PLAN-3', 'open']])
  await expect(row('PLAN-1')).toContainText('High')
  await expect(row('PLAN-1')).toContainText('Needs you')
  await expect(row('PLAN-3')).toContainText('Optional')
  await expect(section().getByTestId('plan-review-rows-state')).toHaveText('2 to answer')
  await expect(section()).not.toContainText('PLAN-')
  // The first one is open: what goes wrong, the suggested change, and Show more for the rest.
  const body = row('PLAN-1').getByTestId('plan-review-row-body')
  // Its claim about the code was checked and holds, so the row carries no mark; nor does one about the plan's own text.
  await expect(body.getByTestId('not-checked')).toHaveCount(0)
  await expect(section().getByTestId('not-checked')).toHaveCount(0)
  await expect(body).toContainText('What goes wrong')
  await expect(body).toContainText('books order 42 twice')
  await expect(body).toContainText('Suggested change')
  await expect(body).toContainText('Send the same delivery id with every attempt')
  await body.getByTestId('plan-review-row-more').click()
  await expect(body.getByTestId('plan-review-row-problem')).toContainText('A timeout does not mean the receiver missed the delivery')
  await shoot('asked')

  // A narrow window: the rows and their buttons wrap inside the tab, nothing scrolls sideways.
  await size(760, 860)
  await page.waitForTimeout(300)
  const box = await section().boundingBox()
  const buttons = await row('PLAN-1').getByTestId('plan-review-row-buttons').boundingBox()
  expect(box && buttons && buttons.x + buttons.width <= box.x + box.width + 1).toBe(true)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
  await shoot('narrow')
  await size(1200, 860)

  // One Change the plan, no Say how beside it (0.5.10): it opens its line on how, and Enter with the line empty
  // changes the plan as the review suggests. Shown on the row at once, and the next serious one opens; the row says
  // it, no toast repeats it.
  await expect(row('PLAN-1').getByTestId('plan-review-row-buttons').getByRole('button')).toHaveText(['Change the plan', 'Keep the plan', 'Ask'])
  await row('PLAN-1').getByTestId('plan-review-change').click()
  await expect(row('PLAN-1').getByTestId('plan-review-row-field')).toHaveAttribute('data-answer', 'change')
  await row('PLAN-1').getByTestId('plan-review-row-field').locator('input').press('Enter')
  await expect(row('PLAN-1')).toHaveAttribute('data-state', 'change', { timeout: 1000 })
  await expect(toast()).toHaveCount(0)
  await expect(row('PLAN-1').getByTestId('plan-review-row-answer')).toHaveText('Change the plan')
  await expect(row('PLAN-2').getByTestId('plan-review-row-body')).toBeVisible()
  await expect(panel().getByTestId('next-says')).toHaveText('The plan review asked for changes to the plan. 1 finding still needs your answer.')
  await expect(panel().getByTestId('primary')).toHaveText('Answer it')

  // Ask opens a thread about that one finding, in place.
  await row('PLAN-2').getByTestId('plan-review-ask').click()
  await expect(row('PLAN-2').getByTestId('plan-review-thread')).toBeVisible()
  await expect(row('PLAN-2').getByTestId('plan-review-thread').locator('textarea')).toBeVisible()

  // Keep the plan asks for a reason first; the answer it saves is the last serious one, so Flow revises the plan.
  await row('PLAN-2').getByTestId('plan-review-keep').click()
  await expect(row('PLAN-2').getByTestId('plan-review-row-save')).toBeDisabled()
  await row('PLAN-2').getByTestId('plan-review-row-field').locator('input').fill('The webhook log already marks a delivery that gave up')
  await shoot('answered')
  await row('PLAN-2').getByTestId('plan-review-row-save').click()
  await expect(toast()).toContainText('Every finding has your answer. Flow is revising the plan with them.')
  await expect(row('PLAN-2')).toHaveAttribute('data-state', 'keep')
  await expect(panel()).toHaveAttribute('data-state', 'running', { timeout: 10_000 })
  await expect(panel().getByTestId('next-says')).toHaveText(/^Revising the plan with your answers/)
  await expect(section().getByTestId('plan-review-rows-line')).toHaveText('Flow is revising the plan with your answers. The plan review checks it again after.')
  // While it revises, the rows take no answers.
  await expect(section().getByTestId('plan-review-change')).toHaveCount(0)
  await expect(section().getByTestId('plan-review-row-change')).toHaveCount(0)
  await shoot('settled')

  // The plan review approves the revised plan: the rows go, and the plan is ready to approve.
  await expect(panel().getByTestId('next-says')).toHaveText('The plan is ready. Read it, then approve it to start the build.', { timeout: 20_000 })
  await expect(panel().getByTestId('primary')).toHaveText(/^Approve plan/)
  await expect(section()).toHaveCount(0)
  await expect(page.locator('body')).not.toContainText('--skip-plan-review')
})

// After the build (FLOW_APP_DEMO_PLAN_REVIEW_BUILT): "Export members as CSV" is built and discussed, and its plan is
// open to change. The review of the new plan raised three findings; two the change had already settled (one decided
// in discussion, one recorded when it was built), so Flow brought the plan in line with them and they are one quiet
// line with their source. Only the new one is a row to answer.
test('after the build, what the change already settled is listed with its source and never asked', async () => {
  await page.getByTestId('nav-build').click()
  await page.getByTestId('tile').filter({ hasText: 'Export members as CSV' }).locator('.tile-title').click()
  await expect(page.getByTestId('change-title')).toHaveText('Export members as CSV')

  const banner = page.getByTestId('replan-banner')
  await expect(banner.getByTestId('replan-says')).toHaveText('The plan review asked for changes to the new plan.')
  await expect(banner.getByTestId('replan-walk')).toHaveText('Answer it')
  await banner.getByTestId('replan-walk').click()
  await expect(page.getByTestId('tab-decisions')).toHaveAttribute('aria-current', 'page')

  // One row: the finding that needs a new decision. The two already settled are one line, folded.
  await expect(rows()).toHaveCount(1)
  await expect(row('PLAN-6')).toHaveAttribute('data-state', 'open')
  await expect(row('PLAN-6')).toContainText('Members who left the organization are in the export')
  await expect(section().getByTestId('plan-review-rows-state')).toHaveText('1 to answer')
  const settled = section().getByTestId('plan-review-settled')
  await expect(settled.getByTestId('plan-review-settled-open')).toHaveText("2 more findings were settled in discussion and in the build, so they aren't asked")
  await expect(settled.getByTestId('plan-review-settled-item')).toHaveCount(0)
  await settled.getByTestId('plan-review-settled-open').click()
  const items = settled.getByTestId('plan-review-settled-item')
  await expect(items).toHaveCount(2)
  await expect(items.nth(0)).toHaveText('Nothing limits how many rows one export holds. As you decided in discussion: An export stops at 50,000 rows and its last line says the list was cut short.')
  await expect(items.nth(1)).toHaveText('The plan does not say which time zone the dates are in. As built, recorded when it was built: Dates are written in UTC with their offset, as the import already reads them.')
  await expect(section()).not.toContainText('PLAN-')
  await expect(section()).not.toContainText('D2')
  await shoot('built')

  // A narrow window: the line and its list wrap inside the tab.
  await size(760, 860)
  await page.waitForTimeout(300)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
  await size(1200, 860)

  // Answering the one that needs the person is all it takes: Flow revises the plan, the review approves it, and the
  // new plan is ready (Done changing).
  await row('PLAN-6').getByTestId('plan-review-keep').click()
  await row('PLAN-6').getByTestId('plan-review-row-field').locator('input').fill('Removed members are already hidden by the members query')
  await row('PLAN-6').getByTestId('plan-review-row-save').click()
  await expect(toast()).toContainText('Every finding has your answer. Flow is revising the plan with them.')
  await expect(section()).toHaveCount(0, { timeout: 20_000 })
  await expect(banner.getByTestId('replan-done')).toBeEnabled()
  await expect(banner.getByTestId('replan-says')).toHaveText(/^The new plan is ready/)
  await expect(page.locator('body')).not.toContainText('--skip-plan-review')
})

// A second round (FLOW_APP_DEMO_PLAN_REVIEW_AGAIN): "Show an empty state on the invoices page" had its plan reviewed
// again, and the engine knew its findings again (design.md "Answered once"). Round 1's finding the person kept comes
// back reworded with the plan text it rested on unchanged: Kept before, with the review's answer to the reason. One
// restates a finding kept in round 1 where the plan now reads differently: asked, that answer offered in one click, and
// one line says the plan changed. Its repeat goes under it; the finding the plan's open question asks goes under the
// question. One needs the person.
test('a later round knows its findings again: kept before, an earlier answer offered, repeats and questions folded', async () => {
  await page.getByTestId('nav-build').click()
  await page.getByTestId('tile').filter({ hasText: 'Show an empty state on the invoices page' }).locator('.tile-title').click()
  await expect(page.getByTestId('change-title')).toHaveText('Show an empty state on the invoices page')
  await page.getByTestId('tab-decisions').click()

  await expect(rows()).toHaveCount(2)
  await expect(section().getByTestId('plan-review-rows-state')).toHaveText('1 to answer')
  await expect(row('PLAN-4').getByTestId('plan-review-row-answer')).toHaveText('Kept before')
  await expect(section().getByTestId('plan-review-changed')).toHaveText(
    'Changed since round 1: the plan now reads differently where a finding you answered points, so it is asked again.')
  const open = row('PLAN-5').getByTestId('plan-review-row-body')
  await expect(open.getByTestId('plan-review-row-earlier')).toContainText(
    'You answered this in round 1 as: Keep the plan (Archived invoices count as none, so the empty state is right). The plan reads differently there now, so Flow asks again.')
  await expect(open.getByTestId('plan-review-row-repeats')).toContainText('Accounts whose invoices are all archived see the empty state')
  const asked = section().getByTestId('plan-review-asked-item')
  await expect(asked).toHaveCount(1)
  await expect(asked).toContainText('Should the empty invoices page offer to create the first invoice?')
  await expect(asked).toContainText('A create button on the empty page may not be wanted')
  await expect(section()).not.toContainText('PLAN-')
  await shoot('again')

  // The kept one shows what the review says to the reason, and the reason.
  await row('PLAN-4').getByTestId('plan-review-row-open').click()
  await expect(row('PLAN-4').getByTestId('plan-review-row-rebuttal')).toContainText('Your reason holds for the list')
  await expect(row('PLAN-4').getByTestId('plan-review-row-said')).toContainText('The page already shows the shared loading spinner')

  // A narrow window: the offer and the folded lines wrap inside the tab.
  await size(760, 860)
  await page.waitForTimeout(300)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
  await size(1200, 860)

  // Keep that answer: one click records the earlier answer for this round.
  await row('PLAN-5').getByTestId('plan-review-row-open').click()
  await row('PLAN-5').getByTestId('plan-review-row-keep-earlier').click()
  await expect(toast()).toContainText('Every finding has your answer.')
})
