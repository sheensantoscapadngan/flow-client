// A plan question answered on Decisions shows as answered at once (design.md "Plan questions"): the answer is the
// person's decision from the click, and its row folds to it where it was, saying while the plan takes it in, from the
// plan chat's own state (its turn running, or waiting behind Flow's reply with Cancel). The queued answer says the
// question in words, never its id. FLOW_APP_DEMO_PLAN_QUESTIONS gives the planning card a second question and a plan
// turn that takes a few seconds, so the second answer waits. View: docs/ux/plan-answers-taking-in.png.
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeApp } from '../helpers/close-app.mts'
import { screenshot } from '../helpers/screenshot.mts'
import { expectShownOnce } from '../helpers/shown-once.mts'

const root = join(import.meta.dirname, '..', '..')
const shots = process.env.FLOW_APP_UX_SHOTS || join(root, 'docs', 'ux')
let app: ElectronApplication
let page: Page
let userData: string

test.beforeAll(async () => {
  userData = mkdtempSync(join(tmpdir(), 'flow-app-plan-answers-'))
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ repos: ['/fixture/repo'] }))
  app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root], cwd: root,
    env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '20',
      FLOW_APP_DEMO_PLAN_QUESTIONS: '1' } as Record<string, string>
  })
  page = await app.firstWindow()
  page.on('pageerror', (e) => console.log('pageerror:', (e.stack ?? e.message).slice(0, 1500)))
  await page.setViewportSize({ width: 1240, height: 860 })
  mkdirSync(shots, { recursive: true })
})

test.afterAll(async () => {
  await closeApp(app)
  rmSync(userData, { recursive: true, force: true })
})

const ROUND = 'Round?'
const BUTTON = 'Which button does the empty page show?'
const asked = (q: string) => page.getByTestId('decision-open').filter({ hasText: q })
const answered = (q: string) => page.getByTestId('plan-answer').filter({ hasText: q })

test('two answers given quickly both show as answered on Decisions, the second waiting with Cancel', async () => {
  await page.getByTestId('nav-build').click()
  await page.getByTestId('tile').filter({ hasText: 'Show an empty state on the invoices page' }).locator('.tile-title').click()
  await expect(page.getByTestId('head-row')).toBeVisible()
  await page.getByTestId('tab-decisions').click()
  await expect(asked(ROUND)).toBeVisible()
  await expect(asked(BUTTON)).toBeVisible()

  // The first answer goes to the plan's conversation, as before; its turn takes a while.
  await asked(ROUND).getByTestId('decided-before-again').click()
  await asked(ROUND).getByTestId('decision-use-recommended').click()
  await expect(page.getByTestId('user-message').last()).toContainText('round half up')

  // Back on Decisions it is answered, folded, and the plan is being updated with it.
  await page.getByTestId('tab-decisions').click()
  await expect(answered(ROUND).getByTestId('plan-answer-chosen')).toHaveText('Your answer: round half up')
  await expect(answered(ROUND)).toHaveAttribute('data-turn', 'running')
  await expect(answered(ROUND).getByTestId('plan-answer-line')).toHaveText('Flow is updating the plan with it…')

  // The second, given while Flow still answers the first, waits in the queue: in words, never the question's id.
  await asked(BUTTON).getByTestId('decision-option').filter({ hasText: 'Import invoices from a file' }).click()
  const queued = page.getByTestId('queued')
  await expect(queued).toHaveText('Your answer to “Which button does the empty page show?”: Import invoices from a file')
  await expect(queued).not.toContainText('Q2')

  await page.getByTestId('tab-decisions').click()
  await expect(answered(BUTTON).getByTestId('plan-answer-chosen')).toHaveText('Your answer: Import invoices from a file')
  await expect(answered(BUTTON)).toHaveAttribute('data-turn', 'queued')
  await expect(answered(BUTTON).getByTestId('plan-answer-line')).toContainText('Goes to the plan when Flow’s reply ends.')
  await expect(answered(ROUND)).toHaveAttribute('data-turn', 'running')
  // Nothing is asked twice: the tab's count and the record's line leave both out.
  await expect(page.getByTestId('decision-open')).toHaveCount(0)
  await expectShownOnce(page)
  await screenshot(page, join(shots, 'plan-answers-taking-in.png'))

  // Cancel takes the waiting answer back: the question is open again, and nothing is left in the queue.
  await answered(BUTTON).getByTestId('plan-answer-cancel').click()
  await expect(asked(BUTTON)).toBeVisible()
  await expect(answered(BUTTON)).toHaveCount(0)
  await page.getByTestId('tab-conversation').click()
  await expect(page.getByTestId('queued')).toHaveCount(0)

  // Answered again, it goes once the first turn ends; once the plan says each, its line goes.
  await page.getByTestId('tab-decisions').click()
  await asked(BUTTON).getByTestId('decision-option').filter({ hasText: 'Create an invoice' }).click()
  await page.getByTestId('tab-decisions').click()
  await expect(answered(BUTTON).getByTestId('plan-answer-chosen')).toHaveText('Your answer: Create an invoice')
  await expect(answered(ROUND).getByTestId('plan-answer-line')).toHaveCount(0, { timeout: 15000 })
  await expect(answered(BUTTON).getByTestId('plan-answer-line')).toHaveCount(0, { timeout: 15000 })
  await expect(answered(ROUND)).not.toHaveAttribute('data-turn', /.+/)

  // Change opens the question again where it is; Cancel leaves the answer as it was.
  await answered(ROUND).getByTestId('plan-answer-change').click()
  await expect(asked(ROUND).getByTestId('decision-keep')).toBeVisible()
  await asked(ROUND).getByTestId('decision-keep').click()
  await expect(answered(ROUND).getByTestId('plan-answer-chosen')).toHaveText('Your answer: round half up')
})
