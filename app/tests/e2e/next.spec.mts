// Where a change is and what to do next (design.md section 24), on demo data: the board's columns are the stages, by
// the same names the page's stepper uses; the page's header is the full name (renamed with its pencil or ⋯ › Rename),
// the repository and branch, the stepper and the Next panel, in each of its four states (running with the page's one
// Stop, needs you with the button that settles it, ready with what comes next, stopped with why and Try again); a
// change merged from its page leaves the board with a toast, and Done · N lists it, opening its kept record
// read-only. A review page reads the same way, with its own steps. Views go to docs/ux/next-*.png in light and dark, at
// 1100×800 and 1440×900.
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
  userData = mkdtempSync(join(tmpdir(), 'flow-app-next-'))
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ repos: ['/fixture/repo'] }))
  app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root],
    cwd: root,
    env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '1',
      FLOW_APP_DEMO_DONE: JSON.stringify({ 'report-timezones': 'ready' }) } as Record<string, string>
  })
  await app.evaluate(({ shell }) => {
    shell.openExternal = async () => {}
  })
  page = await app.firstWindow()
  page.on('pageerror', (e) => console.log('pageerror:', (e.stack ?? e.message).slice(0, 1500)))
  await size(1280, 860)
})

test.afterAll(async () => {
  await closeApp(app)
  rmSync(userData, { recursive: true, force: true })
})

async function size(w: number, h: number) {
  await app.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setContentSize(w, h), [w, h])
  await page.setViewportSize({ width: w, height: h })
}

/** The window in light and dark, at the two sizes the pages are checked at. */
async function shot(name: string) {
  for (const [w, h] of [[1100, 800], [1440, 900]] as const) {
    await size(w, h)
    for (const theme of ['light', 'dark'] as const) {
      await app.evaluate(({ nativeTheme }, t) => (nativeTheme.themeSource = t), theme)
      await page.emulateMedia({ colorScheme: theme })
      await page.waitForTimeout(250)
      const png = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].capturePage()).toPNG().toString('base64'))
      writeFileSync(join(shots, `next-${name}-${w}-${theme}.png`), Buffer.from(png, 'base64'))
    }
  }
  await app.evaluate(({ nativeTheme }) => (nativeTheme.themeSource = 'light'))
  await page.emulateMedia({ colorScheme: 'light' })
  await size(1280, 860)
}

const tile = (title: string) => page.getByTestId('tile').filter({ hasText: title })
const next = () => page.getByTestId('next')
const step = (id: string) => page.getByTestId('stepper').locator(`[data-step="${id}"]`)

async function open(title: string, board: 'build' | 'review' = 'build') {
  await page.getByTestId(`nav-${board}`).click()
  await tile(title).locator('.tile-title').click()
  await expect(page.getByTestId('head-row')).toBeVisible()
}

/** Lays `patch` over a demo change's status until `undo` is called. */
async function overlay(name: string, patch: Record<string, unknown>) {
  await app.evaluate((_e, [name, patch]) => {
    type F = { task: (n: string) => Promise<Record<string, unknown>>; __task?: F['task'] }
    const f = (globalThis as unknown as { __flowFixtures: F }).__flowFixtures
    f.__task ??= f.task.bind(f)
    const task = f.__task
    f.task = async (n: string) => {
      const s = await task(n)
      return n === name ? { ...s, ...(patch as Record<string, unknown>) } : s
    }
  }, [name, patch] as const)
}

async function undo() {
  await app.evaluate(() => {
    type F = { task: (n: string) => Promise<Record<string, unknown>>; __task?: F['task'] }
    const f = (globalThis as unknown as { __flowFixtures: F }).__flowFixtures
    if (f.__task) f.task = f.__task
  })
}

test('the Build board has a column per stage, named as the page names it, and no Done column', async () => {
  await page.getByTestId('nav-build').click()
  await expect(page.getByTestId('board').locator('.column-head')).toHaveText([/^Planning/, /^Building/, /^Discussion/, /^In review/])
  await expect(page.getByTestId('column-done')).toHaveCount(0)
  // A change with a serious finding after the build is talked through, not built: it sits in Discussion.
  await expect(page.getByTestId('column-discussion').getByTestId('tile').filter({ hasText: 'Make average handle empty lists' })).toBeVisible()
  // Nothing is finished yet, so no Done link.
  await expect(page.getByTestId('done-link')).toHaveCount(0)
  await expect(page.getByTestId('new')).toContainText('New change')
  await shot('board')
})

test('the header is the full name, the repository and branch, the stepper and the Next panel; nothing else', async () => {
  await open('Add retries to webhook delivery')
  await expect(page.getByTestId('change-title')).toHaveText('Add retries to webhook delivery')
  await expect(page.getByTestId('crumb')).toHaveText('Add retries to webhook delivery')
  await expect(page.getByTestId('stepper').getByTestId('step')).toHaveText(['Planning, needs you', 'Building', 'Discussion', 'In review'])
  await expect(step('planning')).toHaveAttribute('data-status', 'needs')
  // No count line, no "Can I approve it", no second Stop or primary in the top bar.
  await expect(page.getByTestId('record-summary')).toHaveCount(0)
  await expect(page.getByText('Can I approve it')).toHaveCount(0)
  // The tabs, in order.
  await expect(page.locator('[data-testid^=tab-]')).toHaveText([/^Chat/, /^Behavior/, /^Decisions/])
  // Needs you: the plan is ready, with one button, Build, and nothing to read or approve first.
  await expect(next()).toHaveAttribute('data-state', 'needs_you')
  await expect(next().getByTestId('next-says')).toHaveText('The plan is ready to build.')
  await expect(next().getByTestId('primary')).toHaveText(/^Build/)
  await expect(next().getByTestId('next-secondary')).toHaveCount(0)
  await shot('needs-you-plan')
})

test('rename is visible: the pencil on the heading, not in ⋯; a long name wraps, never cut', async () => {
  await open('Add retries to webhook delivery')
  await page.getByTestId('title-edit').click()
  const input = page.getByTestId('title-input')
  await expect(input).toBeFocused()
  const long = 'Retry webhook deliveries with exponential backoff, give up after a day, and tell the account owner by email when they do'
  await input.fill(long)
  await input.press('Enter')
  const title = page.getByTestId('change-title')
  await expect(title).toContainText(long)
  // Whole on the page: it wraps onto more lines rather than cutting.
  expect(await title.evaluate((e) => e.scrollWidth <= e.clientWidth + 1)).toBe(true)
  expect((await title.boundingBox())!.height).toBeGreaterThan(40)
  await shot('long-name')
  await page.getByTestId('title-edit').click()
  await expect(input).toBeFocused()
  await input.fill('Add retries to webhook delivery')
  await input.press('Enter')
  await expect(title).toContainText('Add retries to webhook delivery')
  await expect(page.getByTestId('crumb')).toHaveText('Add retries to webhook delivery')
})

test('running: what Flow is doing, nothing needed, and the page has one Stop', async () => {
  await open('Rate limit the login endpoint')
  await expect(next()).toHaveAttribute('data-state', 'running')
  await expect(next().getByTestId('next-says')).toHaveText('Building: writing the code. Nothing needed from you.')
  await expect(next().getByTestId('stop-run')).toHaveText('Stop')
  await expect(page.getByRole('button', { name: 'Stop', exact: true })).toHaveCount(1)
  await expect(step('building')).toHaveAttribute('data-status', 'now')
  await expect(step('planning')).toHaveAttribute('data-status', 'done')
  await shot('running')
})

test('needs you: a serious finding, in a sentence, with Decide that opens Decisions', async () => {
  await open('Make average handle empty lists')
  await expect(next()).toHaveAttribute('data-state', 'needs_you')
  await expect(next().getByTestId('next-says')).toHaveText('A serious finding needs your decision.')
  await expect(step('discussion')).toHaveAttribute('data-status', 'needs')
  await shot('needs-you')
  await next().getByTestId('primary').click()
  await expect(page.getByTestId('tab-decisions')).toHaveAttribute('aria-current', 'page')
})

test('ready: built and tested, Open the pull request is the one way on', async () => {
  await open('Export members as CSV')
  await expect(next()).toHaveAttribute('data-state', 'ready')
  await expect(next().getByTestId('next-says')).toHaveText('Built and tested by Flow. Try it, ask about it, then open the pull request.')
  await expect(next().getByTestId('primary')).toHaveText('Open the pull request')
  // What needs the person is named, each opening where it is settled; routine counts are not.
  await expect(next().getByTestId('next-notes')).not.toContainText('proven,')
  await shot('ready')
})

test('stopped: final checks that ended on an error say why, with Try again and Ask Claude, and no Finish', async () => {
  await overlay('members-csv', {
    next: { action: 'finish', why: '', state: 'stopped',
      stopped: { command: 'finish', why: 'failed', error: 'the finish agent did not write pr.md\nTraceback …', action: 'finish' } }
  })
  try {
    await open('Export members as CSV')
    await expect(next()).toHaveAttribute('data-state', 'stopped')
    await expect(next().getByTestId('next-says')).toHaveText('Final checks stopped: the finish agent did not write the pull request description.')
    await expect(next().getByTestId('primary')).toHaveText('Try again')
    await expect(next().getByTestId('next-secondary')).toHaveText('Ask Flow')
    await expect(page.getByRole('button', { name: 'Open the pull request' })).toHaveCount(0)
    await shot('stopped')
    await next().getByTestId('next-secondary').click()
    await expect(page.getByTestId('tab-conversation')).toHaveAttribute('aria-current', 'page')
  } finally {
    await undo()
  }
})

test('in review: Merge when GitHub says it can; merged, the change leaves the board, and Done · N keeps it read-only', async () => {
  await open('Show reports in the viewer’s timezone')
  await expect(step('in_review')).toHaveAttribute('data-status', 'now')
  await expect(next().getByTestId('primary')).toHaveText('Merge')
  await shot('merge')
  await next().getByTestId('primary').click()
  const dialog = page.getByTestId('finish-dialog')
  await expect(dialog).toHaveAttribute('data-mode', 'merge')
  await dialog.getByTestId('finish-ok').click()
  await expect(dialog).toHaveCount(0, { timeout: 20_000 })
  // Back on the board, with the way to its PR in the toast.
  const toast = page.getByTestId('toast')
  await expect(toast).toContainText('Merged and cleaned up')
  await expect(toast.getByTestId('toast-action')).toHaveText('Open the pull request')
  await expect(page.getByTestId('nav-build')).toHaveAttribute('aria-current', 'page')
  await expect(tile('Show reports in the viewer’s timezone')).toHaveCount(0)
  await shot('merged-toast')
  await toast.getByTestId('toast-action').click()
  await expect(toast).toHaveCount(0)
  // Done · 1: a plain list, each row opening its kept record, read-only.
  await page.getByTestId('done-link').click()
  const list = page.getByTestId('done-list')
  await expect(list.getByTestId('done-row')).toHaveCount(1)
  await expect(list.getByTestId('done-row')).toContainText('Show reports in the viewer’s timezone')
  await expect(list.getByTestId('done-row')).toContainText('Merged just now')
  await shot('done-list')
  await list.getByTestId('done-row').click()
  await expect(page.getByTestId('change-title')).toHaveText('Show reports in the viewer’s timezone')
  await expect(page.getByTestId('title-edit')).toHaveCount(0)
  await expect(page.getByTestId('stepper').locator('[data-status]:not([data-status=done])')).toHaveCount(0)
  await expect(page.getByTestId('next')).toHaveCount(0)
  await expect(page.getByTestId('end-strip')).toContainText('1.2 GB freed')
})

test('a review page is the PR\'s full title, its own steps and the Next panel; the top bar keeps only its tools', async () => {
  await open('Retry failed card payments', 'review')
  await expect(page.getByTestId('change-title')).toHaveText('Retry failed card payments')
  await expect(page.getByTestId('crumb')).toHaveText('Retry failed card payments')
  await expect(page.getByTestId('stepper').getByTestId('step')).toHaveText(['Reviewing', 'Your turn, needs you', 'Waiting on author'])
  await expect(step('reviewing')).toHaveAttribute('data-status', 'done')
  await expect(next()).toHaveAttribute('data-state', 'needs_you')
  // The drafts are the next thing to look at; each goes up from its own Post on Comments (design.md section 31).
  await expect(next().getByTestId('next-says')).toHaveText('3 drafted comments to look at.')
  await expect(next().getByTestId('primary')).toHaveText('Read them')
  await expect(next().getByTestId('next-secondary')).toHaveCount(0)
  // Nothing else says where it is: no badge, no strip, no count line, and no second action in the top bar.
  await expect(page.getByTestId('page-header').getByTestId('primary')).toHaveCount(0)
  await expect(page.getByTestId('head-row').locator('.pill')).toHaveCount(0)
  await expect(page.getByTestId('strip')).toHaveCount(0)
  await expect(page.getByTestId('record-summary')).toHaveCount(0)
  await shot('review-needs-you')
})

test('a review running: what Flow is doing, nothing needed, and one Stop that asks first', async () => {
  await open('Add filters to search', 'review')
  await expect(next()).toHaveAttribute('data-state', 'running')
  await expect(next().getByTestId('next-says')).toHaveText('Reviewing. Nothing needed from you.')
  await expect(step('reviewing')).toHaveAttribute('data-status', 'now')
  await expect(page.getByRole('button', { name: 'Stop', exact: true })).toHaveCount(1)
  await shot('review-running')
  await next().getByTestId('stop-run').click()
  await expect(page.getByTestId('confirm-stop')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('confirm-stop')).toHaveCount(0)
})

test('a review waiting on its author: ready, with the pull request one click away', async () => {
  await open('Import members from CSV', 'review')
  await expect(next()).toHaveAttribute('data-state', 'ready')
  await expect(next().getByTestId('next-says')).toHaveText('Waiting on devon. Flow says when they push or reply.')
  await expect(next().getByTestId('primary')).toHaveText('Open the pull request')
  await expect(step('waiting_on_author')).toHaveAttribute('data-status', 'now')
  await shot('review-ready')
})

test('a review stopped: why in a sentence, with Try again', async () => {
  await overlay('review-onboarding-copy', {
    next: { action: 'review', why: '', state: 'stopped', stopped: { command: 'review', why: 'failed', error: 'codex exited with status 1\nTraceback …', action: 'review' } }
  })
  try {
    await open('Rewrite the onboarding emails', 'review')
    await expect(next()).toHaveAttribute('data-state', 'stopped')
    await expect(next().getByTestId('next-says')).toHaveText('Reviewing stopped: Codex exited with status 1.')
    await expect(next().getByTestId('primary')).toHaveText('Try again')
    await expect(step('your_turn')).toHaveAttribute('data-status', 'needs')
    await shot('review-stopped')
  } finally {
    await undo()
  }
})
