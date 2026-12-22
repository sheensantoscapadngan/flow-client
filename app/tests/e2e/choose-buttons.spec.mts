// The answer a thread's reply suggests, as a button under it (design.md section 19, "Suggested in the chat"), on the
// demo build card's serious finding: asked what to do, the stand-in ends its reply with "Choose: Drop · <reason>",
// which shows as a button with that reason, not as text to copy. A click decides the finding at once, before the
// engine answers (its row folds to what was decided in the same frame); a save that fails brings it back, open, saying
// why on its row with Try again; "Change the reason" lets the person say it their way first; once saved, the engine
// holds that reason. Saved in light and dark to docs/ux/choose-buttons-*.png.
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeApp } from '../helpers/close-app.mts'
import { screenshot } from '../helpers/screenshot.mts'

const root = join(import.meta.dirname, '..', '..')
const shots = join(root, 'docs', 'ux')
const CARD = 'Make average handle empty lists'
const FINDING = 'Off by one in average()'
const REASON = 'The page checks for an empty list before it calls this, so it never happens.'
/** The finding's row while it is still to decide: none once it is decided (folded, or gone with the card moving on). */
const undecided = () => page.locator('[data-testid=finding]:not([data-decided])').filter({ hasText: FINDING })
let app: ElectronApplication
let page: Page
let userData: string

test.beforeEach(async () => {
  userData = mkdtempSync(join(tmpdir(), 'flow-app-choose-'))
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ repos: ['/fixture/repo'] }))
  app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root], cwd: root,
    env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '20' } as Record<string, string>
  })
  page = await app.firstWindow()
  page.on('pageerror', (e) => console.log('pageerror:', (e.stack ?? e.message).slice(0, 1500)))
  await page.setViewportSize({ width: 1240, height: 860 })
})

test.afterEach(async () => {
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

/** What the demo engine recorded on the card's findings (fixtures-decide.ts), newest last. */
const recorded = () => app.evaluate(() => {
  type F = { cards: Map<string, { decided: { subject: string; choice: string; reason: string }[] }> }
  return (globalThis as unknown as { __flowFixtures: F }).__flowFixtures.cards.get('average-empty-lists')!.decided.map((d) => `${d.choice} · ${d.reason}`)
})

const setFlag = (name: '__flowDemoDecideHold' | '__flowDemoDecideFails', on: boolean) =>
  app.evaluate((_e, [n, v]) => { (globalThis as Record<string, unknown>)[n as string] = v }, [name, on] as const)

/** The finding's thread, asked what to do: its reply, with the suggested answer under it. */
async function asked() {
  await page.getByTestId('nav-build').click()
  await page.getByTestId('tile').filter({ hasText: CARD }).first().click()
  await expect(page.getByTestId('head-row')).toBeVisible()
  await page.getByTestId('tab-decisions').click()
  const row = page.getByTestId('finding').filter({ hasText: FINDING })
  if (!(await row.getByTestId('finding-thread').isVisible())) await row.getByRole('button', { expanded: false }).first().click()
  const thread = row.getByTestId('finding-thread')
  const box = thread.locator('textarea')
  if (!(await box.isVisible())) await thread.getByRole('button', { name: 'Ask something else' }).click()
  await box.fill('Should I drop this one?')
  await box.press('Enter')
  const turn = thread.getByTestId('turn')
  await expect(turn.getByTestId('choose-line')).toHaveCount(1, { timeout: 10_000 })
  return { row, thread, turn }
}

test('a suggested answer is a button with its reason: a click records it at once, and the finding is decided with that reason', async () => {
  const { row, turn } = await asked()
  // A button with the reason prefilled, and nothing to copy: the line is not in the reply's text.
  await expect(turn.getByTestId('choose-button')).toHaveText(`Drop· ${REASON}`)
  await expect(turn).not.toContainText('Choose:')
  await expect(turn.getByTestId('choose-change')).toHaveText('Change the reason')
  await turn.getByTestId('choose-line').scrollIntoViewIfNeeded()
  await shot('choose-buttons')

  // The click decides it before the engine has answered: its row folds at once, saying what was decided.
  await setFlag('__flowDemoDecideHold', true)
  await turn.getByTestId('choose-button').click()
  await expect(row.getByTestId('finding-decided')).toHaveText('Won’t fix', { timeout: 1000 })
  await expect(row.getByRole('button', { expanded: false }).first()).toBeVisible()
  await setFlag('__flowDemoDecideHold', false)
  // Saved, with the reason the reply gave; it stays decided.
  await expect.poll(async () => (await recorded()).at(-1), { timeout: 10_000 }).toBe(`drop · ${REASON}`)
  await expect(undecided()).toHaveCount(0)
})

test('a save that fails brings the button back with why, and the person can give their own reason', async () => {
  const { row, turn } = await asked()
  await setFlag('__flowDemoDecideFails', true)
  await turn.getByTestId('choose-button').click()
  // Not saved: the finding is back, open, saying why with Try again on its row (once: not again in the thread), and
  // the button is back.
  await expect(row).toHaveCount(1)
  await expect(row.getByTestId('finding-line')).toContainText('Flow could not reach the change to save it.')
  await expect(row.getByTestId('finding-line-retry')).toHaveText('Try again')
  await expect(row.getByText('Flow could not reach the change to save it.')).toHaveCount(1)
  await expect(turn.getByTestId('choose-button')).toBeVisible()
  await setFlag('__flowDemoDecideFails', false)

  // Their own reason: the field starts from the reply's, and the answer is recorded with theirs.
  await turn.getByTestId('choose-change').click()
  const field = turn.getByTestId('choose-reason').getByRole('textbox')
  await expect(field).toHaveValue(REASON)
  await field.fill('Only the admin page calls it, and it never passes an empty list')
  await field.press('Enter')
  await expect(undecided()).toHaveCount(0, { timeout: 1000 })
  await expect.poll(async () => (await recorded()).at(-1), { timeout: 10_000 }).toBe('drop · Only the admin page calls it, and it never passes an empty list')
})
