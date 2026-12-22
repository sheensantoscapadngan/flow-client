// Posting a review's comments (design.md sections 31 and 32): Comment on all N clear defects is one click, and once
// Flow has drafted them they go up together, as one review, by themselves (to the stand-in of GitHub only). A posted
// comment on Findings reads as it does on GitHub: its Markdown formatted, never raw, and a link to the code that an
// older Flow wrote without its commit (`blob//`) points at the PR's head. A comment drafted but not posted says so on
// Findings and leads to Comments, the one place its Post is. On a Flow too old to post one comment, Post asks once and
// posts them all together. Saved in light and dark to docs/ux/posting-*.png.
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeApp } from '../helpers/close-app.mts'
import { screenshot } from '../helpers/screenshot.mts'

const root = join(import.meta.dirname, '..', '..')
const shots = join(root, 'docs', 'ux')
const CARD = 'review-fix-average'
const HEAD = '5b3eb8c5cfdbcd7837317e004f7e34bea123cdc2'
let app: ElectronApplication
let page: Page
let userData: string

type G = { __flowDraftEach?: boolean; __flowCommentPosts?: string[][][]; __opened?: string[] }
type F = { task: (n: string) => Promise<{ triage?: { undecided?: string[] } }>; decideBatch: (n: string, d: { key: string; decision: string }[]) => Promise<unknown> }

test.beforeAll(async () => {
  userData = mkdtempSync(join(tmpdir(), 'flow-app-posting-'))
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ repos: ['/fixture/repo'] }))
  app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root],
    cwd: root,
    env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '20' } as Record<string, string>
  })
  await app.evaluate(({ shell }) => {
    const g = globalThis as unknown as G
    g.__opened = []
    g.__flowDraftEach = true
    shell.openExternal = async (url: string) => {
      g.__opened!.push(url)
    }
  })
  page = await app.firstWindow()
  await page.setViewportSize({ width: 1360, height: 880 })
})

test.afterAll(async () => {
  await closeApp(app)
  rmSync(userData, { recursive: true, force: true })
})

const theme = async (t: 'light' | 'dark') => {
  await app.evaluate(({ nativeTheme }, x) => (nativeTheme.themeSource = x), t)
  await page.emulateMedia({ colorScheme: t })
  await page.waitForTimeout(250)
}
const posts = () => app.evaluate(() => (globalThis as unknown as G).__flowCommentPosts ?? [])
const opened = () => app.evaluate(() => (globalThis as unknown as G).__opened ?? [])
const row = (id: string) => page.locator(`[data-testid=finding-row][data-entity^="${id}@"]`)
/** Findings, with Your comments unfolded. */
async function yourComments() {
  await page.getByTestId('tab-decisions').click()
  const toggle = page.getByTestId('findings-comments-toggle')
  if ((await toggle.getAttribute('aria-expanded')) === 'false') await toggle.click()
}

test('Comment on all clear defects: one click, and they go up together once Flow has drafted them', async () => {
  await page.getByTestId('nav-review').click()
  await page.getByTestId('tile').filter({ hasText: 'Fix average' }).click()
  await page.getByTestId('tab-decisions').click()
  const all = page.getByTestId('comment-all')
  await expect(all).toHaveText('Comment on all 3 clear defects')
  await all.click()
  const done = page.getByTestId('comment-all-done')
  await expect(done).toContainText('Commented on 3. They go up together once Flow has drafted them.')
  await expect(done.getByTestId('comment-all-undo')).toBeVisible()
  await page.getByTestId('findings-comments-toggle').click()
  await row('SEC-1').getByTestId('finding-open').click()
  await expect(row('SEC-1').getByTestId('finding-comment-state')).toHaveText(/Flow drafts it once every finding is decided; it goes up with the other clear defects\./)
  expect(await posts()).toEqual([])

  // The other findings decided (as `flow decide` would): Flow drafts every comment, and the three go up by themselves,
  // as one review, without another click.
  await app.evaluate(async (_e, name) => {
    const f = (globalThis as unknown as { __flowFixtures: F }).__flowFixtures
    const keys = (await f.task(name)).triage?.undecided ?? []
    await f.decideBatch(name, keys.map((key) => ({ key, decision: 'drop' })))
  }, CARD)
  await expect.poll(posts, { timeout: 15_000 }).toEqual([[['IMP-1'], ['SEC-1'], ['ROB-1']]])
  await yourComments()
  for (const id of ['IMP-1', 'SEC-1', 'ROB-1']) await expect(row(id).getByTestId('finding-state')).toHaveText('Posted')
})

test('a posted comment reads as on GitHub, its link to the code at the PR’s head; one not posted leads to Comments', async () => {
  const sec = row('SEC-1')
  await yourComments()
  if ((await sec.getByTestId('finding-open').getAttribute('aria-expanded')) === 'false') await sec.getByTestId('finding-open').click()
  const state = sec.getByTestId('finding-comment-state')
  await expect(state).toHaveAttribute('data-at', 'posted')
  await expect(state).toContainText('Posted')
  // Formatted, never raw Markdown: the link is a link, at the PR's head, never `blob//`.
  const words = sec.getByTestId('finding-your-comment')
  await expect(words).not.toContainText('](')
  const link = words.locator('a').first()
  await expect(link).toHaveText('calc.js line 25')
  expect(await link.getAttribute('href')).toBe(`https://github.com/acme/app/blob/${HEAD}/calc.js#L25`)
  expect(await words.innerHTML()).not.toContain('blob//')
  await state.getByTestId('finding-comment-link').click()
  expect((await opened()).at(-1)).toBe('https://github.com/acme/app/pull/7#pullrequestreview-1')
  for (const t of ['light', 'dark'] as const) {
    await theme(t)
    await screenshot(page, join(shots, `posting-together-${t}.png`))
  }
  await theme('light')

  // A comment drafted but not posted says so here, and leads to Comments, where its Post is.
  await expect(page.getByTestId('findings-needs-none')).toHaveText('All decided. 1 comment still to post, each from the Comments tab')
  const bug = row('BUG-1')
  if ((await bug.getByTestId('finding-open').getAttribute('aria-expanded')) === 'false') await bug.getByTestId('finding-open').click()
  await expect(bug.getByTestId('finding-comment-state')).toHaveAttribute('data-at', 'drafted')
  await expect(bug.getByTestId('finding-comment-state')).toContainText('Drafted, not posted yet.')
  await bug.getByTestId('finding-to-post').click()
  await expect(page.getByTestId('tab-comments')).toHaveAttribute('aria-current', 'page')
  const left = page.getByTestId('to-post').locator('[data-testid=draft][data-posted=false]')
  await expect(left.first()).toContainText('average')
  await expect(left.first().getByTestId('draft-post')).toBeEnabled()
})

test('a Flow too old to post one comment by itself: Post asks once, then posts every draft together', async () => {
  // As a card on a machine whose Flow has no route for one comment (API_LEVEL below 20): the call answers nothing.
  await app.evaluate(() => {
    ;(globalThis as unknown as { __flowFixtures: { postComments?: unknown } }).__flowFixtures.postComments = undefined
  })
  await page.getByTestId('nav-review').click()
  await page.getByTestId('tile').filter({ hasText: 'Retry failed card payments' }).click()
  await page.getByTestId('tab-comments').click()
  const drafts = page.getByTestId('comments').getByTestId('draft')
  await expect(drafts).toHaveCount(3)
  await drafts.first().getByTestId('draft-post').click()
  const ask = page.getByTestId('post-all-confirm')
  await expect(ask).toContainText('Post all 3 drafted comments?')
  await expect(ask).toContainText('The Flow this review runs on posts every drafted comment together, as one review.')
  await ask.getByTestId('post-all-confirm-ok').click()
  await expect(ask).toHaveCount(0)
  await expect(page.getByTestId('next-says')).toHaveText(/^Waiting on priya\./, { timeout: 5000 })
})
