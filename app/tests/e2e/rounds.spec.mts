// Reviews as the back-and-forth they are (design.md section 29), on the two-round demo (src/main/fixtures-rounds.ts):
// you posted three comments; priya pushed two commits and replied on two threads. The Next panel says so and offers
// Review what changed; View changes shows only what changed since your review; after the round each comment is one
// conversation with its state and Flow's draft reply to post, edit or not reply to, on the Comments tab; the round's
// new finding is on Findings, in round 2, decided as any other. The Comments tab says at its top what it is for, with
// the new comment drafted from that finding; each reply and the new comment has its own Post, which sends that one at
// once (to the stand-in of GitHub only), and Don't reply records nothing to post. Read marks keep what did not change
// and say what did. On your own PR (FLOW_APP_DEMO_REVIEWERS=rounds), a reviewer's second round reads as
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
const top = async (id: string) => (await page.getByTestId(id).first().boundingBox())!.y
const decision = (id: string) => page.locator(`[data-testid=decision][data-read-key="d:${id}"]`)

test('round 2 starts from what GitHub has: priya’s commits and replies, and one thing to do', async () => {
  await page.getByTestId('nav-review').click()
  await page.getByTestId('tile').filter({ hasText: 'Dark mode for the dashboard' }).locator('.tile-title').click()
  await expect(page.getByTestId('head-row')).toBeVisible()
  await expect(says()).toHaveText('priya pushed 2 new commits since your review: 1 of your 3 comments looks addressed.')
  await expect(page.getByTestId('primary')).toHaveText('Review what changed')
  // Comments has each of your comments, and what priya said on it since, under the rounds line. There is no
  // Conversation tab, and no Pull request tab whose line led there (2026-12-18).
  await expect(page.getByTestId('tab-followup')).toHaveCount(0)
  await expect(page.getByTestId('tab-pr')).toHaveCount(0)
  await page.getByTestId('tab-comments').click()
  await expect(page.getByTestId('tab-comments')).toHaveAttribute('aria-current', 'page')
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
  await page.getByTestId('tab-comments').click()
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
  await expect(page.getByTestId('round-line')).toContainText('Round 2 · you: 3 comments · priya: 1 fixed, 1 answered, 1 open', { timeout: 5000 })
  // Only the threads with priya: the round's new finding is on Findings.
  await expect(threads()).toHaveCount(3)
  expect(await threads().evaluateAll((els) => els.map((e) => e.getAttribute('data-state')))).toEqual(['fixed', 'answered', 'open'])
  await expect(threads().getByTestId('thread-state')).toHaveText(['Fixed', 'Answered', 'Still open'])
  const fixed = threads().first()
  await expect(fixed.locator('[data-testid=turn][data-kind=changed]')).toContainText('An empty list now gives 0')
  await expect(fixed.getByTestId('turn-commits')).toContainText('9c1e2a7 Return 0 for an empty list and show a dash')
  await expect(fixed.getByTestId('reply-draft')).toContainText('Thanks, the dash reads well.')
  await expect(fixed.getByTestId('reply-draft')).toContainText('resolves the thread')
  await expect(fixed.getByTestId('reply-label')).toHaveText('Draft reply')
  await expect(fixed.getByTestId('reply-post')).toHaveText('Post this reply')
  await expect(fixed.getByTestId('reply-skip')).toHaveText("Don't reply")
  await expect(page.getByTestId('new-finding')).toHaveCount(0)
  // The new finding comes first: Go through them, with the replies a click away.
  await expect(page.getByTestId('primary')).toHaveText('Go through them')
  await expect(page.getByTestId('next-secondary')).toHaveText('Read them')
  await expect(says()).toHaveText('Round 2 is read: 1 fixed, 1 answered, 1 still open. 1 new finding to go through, then 3 drafted replies to look at.')
  // The tab says what it is for before the first thread; each reply has its own Post, and there is no batch to post.
  const head = page.getByTestId('round-head')
  await expect(head.getByRole('heading')).toHaveText("Reply to priya's changes")
  await expect(head.getByTestId('round-intro')).toHaveText('Flow drafted your replies. Post each as it is, edit it first, or let the thread be. Each goes to GitHub when you post it.')
  await expect(head.getByTestId('round-findings')).toContainText('1 new finding to decide first, on Findings.')
  await expect(page.getByTestId('post-bar')).toHaveCount(0)
  await expect(page.getByTestId('post-button')).toHaveCount(0)
  expect(await top('round-head')).toBeLessThan(await top('thread'))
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

test('the round’s new finding: a whole row of Findings in round 2, Comment on it at once', async () => {
  await page.getByTestId('tab-comments').click()
  await page.getByTestId('round-findings-go').click()
  await expect(page.getByTestId('tab-decisions')).toHaveAttribute('aria-current', 'page')
  const round = page.locator('[data-testid=findings-needs] [data-testid=findings-round][data-round="2"]')
  await expect(round.getByTestId('findings-round-label')).toHaveText('Round 2 · 1 new')
  const row = round.getByTestId('finding-row')
  await expect(row).toHaveCount(1)
  await expect(row.getByTestId('finding-title')).toHaveText('The chart legend turns unreadable on hover in dark mode')
  // Opened, as any finding: what goes wrong, who it hits, the fix; Comment on it, Drop it and Ask.
  await expect(row.getByTestId('finding-what')).toContainText('hovering a legend item turns its label dark grey')
  await expect(row.getByTestId('finding-who')).toContainText('dark mode')
  await expect(row.getByTestId('finding-fix')).toContainText('theme’s text colour')
  await expect(row.getByTestId('finding-likely')).toHaveText('Likely')
  await expect(row.getByTestId('finding-comment')).toBeVisible()
  await expect(row.getByTestId('finding-drop')).toBeVisible()
  await expect(row.getByTestId('finding-ask')).toBeVisible()
  await expect(page.getByTestId('tab-decisions').locator('.badge')).toHaveText('1')
  await shoot('findings')
  // What this part does comes first; the steps to reach it wait under Details, apart from who it hits.
  await expect(row.getByTestId('finding-context')).toContainText('legend that names each line')
  await expect(row.getByTestId('finding-steps')).toHaveCount(0)
  await row.getByTestId('finding-details').click()
  await expect(row.getByTestId('finding-steps')).toHaveText('To reach it: Turn on dark mode and point at a name in the chart legend.')
  await row.getByTestId('finding-details').click()
  await row.getByTestId('finding-comment').click()
  await row.getByTestId('finding-choose-go').click()
  await expect(page.getByTestId('findings-needs-none')).toBeVisible()
  await page.getByTestId('findings-comments-toggle').click()
  const kept = page.locator(`[data-testid=findings-comments] [data-entity="round1:UX-7@3c9e1a"]`)
  await expect(kept).toHaveAttribute('data-state', 'comment')
  await expect(kept.getByTestId('finding-undo')).toBeVisible()
  // Nothing new is left: the replies and the new comment are next, each posted by itself.
  await expect(page.getByTestId('primary')).toHaveText('Read them')
})

test("each reply and the new comment go up from their own Post, at once; Don't reply posts nothing", async () => {
  type G = { __flowPostGate?: Promise<void>; __flowPostOpen?: () => void; __flowPostFail?: string }
  await page.getByTestId('tab-comments').click()
  await expect(page.getByTestId('round-findings')).toHaveCount(0)
  // The new comment Flow drafted from the round's finding waits at the top, above the threads, with Edit and Post.
  const draft = page.getByTestId('to-post').getByTestId('draft')
  await expect(draft).toHaveCount(1, { timeout: 10_000 })
  await expect(draft).toContainText('legend')
  await draft.hover()
  await expect(draft.getByTestId('draft-edit')).toBeVisible()
  await expect(draft.getByTestId('draft-post')).toBeEnabled()
  expect(await top('to-post')).toBeLessThan(await top('threads-part'))

  // Post this reply sends it at once: it reads Posting from the press, and the other Posts never wait for it.
  await app.evaluate(() => {
    const g = globalThis as unknown as G
    g.__flowPostGate = new Promise<void>((done) => (g.__flowPostOpen = done))
  })
  await threads().nth(0).getByTestId('reply-post').click()
  await expect(threads().nth(0).getByTestId('reply-going')).toHaveText('· Posting…', { timeout: 1000 })
  await expect(threads().nth(0).getByTestId('reply-post')).toHaveCount(0)
  await expect(threads().nth(1).getByTestId('reply-post')).toBeEnabled()
  await expect(draft.getByTestId('draft-post')).toBeEnabled()
  await shoot('posting')
  await app.evaluate(() => {
    const g = globalThis as unknown as G
    g.__flowPostGate = undefined
    g.__flowPostOpen?.()
  })
  // Once up: Posted, resolved as drafted, with its link; the words are the thread's last turn.
  const first = threads().nth(0)
  await expect(first.getByTestId('reply-done')).toHaveAttribute('data-done', 'posted')
  await expect(first.getByTestId('reply-done')).toContainText('Posted')
  await expect(first.getByTestId('reply-done')).toContainText('and resolved')
  await expect(first.getByTestId('reply-done-link')).toBeVisible()
  await expect(first.getByTestId('reply-draft')).toHaveCount(0)
  await expect(first.getByTestId('turn').last()).toContainText('Thanks, the dash reads well.')
  await expect(first.getByTestId('turn').last()).toHaveAttribute('data-you', 'true')
  expect(await posts()).toEqual([[{ id: 'BUG-1', text: 'Thanks, the dash reads well.', resolve: true }]])

  // Edit, then Post this reply: the edited words go up.
  const second = threads().nth(1)
  await second.getByTestId('reply-edit').click()
  await second.getByTestId('reply-body').fill('Makes sense, thanks.')
  await second.getByTestId('reply-save').click()
  await expect(second.getByTestId('reply-done')).toHaveAttribute('data-done', 'posted')
  await expect(second.getByTestId('turn').last()).toContainText('Makes sense, thanks.')

  // GitHub refusing a reply: why, in plain words, on that thread, and its draft stays to try again or let be.
  const third = threads().nth(2)
  await app.evaluate(() => {
    ;(globalThis as unknown as G).__flowPostFail = 'GitHub did not accept the reply: the thread is locked.'
  })
  await third.getByTestId('reply-post').click()
  await expect(third.getByTestId('reply-error')).toContainText('GitHub did not accept the reply: the thread is locked.')
  await expect(third.getByTestId('reply-retry')).toHaveText('Try again')
  await expect(third.getByTestId('reply-draft')).toBeVisible()
  // Don't reply: nothing goes up, and the thread says so.
  await third.getByTestId('reply-skip').click()
  await expect(third.getByTestId('reply-done')).toHaveAttribute('data-done', 'skip')
  await expect(third.getByTestId('reply-done')).toHaveText('No reply this round, nothing posted.')
  expect(await posts()).toEqual([
    [{ id: 'BUG-1', text: 'Thanks, the dash reads well.', resolve: true }],
    [{ id: 'CDX-1', text: 'Makes sense, thanks.', resolve: false }],
    [{ id: 'IMP-1', text: '', resolve: false }]
  ])
  // The replies are done; the new comment is what is left.
  await expect(says()).toHaveText('Round 2 is read: 1 fixed, 1 answered, 1 still open. 1 new comment to look at.')

  // The new comment, posted by itself: then the review waits on priya.
  await draft.getByTestId('draft-post').click()
  await expect(draft).toHaveAttribute('data-posted', 'true')
  await expect(draft.getByTestId('draft-posted-link')).toBeVisible()
  await expect(page.getByTestId('reply-draft')).toHaveCount(0)
  await expect(page.getByTestId('round-head')).toHaveCount(0)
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
