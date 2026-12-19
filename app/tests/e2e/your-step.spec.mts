// Your step (design.md section 19) on demo data: a test pass left steps it couldn't finish (FLOW_APP_DEMO_STEP,
// fixtures-step.ts). A step Flow can do itself (a slot reset) says so, with Let Flow do it, which runs the test again:
// Flow never reruns a test unasked (2026-12-19). The others say why in one plain line and lead with what lets Flow take
// over (Give Flow a test inbox, Give Flow a login), which runs the test again; checking it by hand is behind "Or check
// it yourself", and Walk me through it opens the chat.
// See what it needs opens Behaviour at the row the step proves, with Your step inside it, scrolled to and marked, even
// with the pane open. No word
// names the AI underneath. The same on a review card. Views go to docs/ux/your-step-*.png, light and dark.
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeApp } from '../helpers/close-app.mts'

const root = join(import.meta.dirname, '..', '..')
const shots = process.env.FLOW_APP_UX_SHOTS || join(root, 'docs', 'ux')
let app: ElectronApplication
let page: Page
let userData: string

test.beforeAll(async () => {
  userData = mkdtempSync(join(tmpdir(), 'flow-app-step-'))
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ repos: ['/fixture/repo'] }))
  app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root],
    cwd: root,
    // The person's step as the old Behaviour view shows it, which a record from before 0.5.0 still gets.
    env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_DEMO_OLD_VIEW: '1', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '20',
      FLOW_APP_DEMO_SPEED: '3', FLOW_APP_DEMO_STEP: 'members-csv,review-fix-average' } as Record<string, string>
  })
  page = await app.firstWindow()
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1440, 900))
  await page.setViewportSize({ width: 1440, height: 900 })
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
    await page.waitForTimeout(300)
    const png = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].capturePage()).toPNG().toString('base64'))
    writeFileSync(join(shots, `your-step-${name}-${theme}.png`), Buffer.from(png, 'base64'))
  }
  await app.evaluate(({ nativeTheme }) => (nativeTheme.themeSource = 'light'))
  await page.emulateMedia({ colorScheme: 'light' })
}

async function openCard(board: 'build' | 'review', title: string) {
  await page.getByTestId(`nav-${board}`).click()
  await page.getByTestId('tile').filter({ hasText: title }).locator('.tile-title').click()
  await expect(page.getByTestId('head-row')).toBeVisible()
}

// The review's step starts at a long path (fixtures-step.ts), cut to one line on the card.
const LONG = '/acme/reports/average/monthly/breakdown?month=2026-03&team=shop&compare=previous-quarter'
const item = (id: string) => page.getByTestId('your-step-item').and(page.locator(`[data-id="${id}"]`))
const row = (id: string) => page.getByTestId('test-row').and(page.locator(`[data-id="${id}"]`))
const toggle = () => page.getByTestId('try-it-header')

/** "All N tests Flow ran", at the end of Behaviour, opened (it opens by itself when a test failed). */
async function openTests() {
  const fold = page.getByTestId('tests-fold')
  if ((await fold.getAttribute('data-open')) === null) await fold.getByTestId('tests-fold-toggle').click()
  await expect(fold).toHaveAttribute('data-open', '')
}

/** And closed again, as the tab first showed it. */
async function closeTests() {
  const fold = page.getByTestId('tests-fold')
  if ((await fold.getAttribute('data-open')) !== null) await fold.getByTestId('tests-fold-toggle').click()
}

/** The step's Start at row is one line however long its path: one line high, nothing overflowing, the whole path in
 * its title and its name, and a copy button for it. */
async function expectOneLine(step: ReturnType<typeof item>, path: string) {
  const start = step.getByTestId('your-step-start')
  await expect(start).toBeVisible()
  await expect(start).toHaveAttribute('title', `Start at ${path} in the browser pane`)
  await expect(start).toHaveAccessibleName(`Start at ${path} in the browser pane`)
  await expect(step.getByTestId('your-step-start-copy')).toHaveAccessibleName('Copy the path')
  const m = await start.evaluate((el) => {
    const code = el.querySelector('code')!
    const line = parseFloat(getComputedStyle(el).lineHeight) || 20
    return { height: el.getBoundingClientRect().height, line, button: [el.scrollWidth, el.clientWidth], code: [code.scrollWidth, code.clientWidth],
      row: [el.parentElement!.scrollWidth, el.parentElement!.clientWidth] }
  })
  expect(m.height, 'one line high').toBeLessThan(m.line * 1.6)
  for (const [scroll, client] of [m.button, m.code, m.row]) expect(scroll).toBeLessThanOrEqual(client + 1)
}

test('a step Flow can do itself waits for Let Flow do it: Flow never reruns the test unasked', async () => {
  await openCard('build', 'Export members as CSV')
  // T2 waits on a slot reset Flow can do: it is the person's to hand over, beside the inbox step.
  await expect(page.getByTestId('next-says')).toHaveText('Flow needs you to finish 2 tests.')
  await page.getByTestId('tab-behaviour').click()
  await expect(page.getByTestId('your-step-item')).toHaveCount(2)
  await expect(item('T2').getByTestId('your-step-why')).toHaveText('Flow can do this step itself.')
  await expect(item('T2').getByTestId('your-step-unblock')).toHaveText('Let Flow do it')
  // Nothing runs it meanwhile: no test pass, and T2 still waits on its step.
  await openTests()
  await expect(row('T2')).toHaveAttribute('data-result', 'needs-you')
  await expect(page.getByTestId('tests-running')).toHaveCount(0)
  await expect(page.getByTestId('evidence-run-line')).toHaveCount(0)
  // The person's click runs it again, and only the inbox step is left.
  await item('T2').getByTestId('your-step-unblock').click()
  await expect(row('T2')).toHaveAttribute('data-result', 'pass', { timeout: 15_000 })
  await expect(item('T2')).toHaveCount(0)
  await expect(page.getByTestId('your-step-item')).toHaveCount(1)
  await expect(page.getByTestId('next-says')).toHaveText('Flow needs you to finish a test.')
  await closeTests()
})

test('with the pane already open, See what it needs shows why, what lets Flow take over, and nothing about the AI', async () => {
  await page.getByTestId('tab-conversation').click()
  await expect(page.getByTestId('primary')).toHaveText('See what it needs')
  await toggle().click()
  await expect(toggle()).toHaveAttribute('aria-pressed', 'true')
  await page.getByTestId('primary').click()
  const panel = page.getByTestId('your-step')
  await expect(panel).toBeVisible()
  await expect(panel).toBeInViewport()
  await expect(panel).toHaveAttribute('data-focused', 'true')
  await expect(page.getByTestId('tab-behaviour')).toHaveAttribute('aria-current', 'page')
  // Inside the row the test proves, opened: never a panel at the top of the tab.
  await expect(page.getByTestId('behaviour-item').getByTestId('your-step')).toBeVisible()
  await expect(page.getByTestId('behaviour-item').filter({ has: panel })).toHaveAttribute('data-open', '')
  // The row with its step open inside it, light and dark, for the docs.
  const stepRow = page.getByTestId('behaviour-item').filter({ has: panel })
  // Tall enough for the whole row, its claim at the top, clear of the card's header.
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1440, 1800))
  await page.setViewportSize({ width: 1440, height: 1800 })
  await stepRow.evaluate((el) => el.scrollIntoView({ block: 'center' }))
  for (const theme of ['light', 'dark'] as const) {
    await app.evaluate(({ nativeTheme }, t) => (nativeTheme.themeSource = t), theme)
    await page.emulateMedia({ colorScheme: theme })
    await page.waitForTimeout(300)
    await stepRow.screenshot({ path: join(shots, `your-step-in-row-${theme}.png`), animations: 'disabled' })
  }
  await app.evaluate(({ nativeTheme }) => (nativeTheme.themeSource = 'light'))
  await page.emulateMedia({ colorScheme: 'light' })
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1440, 900))
  await page.setViewportSize({ width: 1440, height: 900 })
  await expect(toggle()).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByTestId('your-step-lead')).toHaveText('Flow couldn’t finish a test by itself.')

  const t1 = item('T1')
  await expect(t1.getByTestId('your-step-name')).toHaveText('An admin exports 2,400 members and gets the link')
  await expect(t1.getByTestId('your-step-why')).toHaveText('Flow can’t reach a real inbox to read the email.')
  await expect(t1.getByTestId('your-step-unblock')).toHaveText('Give Flow a test inbox')
  await expect(t1.getByTestId('your-step-walk')).toHaveText('Walk me through it')
  await expect(t1.getByTestId('your-step-summary')).toHaveText('Flow checked the export is queued at once; it couldn’t finish the rest.')
  // Checking by hand is the last resort: behind a quiet link, and so is the detail of what Flow did.
  await expect(t1.getByTestId('your-step-manual')).toHaveCount(0)
  await expect(t1.getByTestId('your-step-did')).toHaveCount(0)
  await expect(panel).not.toContainText(/Claude|Codex|slot|flow stack|POST/)
  await panel.evaluate((el) => el.scrollIntoView({ block: 'start' }))
  await shot('open')

  await t1.getByTestId('your-step-details-toggle').click()
  await expect(t1.getByTestId('your-step-did')).toContainText('As Ada (owner), opened Members')
  await expect(t1.getByTestId('your-step-did')).toContainText('It saw: Queued in 0.3 s')
  await expect(t1.getByTestId('your-step-done')).toHaveText(['The export is queued at once'])
  await expect(t1.getByTestId('shot')).toHaveCount(2)
  await t1.getByTestId('shot').first().click()
  await expect(page.getByTestId('media-viewer')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('media-viewer')).toHaveCount(0)

  await t1.getByTestId('your-step-manual-toggle').click()
  await expect(t1.getByTestId('your-step-text')).toHaveText('Export from /members as Ada, open the email “Your members export is ready”, and download the file from its link.')
  await expect(t1.getByTestId('your-step-check')).toHaveText(['The email arrives with a link', 'The link downloads members.csv with every member'])
  await expect(t1.getByTestId('your-step-worked')).toBeVisible()
  await expect(t1.getByTestId('your-step-failed')).toBeVisible()
  await expect(panel).not.toContainText(/Claude|Codex/)
  await panel.evaluate((el) => el.scrollIntoView({ block: 'start' }))
  await shot('by-hand')

  // The start link is one line, the path whole on hover, and opens the page in the pane beside the card.
  await expectOneLine(t1, '/members')
  await expect(t1.getByTestId('your-step-start')).toContainText('/members')
  await t1.getByTestId('your-step-start').click()
  await expect(page.getByTestId('browser-pane').getByTestId('address')).toHaveValue('/members', { timeout: 15_000 })
})

test('Walk me through it puts the step in the chat, to send', async () => {
  await item('T1').getByTestId('your-step-walk').click()
  await expect(page.getByTestId('tab-conversation')).toHaveAttribute('aria-current', 'page')
  const box = page.getByTestId('composer-input')
  await expect(box).toHaveValue(/^Walk me through the test “An admin exports 2,400 members and gets the link”\. Flow can’t reach a real inbox to read the email\./)
  await expect(box).toHaveValue(/Then I check: The email arrives with a link; The link downloads members.csv with every member\./)
  await box.fill('')
})

// The old build's step waits while the plan is being changed, as its stop does in the Next panel (2026-12-14).
test('while the plan is being changed, Your step waits; Cancel brings it back', async () => {
  await page.getByTestId('tab-behaviour').click()
  await expect(page.getByTestId('your-step')).toBeVisible()
  await page.getByTestId('tab-conversation').click()
  // Built, so the plan is changed only by re-planning from scratch, in ⋯ (design.md section 25).
  await page.getByTestId('more').click()
  await page.getByTestId('menu-replan').click()
  const banner = page.getByTestId('replan-banner')
  await expect(banner).toBeVisible({ timeout: 15_000 })
  await page.getByTestId('tab-behaviour').click()
  await expect(page.getByTestId('what-it-does')).toBeVisible()
  await expect(page.getByTestId('your-step')).toHaveCount(0)
  await shot('replanning')
  await expect(banner.getByTestId('replan-cancel')).toBeEnabled({ timeout: 15_000 })
  await banner.getByTestId('replan-cancel').click()
  await expect(banner).toHaveCount(0, { timeout: 10_000 })
  await page.getByTestId('tab-behaviour').click()
  await expect(page.getByTestId('your-step')).toBeVisible()
  await expect(page.getByTestId('your-step-item')).toHaveCount(1)
})

test('Give Flow a test inbox: Flow takes over and runs the test again, and the stop clears', async () => {
  await page.getByTestId('tab-behaviour').click()
  await item('T1').getByTestId('your-step-unblock').click()
  await expect(page.getByTestId('your-step')).toHaveCount(0, { timeout: 15_000 })
  await openTests()
  await expect(row('T1')).toHaveAttribute('data-result', 'pass', { timeout: 15_000 })
  await expect(page.getByTestId('next-says')).not.toContainText('Flow needs you')
  await closeTests()
})

test('on a review, a login only the person has: Give Flow one, or check it yourself; It worked settles it', async () => {
  await openCard('review', 'Fix average')
  await expect(page.getByTestId('next-says')).toHaveText('Flow needs you to finish a test.')
  await expect(toggle()).toHaveAttribute('aria-pressed', 'false')
  await page.getByTestId('primary').click()
  const panel = page.getByTestId('your-step')
  await expect(panel).toBeInViewport()
  await expect(toggle()).toHaveAttribute('aria-pressed', 'true')
  // The address bar fits a long path to its width; its title is the whole path.
  await expect(page.getByTestId('browser-pane').getByTestId('address')).toHaveAttribute('title', LONG, { timeout: 15_000 })
  const t1 = item('T1')
  await expect(t1.getByTestId('your-step-why')).toHaveText('Flow has no login for staging.')
  await expect(t1.getByTestId('your-step-unblock')).toHaveText('Give Flow a staging login')
  // A login is pasted once, privately; Escape puts the button back.
  await t1.getByTestId('your-step-unblock').click()
  await expect(t1.getByTestId('your-step-login')).toBeFocused()
  await expect(t1.getByTestId('your-step-login')).toHaveAttribute('type', 'password')
  await expect(t1.getByTestId('your-step-login-give')).toBeDisabled()
  await shot('review')
  await page.keyboard.press('Escape')
  await expect(t1.getByTestId('your-step-unblock')).toBeVisible()
  await expect(panel).not.toContainText(/Claude|Codex/)
  await t1.getByTestId('your-step-manual-toggle').click()
  await expect(t1.getByTestId('your-step-check')).toHaveText(['The average matches the spreadsheet'])
  // A long start path stays on one line, cut in the middle: its start and its last part with the query show.
  await expectOneLine(t1, LONG)
  const code = t1.getByTestId('your-step-start').locator('code > span')
  await expect(code.last()).toHaveText('/breakdown?month=2026-03&team=shop&compare=previous-quarter'.slice(-36))
  expect(await code.first().evaluate((el) => el.scrollWidth > el.clientWidth), 'the middle is cut').toBe(true)
  expect(await code.last().evaluate((el) => el.scrollWidth <= el.clientWidth), 'the end shows whole').toBe(true)
  await panel.evaluate((el) => el.scrollIntoView({ block: 'start' }))
  await shot('start-long')
  // In a narrow window too (the card is about 490px wide beside the pane).
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(760, 900))
  await page.setViewportSize({ width: 760, height: 900 })
  await expectOneLine(t1, LONG)
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1440, 900))
  await page.setViewportSize({ width: 1440, height: 900 })
  // Copy copies the whole path; a click opens it in the pane.
  await t1.getByTestId('your-step-start-copy').click()
  await expect(t1.getByTestId('your-step-start-copy')).toHaveAccessibleName('Copied')
  expect(await app.evaluate(({ clipboard }) => clipboard.readText())).toBe(LONG)
  const address = page.getByTestId('browser-pane').getByTestId('address')
  // Away from it first (the address selects itself on focus), so the click is what opens it.
  await address.click()
  await expect(address).toHaveValue(LONG)
  await address.fill('/')
  await address.press('Enter')
  await expect(address).toHaveValue('/')
  await t1.getByTestId('your-step-start').click()
  await expect(address).toHaveAttribute('title', LONG, { timeout: 15_000 })
  await t1.getByTestId('your-step-saw').fill('41.7 here and in the spreadsheet')
  await t1.getByTestId('your-step-worked').click()
  await expect(page.getByTestId('your-step')).toHaveCount(0)
  await expect(page.getByTestId('next-says')).not.toContainText('Flow needs you')
})
