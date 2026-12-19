// Show it working, on a review shaped like the sandbox's "Search your notes" (FLOW_APP_DEMO_SEARCH=1, design.md section
// 19): a behaviour only read in the code says "Found in the code", not "Proven", and shows that code: the line that
// says its words, marked, opening the code sheet, and a screenshot a test took of its screen; the end-to-end scenario that failed
// sits on its behaviour, which fails, with what was seen in plain words and the markup under Details; the project's own
// tests show nowhere; a test that fits no behaviour is under "Not tied to a behaviour". Show it working on one row
// tests that row alone ("Testing…") and then shows its video and "Shown working"; another row clicked meanwhile waits
// its turn ("Up next") and goes once that run ends; Gather evidence takes the rest as one pass with one progress line. Saved in light and dark to docs/ux/show-it-*.png.
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeApp } from '../helpers/close-app.mts'

const root = join(import.meta.dirname, '..', '..')
const shots = join(root, 'docs', 'ux')
let app: ElectronApplication
let page: Page
let userData: string

test.beforeAll(async () => {
  userData = mkdtempSync(join(tmpdir(), 'flow-app-show-'))
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ repos: ['/fixture/repo'] }))
  app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root],
    cwd: root,
    // Show it working on the old Behaviour view's rows, which a record from before 0.5.0 still gets.
    env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_DEMO_OLD_VIEW: '1', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '20',
      FLOW_APP_DEMO_SEARCH: '1' } as Record<string, string>
  })
  await app.evaluate(({ shell }) => {
    shell.openExternal = async () => {}
  })
  page = await app.firstWindow()
  page.on('pageerror', (e) => console.log('pageerror:', (e.stack ?? e.message).slice(0, 1500)))
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1100, 1000))
  await page.setViewportSize({ width: 1100, height: 1000 })
})

test.afterAll(async () => {
  await closeApp(app)
  rmSync(userData, { recursive: true, force: true })
})

async function shoot(name: string) {
  for (const theme of ['light', 'dark'] as const) {
    await app.evaluate(({ nativeTheme }, t) => (nativeTheme.themeSource = t), theme)
    await page.emulateMedia({ colorScheme: theme })
    await page.waitForTimeout(150)
    await page.screenshot({ path: join(shots, `${name}-${theme}.png`), animations: 'disabled' })
  }
  await app.evaluate(({ nativeTheme }) => (nativeTheme.themeSource = 'light'))
  await page.emulateMedia({ colorScheme: 'light' })
}

// A behaviour's row on Behaviour, or one of a screen's parts inside its row (its words, a state, a wait), by id.
const row = (id: string) => page.locator(`[data-testid=behaviour-item][data-entity="${id}"], [data-testid=evidence-behaviour][data-entity="${id}"]`)
// How it is known (shown working, found in the code, fails): a row's beside what proves it once it is open, a part's
// beside its title.
const chip = (id: string) => page.locator(`[data-testid=row-proof][data-entity-proof="${id}"] > [data-testid=row-proof-head] [data-testid=evidence-state], [data-testid=evidence-behaviour][data-entity="${id}"] > [data-testid=evidence-head] [data-testid=evidence-state]`)
// A row's own chip, on its line: what proves it adds none of its own where that says the same (Fails, Out of date).
const rowChip = (id: string) => page.locator(`[data-testid=behaviour-item][data-entity="${id}"] > [data-testid=criterion] [data-testid=evidence-chip]`)

/** Every behaviour's row shown (the proven ones, "+N more") and opened to its proof: Behaviour as Evidence showed it. */
async function openRows() {
  const list = page.getByTestId('what-it-does')
  await expect(list.getByTestId('behaviour-item').first()).toBeVisible()
  for (let i = 0; i < 60; i++) {
    const closed = list.locator('[data-testid=show-more], [data-testid=proven-fold][aria-expanded=false], [data-testid=behaviour-open][aria-expanded=false]')
    if (!(await closed.count())) return
    await closed.first().click()
  }
}

/** A screen's part (its words, a state, a wait) is one line inside the screen's row until it is opened (2026-12-15). */
async function open(id: string) {
  if ((await row(id).getAttribute('data-open')) === 'false') await row(id).getByTestId('evidence-part-toggle').click()
  await expect(row(id)).toHaveAttribute('data-open', 'true')
}

test('a review’s Behaviour says how each behaviour is known, and shows none of the project’s own checks', async () => {
  await page.getByTestId('nav-review').click()
  await page.getByTestId('tile').filter({ hasText: 'Search your notes' }).locator('.tile-title').click()
  await expect(page.getByTestId('change-title')).toBeVisible()
  await page.getByTestId('tab-read').click()
  await openRows()

  // Read in the code only: "Found in the code", never "Proven", in what proves each row (the closed row's own chip is
  // the record's one word).
  await expect(chip('J1')).toHaveText('Found in the code')
  await expect(chip('J1')).toHaveAttribute('data-proof', 'code')
  await expect(page.getByTestId('row-proof').filter({ hasText: /Proven/ })).toHaveCount(0)
  await page.getByTestId('behaviour').evaluate((el) => el.closest('main, [data-scroll], .overflow-y-auto')?.scrollTo?.(0, 0))
  await shoot('show-it-evidence')

  // The failing end-to-end scenario is on its behaviour (the rule, and the heading's words that show it), which fails,
  // in plain words: what should have happened, and what did; the markup is under Details.
  await expect(rowChip('R6')).toHaveText('Fails')
  await expect(chip('FC3')).toHaveText('Fails')
  // A screen's words and states are inside its row, one line each by kind, with no mark of their own; the screen
  // fails with the words that fail (2026-12-15).
  await expect(row('S2').getByTestId('evidence-parts-label')).toHaveText(['Words on this screen', 'Loading, empty and error states'])
  await expect(rowChip('S2')).toHaveText('Fails')
  await expect(row('FC2').getByTestId('evidence-title')).toHaveText('Search button “Search”')
  await expect(row('FC2')).toHaveAttribute('data-open', 'false')
  await expect(row('FC2').getByTestId('read-mark')).toHaveCount(0)
  await expect(row('S1').getByTestId('read-mark').first()).toBeVisible()
  const t4 = page.getByTestId('evidence-failed').filter({ hasText: 'The term is shown as text' })
  await expect(t4).toHaveCount(1)
  await expect(t4.getByTestId('failed-expected')).toHaveText('The term is shown as text')
  await expect(t4.getByTestId('failed-happened')).toHaveText('It didn’t do that')
  await expect(t4).not.toContainText('<h1>')
  await t4.getByTestId('evidence-details').click()
  await expect(t4.getByTestId('evidence-raw')).toContainText('<h1>Results for')

  // The project's own tests show nowhere (0.4.3); the test that fits no behaviour is under "Not tied to a behaviour"
  // (it was "Also tested"), open as it is not read yet.
  await expect(page.getByTestId('code-checks')).toHaveCount(0)
  await expect(page.getByText('The project’s own checks')).toHaveCount(0)
  const also = page.getByTestId('evidence-also-tested')
  await expect(page.getByTestId('evidence-untied-toggle')).toContainText('Not tied to a behaviour')
  await expect(page.getByTestId('evidence-untied').getByTestId('evidence-also-tested')).toHaveCount(1)
  await expect(also).toContainText('navigation links keep & and +')
  await expect(also).not.toContainText('%2B')
})

test('a failing row says what should have happened, what did and why, and names the finding that covers it', async () => {
  // The sandbox's own failure, never cryptic (2026-12-14): a state is named by where it is and what
  // it shows, never "the empty state"; it leads with Expected, What happened and Why, never a status line or a function.
  const fs1 = row('FS1')
  // Where it is shows as a tag before what it shows, never as words of the sentence (issue 31).
  await expect(fs1.getByTestId('evidence-title')).toHaveText('Results page Heading, search box, empty list, Back link. No "no results" text')
  await expect(fs1.getByTestId('evidence-title').getByTestId('row-tag')).toHaveText('Results page')
  await expect(page.getByTestId('behaviour')).not.toContainText(/the (empty|other|partial) state/)
  await expect(chip('FS1')).toHaveText('Fails')
  // Beside a test that ran, "Checked against the code" is noise; the title already says what it shows.
  await expect(fs1.getByTestId('also-checked')).toHaveCount(0)
  await expect(row('J2').getByTestId('also-checked')).toHaveCount(0)
  await expect(fs1).not.toContainText('After')
  const failed = row('J2').getByTestId('evidence-failed')
  await expect(failed.getByTestId('failed-expected')).toHaveText('Searching "list" shows your 3 matching notes')
  await expect(failed.getByTestId('failed-happened')).toHaveText('The page showed no results and no Older or Newer links')
  await expect(failed.getByTestId('failed-why')).toHaveText('Page 1 skips the first ten matches, so a search with 3 matches shows nothing')
  await expect(failed).not.toContainText('db.searchNotes')
  await expect(failed).not.toContainText('200 with')
  await expect(failed.getByTestId('failed-finding')).toHaveText('This is finding: Search skips the first ten matches')
  await row('J2').scrollIntoViewIfNeeded()
  await shootRow(row('J2'), 'evidence-failed-row')
  await failed.getByTestId('evidence-details').click()
  await expect(failed.getByTestId('evidence-raw')).toHaveText('Saw: 200 with no results and no navigation; db.searchNotes at offset 0 returns the 3 notes')
  await failed.getByTestId('evidence-details').click()
  // The same test on the state it shows is named once, and opens right there with the same words.
  await open('FS1')
  await expect(fs1.getByTestId('evidence-also-line')).toContainText('Also shown by:')
  await fs1.getByTestId('evidence-also-name').filter({ hasText: 'search for' }).click()
  await expect(fs1.getByTestId('evidence-also-peek').getByTestId('failed-happened')).toHaveText('The page showed no results and no Older or Newer links')
  await fs1.getByTestId('evidence-also-name').filter({ hasText: 'search for' }).click()
  await expect(fs1.getByTestId('evidence-also-peek')).toHaveCount(0)
  // The finding opens on the Findings tab (design.md section 32), its row open.
  await failed.getByTestId('failed-finding').getByRole('button').click()
  const finding = page.locator('[data-testid=finding-row][data-entity="BUG-2@5e1a0b"]')
  await expect(finding).toBeVisible()
  await expect(finding.getByTestId('finding-detail')).toBeVisible()
  await page.getByTestId('tab-read').click()
})

test('a row found only in the code shows the line that says it, and a screenshot of its screen', async () => {
  // Back on Behaviour, every row opened again.
  await openRows()
  // The words row: its literal text, marked, on the line of the change that says it, with its file and line.
  const fc1 = row('FC1')
  await expect(chip('FC1')).toHaveText('Found in the code')
  await open('FC1')
  const snippet = fc1.getByTestId('code-snippet')
  await expect(snippet).toHaveAttribute('data-ref', 'templates/notes/index.html:6')
  await expect(snippet.getByTestId('code-where')).toHaveText('index.html:6')
  await expect(snippet.getByTestId('code-mark')).toHaveText('Search your notes')
  await expect(snippet.locator('[data-hit]')).toContainText('placeholder="Search your notes"')
  // One word: the line where it is the button's whole text, not inside "Search your notes".
  await open('FC2')
  await expect(row('FC2').getByTestId('code-snippet')).toHaveAttribute('data-ref', 'templates/notes/index.html:7')
  // A value's place left out, an entity read as what it shows.
  await open('FC5')
  await expect(row('FC5').getByTestId('code-mark')).toHaveText('Search &middot; Notes')
  // A rule with no words of its own: the walkthrough's reference, from the file as it is when the change leaves it alone.
  await expect(row('R3').getByTestId('code-snippet')).toHaveAttribute('data-ref', 'app/db.py:14')
  await expect(row('R3').locator('[data-hit]')).toContainText('title ILIKE %s OR body ILIKE %s')
  // On a screen a test already pictured: that screenshot, said to be the screen's.
  await open('FC4')
  const shot = row('FC4').getByTestId('screen-proof')
  await expect(shot).toContainText('The screen it is on, from the test ‘search for "list"’')
  await expect(shot.locator('img')).toHaveCount(1)
  await expect(row('FC4').getByTestId('code-mark')).toHaveText('Older')
  // No bare claim: never just "checked against the code".
  await expect(fc1.getByTestId('also-checked')).toHaveCount(0)
  await fc1.scrollIntoViewIfNeeded()
  await shootRow(fc1, 'evidence-code-row')
  await row('FC4').scrollIntoViewIfNeeded()
  await shootRow(row('FC4'), 'evidence-code-screen')
  // A click opens the file in the code sheet at that line.
  await snippet.click()
  const sheet = page.getByTestId('code-sheet')
  await expect(sheet).toBeVisible()
  await expect(sheet).toContainText('templates/notes/index.html:6')
  await expect(sheet.locator('[data-hit]')).toContainText('Search your notes')
  await page.keyboard.press('Escape')
  await expect(sheet).toHaveCount(0)
})

/** One row, in light and dark. */
async function shootRow(el: ReturnType<typeof row>, name: string) {
  for (const theme of ['light', 'dark'] as const) {
    await app.evaluate(({ nativeTheme }, t) => (nativeTheme.themeSource = t), theme)
    await page.emulateMedia({ colorScheme: theme })
    await page.waitForTimeout(150)
    await el.screenshot({ path: join(shots, `${name}-${theme}.png`), animations: 'disabled' })
  }
  await app.evaluate(({ nativeTheme }) => (nativeTheme.themeSource = 'light'))
  await page.emulateMedia({ colorScheme: 'light' })
}

test('Show it working tests that row alone, then shows its video and that it is shown working', async () => {
  const button = row('J1').getByTestId('show-it')
  await expect(button).toHaveText('Show it working')
  await button.click()
  await expect(row('J1').getByTestId('showing')).toHaveText('Testing…')
  // Only that row: the others keep their button, waiting; no line at the top.
  await expect(row('J2').getByTestId('showing')).toHaveCount(0)
  await expect(page.getByTestId('gather-line')).toHaveCount(0)
  await shoot('show-it-testing')
  // Another row clicked meanwhile is never refused: it waits its turn, and the page stays where it is.
  // One of a screen's words, opened: Show it working is its own too.
  const other = page.locator('[data-testid=evidence-behaviour][data-part]').filter({ has: page.getByTestId('show-it') }).first()
  const next = (await other.getAttribute('data-entity'))!
  await other.getByTestId('show-it').click()
  await expect(row(next).getByTestId('show-queued-row')).toHaveText('Up next')
  await expect(page.getByTestId('show-queued')).toHaveText('1 behaviour waiting to be shown')
  await expect(page.getByTestId('tab-read')).toHaveAttribute('aria-current', 'page')
  await shoot('show-it-queued')
  await expect(chip('J1')).toHaveText('Shown working', { timeout: 15_000 })
  // Once J1's run ends, what waited goes by itself.
  await expect(row(next).getByTestId('showing-also')).toBeVisible({ timeout: 10_000 })
  await expect(page.getByTestId('show-queued')).toHaveCount(0)
  await expect(chip(next)).not.toHaveText('Found in the code', { timeout: 15_000 })
  await expect(page.getByTestId('tab-read')).toHaveAttribute('aria-current', 'page')
  await expect(row('J1').getByTestId('showing')).toHaveCount(0)
  // Its test's line opens to its video.
  const ran = row('J1').locator('[data-testid=evidence-item][data-kind=scenario]').first()
  if ((await ran.getAttribute('data-open')) === 'false') await ran.getByTestId('evidence-item-toggle').click()
  await expect(ran.getByTestId('evidence-video')).toBeVisible()
  await expect(row('J1').getByTestId('show-it')).toHaveCount(0)
})

test('Gather evidence takes every row only checked in the code as one pass, with one progress line', async () => {
  const gather = page.getByTestId('gather-evidence')
  const n = await page.locator('[data-testid=evidence-state][data-proof=code]').count()
  expect(n).toBeGreaterThan(2)
  await expect(gather).toHaveText(`Gather evidence for ${n} behaviours`)
  await gather.click()
  const line = page.getByTestId('gather-line')
  await expect(line).toHaveText(`Writing a test for each of ${n} behaviours…`)
  await expect(line).toHaveText(new RegExp(`^Showing \\d+ of ${n}…$`), { timeout: 10_000 })
  // No row spins: each says quietly it is in this run.
  await expect(page.getByTestId('showing')).toHaveCount(0)
  await expect(page.getByTestId('showing-also').first()).toBeVisible()
  await shoot('show-it-gather')
  await expect(line).toHaveCount(0, { timeout: 30_000 })
  await expect(page.locator('[data-testid=evidence-state][data-proof=code]')).toHaveCount(0)
  await expect(gather).toHaveCount(0)
})
