// A finding after your review is up (design.md section 31), on demo data (src/main/fixtures-later.ts,
// FLOW_APP_DEMO_LATER): devon's PR waits on devon, and a case you added afterwards fails. It is a new finding of round
// 2, decidable at once: the tile is in Your turn, the Next panel says "1 new finding since you posted" with Go through
// them, which opens Findings at it under "Round 2 · 1 new" (round 1's comments folded below). Comment on it drafts it,
// and Post 1 more comment sends it as a new review (to the stand-in of GitHub only); then it waits on devon again.
// Saved in light and dark, and at a narrow width, to docs/ux/later-*.png.
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeApp } from '../helpers/close-app.mts'

const root = join(import.meta.dirname, '..', '..')
const shots = join(root, 'docs', 'ux')
const CARD = 'Import members from CSV'
const KEY = 'TEST-3@5d2c71'
let app: ElectronApplication
let page: Page
let userData: string

test.beforeAll(async () => {
  userData = mkdtempSync(join(tmpdir(), 'flow-app-later-'))
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ repos: ['/fixture/repo'] }))
  app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root],
    cwd: root,
    env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '20',
      FLOW_APP_DEMO_LATER: 'review-csv-import' } as Record<string, string>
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
    await page.screenshot({ path: join(shots, `later-${name}-${theme}.png`), animations: 'disabled' })
  }
  await app.evaluate(({ nativeTheme }) => (nativeTheme.themeSource = 'light'))
  await page.emulateMedia({ colorScheme: 'light' })
}

const says = () => page.getByTestId('next').getByTestId('next-says')
const posts = () => app.evaluate(() => (globalThis as { __flowLaterPosts?: string[][] }).__flowLaterPosts ?? [])

test('a case you added fails after you posted: the tile is your turn, and the panel says so', async () => {
  await page.getByTestId('nav-review').click()
  const tile = page.getByTestId('column-your_turn').getByTestId('tile').filter({ hasText: CARD })
  await expect(tile).toBeVisible()
  await expect(page.getByTestId('column-waiting_on_author').getByTestId('tile').filter({ hasText: CARD })).toHaveCount(0)
  await tile.locator('.tile-title').click()
  await expect(page.getByTestId('head-row')).toBeVisible()
  await expect(says()).toHaveText('1 new finding since you posted.')
  await expect(page.getByTestId('primary')).toHaveText('Go through them')
  await expect(page.getByTestId('stepper').locator('[data-step=your_turn]')).toHaveAttribute('data-status', 'needs')
})

test('Go through them: Findings at the new one, in round 2, decided at once', async () => {
  await page.getByTestId('primary').click()
  await expect(page.getByTestId('tab-decisions')).toHaveAttribute('aria-current', 'page')
  const round = page.locator('[data-testid=findings-needs] [data-testid=findings-round][data-round="2"]')
  await expect(round.getByTestId('findings-round-label')).toHaveText('Round 2 · 1 new')
  const row = page.locator(`[data-testid=finding-row][data-entity="${KEY}"]`)
  await expect(row.getByTestId('finding-title')).toHaveText('A member whose name has an emoji is skipped on import')
  await expect(row.getByTestId('finding-what')).toContainText('41 of 42 imported')
  // The test saw it fail; why, and the fix, are Flow's reading of it, and it says so.
  await expect(row.getByTestId('finding-explained')).toContainText('not checked against the code')
  await expect(row.getByTestId('finding-tests')).toContainText('A name with an emoji is imported')
  await expect(row.getByTestId('finding-fix')).toContainText('parseRows')
  await expect(row.getByTestId('finding-comment')).toBeVisible()
  await expect(row.getByTestId('finding-drop')).toBeVisible()
  // Round 1's comments are folded below, in their round.
  await page.getByTestId('findings-comments-toggle').click()
  await expect(page.locator('[data-testid=findings-comments] [data-testid=findings-round-label]')).toHaveText(['Round 1 · 3'])
  await page.getByTestId('findings-comments-toggle').click()
  await shoot('findings')
  await page.setViewportSize({ width: 560, height: 900 })
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(560, 900))
  await page.waitForTimeout(200)
  await page.screenshot({ path: join(shots, 'later-findings-narrow.png'), animations: 'disabled' })
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1200, 900))
  await page.setViewportSize({ width: 1200, height: 900 })
  await row.getByTestId('finding-comment').click()
  // Nothing else is new: the review moves on to its comments, where Flow drafts this one, as it does in round 1.
  await expect(page.getByTestId('tab-comments')).toHaveAttribute('aria-current', 'page')
})

test('decided as a comment: drafted, then Post 1 more comment sends it as a new review', async () => {
  await expect(page.getByTestId('primary')).toHaveText('Post 1 more comment', { timeout: 10000 })
  await expect(says()).toHaveText('1 more comment drafted. Read it, then post.')
  await shoot('post')
  expect(await posts()).toEqual([])
  await page.getByTestId('primary').click()
  const confirm = page.getByTestId('post-confirm')
  await expect(confirm.getByTestId('confirm-item')).toHaveCount(1)
  await expect(confirm.getByTestId('confirm-item')).toContainText('emoji')
  await confirm.getByTestId('post-confirm-ok').click()
  await expect(says()).toHaveText('Waiting on devon. Flow says when they push or reply.', { timeout: 5000 })
  expect(await posts()).toHaveLength(1)
  await page.getByTestId('back').click()
  await expect(page.getByTestId('column-waiting_on_author').getByTestId('tile').filter({ hasText: CARD })).toBeVisible()
})
