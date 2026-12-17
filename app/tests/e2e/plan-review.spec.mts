// The plan review asking for changes (design.md section 24), on demo data (FLOW_APP_DEMO_PLAN_REVIEW,
// fixtures-planreview.ts): on "Add retries to webhook delivery" the review of the plan left three findings open. They
// show under the Next panel's sentence, each with its severity and where it stands, its full text a click away. Go
// through them opens the chat and sends its message at once (the box stays empty); the demo's chat stands in for the
// plan's conversation, presenting one finding at a time and settling each answer in the plan. Once every one is
// settled, the panel offers Send plan for review. Saved in light and dark to docs/ux/plan-review-*.png, and checked in
// a narrow window.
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
  userData = mkdtempSync(join(tmpdir(), 'flow-app-plan-review-'))
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ repos: ['/fixture/repo'] }))
  app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root],
    cwd: root,
    env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '4',
      FLOW_APP_DEMO_PLAN_REVIEW: 'webhook-retries' } as Record<string, string>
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
    await page.screenshot({ path: join(shots, `plan-review-${name}-${theme}.png`), animations: 'disabled' })
  }
  await app.evaluate(({ nativeTheme }) => (nativeTheme.themeSource = 'light'))
  await page.emulateMedia({ colorScheme: 'light' })
}

const panel = () => page.getByTestId('next')
const rows = () => panel().getByTestId('plan-review-finding')
const box = () => page.getByTestId('composer-input')
const answer = async (text: string, reply: string) => {
  await box().fill(text)
  await box().press('Enter')
  await expect(page.getByTestId('turn').last()).toContainText(reply, { timeout: 15_000 })
}

test('the findings show on the card, Go through them starts the walk-through, and settled findings offer Send plan for review', async () => {
  await page.getByTestId('nav-build').click()
  await page.getByTestId('tile').filter({ hasText: 'Add retries to webhook delivery' }).locator('.tile-title').click()
  await expect(page.getByTestId('change-title')).toHaveText('Add retries to webhook delivery')

  // Where the person looks: the panel's sentence, then the findings the review left open, in plain words.
  await expect(panel()).toHaveAttribute('data-state', 'needs_you')
  await expect(panel().getByTestId('next-says')).toHaveText('The plan review asked for changes to the plan.')
  await expect(panel().getByTestId('primary')).toHaveText('Go through them')
  await expect(rows()).toHaveCount(3)
  await expect(rows().first()).toContainText('A retried delivery can reach the shop twice')
  await expect(rows().first()).toContainText('High')
  await expect(rows().nth(1)).toContainText('Medium')
  expect(await rows().evaluateAll((els) => els.map((e) => e.getAttribute('data-outcome')))).toEqual(['Open', 'Open', 'Open'])
  await expect(panel()).not.toContainText('PLAN-')
  // Its full text, a click away.
  await rows().first().getByTestId('plan-review-finding-toggle').click()
  const text = rows().first().getByTestId('plan-review-finding-text')
  await expect(text).toContainText('What goes wrong')
  await expect(text).toContainText('books order 42 twice')
  await expect(text).toContainText('Send the same delivery id with every attempt')
  await shoot('asked')

  // A narrow window: the rows wrap inside the panel, nothing scrolls sideways.
  await size(760, 860)
  await page.waitForTimeout(300)
  const p = await panel().boundingBox()
  const r = await rows().first().boundingBox()
  expect(p && r && r.x + r.width <= p.x + p.width + 1).toBe(true)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
  await size(1200, 860)

  // Go through them: the chat opens and the message is sent, not left in the box; Flow presents the first finding.
  await panel().getByTestId('primary').click()
  await expect(page.getByTestId('tab-conversation')).toHaveAttribute('aria-current', 'page')
  await expect(page.getByTestId('turn').last()).toContainText("Let's go through the plan review's findings.", { timeout: 15_000 })
  await expect(page.getByTestId('turn').last()).toContainText('The first of 3: A retried delivery can reach the shop twice.', { timeout: 15_000 })
  await expect(box()).toHaveValue('')

  // Each answer settles one finding and brings the next; over the chat the list folds to one line.
  await answer('Change it', 'Next of 3: Nothing says what happens when the last attempt fails.')
  await expect(panel().getByTestId('next-says')).toHaveText('1 of 3 findings from the plan review settled. Go on in the chat.', { timeout: 10_000 })
  await expect(panel().getByTestId('plan-review-walk-fold')).toHaveText('Show the 3 findings')
  await answer('Keep it as it is', 'Next of 3: The wait between attempts is not written down.')
  await answer('Change it', 'That settles every finding.')

  await expect(panel().getByTestId('next-says')).toHaveText('Every finding from the plan review is settled. Send the plan for review again.', { timeout: 10_000 })
  await expect(panel().getByTestId('primary')).toHaveText(/^Send plan for review/)
  await panel().getByTestId('plan-review-walk-fold').click()
  await expect(rows()).toHaveCount(3)
  expect(await rows().evaluateAll((els) => els.map((e) => e.getAttribute('data-outcome')))).toEqual(['Changed the plan', 'Kept', 'Changed the plan'])
  // The list opening pushed the chat's last reply down: show it for the picture.
  await page.getByTestId('turn').last().getByText('That settles every finding.').scrollIntoViewIfNeeded()
  await shoot('settled')
})
