// A change's end (design.md sections 23 and 24) on demo data (FLOW_APP_DEMO_DONE): Merge shows in the Next panel only
// when GitHub says the person can, and goes through one confirm with the repository's method; merged and cleaned up,
// the change leaves the board with a toast, and Done · N lists it, opening its record read-only. An open PR that can't
// merge yet shows no strip, and its Mark done sits in ⋯ and says the PR stays open; a PR merged on GitHub offers Mark
// done right away; the cleanup shows its steps, then one quiet line; a worktree with work not pushed stays until
// Delete anyway (a second confirm); Reopen takes a change out of Done before a merge. A done change offers no more
// stage work: no Next panel, nothing of it in ⌘K or ⋯ that needs its worktree, every step ticked, and nothing counted
// as waiting. Mark done on a card Flow works on says what it stops first, in a confirm that can be closed meanwhile; a PR
// closed without merging leaves its card on the board, with Mark done leading. Views go to docs/ux/done-*.png in light and dark.
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeApp } from '../helpers/close-app.mts'
import { expectLineWhole } from '../helpers/whole.mts'

const root = join(import.meta.dirname, '..', '..')
const shots = join(root, 'docs', 'ux')
const PLAN = {
  'report-timezones': 'ready',
  'members-csv': 'unpushed',
  'average-empty-lists': 'waiting',
  'review-csv-import': 'merged',
  'review-dark-mode': 'cannot',
  'review-search-filters': 'stops',
  'review-billing-retries': 'closed'
}
let app: ElectronApplication
let page: Page
let userData: string

test.beforeAll(async () => {
  userData = mkdtempSync(join(tmpdir(), 'flow-app-done-'))
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ repos: ['/fixture/repo'] }))
  app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root],
    cwd: root,
    env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '1',
      FLOW_APP_DEMO_DONE: JSON.stringify(PLAN), FLOW_APP_DEMO_MERGE: 'members-csv' } as Record<string, string>
  })
  await app.evaluate(({ shell }) => {
    shell.openExternal = async () => {}
  })
  page = await app.firstWindow()
  page.on('pageerror', (e) => console.log('pageerror:', (e.stack ?? e.message).slice(0, 1500)))
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1280, 860))
  await page.setViewportSize({ width: 1280, height: 860 })
})

test.afterAll(async () => {
  await closeApp(app)
  rmSync(userData, { recursive: true, force: true })
})

async function shot(name: string) {
  for (const theme of ['light', 'dark'] as const) {
    await app.evaluate(({ nativeTheme }, t) => (nativeTheme.themeSource = t), theme)
    await page.emulateMedia({ colorScheme: theme })
    await page.waitForTimeout(250)
    const png = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].capturePage()).toPNG().toString('base64'))
    writeFileSync(join(shots, `done-${name}-${theme}.png`), Buffer.from(png, 'base64'))
  }
  await app.evaluate(({ nativeTheme }) => (nativeTheme.themeSource = 'light'))
  await page.emulateMedia({ colorScheme: 'light' })
}

const strip = () => page.getByTestId('end-strip')
const dialog = () => page.getByTestId('finish-dialog')
const tile = (title: string) => page.getByTestId('tile').filter({ hasText: title })

/** A done change's header: every step ticked, no Next panel and no progress line; the strip says how it ended. */
async function expectDone(line: string | RegExp) {
  await expect(page.getByTestId('stepper').getByTestId('step')).not.toHaveCount(0)
  await expect(page.getByTestId('stepper').locator('[data-status]:not([data-status=done])')).toHaveCount(0)
  await expect(page.getByTestId('next')).toHaveCount(0)
  await expect(page.getByTestId('progress-line')).toHaveCount(0)
  await expect(page.getByTestId('end-line')).toContainText(line)
}

/** A page whose PR merged or closed: every step ticked, and no Next panel; the strip under it offers Mark done. */
async function expectEnded() {
  await expect(page.getByTestId('stepper').getByTestId('step')).not.toHaveCount(0)
  await expect(page.getByTestId('stepper').locator('[data-status]:not([data-status=done])')).toHaveCount(0)
  await expect(page.getByTestId('next')).toHaveCount(0)
  await expect(page.getByTestId('progress-line')).toHaveCount(0)
}

/** Done · N on the board: the finished change's row. */
async function doneRow(title: string, board: 'build' | 'review' = 'build') {
  await page.getByTestId(`nav-${board}`).click()
  await page.getByTestId('done-link').click()
  return page.getByTestId('done-list').getByTestId('done-row').filter({ hasText: title })
}

async function open(board: 'build' | 'review', title: string) {
  await page.getByTestId(`nav-${board}`).click()
  await tile(title).locator('.tile-title').click()
  await expect(page.getByTestId('head-row')).toBeVisible()
}

test('the Build board has no Done column: its columns are the stages', async () => {
  await page.getByTestId('nav-build').click()
  await expect(page.getByTestId('board').locator('.column-head')).toHaveText([/^Planning/, /^Building/, /^Discussion/, /^In review/])
  await expect(page.getByTestId('column-done')).toHaveCount(0)
})

test('Merge shows when GitHub says it can, confirms once with the method, cleans up, and the change leaves the board', async () => {
  await open('build', 'Show reports in the viewer’s timezone')
  // The Next panel's one filled button; the PR's link is the quiet choice beside it.
  const next = page.getByTestId('next')
  await expect(next.getByTestId('next-says')).toHaveText('Approved, checks pass, no conflicts.')
  await expect(next.getByTestId('primary')).toHaveText('Merge')
  await expect(next.getByTestId('next-secondary')).toHaveText('Open the pull request')
  // Merge is never refused while GitHub is asked whether it can merge (design.md section 43): a click then says it
  // merges as soon as GitHub says it can, with Cancel. The demo holds GitHub's answer a moment (`__flowNet`).
  type Net = { __flowNet?: Record<string, { delay?: number } | undefined> }
  await app.evaluate(() => {
    const g = globalThis as Net
    g.__flowNet = { ...g.__flowNet, mergeCheck: { delay: 3000 } }
  })
  await next.getByTestId('primary').click()
  await expect(dialog().getByTestId('merge-checking')).toHaveText('Checking with GitHub whether it can merge…')
  await expect(dialog().getByTestId('finish-ok')).toBeEnabled()
  await dialog().getByTestId('finish-ok').click()
  await expect(dialog().getByTestId('merge-waiting')).toContainText('Merging as soon as GitHub says it can.')
  await expect(dialog().getByTestId('finish-ok')).toHaveAttribute('data-phase', 'saved')
  await dialog().getByTestId('merge-waiting-cancel').click()
  await expect(dialog().getByTestId('merge-waiting')).toHaveCount(0)
  await app.evaluate(() => {
    delete (globalThis as Net).__flowNet!.mergeCheck
  })
  // GitHub answers: Cancel took the click back, so nothing merges until it is clicked again.
  await expect(dialog().getByTestId('merge-method')).toBeVisible({ timeout: 10_000 })
  await expect(dialog().getByTestId('finish-progress')).toHaveCount(0)
  await expect(dialog()).toHaveAttribute('data-mode', 'merge')
  await expect(dialog()).toContainText('Merges acme/app#42 with your GitHub account')
  await expect(dialog().getByTestId('merge-method')).toHaveValue('squash')
  await expectLineWhole(dialog().getByTestId('merge-method'))
  await expect(dialog()).toContainText('The record stays')
  await shot('merge-confirm')
  // Opened again and clicked before GitHub answers, it merges once GitHub says it can.
  await dialog().getByRole('button', { name: 'Cancel', exact: true }).click()
  await expect(dialog()).toHaveCount(0)
  await app.evaluate(() => {
    const g = globalThis as Net
    g.__flowNet = { ...g.__flowNet, mergeCheck: { delay: 2000 } }
  })
  await next.getByTestId('primary').click()
  await dialog().getByTestId('finish-ok').click()
  await expect(dialog().getByTestId('merge-waiting')).toContainText('Merging as soon as GitHub says it can.')
  await app.evaluate(() => {
    delete (globalThis as Net).__flowNet!.mergeCheck
  })
  // The stack's teardown counts what it removes inside its step.
  await expect(dialog().getByTestId('finish-detail')).toContainText(/of 5 containers/)
  await expect(dialog().getByTestId('finish-progress')).toContainText('Removing the stack… 2 of 4')
  await shot('progress')
  await expect(dialog()).toHaveCount(0, { timeout: 15_000 })
  // Back on the board, without it; the toast keeps the way to its PR.
  await expect(page.getByTestId('toast')).toContainText('Merged and cleaned up · Open the pull request')
  await expect(tile('Show reports in the viewer’s timezone')).toHaveCount(0)
  const row = await doneRow('Show reports in the viewer’s timezone')
  await expect(row).toContainText('Merged just now')
  await shot('board')
  await row.click()
  await expect(strip()).toHaveAttribute('data-offer', 'done')
  await expect(strip()).toContainText('Removed the worktree, its branch and its stack and data · 1.2 GB freed')
  // Its folder is gone: no terminal of its own, and the top bar's opens in the home folder as on any other page.
  await expect(page.getByTestId('card-terminal-button')).toHaveCount(0)
  await expect(page.getByTestId('terminal-button')).toHaveAttribute('title', /^Terminal in your home folder \(/)
  // Merged: a follow-up is a new change, so no Reopen.
  await expect(strip().getByTestId('done-reopen')).toHaveCount(0)
  await expectDone(/^Merged just now/)
  await shot('merged-card')
})

test('with no approval yet there is no strip; Mark done in ⋯ says why it stays open, and Reopen takes it back', async () => {
  await open('build', 'Make average handle empty lists')
  await expect(page.getByTestId('toast')).toHaveCount(0, { timeout: 15_000 })
  await page.getByTestId('more').click()
  await shot('not-ready')
  await page.getByTestId('menu-mark-done').click()
  await expect(dialog()).toHaveAttribute('data-mode', 'done')
  await expect(dialog().getByTestId('still-open')).toHaveText('The PR is still open: it is waiting for an approval. It stays open on GitHub.')
  // GitHub has answered: nothing to merge yet, so the change's own work leads and nothing above it nags.
  await expect(strip()).toHaveCount(0)
  await shot('mark-open')
  await dialog().getByTestId('finish-ok').click()
  await expect(dialog()).toHaveCount(0, { timeout: 15_000 })
  await expect(strip()).toHaveAttribute('data-offer', 'done')
  await expect(page.getByTestId('primary')).toHaveCount(0)
  await expectDone('Marked done')
  await strip().getByTestId('done-reopen').click()
  // Reopened: the page says what to do next again.
  await expect(page.getByTestId('next')).toBeVisible()
  await expect(strip()).toHaveCount(0)
  await expect(page.getByTestId('toast')).toContainText('Its worktree comes back when you start work.')
})

const paletteOffers = async (text: string) => {
  await page.keyboard.press('ControlOrMeta+k')
  await expect(page.getByTestId('palette')).toBeVisible()
  const n = await page.getByTestId('palette-item').filter({ hasText: text }).count()
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('palette')).toHaveCount(0)
  return n
}

test('Mark done keeps a worktree with work not pushed until Delete anyway; a done change offers no more stage work', async () => {
  // Before: the change's stage work is offered in its Next panel, its ⋯ and ⌘K.
  await open('build', 'Export members as CSV')
  await expect(page.getByTestId('primary')).toBeVisible()
  expect(await paletteOffers('Check the merge')).toBe(1)
  await page.getByTestId('more').click()
  await page.getByTestId('menu-mark-done').click()
  await dialog().getByTestId('finish-ok').click()
  await expect(dialog()).toHaveCount(0, { timeout: 15_000 })
  await expect(strip()).toContainText('Kept the worktree: 2 commits not pushed')
  // Done: none of it is offered any more, and the header asks for nothing.
  await expectDone(/^Marked done/)
  await expect(page.getByTestId('tab-decisions').locator('.badge')).toHaveCount(0)
  await expect(page.getByTestId('primary')).toHaveCount(0)
  await expect(page.getByTestId('stop-run')).toHaveCount(0)
  expect(await paletteOffers('Check the merge')).toBe(0)
  await expect(page.getByTestId('view-changes')).toHaveCount(0)
  await shot('kept')
  // Off the board, in Done · N.
  await page.getByTestId('nav-build').click()
  await expect(tile('Export members as CSV')).toHaveCount(0)
  const row = await doneRow('Export members as CSV')
  await expect(row).toBeVisible()
  await row.click()
  // The kept worktree is still there to work in, with the card's own terminals.
  await expect(page.getByTestId('card-terminal-button')).toBeVisible()
  await expect(page.getByTestId('terminal-button')).toHaveCount(0)
  await strip().getByTestId('done-force').click()
  await expect(dialog()).toHaveAttribute('data-mode', 'force')
  await expect(dialog()).toContainText('Deleting removes that work for good.')
  await shot('force-confirm')
  await dialog().getByTestId('finish-ok').click()
  await expect(dialog()).toHaveCount(0, { timeout: 15_000 })
  await expect(strip()).toContainText('1.3 GB freed')
  await expect(strip().getByTestId('done-force')).toHaveCount(0)
})

// A done card's Behaviour reads what it did and stays askable, but offers nothing that needs its worktree or stack:
// no Try it, no Open in the app, no Update, no Run or add a case, and no Needs you (nothing waits on anyone).
test("a done card's Behaviour reads what it did, with nothing to try, run or decide", async () => {
  await (await doneRow('Export members as CSV')).click()
  await expect(strip()).toHaveAttribute('data-offer', 'done')
  await page.getByTestId('tab-behaviour').click()
  const view = page.getByTestId('behaviour')
  // Behaviour is the evidence page (0.5.0): what was seen running.
  const evidence = view.getByTestId('evidence-page')
  await expect(evidence.getByTestId('the-change')).toBeVisible()
  await expect(view.getByTestId('try-it')).toHaveCount(0)
  await expect(view.getByTestId('update')).toHaveCount(0)
  // Readable: a test seen working opens in the pane with what it showed and what it checked, with nothing to run again.
  await evidence.getByTestId('seen-grid').getByTestId('page-item').first().click()
  const pane = page.getByTestId('item-pane-body')
  await expect(pane.getByTestId('pane-frame').first()).toBeVisible()
  await expect(pane.getByTestId('pane-case').first()).toBeVisible()
  await expect(pane.getByTestId('test-again')).toHaveCount(0)
  await shot('behaviour')
  await page.keyboard.press('Escape')
  await expect(pane).toHaveCount(0)
  // A line never seen running offers no Show it running on a done card; Decisions offers no choice to make.
  await evidence.getByTestId('never-seen-toggle').click()
  await evidence.getByTestId('never-seen-list').getByTestId('page-item').first().click()
  await expect(pane.getByTestId('pane-unseen')).toBeVisible()
  await expect(pane.getByTestId('show-it')).toHaveCount(0)
  await expect(pane.getByTestId('test-again')).toHaveCount(0)
  await page.keyboard.press('Escape')
  await page.getByTestId('tab-decisions').click()
  await expect(page.getByTestId('decisions-view')).toBeVisible()
  await expect(page.getByTestId('change-choice')).toHaveCount(0)
})

test('a review merged on GitHub offers Mark done right away; one the person cannot merge waits for GitHub', async () => {
  // Merged on GitHub, it has left the board (design.md section 24): Done · N finds it.
  await page.getByTestId('nav-review').click()
  await expect(tile('Fix average')).toHaveCount(1)
  await expect(tile('Import members from CSV')).toHaveCount(0)
  await (await doneRow('Import members from CSV', 'review')).click()
  await expect(page.getByTestId('head-row')).toBeVisible()
  await expect(strip()).toHaveAttribute('data-offer', 'closed')
  await expect(strip()).toContainText('Merged on GitHub.')
  await expectEnded()
  await expect(page.getByTestId('head-row')).not.toContainText('Waiting on')
  await expect(page.getByTestId('tab-decisions').locator('.badge')).toHaveCount(0)
  await shot('review-merged')
  await strip().getByTestId('mark-done').click()
  await expect(dialog().getByTestId('still-open')).toHaveCount(0)
  await dialog().getByTestId('finish-ok').click()
  await expect(dialog()).toHaveCount(0, { timeout: 15_000 })
  await expect(strip()).toHaveAttribute('data-offer', 'done')
  await expectDone(/^Merged/)
  await expect(page.getByTestId('primary')).toHaveCount(0)
  await expect(page.getByTestId('more')).toHaveCount(0)

  // A review the person can't merge waits for GitHub without a word above it; Mark done is in ⋯ if they want it.
  await open('review', 'Dark mode for the dashboard')
  await expect(page.getByTestId('pr-line')).toBeVisible()
  await expect(strip()).toHaveCount(0)
  await expect(page.getByTestId('merge')).toHaveCount(0)
  await page.getByTestId('more').click()
  await expect(page.getByTestId('menu-mark-done')).toBeVisible()
  await page.keyboard.press('Escape')
})

test('Mark done while Flow works on the card says what it stops, and can be closed while it goes on', async () => {
  await open('review', 'Add filters to search')
  await expect(page.getByTestId('next')).toHaveAttribute('data-state', 'running')
  await page.getByTestId('more').click()
  await page.getByTestId('menu-mark-done').click()
  await expect(dialog()).toContainText('Flow then stops what it is doing on it and removes its worktree')
  await dialog().getByTestId('finish-ok').click()
  await expect(dialog().getByTestId('finish-progress')).toHaveText('Stopping the review…')
  await shot('stopping')
  // Closed: the work goes on, the card says where it is, and a toast says how it ended.
  await expect(dialog().getByTestId('finish-close')).toBeEnabled()
  await dialog().getByTestId('finish-close').click()
  await expect(dialog()).toHaveCount(0)
  await expect(strip()).toContainText('Removing the stack… 2 of 4', { timeout: 15_000 })
  await expect(page.getByTestId('toast')).toContainText('Done. Removed the worktree', { timeout: 15_000 })
  await expectDone(/^Marked done/)
})

test('a PR closed without merging leaves its card on the board until Mark done, which leads', async () => {
  await page.getByTestId('nav-review').click()
  await expect(tile('Retry failed card payments')).toHaveCount(1)
  await open('review', 'Retry failed card payments')
  await expect(strip()).toHaveCount(0)
  const next = page.getByTestId('next')
  await expect(next.getByTestId('next-says')).toHaveText('The pull request was closed without merging. This review stays here until you mark it done.')
  await expect(next.getByTestId('primary')).toHaveText('Mark done')
  await shot('closed')
  await next.getByTestId('primary').click()
  await expect(dialog().getByTestId('still-open')).toHaveCount(0)
  await dialog().getByTestId('finish-ok').click()
  await expect(dialog()).toHaveCount(0, { timeout: 15_000 })
  await expectDone(/^Closed/)
  await page.getByTestId('nav-review').click()
  await expect(tile('Retry failed card payments')).toHaveCount(0)
})
