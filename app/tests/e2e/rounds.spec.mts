// Reviews as the back-and-forth they are (design.md section 29), on the two-round demo (src/main/fixtures-rounds.ts):
// you posted three comments; priya pushed two commits and replied on two threads. The Next panel says so and offers
// Review what changed; View changes shows only what changed since your review; after the round each comment is one
// conversation with its state, Flow's draft reply to post, edit or not reply to, and the round's new finding to raise.
// The tab says at its top what it is for, with Post there; it asks once, then sends the replies and the new comment (to
// the stand-in of GitHub only). Read marks keep what
// did not change and say what did. On your own PR (FLOW_APP_DEMO_REVIEWERS=rounds), a reviewer's second round reads as
// one conversation, and View changes offers "Since sam's review". Saved in light and dark to docs/ux/rounds-*.png.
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
  userData = mkdtempSync(join(tmpdir(), 'flow-app-rounds-'))
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ repos: ['/fixture/repo'] }))
  app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root],
    cwd: root,
    env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '20',
      FLOW_APP_DEMO_REVIEWERS: 'rounds' } as Record<string, string>
  })
  await app.evaluate(({ shell }) => {
    shell.openExternal = async () => {}
  })
  page = await app.firstWindow()
  page.on('pageerror', (e) => console.log('pageerror:', (e.stack ?? e.message).slice(0, 1500)))
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1200, 900))
  await page.setViewportSize({ width: 1200, height: 900 })
})

test.afterAll(async () => {
  await closeApp(app)
  rmSync(userData, { recursive: true, force: true })
})

async function shoot(name: string) {
  for (const theme of ['light', 'dark'] as const) {
    await app.evaluate(({ nativeTheme }, t) => (nativeTheme.themeSource = t), theme)
    await page.emulateMedia({ colorScheme: theme })
    await page.waitForTimeout(200)
    await page.screenshot({ path: join(shots, `rounds-${name}-${theme}.png`), animations: 'disabled' })
  }
  await app.evaluate(({ nativeTheme }) => (nativeTheme.themeSource = 'light'))
  await page.emulateMedia({ colorScheme: 'light' })
}

const posts = () => app.evaluate(() => (globalThis as { __flowRoundPosts?: { id: string; text: string; resolve: boolean }[][] }).__flowRoundPosts ?? [])
const says = () => page.getByTestId('next').getByTestId('next-says')
const threads = () => page.getByTestId('thread')
const decision = (id: string) => page.locator(`[data-testid=decision][data-read-key="d:${id}"]`)

test('round 2 starts from what GitHub has: priya’s commits and replies, and one thing to do', async () => {
  await page.getByTestId('nav-review').click()
  await page.getByTestId('tile').filter({ hasText: 'Dark mode for the dashboard' }).locator('.tile-title').click()
  await expect(page.getByTestId('head-row')).toBeVisible()
  await expect(says()).toHaveText('priya pushed 2 new commits since your review: 1 of your 3 comments looks addressed.')
  await expect(page.getByTestId('primary')).toHaveText('Review what changed')
  // It opens on the pull request (design.md section 32), whose line leads to the follow-up: each of your comments, and
  // what priya said on it since.
  await expect(page.getByTestId('pr-rounds')).toContainText('Follow-up')
  await page.getByTestId('pr-rounds').click()
  await expect(page.getByTestId('round-line')).toContainText('Round 1 · you: 3 comments · priya: 2 new, 1 open')
  await expect(threads()).toHaveCount(3)
  await expect(threads().first()).toHaveAttribute('data-state', 'new')
  await expect(threads().first().getByTestId('thread-state')).toHaveText('New since your last round')
  await expect(threads().first().getByTestId('turn')).toHaveCount(2)
  await expect(threads().first().locator('[data-testid=turn][data-fresh=true]')).toContainText('Returns 0 now')
  await expect(threads().nth(2)).toHaveAttribute('data-state', 'open')
  await shoot('before')
})

test('read marks: both decisions read in round 1', async () => {
  await page.getByTestId('tab-decisions').click()
  for (const id of ['discuss:D8', 'discuss:D9']) {
    await decision(id).getByTestId('read-mark').click()
    await expect(decision(id).getByTestId('read-mark')).toHaveAttribute('data-state', 'read')
  }
})

test('View changes: all of them, or only what changed since your review', async () => {
  await page.getByTestId('tab-followup').click()
  await page.getByTestId('round-changes').click()
  const view = page.getByTestId('changes')
  await expect(view).toBeVisible()
  await expect(view.getByTestId('changes-since-round')).toHaveText('Since your last review (2 commits)')
  await expect(view.getByTestId('changes-since-round')).toHaveAttribute('aria-checked', 'true')
  await expect(view.getByTestId('changes-file')).toHaveCount(2)
  await expect(view.locator('[data-testid=diff-file][data-path="calc.js"]')).toContainText('Half even, as finance reconciles')
  await shoot('since')
  await view.getByTestId('changes-all').click()
  await expect(view.getByTestId('changes-all')).toHaveAttribute('aria-checked', 'true')
  await expect(view.getByTestId('changes-file')).toHaveCount(1)
  await expect(view.locator('[data-testid=diff-file][data-path="calc.js"]')).toContainText('module.exports.title')
  await page.keyboard.press('Escape')
  await expect(view).toHaveCount(0)
})

test('Review what changed: each comment says where it stands, with what priya did and Flow’s draft reply', async () => {
  await page.getByTestId('primary').click()
  await expect(threads()).toHaveCount(4, { timeout: 5000 })
  await expect(page.getByTestId('round-line')).toContainText('Round 2 · you: 3 comments · priya: 1 fixed, 1 answered, 1 open')
  expect(await threads().evaluateAll((els) => els.map((e) => e.getAttribute('data-state')))).toEqual(['fixed', 'answered', 'open', 'new'])
  await expect(threads().getByTestId('thread-state')).toHaveText(['Fixed', 'Answered', 'Still open', 'New in round 2'])
  const fixed = threads().first()
  await expect(fixed.locator('[data-testid=turn][data-kind=changed]')).toContainText('An empty list now gives 0')
  await expect(fixed.getByTestId('turn-commits')).toContainText('9c1e2a7 Return 0 for an empty list and show a dash')
  await expect(fixed.getByTestId('reply-draft')).toContainText('Thanks, the dash reads well.')
  await expect(fixed.getByTestId('reply-draft')).toContainText('resolves the thread')
  await expect(fixed.getByTestId('reply-label')).toHaveText('Draft reply')
  await expect(fixed.getByTestId('reply-keep')).toHaveText('Post this reply')
  await expect(fixed.getByTestId('reply-skip')).toHaveText("Don't reply")
  await expect(threads().nth(3).getByTestId('new-finding')).toContainText('The chart legend turns unreadable on hover in dark mode')
  await expect(page.getByTestId('primary')).toHaveText('Post your replies')
  await expect(says()).toHaveText('Round 2 is read: 1 fixed, 1 answered, 1 still open. Flow drafted your replies, and the round found one new thing. Choose the ones to post, then post them.')
  // The tab says what it is for before the first thread, with Post right there, greyed until something is chosen.
  const head = page.getByTestId('round-head')
  await expect(head.getByRole('heading')).toHaveText("Reply to priya's changes")
  await expect(head.getByTestId('round-intro')).toHaveText('Flow drafted your replies. Choose the ones to post, edit any, then post them together. Nothing goes to GitHub until you post.')
  await expect(page.getByTestId('round-progress')).toHaveText('4 still to look at')
  await expect(page.getByTestId('round-post-button')).toHaveText('Post your replies')
  await expect(page.getByTestId('round-post-button')).toBeDisabled()
  const top = async (id: string) => (await page.getByTestId(id).first().boundingBox())!.y
  expect(await top('round-post')).toBeLessThan(await top('thread'))
  await shoot('threads')
})

test('read marks across rounds: what did not change stays read, what round 2 changed says so', async () => {
  await page.getByTestId('tab-decisions').click()
  await expect(decision('discuss:D8').getByTestId('read-mark')).toHaveAttribute('data-state', 'read')
  await expect(decision('discuss:D9').getByTestId('read-mark')).toHaveAttribute('data-state', 'changed')
  await expect(decision('discuss:D9').getByTestId('read-mark')).toHaveText('Mark read again')
  await expect(decision('discuss:D9').getByTestId('read-changes-lead')).toHaveText('Changed since your last round:')
  await shoot('read-marks')
})

test('replies chosen, edited and not replied to, a new finding raised; Post at the top asks once, then sends them', async () => {
  await page.getByTestId('tab-followup').click()
  await threads().nth(0).getByTestId('reply-keep').click()
  await expect(threads().nth(0).getByTestId('reply-choice')).toHaveText('Will be posted')
  await expect(threads().nth(0).getByTestId('reply-label')).toHaveText('Your reply')
  await expect(page.getByTestId('round-progress')).toHaveText('1 reply to post · 3 still to look at')
  await expect(page.getByTestId('round-post-button')).toHaveText('Post 1 reply')
  await threads().nth(1).getByTestId('reply-edit').click()
  await threads().nth(1).getByTestId('reply-body').fill('Makes sense, thanks.')
  await threads().nth(1).getByTestId('reply-save').click()
  await expect(threads().nth(1).getByTestId('reply-draft')).toContainText('Makes sense, thanks.')
  await threads().nth(2).getByTestId('reply-skip').click()
  await expect(threads().nth(2).getByTestId('reply-choice')).toHaveText('No reply, nothing posted')
  await threads().nth(3).getByTestId('finding-raise').click()
  await expect(threads().nth(3).getByTestId('new-comment')).toContainText('hovered legend item')

  await expect(page.getByTestId('round-progress')).toHaveText('2 replies and 1 new comment to post · 1 without a reply')
  await expect(page.getByTestId('round-post-button')).toHaveText('Post 2 replies and 1 comment')
  // The bar stays in view while the threads scroll under it.
  await threads().last().scrollIntoViewIfNeeded()
  await expect(page.getByTestId('round-post-button')).toBeInViewport()
  await page.getByTestId('round-post-button').click()
  const confirm = page.getByTestId('round-confirm')
  await expect(confirm).toBeVisible()
  await expect(confirm.getByTestId('confirm-reply')).toHaveCount(2)
  await expect(confirm.getByTestId('confirm-reply').first()).toContainText('then resolve it')
  await expect(confirm).toContainText('1 left as it is, nothing posted.')
  await expect(confirm.getByTestId('round-confirm-ok')).toHaveText('Post 2 replies and 1 comment')
  await shoot('confirm')
  // Nothing goes up before the confirm.
  expect(await posts()).toEqual([])
  await confirm.getByTestId('round-confirm-ok').click()
  await expect(confirm).toHaveCount(0)
  expect(await posts()).toEqual([[
    { id: 'BUG-1', text: 'Thanks, the dash reads well.', resolve: true },
    { id: 'CDX-1', text: 'Makes sense, thanks.', resolve: false },
    { id: 'IMP-1', text: '', resolve: false }
  ]])
  // Your replies are turns of round 2 now, and the review waits on priya.
  await expect(threads().first().getByTestId('turn').last()).toContainText('Thanks, the dash reads well.')
  await expect(threads().first().getByTestId('turn').last()).toHaveAttribute('data-you', 'true')
  await expect(page.getByTestId('reply-draft')).toHaveCount(0)
  await expect(page.getByTestId('round-head')).toHaveCount(0)
  await expect(page.getByTestId('round-post')).toHaveCount(0)
  await expect(says()).toHaveText(/^Waiting on priya\./)
  await shoot('posted')
})

test('your own PR: a reviewer’s second round reads as one conversation, and View changes is since their review', async () => {
  await page.getByTestId('nav-build').click()
  await page.getByTestId('tile').filter({ hasText: 'Show reports in the viewer’s timezone' }).locator('.tile-title').click()
  await expect(page.getByTestId('head-row')).toBeVisible()
  await page.getByTestId('tab-decisions').click()
  const thread = page.getByTestId('reviewer-thread')
  await expect(thread.getByTestId('thread-at')).toHaveText('1 of 3')
  await thread.focus()
  await page.keyboard.press('Enter')
  await expect(thread.getByTestId('thread-at')).toHaveText('2 of 3')
  await expect(thread.getByTestId('thread-state')).toHaveText('Round 2 · new since your reply')
  await expect(thread.getByTestId('turn')).toHaveCount(3)
  expect(await thread.getByTestId('turn').evaluateAll((els) => els.map((e) => e.getAttribute('data-you')))).toEqual(['false', 'true', 'false'])
  await expect(thread.locator('[data-testid=turn][data-fresh=true]')).toContainText('Can you say so in the PR description')
  await expect(thread.getByTestId('proposal')).toContainText('Added to the description')
  await shoot('own-pr')

  await page.getByTestId('more').click()
  await page.getByTestId('view-changes').click()
  const view = page.getByTestId('changes')
  await expect(view.getByTestId('changes-since-round')).toHaveText('Since sam’s review')
  await expect(view.getByTestId('changes-all')).toHaveAttribute('aria-checked', 'true')
  await view.getByTestId('changes-since-round').click()
  await expect(view.getByTestId('changes-file')).toHaveCount(1)
  await page.keyboard.press('Escape')
})
