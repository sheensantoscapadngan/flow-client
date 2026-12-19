// End-to-end tests the person can see, add to and run (design.md section 19; "All N tests Flow ran", the fold at the end
// of Behaviour, 2026-12-18) on demo data: every scenario in one line that opens to its steps, checks, media, mocks and
// timings; a case described in plain words ("+ a behaviour to check", at the end of the tab) that Claude drafts
// (fixtures-tests.ts stands in), corrected in a line and run in one click; a case that fails as a stop on the card with
// Fix it; Run the failed one; a check added to a scenario; and the same on a review card, whose PR slot runs them. On a
// behaviour's row, proof of a facet only (a route) shows under the behaviour it belongs to. Views go to
// docs/ux/tests-*.png, light and dark.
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
  userData = mkdtempSync(join(tmpdir(), 'flow-app-tests-'))
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ repos: ['/fixture/repo'] }))
  app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root],
    cwd: root,
    // The tests listed at the end of the old Behaviour view, which a record from before 0.5.0 still gets.
    env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_DEMO_OLD_VIEW: '1', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '20',
      FLOW_APP_DEMO_SPEED: '3' } as Record<string, string>
  })
  page = await app.firstWindow()
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1280, 860))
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
    await page.waitForTimeout(300)
    const png = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].capturePage()).toPNG().toString('base64'))
    writeFileSync(join(shots, `tests-${name}-${theme}.png`), Buffer.from(png, 'base64'))
  }
  await app.evaluate(({ nativeTheme }) => (nativeTheme.themeSource = 'light'))
  await page.emulateMedia({ colorScheme: 'light' })
}

async function openCard(board: 'build' | 'review', title: string) {
  await page.getByTestId(`nav-${board}`).click()
  await page.getByTestId('tile').filter({ hasText: title }).locator('.tile-title').click()
  await expect(page.getByTestId('head-row')).toBeVisible()
}

const row = (id: string) => page.getByTestId('test-row').and(page.locator(`[data-id="${id}"]`))

/** "+ a behaviour to check", at the end of Behaviour, opened to its box: where a case is described. */
async function addBox() {
  const open = page.getByTestId('add-behaviour-open')
  if (await open.count()) await open.click()
  await expect(page.getByTestId('tests-add-input')).toBeVisible()
}

/** "All N tests Flow ran", at the end of Behaviour, opened (it opens by itself when a test failed). */
async function openTests() {
  const fold = page.getByTestId('tests-fold')
  if ((await fold.getAttribute('data-open')) === null) await fold.getByTestId('tests-fold-toggle').click()
  await expect(fold).toHaveAttribute('data-open', '')
}

test('"All N tests Flow ran" lists every scenario in a line, and one opens to its steps, checks, mocks and timings', async () => {
  await openCard('build', 'Export members as CSV')
  await page.getByTestId('tab-behaviour').click()
  // The tab reads by behaviour; the tests one by one are its closing fold, closed while every test passed.
  await expect(page.getByTestId('behaviour-item').first()).toBeVisible()
  await expect(page.getByTestId('tests-fold')).not.toHaveAttribute('data-open', '')
  // Proof of a facet only (what you saw of the route P1) shows under the behaviour the route belongs to, screenshot
  // and all, in its row once opened; it is never left out.
  const a1 = page.locator('[data-testid=behaviour-item][data-entity=A1]')
  if (!(await a1.count())) await page.getByTestId('proven-fold').click()
  if ((await a1.getAttribute('data-open')) === null) await a1.getByTestId('behaviour-open').click()
  const facet = a1.getByTestId('evidence-facet-proof')
  await expect(facet).toHaveAttribute('data-entity', 'P1')
  await expect(facet).toContainText('POST /api/members/export')
  // Its line opens to what it saw.
  if ((await facet.getByTestId('evidence-item').getAttribute('data-open')) === 'false') await facet.getByTestId('evidence-item-toggle').click()
  await expect(facet.getByTestId('evidence-item')).toContainText('answered 202')
  await expect(facet.getByTestId('evidence-item').locator('img')).toHaveCount(1)
  await a1.getByTestId('behaviour-open').click()
  await openTests()
  await expect(page.getByTestId('tests-fold').getByTestId('tests-view')).toBeVisible()
  await expect(page.getByTestId('test-row')).toHaveCount(5)
  await expect(page.getByTestId('tests-summary')).toHaveText('Tested 5 cases: 5 passed')
  await expect(row('T1').getByTestId('test-result')).toHaveText('Passed')
  // Adding a case is "+ a behaviour to check", the tab's last line, not inside the fold.
  await expect(page.getByTestId('tests-fold').getByTestId('tests-add-input')).toHaveCount(0)
  await addBox()
  await expect(page.getByTestId('tests-add-input')).toHaveAttribute('placeholder', /Say what else it should do/)
  await page.getByTestId('tests-fold').evaluate((el) => el.scrollIntoView({ block: 'start' }))
  await shot('by-test')

  await row('T1').getByTestId('test-row-toggle').click()
  const detail = row('T1').getByTestId('test-detail')
  await expect(detail.getByTestId('test-step')).toHaveCount(5)
  await expect(detail.getByTestId('test-step').first()).toContainText('Open Members')
  await expect(detail.getByTestId('test-step-ms').first()).toHaveText('420 ms')
  await expect(detail.getByTestId('test-check')).toHaveCount(3)
  await expect(detail.getByTestId('test-check').nth(2)).toContainText('members.csv has every member')
  await expect(detail.getByTestId('test-mock').first()).toHaveText('email · POST /v1/messages · 202')
  await expect(detail.getByTestId('test-proves')).toBeVisible()
  await shot('scenario')
  // Anything on it can be asked about, in the card's Ask panel.
  await detail.getByTestId('ask-row').click()
  await expect(page.getByTestId('inline-ask')).toBeVisible()
  await page.keyboard.press('Escape')
  await page.getByTestId('ask-dock-button').click()
  await page.getByTestId('ask-dock-close').click()
  await expect(page.getByTestId('ask-dock-chip')).toHaveCount(0)
  await row('T1').getByTestId('test-row-toggle').click()
  await expect(row('T1').getByTestId('test-detail')).toHaveCount(0)
})

test('a test\'s thumbnail opens its screenshot full size, with its other media a ←/→ away, and leaves the row as it is', async () => {
  await openCard('build', 'Export members as CSV')
  await page.getByTestId('tab-behaviour').click()
  await openTests()
  const thumb = row('T1').getByTestId('test-thumb')
  await expect(thumb).toHaveAccessibleName('Open the screenshot')
  const toggle = row('T1').getByTestId('test-row-toggle')
  await expect(toggle).toHaveAttribute('aria-expanded', 'false')
  await thumb.click()
  const viewer = page.getByTestId('media-viewer')
  await expect(viewer.getByTestId('viewer-image')).toBeVisible()
  // T1 has a recording and two screenshots: it opens on the first screenshot, and the arrows go through all three.
  const caption = viewer.getByTestId('viewer-caption')
  await expect(caption).toHaveText(/ · 2 of 3$/)
  await expect(toggle).toHaveAttribute('aria-expanded', 'false')
  await page.keyboard.press('ArrowRight')
  await expect(caption).toHaveText(/ · 3 of 3$/)
  await expect(viewer.getByTestId('viewer-image')).toBeVisible()
  await viewer.getByTestId('viewer-prev').click()
  await viewer.getByTestId('viewer-prev').click()
  await expect(caption).toHaveText(/ · 1 of 3$/)
  await expect(viewer.getByTestId('viewer-video')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(viewer).toHaveCount(0)
  await expect(toggle).toHaveAttribute('aria-expanded', 'false')
  // By keyboard too: Enter and Space on the thumbnail open it.
  await thumb.focus()
  await page.keyboard.press('Enter')
  await expect(viewer.getByTestId('viewer-image')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(viewer).toHaveCount(0)
  await thumb.focus()
  await page.keyboard.press('Space')
  await expect(viewer.getByTestId('viewer-image')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(viewer).toHaveCount(0)
  await expect(toggle).toHaveAttribute('aria-expanded', 'false')
})

test('a case in plain words is drafted, corrected in a line, and run in one click; its failure is a stop', async () => {
  await addBox()
  await page.getByTestId('tests-add-input').fill('a name with an emoji should be accepted')
  await page.getByTestId('tests-add-submit').click()
  const draft = page.getByTestId('test-draft')
  await expect(draft.getByTestId('test-draft-name')).toHaveText('A name with an emoji should be accepted')
  await expect(draft.getByTestId('test-draft-step')).toHaveCount(3)
  await expect(draft.getByTestId('test-draft-check')).toHaveCount(2)
  await draft.getByTestId('test-draft-correct').fill('save it from the invite dialog')
  await draft.getByTestId('test-draft-correct').press('Enter')
  await expect(draft.getByTestId('test-draft-step').last()).toHaveText(/Save it from the invite dialog/)
  await shot('draft')

  await draft.getByTestId('test-draft-run').click()
  await expect(page.getByTestId('test-draft')).toHaveCount(0)
  const h1 = row('H1')
  await expect(h1.getByTestId('test-added')).toHaveText('Added by you')
  await expect(h1).toHaveAttribute('data-result', 'running', { timeout: 5000 })
  await expect(page.getByTestId('tests-summary')).toHaveText(/Testing… \d of 1 done/)
  // The pass's own progress, as the engine reports it, sits where Run all was.
  await expect(page.getByTestId('tests-running').getByTestId('button-progress')).toContainText('2 of 2')
  await expect(h1).toHaveAttribute('data-result', 'fail', { timeout: 15_000 })
  await expect(h1.getByTestId('test-result')).toContainText('Failed: The invite was refused')
  // The Next panel notes it, with Fix it (design.md section 24); it does not hold the change, so it is not the sentence.
  const stop = page.getByTestId('next').getByTestId('next-note').filter({ hasText: 'A case you added fails' })
  await expect(stop).toContainText('Fix it')
  await stop.scrollIntoViewIfNeeded()
  await shot('needs-you')
  await h1.getByTestId('test-row-toggle').click()
  await expect(h1.getByTestId('test-check').first()).toHaveAttribute('data-result', 'fail')
  await expect(h1.getByTestId('test-check').first()).toContainText('Saw: Names can only contain letters')
  await h1.getByTestId('test-detail').scrollIntoViewIfNeeded()
  await shot('failed')
  await h1.getByTestId('test-row-toggle').click()
})

test('a second case passes; Run the failed one runs only that again', async () => {
  await addBox()
  await page.getByTestId('tests-add-input').fill('an organisation with one member exports one row')
  await page.getByTestId('tests-add-submit').click()
  await page.getByTestId('test-draft').getByTestId('test-draft-run').click()
  await expect(row('H2')).toHaveAttribute('data-result', 'pass', { timeout: 15_000 })
  await expect(row('H1')).toHaveAttribute('data-result', 'fail')
  await expect(page.getByTestId('tests-summary')).toHaveText('Tested 7 cases: 6 passed, 1 failed')

  await page.getByTestId('tests-run-failed').click()
  await expect(row('H1')).toHaveAttribute('data-result', 'running', { timeout: 5000 })
  await expect(row('H2')).toHaveAttribute('data-result', 'pass')
  await expect(row('H1')).toHaveAttribute('data-result', 'fail', { timeout: 15_000 })
  await expect(page.getByTestId('tests-run-failed')).toHaveText(/Run the failed one/)
})

test('a check added to a scenario runs with it, marked as yours', async () => {
  await row('T2').getByTestId('test-row-toggle').click()
  await row('T2').getByTestId('test-add-check').click()
  await row('T2').getByTestId('test-add-check-input').fill('also check that no request is sent to payments')
  await row('T2').getByTestId('test-add-check-submit').click()
  const draft = row('T2').getByTestId('test-check-draft')
  await expect(draft).toContainText('No request is sent to payments')
  await draft.getByTestId('test-check-keep').click()
  const added = row('T2').getByTestId('test-check').filter({ hasText: 'No request is sent to payments' })
  await expect(added).toHaveAttribute('data-result', 'not-run')
  await expect(added).toContainText('added by you')
  await row('T2').getByTestId('test-run-one').click()
  await expect(added).toHaveAttribute('data-result', 'pass', { timeout: 15_000 })
})

test('a review card runs its tests in the PR slot the same way', async () => {
  await openCard('review', 'Rewrite the onboarding emails')
  await page.getByTestId('tab-read').click()
  await openTests()
  await expect(page.getByTestId('test-row')).toHaveCount(2)
  await addBox()
  await page.getByTestId('tests-add-input').fill('a welcome email to a name with an apostrophe reads right')
  await page.getByTestId('tests-add-submit').click()
  await page.getByTestId('test-draft').getByTestId('test-draft-run').click()
  await expect(row('H1')).toHaveAttribute('data-result', 'pass', { timeout: 15_000 })
  await page.getByTestId('proof-header').getByTestId('retest-all').click()
  await expect(row('T1')).toHaveAttribute('data-result', 'running', { timeout: 5000 })
  await expect(page.getByTestId('tests-summary')).toHaveText('Tested 3 cases: 3 passed', { timeout: 15_000 })
  await shot('review')
})
