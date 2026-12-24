// A change's chats (design.md sections 25 and 37), on the demo data's stand-in engine: no Planning | Discussion switch
// and no Main; in a chat on a built change, a message that changes what’s built is proposed as such (Change what’s built / Just discuss) and
// the proposal waits through leaving the change; taking it records a decision whose fix is made, with no plan session
// and the stage where it was; something for the pull request is drafted, edited and added, and waits for Flow to post
// it. Re-planning from scratch: replan.spec.mts. Shots in dark and light at 1100 and 1440.
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeApp } from '../helpers/close-app.mts'
import { screenshot } from '../helpers/screenshot.mts'
import { expectWhole } from '../helpers/whole.mts'

const root = join(import.meta.dirname, '..', '..')
const shots = join(process.env.FLOW_APP_SHOTS || join(root, 'test-results', 'shots'), 'chat-plan')
let app: ElectronApplication
let page: Page
let userData: string

test.beforeAll(async () => {
  userData = mkdtempSync(join(tmpdir(), 'flow-app-chat-plan-'))
  app = await electron.launch({ args: [process.env.FLOW_APP_E2E_APP || root], cwd: root,
    env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '4' } as Record<string, string> })
  await app.evaluate(({ shell }) => {
    shell.openExternal = async () => {}
  })
  page = await app.firstWindow()
  await page.setViewportSize({ width: 1100, height: 800 })
  mkdirSync(shots, { recursive: true })
})

test.afterAll(async () => {
  await closeApp(app)
  rmSync(userData, { recursive: true, force: true })
})

async function shot(name: string) {
  for (const [width, height] of [[1100, 800], [1440, 900]]) {
    await page.setViewportSize({ width, height })
    for (const theme of ['dark', 'light'] as const) {
      await app.evaluate(({ nativeTheme }, t) => {
        nativeTheme.themeSource = t
      }, theme)
      await page.emulateMedia({ colorScheme: theme })
      await page.waitForTimeout(150)
      await screenshot(page, join(shots, `${theme}-${width}-${name}.png`))
    }
  }
  await page.setViewportSize({ width: 1100, height: 800 })
}

const box = () => page.getByTestId('composer-input')
const send = async (text: string) => {
  await box().fill(text)
  await box().press('Enter')
}
const openChange = async (title: string) => {
  await page.getByText(title, { exact: true }).first().click()
  await page.getByTestId('tab-conversation').click()
  await expect(page.getByTestId('chat')).toBeVisible()
}

test('no switch and no Main: a new chat on a built change says what it is for', async () => {
  await openChange('Export members as CSV')
  await expect(page.getByTestId('chat-session')).toHaveCount(0)
  await expect(page.getByTestId('chat-strip')).not.toContainText('Main')
  await page.getByTestId('chat-new').click()
  await expect(page.getByTestId('chat')).toContainText('A chat about this change. Flow can change the code here')
  await expect(page.getByText('Notes you make here go into the PR.')).toHaveCount(0)
})

test('a message that changes what’s built, once built: Claude proposes recording it, and the proposal waits through leaving', async () => {
  await send("Let's drop the joined column instead of renaming it")
  // Built, so nobody changes the plan (design.md section 25): the proposal is Change what’s built, never Reopen the plan.
  const proposal = page.getByTestId('chat-proposal').filter({ has: page.getByTestId('change-what-proposal') })
  await expect(proposal).toBeVisible({ timeout: 15_000 })
  await expect(proposal).toContainText('This changes what’s built: Drop the joined column instead of renaming it')
  await expect(proposal.getByTestId('just-discuss')).toBeVisible()
  await expect(page.getByTestId('reopen-plan')).toHaveCount(0)
  // It is offered once: the card's Change what’s built steps aside while the proposal shows (QA fresh P9).
  await expect(page.getByTestId('change-what-open')).toHaveCount(0)
  await expect(page.getByTestId('change-plan')).toHaveCount(0)
  await shot('1-plan-change')
  // Leaving the change and coming back finds it still waiting for an answer.
  await page.getByTestId('back').click()
  await openChange('Export members as CSV')
  await expect(proposal).toBeVisible()
})

test('Change what’s built from the proposal: a decision, its fix made, no plan session, and the stage stays', async () => {
  const planning = page.locator('[data-testid=step][data-step=planning]')
  const building = page.locator('[data-testid=step][data-step=building]')
  await page.getByTestId('change-what-proposal').click()
  await expect(page.getByTestId('chat-proposal').filter({ has: page.getByTestId('change-what-proposal') })).toHaveCount(0, { timeout: 10_000 })
  // No banner, no plan's conversation, nothing to approve: the change is made as a fix.
  await expect(page.getByTestId('replan-banner')).toHaveCount(0)
  await expect(page.locator('[data-testid=chat-divider][data-label="Changing the plan"]')).toHaveCount(0)
  await expect(planning).toHaveAttribute('data-status', 'done')
  await expect(building).toHaveAttribute('data-status', 'done')
  await shot('2-changed')
  await page.getByTestId('tab-decisions').click()
  // The person's own decision, made after the build: in sight under Changes since the build, its row saying where
  // making it stands.
  const row = page.getByTestId('decisions-changes').getByTestId('decision').filter({ hasText: 'Drop the joined column instead of renaming it' })
  await expect(row.getByTestId('decision-change-status')).toBeVisible({ timeout: 10_000 })
  await page.getByTestId('tab-conversation').click()
  await expect(page.getByTestId('change-what-open')).toBeVisible({ timeout: 15_000 })
})

test('Change what’s built is on the card and in ⌘K, from any tab; Change the plan is not', async () => {
  await page.getByTestId('tab-behaviour').click()
  await page.keyboard.press('ControlOrMeta+k')
  await expect(page.getByTestId('palette')).toContainText('Change what’s built')
  await expect(page.getByTestId('palette')).not.toContainText('Change the plan')
  await page.keyboard.press('Escape')
  await page.getByTestId('tab-conversation').click()
})

test('something for the pull request: drafted, edited, added, and waiting for Flow to post it', async () => {
  await send('Tell reviewers that download links expire after 7 days in the PR description')
  const card = page.getByTestId('chat-proposal').filter({ has: page.getByTestId('pr-add') })
  await expect(card).toBeVisible({ timeout: 15_000 })
  await expect(card).toContainText('Add this to the pull request?')
  await expect(card.getByRole('radio', { name: 'In the description' })).toHaveAttribute('aria-checked', 'true')
  await expect(card.getByTestId('pr-body')).toHaveValue('Download links expire after 7 days.')
  await card.getByTestId('pr-body').fill('Download links expire after 7 days, so forwarded links stop working.')
  await shot('3-pull-request')
  await card.getByTestId('pr-add').click()
  await expect(card).toHaveCount(0)
  const waiting = page.getByTestId('pr-waiting')
  await expect(waiting).toHaveText(/1 note for the pull request/)
  await waiting.click()
  await expect(page.getByTestId('pr-waiting-item')).toContainText('Download links expire after 7 days, so forwarded links stop working.')
  await expect(page.getByTestId('pr-waiting-list')).toContainText('These go on the pull request when Flow opens it or pushes to it.')
  await expectWhole(page.getByTestId('pr-waiting-list'))
  await shot('4-waiting')
  await page.getByTestId('pr-waiting-remove').click()
  await expect(page.getByTestId('pr-waiting')).toHaveCount(0)
})

test('Not now answers it for good: it does not come back', async () => {
  await send('Tell reviewers the CSV keeps the old header for now')
  const card = page.getByTestId('chat-proposal').filter({ has: page.getByTestId('pr-add') })
  await expect(card).toBeVisible({ timeout: 15_000 })
  await card.getByTestId('pr-not-now').click()
  await expect(card).toHaveCount(0)
  await page.getByTestId('back').click()
  await openChange('Export members as CSV')
  await page.waitForTimeout(1500)
  await expect(card).toHaveCount(0)
})

test('a change still being planned sends to the plan, and offers no Change the plan', async () => {
  await page.getByTestId('back').click()
  await openChange('Show an empty state on the invoices page')
  await expect(page.getByTestId('change-plan')).toHaveCount(0)
  await expect(page.getByTestId('chat-session')).toHaveCount(0)
})
