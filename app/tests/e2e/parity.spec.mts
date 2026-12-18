// Two things the terminal could do that the app now does too. Check the merge (`flow merge-check`): a card whose branch
// has a merge from the base branch no check has seen shows it as a stop with the button, and in ⌘K; the check's
// findings join the Decisions tab with `merge:` keys. Repair (`flow fix`): This Mac and each machine whose
// checks fail open a conversation in the Ask overlay that starts from the checks, backs the settings up, names a
// sign-in instead of doing it, undoes, and checks again when it ends. Demo data: FLOW_APP_DEMO_MERGE (the card),
// FLOW_APP_DEMO_DOCTOR=1 (This Mac fails), FLOW_APP_DEMO_MACHINES=1 (mini fails). Shots: docs/ux/parity-*.png.
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeApp } from '../helpers/close-app.mts'
import { THIS_MACHINE } from '../helpers/os.mts'

const root = join(import.meta.dirname, '..', '..')
const shots = join(root, 'docs', 'ux')
let app: ElectronApplication
let page: Page
let userData: string

test.beforeAll(async () => {
  userData = mkdtempSync(join(tmpdir(), 'flow-app-parity-'))
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ repos: ['/fixture/repo'] }))
  app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root],
    cwd: root,
    env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '20',
      FLOW_APP_DEMO_MERGE: 'members-csv', FLOW_APP_DEMO_DOCTOR: '1', FLOW_APP_DEMO_MACHINES: '1' } as Record<string, string>
  })
  page = await app.firstWindow()
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1280, 820))
  await page.setViewportSize({ width: 1280, height: 820 })
  await page.evaluate(() => localStorage.clear())
  mkdirSync(shots, { recursive: true })
})

test.afterAll(async () => {
  await closeApp(app)
  rmSync(userData, { recursive: true, force: true })
})

/** The window in light and dark, as the person sees it. */
async function shot(name: string) {
  for (const theme of ['light', 'dark'] as const) {
    await app.evaluate(({ nativeTheme }, t) => (nativeTheme.themeSource = t), theme)
    await page.emulateMedia({ colorScheme: theme })
    await page.waitForTimeout(250)
    const png = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].capturePage()).toPNG().toString('base64'))
    writeFileSync(join(shots, `parity-${name}-${theme}.png`), Buffer.from(png, 'base64'))
  }
  await app.evaluate(({ nativeTheme }) => (nativeTheme.themeSource = 'light'))
  await page.emulateMedia({ colorScheme: 'light' })
}

const thread = () => page.getByTestId('inline-ask')

test('Check the merge: the Next panel has the button, ⌘K has it too, and what the check finds joins the findings', async () => {
  await page.getByTestId('nav-build').click()
  await page.getByTestId('tile').filter({ hasText: 'Export members as CSV' }).locator('.tile-title').click()
  await expect(page.getByTestId('head-row')).toBeVisible()
  // A note in the Next panel, with its button (design.md section 24).
  const stop = page.getByTestId('next').getByTestId('next-note').filter({ hasText: "A merge from the base branch isn't checked yet" })
  await expect(stop).toContainText('Check the merge')
  // It does not hold the change: opening the pull request is still the next step.
  await expect(page.getByTestId('primary')).toHaveText('Open the pull request')
  await shot('merge-stop')
  // ⌘K offers what the page offers now; Enter starts it.
  await page.keyboard.press('ControlOrMeta+k')
  const offer = page.getByTestId('palette-item').filter({ hasText: 'Check the merge' })
  await expect(offer).toHaveCount(1)
  await page.getByTestId('palette-input').fill('merge')
  await expect(page.getByTestId('palette-item').first()).toHaveText(/Check the merge/)
  await shot('merge-palette')
  await page.keyboard.press('Enter')
  await expect(page.getByTestId('palette')).toHaveCount(0)
  // While it runs the note is gone and Stop asks about the merge check; then its finding is open, from the merge.
  await expect(stop).toHaveCount(0)
  await expect(page.getByTestId('stop-run')).toBeVisible()
  await page.getByTestId('stop-run').click()
  await expect(page.getByTestId('confirm-stop')).toContainText('Stop the merge check?')
  await expect(page.getByTestId('confirm-stop')).toContainText('Check the merge runs it again.')
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('stop-run')).toHaveCount(0, { timeout: 10_000 })
  await page.getByTestId('tab-decisions').click()
  const finding = page.locator('[data-testid="finding"][data-key="merge:MRG@5b1e07"]')
  await expect(finding).toContainText('The CSV export lists the columns main renamed under their old names')
  await expect(finding.getByTestId('finding-source')).toHaveText('Merge check')
  // Its confirmation did not get to it: it says so, quietly, and needs nobody for it.
  await expect(finding.getByTestId('not-checked')).toHaveText('Not checked against the code')
  await expect(finding.getByText('Needs you')).toHaveCount(0)
  await finding.scrollIntoViewIfNeeded()
  await shot('merge-finding')
  // Checked: nothing more to check, so the button is gone from ⌘K too.
  await page.keyboard.press('ControlOrMeta+k')
  await expect(page.getByTestId('palette-item').filter({ hasText: 'Check the merge' })).toHaveCount(0)
  await page.keyboard.press('Escape')
})

test('Repair on This Mac: from the checks, backed up first, a sign-in named not done, Undo, and the checks again', async () => {
  await page.getByTestId('nav-machine').click()
  await expect(page.getByTestId('page-header')).toContainText('Machines')
  // This Mac fails: its row says so and offers the repair; its page has the checks, with the button in the top bar.
  const local = page.locator('[data-testid="machine-row"][data-machine="local"]')
  await expect(local.getByTestId('machine-status')).toHaveText('3 to fix')
  await expect(local.getByTestId('repair')).toBeVisible()
  await local.getByTestId('machine-name').click()
  await expect(page.getByTestId('page-header')).toContainText(THIS_MACHINE)
  const mine = page.getByTestId('machine')
  await expect(mine.getByTestId('machine-summary')).toHaveText('3 to fix before Flow can work here')
  const repair = page.getByTestId('page-header').getByTestId('repair')
  await expect(repair).toHaveText('Repair')
  await repair.click()
  await expect(thread()).toHaveAttribute('aria-label', `Repair ${THIS_MACHINE}`)
  await expect(thread().getByTestId('inline-quote')).toHaveText('To fix: Codex account, Settings, App ports')
  // It starts at once: the click is the request, and the settings are backed up before Claude changes anything.
  await expect(thread()).toContainText('Fix what the checks found.')
  await expect(thread()).toContainText('click Sign in on Codex', { timeout: 15_000 })
  await expect(thread().getByTestId('chat')).toHaveAttribute('data-busy', 'false', { timeout: 15_000 })
  await expect(thread().getByTestId('repair-line')).toHaveText('Your settings were backed up first.')
  await expect(thread()).toContainText('Signing in is your step')
  await shot('repair-this-mac')
  // Done checks again: two fixed, the sign-in left; the page shows the checks as they are now.
  await thread().getByTestId('repair-done').click()
  await expect(thread()).toContainText('Checked again: 1 still to fix.')
  await expect(mine.getByTestId('machine-summary')).toHaveText('1 to fix before Flow can work here')
  await expect(thread().getByTestId('repair-done')).toHaveCount(0)
  await shot('repair-done')
  // Undo puts the settings back as they were before this repair, once, and the checks say so.
  await thread().getByTestId('repair-undo').click()
  await expect(thread().getByTestId('repair-line')).toHaveText('Your settings are back as they were before this repair.')
  await expect(thread().getByTestId('repair-undo')).toHaveCount(0)
  await expect(mine.getByTestId('machine-summary')).toHaveText('3 to fix before Flow can work here')
  await thread().getByTestId('inline-close').click()
  await expect(thread()).toHaveCount(0)
  await page.getByTestId('back').click()
})

test('Repair on another machine runs there, from its own checks, and the row is checked again', async () => {
  const mini = page.locator('[data-testid="machine-row"][data-machine="mini"]')
  await expect(mini.getByTestId('machine-status')).toHaveText('2 to fix')
  await expect(mini.getByTestId('machine-status')).toHaveAttribute('title', 'Docker isn’t running\nCodex isn’t signed in')
  // ⌘K offers each machine's repair by name.
  await page.keyboard.press('ControlOrMeta+k')
  await expect(page.getByTestId('palette-item').filter({ hasText: 'Repair mini' })).toHaveCount(1)
  await expect(page.getByTestId('palette-item').filter({ hasText: `Repair ${THIS_MACHINE}` })).toHaveCount(1)
  await page.getByTestId('palette-item').filter({ hasText: 'Repair mini' }).click()
  await expect(thread()).toHaveAttribute('aria-label', 'Repair mini')
  await expect(thread().getByTestId('inline-quote')).toHaveText('To fix on mini: Docker isn’t running; Codex isn’t signed in')
  await expect(thread()).toContainText('run this on mini', { timeout: 15_000 })
  await expect(thread().getByTestId('chat')).toHaveAttribute('data-busy', 'false', { timeout: 15_000 })
  await shot('repair-machine')
  // Closing ends it as Done does: mini is checked again, and only the sign-in is left there.
  await thread().getByTestId('inline-close').click()
  await expect(mini.getByTestId('machine-status')).toHaveText('Needs setup')
  await mini.getByTestId('machine-name').click()
  await expect(page.getByTestId('machine-detail').getByTestId('problem')).toHaveText(['Codex account · Not signed in yet.Sign in'])
  await page.getByTestId('back').click()
})
