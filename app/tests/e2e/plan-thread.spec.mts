// A plan question settled in its own thread shows as answered at once (design.md "Plan questions"): the thread's agent
// records the person's choice through its tool once they have chosen, never while they are still weighing it; the chat
// says "Recorded: … · Change" under that reply, and the card's row folds to the answer, saying it was decided in
// conversation, with a link back to it, and goes to the plan's conversation as a clicked answer does. Change from the
// chat opens the row to answer again, the thread going to the dock. Demo data: the stand-in agent of
// fixtures-answers.ts (threadChoice). No screenshot.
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
  userData = mkdtempSync(join(tmpdir(), 'flow-app-plan-thread-'))
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ repos: ['/fixture/repo'] }))
  app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root], cwd: root,
    env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '20',
      FLOW_APP_DEMO_PLAN_QUESTIONS: '1' } as Record<string, string>
  })
  page = await app.firstWindow()
  page.on('pageerror', (e) => console.log('pageerror:', (e.stack ?? e.message).slice(0, 1500)))
  await page.setViewportSize({ width: 1240, height: 860 })
})

test.afterAll(async () => {
  await closeApp(app)
  rmSync(userData, { recursive: true, force: true })
})

const BUTTON = 'Which button does the empty page show?'
const asked = (q: string) => page.getByTestId('decision-open').filter({ hasText: q })
const answered = (q: string) => page.getByTestId('plan-answer').filter({ hasText: q })
const thread = () => page.getByTestId('inline-ask')

async function say(words: string) {
  const box = thread().locator('textarea')
  await box.fill(words)
  await box.press('Enter')
  await expect(thread().getByTestId('chat')).toHaveAttribute('data-busy', 'false', { timeout: 10_000 })
}

test('a plan question settled in its own thread is recorded and folds on the card, with Change from the chat', async () => {
  await page.getByTestId('nav-build').click()
  await page.getByTestId('tile').filter({ hasText: 'Show an empty state on the invoices page' }).locator('.tile-title').click()
  await expect(page.getByTestId('head-row')).toBeVisible()
  await page.getByTestId('tab-decisions').click()
  await asked(BUTTON).hover()
  await asked(BUTTON).getByTestId('ask-row').click()
  await expect(thread()).toBeVisible()

  // Still weighing it: the agent answers and records nothing.
  await say('Which one do most shops pick?')
  await expect(thread()).toContainText('This is still open')
  await expect(thread().getByTestId('chat-recorded')).toHaveCount(0)
  await expect(asked(BUTTON)).toBeVisible()

  // Chosen: recorded under the reply, and the card's row folds to it at once, saying where it was decided.
  await say('Let’s go with Import invoices from a file, most shops move from another tool')
  const note = thread().getByTestId('chat-recorded')
  await expect(note).toContainText('Recorded: Import invoices from a file')
  await expect(note.getByTestId('chat-recorded-change')).toHaveText('Change')
  await expect(note).toHaveAttribute('data-row', 'plan:Q2')
  await expect(answered(BUTTON).getByTestId('plan-answer-chosen')).toHaveText('Your answer: Import invoices from a file')
  await expect(answered(BUTTON).getByTestId('plan-answer-conversation')).toHaveText('Decided in conversation')
  await expect(asked(BUTTON)).toHaveCount(0)

  // It goes to the plan's conversation as a clicked answer does: the row says so while the plan takes it in, and the
  // line goes once the plan says it.
  await expect(answered(BUTTON)).toHaveAttribute('data-turn', 'running')
  await expect(answered(BUTTON).getByTestId('plan-answer-line')).toHaveText('Flow is updating the plan with it…')
  await expect(answered(BUTTON).getByTestId('plan-answer-line')).toHaveCount(0, { timeout: 15000 })

  // Change, from the chat, opens the row to answer again, the thread going to the dock so nothing covers the row;
  // Cancel leaves the answer as it was.
  await note.getByTestId('chat-recorded-change').click()
  await expect(asked(BUTTON).getByTestId('decision-keep')).toBeVisible()
  await expect(thread()).toHaveCount(0)
  await expect(page.getByTestId('ask-dock-chip')).toHaveCount(1)
  await asked(BUTTON).getByTestId('decision-keep').click()
  await expect(answered(BUTTON).getByTestId('plan-answer-chosen')).toHaveText('Your answer: Import invoices from a file')

  // Decided in conversation opens that conversation again.
  await answered(BUTTON).getByTestId('plan-answer-conversation').click()
  await expect(thread()).toContainText('most shops move from another tool')
})
