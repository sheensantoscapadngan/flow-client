// A built change back in Planning (its plan needs approving again; FLOW_APP_DEMO_PLANNING) keeps what its reviews found
// on its Decisions tab, decidable as in any stage, beside the walkthrough's risks (design.md section 19). Each risk's
// buttons say what they do; Fix it first shows at once that it took and what follows (Flow makes the fix with the other
// fixes chosen), and the card's stop then says a fix is not made yet. Views go to docs/ux/decide-planning-*.png, light
// and dark, and narrow.
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeApp } from '../helpers/close-app.mts'
import { screenshot } from '../helpers/screenshot.mts'

const root = join(import.meta.dirname, '..', '..')
const shots = process.env.FLOW_APP_UX_SHOTS || join(root, 'docs', 'ux')
const CARD = 'Export members as CSV'
let app: ElectronApplication
let page: Page
let userData: string

test.beforeAll(async () => {
  userData = mkdtempSync(join(tmpdir(), 'flow-app-planning-decide-'))
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ repos: ['/fixture/repo'] }))
  app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root], cwd: root,
    env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '20',
      FLOW_APP_DEMO_PLANNING: 'members-csv' } as Record<string, string>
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

async function shot(name: string) {
  for (const theme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: theme })
    await app.evaluate(({ nativeTheme }, t) => { nativeTheme.themeSource = t }, theme)
    await page.waitForTimeout(150)
    await screenshot(page, join(shots, `${name}-${theme}.png`))
  }
  await page.emulateMedia({ colorScheme: 'light' })
  await app.evaluate(({ nativeTheme }) => { nativeTheme.themeSource = 'light' })
}

const row = (title: string) => page.getByTestId('finding').filter({ hasText: title })
const risk = () => page.locator('[data-testid="change-choice"][data-kind="risk"]').filter({ hasText: 'A member list leaves the product' })

test('in Planning, the findings are on Decisions and decidable, beside the risks', async () => {
  await page.getByTestId('nav-build').click()
  await page.getByTestId('tile').filter({ hasText: CARD }).first().click()
  await expect(page.getByTestId('head-row')).toBeVisible()
  // Its plan waits for approval again, yet the strip stays at the stage it reached (it never goes back: design.md
  // section 24), and the serious finding is what needs the person first: the stop sends them to Decisions.
  await expect(page.locator('[data-testid=step][data-step=discussion]')).toHaveAttribute('data-status', /now|needs/)
  await expect(page.locator('[data-testid=step][data-step=planning]')).toHaveAttribute('data-status', 'done')
  await expect(page.getByTestId('next')).toContainText('A serious finding needs your decision.')
  await page.getByTestId('next').getByTestId('primary').click()
  await expect(page.getByTestId('tab-decisions')).toHaveAttribute('aria-current', 'page')
  await expect(page.getByTestId('findings')).toBeVisible()
  await expect(page.getByTestId('finding')).toHaveCount(2)
  // Decide opens the tab at the serious finding, below the open questions and the risks.
  await expect(row('The export link works for anyone who has it')).toBeInViewport()
  await expect(risk()).toHaveCount(1)
  await shot('decide-planning')
  await page.setViewportSize({ width: 720, height: 860 })
  await expect(page.getByTestId('finding')).toHaveCount(2)
  await shot('decide-planning-narrow')
  await page.setViewportSize({ width: 1240, height: 860 })

  // Decided as in any stage: dropped, it folds to its line saying so, and the stop goes with it.
  const serious = row('The export link works for anyone who has it')
  if (!(await serious.getByTestId('decide-drop').isVisible())) await serious.locator('button[aria-expanded]').first().click()
  await serious.getByTestId('decide-drop').click()
  await serious.getByLabel('Reason').fill('Links expire within the hour')
  await serious.getByTestId('decide-save').click()
  await expect(serious.getByTestId('finding-decided')).toHaveText('Won’t fix')
  await expect(page.getByTestId('finding')).toHaveCount(2)
  await expect(page.getByTestId('next')).not.toContainText('A serious finding needs your decision.')
})

test('Fix it first says what it does, shows at once that it took, and the card says the fix waits', async () => {
  const choice = risk()
  const act = choice.getByTestId('choice-act')
  await expect(act).toHaveText('Fix it first')
  await expect(act).toHaveAttribute('title', /adds this to the fixes Flow makes/)
  await expect(choice.getByTestId('choice-drop')).toHaveAttribute('title', 'Records that you accept this risk. Nothing in the code changes.')
  await act.click()
  // While it records: the button works and says so.
  await expect(choice.getByRole('status')).toContainText('Checking it against earlier decisions')
  await expect(choice).toHaveAttribute('data-chosen', 'Fix it first')
  await expect(choice.getByTestId('choice-made')).toHaveText('Recorded: Fix it first. Flow makes this fix with the other fixes you chose, or now with Make the fixes.')
  // A fix to make, not a conversation: no thread opens over it.
  await expect(page.getByTestId('inline-ask')).toHaveCount(0)
  // The card says a fix waits, with the way to make it now.
  await expect(page.getByTestId('next')).toContainText("Fixes you decided on aren't made yet.")
  await expect(page.getByTestId('next').getByTestId('primary')).toHaveText('Make the fixes')
  await choice.scrollIntoViewIfNeeded()
  await shot('decide-planning-fix')
  // Recorded: on the record, with the decided ones.
  await page.getByTestId('decisions-record-line').click()
  await expect(page.getByTestId('decisions-record-rows').getByTestId('decision').filter({ hasText: 'Fix it first' })).toBeVisible()
})
