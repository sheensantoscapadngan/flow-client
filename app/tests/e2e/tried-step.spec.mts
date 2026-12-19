// A test Flow ran and couldn't (`untestable`) is never a dead end (2026-12-14): Flow works
// through the problem, or marks it as one that needs the person's own testing. On demo data (FLOW_APP_DEMO_TRIED, fixtures-step.ts), the failed-export test of "Export
// members as CSV" (T2, behaviour A2) could not run, with the kind of note a real pass writes: code, a file path, the
// dev server. Its Behaviour row, opened, says it needs the person to try it, in plain words, with Try again beside; its
// line goes to Your step, in the same row (what to do, where, It worked / It didn't), the note whole behind Details; It worked proves it. The Next
// panel says it in one short line that leads to the row (an older engine's stop leaves the test out), or, where the
// stop lists it, its sentence and See what it needs. Views go to docs/ux/tried-step-*.png, light and dark.
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeApp } from '../helpers/close-app.mts'

const root = join(import.meta.dirname, '..', '..')
const shots = process.env.FLOW_APP_UX_SHOTS || join(root, 'docs', 'ux')
let app: ElectronApplication | undefined
let page: Page
let userData: string

async function launch(tried: string) {
  userData = mkdtempSync(join(tmpdir(), 'flow-app-tried-'))
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ repos: ['/fixture/repo'] }))
  app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root], cwd: root,
    // The person's step on the old Behaviour view's rows, which a record from before 0.5.0 still gets.
    env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_DEMO_OLD_VIEW: '1', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '20',
      FLOW_APP_DEMO_SPEED: '3', FLOW_APP_DEMO_TRIED: tried } as Record<string, string>
  })
  page = await app.firstWindow()
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1280, 900))
  await page.setViewportSize({ width: 1280, height: 900 })
  await page.evaluate(() => localStorage.clear())
  mkdirSync(shots, { recursive: true })
}

test.afterEach(async () => {
  await closeApp(app)
  app = undefined
  rmSync(userData, { recursive: true, force: true })
})

async function shot(name: string) {
  for (const theme of ['light', 'dark'] as const) {
    await app!.evaluate(({ nativeTheme }, t) => (nativeTheme.themeSource = t), theme)
    await page.emulateMedia({ colorScheme: theme })
    await page.waitForTimeout(300)
    await page.screenshot({ path: join(shots, `tried-step-${name}-${theme}.png`) })
  }
  await app!.evaluate(({ nativeTheme }) => (nativeTheme.themeSource = 'light'))
  await page.emulateMedia({ colorScheme: 'light' })
}

async function openCard() {
  await page.getByTestId('nav-build').click()
  await page.getByTestId('tile').filter({ hasText: 'Export members as CSV' }).locator('.tile-title').click()
  await expect(page.getByTestId('head-row')).toBeVisible()
}

// A behaviour's row on Behaviour, and what proves it once the row is open (its state, the record's EvidenceState).
const row = (id: string) => page.locator(`[data-testid=behaviour-item][data-entity="${id}"]`)
const proof = (id: string) => page.locator(`[data-testid=row-proof][data-entity-proof="${id}"]`)
const item = (id: string) => page.getByTestId('your-step-item').and(page.locator(`[data-id="${id}"]`))
// What the person reads on the row, the step and the Next panel: never Flow's machinery, code or a dead end.
const MACHINERY = /EXPORT_V2|flags\.ts|src\/|Vite|nginx|504|compil|\bslot\b|Claude|Codex|couldn't test this|Couldn't be tested/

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

test("the Next panel's short note leads to the row; the row needs you to try it; It worked proves it", async () => {
  await launch('members-csv:older')
  await openCard()
  const next = page.getByTestId('next')
  // One short line: no test's name, no reason, no quotes.
  const note = next.getByTestId('next-note').filter({ hasText: /needs? you to try/ })
  await expect(note).toHaveText(/^\d behaviours? needs? you to try (it|them)$/)
  await expect(next).not.toContainText(/“|isn't proven \(|holds|Storage failures/)
  await expect(next).not.toContainText(MACHINERY)
  await page.getByTestId('head-row').evaluate((el) => el.scrollIntoView({ block: 'start' }))
  await shot('note')

  // The note opens Behaviour at the row, opened.
  await note.click()
  await expect(page.getByTestId('tab-behaviour')).toHaveAttribute('aria-current', 'page')
  const a2 = row('A2')
  await expect(a2).toBeInViewport()
  // What the person can do, in plain words, with Try again for Flow's other go; never "Flow couldn't test this".
  await expect(a2.getByTestId('prove-try-it')).toHaveText('Needs you to try it: storage failures only reach the page on the v2 export path, and this stack runs v1.')
  await expect(a2.getByTestId('prove-retry')).toHaveText('Try again')
  await expect(a2).toHaveAttribute('data-open', '')
  await expect(proof('A2').getByTestId('row-proof-head').getByTestId('evidence-state')).toHaveText('Needs you')
  await expect(a2.getByTestId('prove-said')).not.toContainText(MACHINERY)
  await a2.evaluate((el) => el.scrollIntoView({ block: 'center' }))
  await shot('row')

  // The line goes to Your step, in the same row: why, what the test does and where it starts, what to check, It worked / It didn't.
  await a2.getByTestId('prove-try-it').click()
  const panel = page.getByTestId('your-step')
  await expect(panel).toBeInViewport()
  await expect(a2.getByTestId('your-step')).toHaveCount(1)
  await expect(page.getByTestId('your-step-lead')).toHaveText('A test Flow couldn’t run, for you to try.')
  const t2 = item('T2')
  await expect(t2.getByTestId('your-step-why')).toHaveText('Storage failures only reach the page on the v2 export path, and this stack runs v1.')
  // In plain parts: what Flow wants to know, why it couldn't check it, how to check it, what you should see.
  await expect(t2.getByTestId('your-step-want')).toContainText('What Flow wants to know')
  await expect(t2.getByTestId('your-step-want')).toContainText('When file storage refuses the export, the page says it failed and nobody gets an email.')
  await expect(t2.getByTestId('your-step-blocker')).toContainText('Why Flow couldn’t check it')
  await expect(t2.getByTestId('your-step-todo')).toContainText('How to check it')
  await expect(t2.getByTestId('your-step-checks')).toContainText('What you should see')
  await expect(t2.getByTestId('your-step-unblock')).toHaveCount(0)
  await expect(t2.getByTestId('your-step-text')).toHaveText('Open /members as Ada, then make file storage refuse the write, then export the members as CSV.')
  await expect(t2.getByTestId('your-step-start')).toContainText('/members')
  await expect(t2.getByTestId('your-step-check')).toHaveText(['The page says the export failed', 'No email is sent'])
  await expect(t2.getByTestId('your-step-worked')).toBeVisible()
  await expect(t2.getByTestId('your-step-failed')).toBeVisible()
  await expect(t2.getByTestId('your-step-retry')).toHaveText('Try again')
  await expect(panel).not.toContainText(MACHINERY)
  // Flow's own note, whole, only behind Details.
  await t2.getByTestId('your-step-details-toggle').click()
  await expect(t2.getByTestId('your-step-note')).toContainText('EXPORT_V2_ENABLED in src/exports/flags.ts')
  await t2.getByTestId('your-step-details-toggle').click()
  await expect(t2.getByTestId('your-step-note')).toHaveCount(0)
  await panel.evaluate((el) => el.scrollIntoView({ block: 'start' }))
  await shot('step')

  // "All N tests Flow ran" says the same, plainly; the note is in the test's detail.
  await openTests()
  const test2 = page.getByTestId('test-row').and(page.locator('[data-id="T2"]'))
  await expect(test2.getByTestId('test-result')).toHaveText('Needs you to try it: Storage failures only reach the page on the v2 export path, and this stack runs v1')
  await test2.getByTestId('test-row-toggle').click()
  await expect(test2.getByTestId('test-note')).toContainText('nginx 504s')
  await closeTests()

  // It worked, with what they saw: the step goes, the behaviour is proven, and the note goes from the Next panel.
  await item('T2').getByTestId('your-step-saw').fill('The page said the export failed, and no email came')
  await item('T2').getByTestId('your-step-worked').click()
  await expect(page.getByTestId('your-step')).toHaveCount(0)
  await expect(proof('A2')).toHaveAttribute('data-state', 'proven')
  await expect(row('A2').getByTestId('prove-try-it')).toHaveCount(0)
  await expect(next.getByTestId('next-note').filter({ hasText: /needs? you to try/ })).toHaveCount(0)
})

test('where the step stop lists the test, the sentence says it and See what it needs opens it', async () => {
  await launch('members-csv')
  await openCard()
  const next = page.getByTestId('next')
  await expect(next.getByTestId('next-says')).toHaveText('Flow needs you to try a test yourself.')
  await expect(next.getByTestId('next-note').filter({ hasText: /needs? you to try/ })).toHaveCount(0)
  await page.getByTestId('primary').click()
  await expect(page.getByTestId('your-step')).toBeInViewport()
  await expect(item('T2').getByTestId('your-step-why')).toHaveText('Storage failures only reach the page on the v2 export path, and this stack runs v1.')
  await item('T2').getByTestId('your-step-failed').click()
  await expect(page.getByTestId('your-step')).toHaveCount(0)
  await expect(proof('A2')).toHaveAttribute('data-state', 'fails')
  await expect(next.getByTestId('next-says')).not.toContainText('Flow needs you to try')
})

test("Can't prove this now leaves it untested as yours, with your reason, and it is not asked again", async () => {
  await launch('members-csv')
  await openCard()
  const next = page.getByTestId('next')
  await page.getByTestId('primary').click()
  await expect(page.getByTestId('your-step')).toBeInViewport()
  await item('T2').getByTestId('your-step-saw').fill('Storage can only be made to fail on v2, which is not on yet')
  await item('T2').getByTestId('your-step-skip').click()
  await expect(page.getByTestId('your-step')).toHaveCount(0)
  await expect(next.getByTestId('next-says')).not.toContainText('Flow needs you to try')
  await expect(row('A2').getByTestId('prove-try-it')).toHaveCount(0)
  await openTests()
  const test2 = page.getByTestId('test-row').and(page.locator('[data-id="T2"]'))
  await test2.getByTestId('test-row-toggle').click()
  await expect(test2).toContainText('Storage can only be made to fail on v2, which is not on yet')
})
