// Recording from the conversation (design.md section 19, skills/draft-record), on the demo data, whose stand-in for
// the draft pass (src/main/fixtures-draft.ts) answers as the engine does: after a turn that settles something, a quiet
// suggestion offers the decision with Record and Not now; a one-line change drafts it again; Record a decision with
// nothing settled takes the decision in the person's own words; Add as evidence on what a mock received works out the
// behaviour it shows. Views go to docs/ux/agentic-record-*.png in light and dark.
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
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
  userData = mkdtempSync(join(tmpdir(), 'flow-app-agentic-'))
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ repos: ['/fixture/repo'] }))
  app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root], cwd: root,
    env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '20',
      FLOW_APP_DEMO_SPEED: '3', FLOW_APP_DEMO_MOCKS: '1' } as Record<string, string>
  })
  page = await app.firstWindow()
  await page.setViewportSize({ width: 1280, height: 860 })
  await page.evaluate(() => localStorage.clear())
  mkdirSync(shots, { recursive: true })
})

test.afterAll(async () => {
  await closeApp(app)
  rmSync(userData, { recursive: true, force: true })
})

async function shot(name: string) {
  for (const theme of ['light', 'dark'] as const) {
    await app.evaluate(({ nativeTheme }, t) => (nativeTheme.themeSource = t), theme)
    await page.emulateMedia({ colorScheme: theme })
    await page.waitForTimeout(250)
    await screenshot(page, join(shots, `agentic-record-${name}-${theme}.png`))
  }
  await app.evaluate(({ nativeTheme }) => (nativeTheme.themeSource = 'light'))
  await page.emulateMedia({ colorScheme: 'light' })
}

const box = () => page.getByTestId('composer-input')
const proposal = () => page.getByTestId('record-proposal')

/** Says something in the card's conversation and waits for the turn to end. */
async function say(text: string) {
  const before = await page.getByTestId('user-message').count()
  await box().fill(text)
  await box().press('Enter')
  await expect(page.getByTestId('user-message')).toHaveCount(before + 1)
  await expect(page.getByTestId('stop-turn')).toHaveCount(0, { timeout: 20_000 })
}

test('after a turn that settles something, a quiet suggestion records the decision in one click', async () => {
  await page.getByTestId('nav-build').click()
  await page.getByTestId('tile').filter({ hasText: 'Export members as CSV' }).first().click()
  await page.getByTestId('tab-conversation').click()
  await expect(box()).toBeVisible()
  await say("Let's make download links expire after 7 days, because downloads are shared outside the org")
  // Drafted in the background a moment after the turn: a question with the thing itself, and the person's words.
  await expect(proposal()).toHaveCount(1, { timeout: 10_000 })
  await expect(proposal()).toHaveAttribute('data-quiet', 'true')
  await expect(proposal().getByTestId('record-proposal-text')).toContainText('Record this decision? Links expire after 7 days, because downloads are shared outside the org')
  await expect(proposal().getByTestId('record-proposal-quote')).toContainText("You said “Let's make download links expire after 7 days")
  await proposal().scrollIntoViewIfNeeded()
  await shot('suggestion')
  await proposal().getByTestId('record-proposal-accept').click()
  await expect(page.getByTestId('record-decision-done')).toHaveText('Recorded: Links expire after 7 days', { timeout: 10_000 })
  await expect(proposal()).toHaveCount(0)
  await page.getByTestId('tab-decisions').click()
  // The person's own answer, nothing wrong with it: on the record, opened from its one line (0.5.1).
  const line = page.getByTestId('decisions-record-line')
  await expect(line).toBeVisible()
  if ((await line.getAttribute('aria-expanded')) !== 'true') await line.click()
  await expect(page.getByTestId('decision').filter({ hasText: 'Links expire after 7 days' })).toBeVisible()
  await page.getByTestId('tab-conversation').click()
})

test('Not now hides the suggestion, and a turn that settles nothing suggests nothing', async () => {
  await say("We'll keep the columns in the same order as the members table")
  await expect(proposal()).toHaveCount(1, { timeout: 10_000 })
  await expect(proposal().getByTestId('record-proposal-main')).toHaveText('Keep the columns in the same order as the members table')
  await proposal().getByTestId('record-proposal-dismiss').click()
  await expect(proposal()).toHaveCount(0)
  await say('What about the header row?')
  await page.waitForTimeout(2500)
  await expect(proposal()).toHaveCount(0)
})

test('a one-line change drafts the proposal again', async () => {
  await say("Let's keep export files for 14 days, because admins download them later")
  await expect(proposal()).toHaveCount(1, { timeout: 10_000 })
  await expect(proposal().getByTestId('record-proposal-main')).toHaveText('Keep export files for 14 days')
  await proposal().getByTestId('record-proposal-hint').fill('make it 30 days')
  await proposal().getByTestId('record-proposal-hint').press('Enter')
  await expect(proposal().getByTestId('record-proposal-main')).toHaveText('Keep export files for 30 days', { timeout: 10_000 })
  await expect(proposal().getByTestId('record-proposal-quote')).toHaveText('You said “make it 30 days”')
  await shot('hint')
  // Edit fields is there for the rare manual fix, filled from the proposal.
  await proposal().getByTestId('record-proposal-edit').click()
  const form = page.getByTestId('record-decision-form')
  await expect(form.getByTestId('decision-chosen')).toHaveValue('Keep export files for 30 days')
  await expect(form.getByTestId('decision-why')).toHaveValue('admins download them later')
  await form.getByTestId('decision-save').click()
  await expect(page.getByTestId('record-decision-done')).toHaveText('Recorded: Keep export files for 30 days', { timeout: 10_000 })
  await expect(proposal()).toHaveCount(0)
})

test('Record a decision with nothing settled takes it in the person\'s own words', async () => {
  // No standing button under the chat: on demand, Record a decision is in ⌘K.
  await expect(page.getByTestId('record-decision-open')).toBeHidden()
  await page.keyboard.press('ControlOrMeta+k')
  await page.getByTestId('palette-item').filter({ hasText: 'Record a decision' }).click()
  const sayBox = page.getByTestId('record-say')
  await expect(sayBox).toBeVisible({ timeout: 10_000 })
  await expect(page.getByTestId('record-say-form')).toContainText('Say what was decided, in your own words')
  await sayBox.fill('Only the admin who asked gets the export email, because other admins did not ask for the data')
  await shot('say')
  await page.getByTestId('record-say-submit').click()
  await expect(proposal()).toHaveCount(1, { timeout: 10_000 })
  await expect(proposal().getByTestId('record-proposal-text')).toContainText('Record this decision? Only the admin who asked gets the export email, because other admins did not ask for the data')
  await proposal().getByTestId('record-proposal-accept').click()
  await expect(page.getByTestId('record-decision-done')).toHaveText('Recorded: Only the admin who asked gets the export email', { timeout: 10_000 })
})
