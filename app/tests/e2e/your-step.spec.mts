// Your step (design.md section 19) on demo data: a test pass left steps it couldn't finish (FLOW_APP_DEMO_STEP,
// fixtures-step.ts). A step Flow can do itself (a slot reset) says so, with Let Flow do it, which runs the test again:
// Flow never reruns a test unasked (2026-12-19). The others say why in one plain line and lead with what lets Flow take
// over (Give Flow a test inbox, Give Flow a login), which runs the test again; checking it by hand is behind "Or check
// it yourself", and Walk me through it opens the chat.
// See what it needs opens Behaviour, where the test is under what was never seen running, Your step in its pane, even
// with the browser pane open. No word names the AI underneath. The same on a review card. Views go to docs/ux/your-step-*.png, light and dark.
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeApp } from '../helpers/close-app.mts'
import { openStep } from '../helpers/step.mts'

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
    env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '20',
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

/** The window drawn in `theme`: the page reads it, and has painted since. */
async function themed(p: Page, theme: 'light' | 'dark') {
  await p.waitForFunction((dark) => matchMedia('(prefers-color-scheme: dark)').matches === dark, theme === 'dark')
  await p.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))))
}

async function shot(name: string) {
  for (const theme of ['light', 'dark'] as const) {
    await app.evaluate(({ nativeTheme }, t) => (nativeTheme.themeSource = t), theme)
    await page.emulateMedia({ colorScheme: theme })
    await themed(page, theme)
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
const toggle = () => page.getByTestId('try-it-header')

/** Waits until the app has read its cards' status `n` more times: what follows is checked on what Flow has said
 * since, not after a guessed pause. */
async function statusReads(n: number) {
  const reads = () => app.evaluate(() => {
    const f = (globalThis as unknown as { __flowFixtures: { status: (c: unknown) => unknown; __reads?: number } }).__flowFixtures
    if (f.__reads === undefined) {
      const status = f.status.bind(f)
      f.__reads = 0
      f.status = (c: unknown) => ((f.__reads! += 1), status(c))
    }
    return f.__reads
  })
  const from = await reads()
  await expect.poll(reads, { timeout: 20_000 }).toBeGreaterThanOrEqual(from + n)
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
  // Both wait under what was never seen running.
  await page.getByTestId('tab-behaviour').click()
  if ((await page.getByTestId('never-seen-toggle').getAttribute('aria-expanded')) === 'false') await page.getByTestId('never-seen-toggle').click()
  await expect(page.locator('[data-testid="page-item"][data-key^="scenario:"]').filter({ has: page.getByTestId('unseen-tag') })).toHaveCount(2)
  await openStep(page, 'T2')
  await expect(item('T2').getByTestId('your-step-why')).toHaveText('Flow can do this step itself.')
  await expect(item('T2').getByTestId('your-step-unblock')).toHaveText('Let Flow do it')
  // Nothing runs it meanwhile: T2 still waits on its step after the app has heard from Flow again, more than once.
  await statusReads(3)
  await expect(item('T2')).toBeVisible()
  await expect(page.getByTestId('retesting')).toHaveCount(0)
  // The person's click runs it again, and only the inbox step is left.
  await item('T2').getByTestId('your-step-unblock').click()
  await expect(item('T2')).toHaveCount(0, { timeout: 15_000 })
  await expect(page.getByTestId('next-says')).toHaveText('Flow needs you to finish a test.')
  await page.keyboard.press('Escape')
})

test('with the pane already open, See what it needs shows why, what lets Flow take over, and nothing about the AI', async () => {
  await page.getByTestId('tab-conversation').click()
  await expect(page.getByTestId('primary')).toHaveText('See what it needs')
  await toggle().click()
  await expect(toggle()).toHaveAttribute('aria-pressed', 'true')
  await page.getByTestId('primary').click()
  await expect(page.getByTestId('tab-behaviour')).toHaveAttribute('aria-current', 'page')
  // The test, under what was never seen running: Your step in its pane.
  await openStep(page, 'T1')
  const panel = page.getByTestId('item-pane').getByTestId('your-step')
  await expect(panel).toBeInViewport()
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
  await openStep(page, 'T1')
  await item('T1').getByTestId('your-step-walk').click()
  await expect(page.getByTestId('tab-conversation')).toHaveAttribute('aria-current', 'page')
  const box = page.getByTestId('composer-input')
  await expect(box).toHaveValue(/^Walk me through the test “An admin exports 2,400 members and gets the link”\. Flow can’t reach a real inbox to read the email\./)
  await expect(box).toHaveValue(/Then I check: The email arrives with a link; The link downloads members.csv with every member\./)
  await box.fill('')
})

// The old build's step waits while the plan is being changed, as its stop does in the Next panel (2026-12-14).
test('while the plan is being changed, Your step waits; Cancel brings it back', async () => {
  await openStep(page, 'T1')
  await page.keyboard.press('Escape')
  await page.getByTestId('tab-conversation').click()
  // Built, so the plan is changed only by re-planning from scratch, in ⋯ (design.md section 25).
  await page.getByTestId('more').click()
  await page.getByTestId('menu-replan').click()
  const banner = page.getByTestId('replan-banner')
  await expect(banner).toBeVisible({ timeout: 15_000 })
  await openStep(page, 'T1', { shown: false })
  await expect(page.getByTestId('your-step')).toHaveCount(0)
  await shot('replanning')
  await page.keyboard.press('Escape')
  await expect(banner.getByTestId('replan-cancel')).toBeEnabled({ timeout: 15_000 })
  await banner.getByTestId('replan-cancel').click()
  await expect(banner).toHaveCount(0, { timeout: 10_000 })
  await openStep(page, 'T1')
  await expect(page.getByTestId('your-step-item')).toHaveCount(1)
  await page.keyboard.press('Escape')
})

test('Give Flow a test inbox: Flow takes over and runs the test again, and the stop clears', async () => {
  await openStep(page, 'T1')
  await item('T1').getByTestId('your-step-unblock').click()
  await expect(page.getByTestId('your-step')).toHaveCount(0, { timeout: 15_000 })
  await expect(page.getByTestId('next-says')).not.toContainText('Flow needs you')
  await page.keyboard.press('Escape')
})

test('on a review, a login only the person has: Give Flow one, or check it yourself; It worked settles it', async () => {
  await openCard('review', 'Fix average')
  await expect(page.getByTestId('next-says')).toHaveText('Flow needs you to finish a test.')
  await expect(toggle()).toHaveAttribute('aria-pressed', 'false')
  const panel = page.getByTestId('item-pane').getByTestId('your-step')
  const t1 = item('T1')
  // Before the browser pane opens beside the card, the step's detail has the card's whole column.
  await openStep(page, 'T1')
  await t1.getByTestId('your-step-manual-toggle').click()
  // A long start path stays on one line: its start and its last part with the query show.
  await expectOneLine(t1, LONG)
  const code = t1.getByTestId('your-step-start').locator('code > span')
  await expect(code.last()).toHaveText('/breakdown?month=2026-03&team=shop&compare=previous-quarter'.slice(-36))
  expect(await code.last().evaluate((el) => el.scrollWidth <= el.clientWidth), 'the end shows whole').toBe(true)
  await panel.evaluate((el) => el.scrollIntoView({ block: 'start' }))
  await shot('start-long')
  // In a narrow window too, where it no longer fits: cut in the middle, the end still whole.
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(760, 900))
  await page.setViewportSize({ width: 760, height: 900 })
  await expectOneLine(t1, LONG)
  await expect.poll(() => code.first().evaluate((el) => el.scrollWidth > el.clientWidth), { message: 'the middle is cut' }).toBe(true)
  expect(await code.last().evaluate((el) => el.scrollWidth <= el.clientWidth), 'the end shows whole').toBe(true)
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1440, 900))
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('item-pane')).toHaveCount(0)
  // See what it needs opens the step's pane itself, and the browser pane beside the card.
  await page.getByTestId('primary').click()
  await expect(toggle()).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByTestId('item-pane-body')).toHaveAttribute('data-item', 'scenario:T1')
  await expect(panel).toBeInViewport()
  // The address bar fits a long path to its width; its title is the whole path.
  await expect(page.getByTestId('browser-pane').getByTestId('address')).toHaveAttribute('title', LONG, { timeout: 15_000 })
  await expect(t1.getByTestId('your-step-why')).toHaveText('Flow has no login for staging.')
  await expect(t1.getByTestId('your-step-unblock')).toHaveText('Give Flow a staging login')
  // A login is pasted once, privately; Escape puts the button back.
  await t1.getByTestId('your-step-unblock').click()
  await expect(t1.getByTestId('your-step-login')).toBeFocused()
  await expect(t1.getByTestId('your-step-login')).toHaveAttribute('type', 'password')
  await expect(t1.getByTestId('your-step-login-give')).toBeDisabled()
  await shot('review')
  // Escape puts the button back and leaves the pane open.
  await page.keyboard.press('Escape')
  await expect(t1.getByTestId('your-step-unblock')).toBeVisible()
  await expect(panel).not.toContainText(/Claude|Codex/)
  // The pane was closed and opened again since "Or check it yourself" was opened: it starts closed again.
  await t1.getByTestId('your-step-manual-toggle').click()
  await expect(t1.getByTestId('your-step-check')).toHaveText(['The average matches the spreadsheet'])
  // Copy copies the whole path; a click opens it in the pane.
  await t1.getByTestId('your-step-start-copy').click()
  await expect(t1.getByTestId('your-step-start-copy')).toHaveAccessibleName('Copied')
  expect(await app.evaluate(({ clipboard }) => clipboard.readText())).toBe(LONG)
  const address = page.getByTestId('browser-pane').getByTestId('address')
  // Away from it first (the address selects itself on focus), so the click is what opens it: the test's pane closes,
  // then opens again.
  await page.keyboard.press('Escape')
  // The pane shows the step's page and takes typing before the click: a click on it while it still loads is not one
  // into the field.
  await expect(address).toHaveAttribute('title', LONG)
  await expect(address).toBeEditable()
  await address.click()
  await expect(address).toHaveValue(LONG)
  await address.fill('/')
  await address.press('Enter')
  await expect(address).toHaveValue('/')
  await openStep(page, 'T1')
  if (!(await t1.getByTestId('your-step-start').count())) await t1.getByTestId('your-step-manual-toggle').click()
  await t1.getByTestId('your-step-start').click()
  await expect(address).toHaveAttribute('title', LONG, { timeout: 15_000 })
  await t1.getByTestId('your-step-saw').fill('41.7 here and in the spreadsheet')
  await t1.getByTestId('your-step-worked').click()
  await expect(page.getByTestId('your-step')).toHaveCount(0)
  await expect(page.getByTestId('next-says')).not.toContainText('Flow needs you')
})
