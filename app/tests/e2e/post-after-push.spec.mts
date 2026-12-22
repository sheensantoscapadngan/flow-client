// Comments are never held by the author's push (design.md section 31), on the two-round demo (src/main/fixtures-rounds.ts):
// after round 2 is read you keep its new finding as a comment, Flow drafts it, and priya pushes again before you post.
// The comment still has its Post, with a quiet line saying it goes up on the commit it was found on; the replies keep
// theirs; the Next panel offers Review what changed beside the comments, not instead of them; and Post sends it (to the
// stand-in of GitHub only). Saved in light and dark to docs/ux/pushed-again-*.png.
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeApp } from '../helpers/close-app.mts'
import { screenshot } from '../helpers/screenshot.mts'

const root = join(import.meta.dirname, '..', '..')
const shots = join(root, 'docs', 'ux')
let app: ElectronApplication
let page: Page
let userData: string

test.beforeAll(async () => {
  userData = mkdtempSync(join(tmpdir(), 'flow-app-pushed-again-'))
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ repos: ['/fixture/repo'] }))
  app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root],
    cwd: root,
    env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '20' } as Record<string, string>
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
    await screenshot(page, join(shots, `pushed-again-${name}-${theme}.png`))
  }
  await app.evaluate(({ nativeTheme }) => (nativeTheme.themeSource = 'light'))
  await page.emulateMedia({ colorScheme: 'light' })
}

const says = () => page.getByTestId('next').getByTestId('next-says')
const posts = () => app.evaluate(() => (globalThis as { __flowCommentPosts?: string[][][] }).__flowCommentPosts ?? [])

test('a comment decided from round 2 keeps its Post after priya pushes again, and goes up', async () => {
  await page.getByTestId('nav-review').click()
  await page.getByTestId('tile').filter({ hasText: 'Dark mode for the dashboard' }).locator('.tile-title').click()
  await expect(page.getByTestId('primary')).toHaveText('Review what changed')
  await page.getByTestId('primary').click()
  await expect(page.getByTestId('primary')).toHaveText('Go through them', { timeout: 5000 })
  // Round 2's new finding, kept as a comment: Flow drafts it.
  await page.getByTestId('tab-comments').click()
  await page.getByTestId('round-findings-go').click()
  const row = page.locator('[data-testid=findings-needs] [data-testid=finding-row]')
  await row.getByTestId('finding-comment').click()
  await row.getByTestId('finding-choose-go').click()
  await expect(page.getByTestId('findings-needs-none')).toBeVisible()
  await page.getByTestId('tab-comments').click()
  const draft = page.getByTestId('to-post').getByTestId('draft')
  await expect(draft).toHaveCount(1, { timeout: 10_000 })
  await expect(draft.getByTestId('draft-anchor')).toHaveCount(0)

  // priya pushes again before you post.
  await app.evaluate(() => {
    ;(globalThis as { __flowDemoPushedAgain?: boolean }).__flowDemoPushedAgain = true
  })
  await expect(says()).toHaveText('priya pushed 1 new commit since your last round: 1 of your 3 comments looks addressed. 3 drafted replies and 1 new comment to look at.', { timeout: 10_000 })
  // Review what changed is offered beside the comments, not instead of them.
  await expect(page.getByTestId('primary')).toHaveText('Review what changed')
  await expect(page.getByTestId('next-secondary')).toHaveText('Read them')
  // The comment still goes up, on the commit its finding was found on; nothing says it is held.
  await expect(draft.getByTestId('draft-post')).toBeEnabled()
  await expect(draft.getByTestId('draft-post-held')).toHaveCount(0)
  await expect(draft.getByTestId('draft-anchor')).toHaveText(
    'priya pushed since; this goes up on the commit it was found on (bd453b7), and GitHub marks it outdated if those lines changed.')
  await draft.hover()
  await expect(draft.getByTestId('draft-edit')).toBeVisible()
  await expect(draft.getByTestId('draft-pick')).toBeEnabled()
  // The round's drafted replies keep their Post too.
  await expect(page.getByTestId('thread').first().getByTestId('reply-post')).toBeEnabled()
  await shoot('comments')

  await draft.getByTestId('draft-post').click()
  await expect(draft).toHaveAttribute('data-posted', 'true')
  await expect(draft.getByTestId('draft-posted-link')).toBeVisible()
  expect(await posts()).toEqual([[['D1']]])
  await expect(says()).toHaveText('priya pushed 1 new commit since your last round: 1 of your 3 comments looks addressed. 3 drafted replies to look at.')
  await expect(page.getByTestId('primary')).toHaveText('Review what changed')
  await shoot('posted')
})
