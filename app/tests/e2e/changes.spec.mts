// The Changes view (design.md section 27): View changes in a card's ⋯ menu shows how many files and lines the change
// touches, the files as a tree to click through, and every file's diff stacked beside it. Demo data: "Rate limit the
// login endpoint" has one file of every kind (src/main/fixtures-diff.ts); with FLOW_APP_DEMO_MULTI=1 "Export members
// as CSV" spans three repositories. Each view is saved in light and dark to docs/ux/changes-*.png.
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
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
  userData = mkdtempSync(join(tmpdir(), 'flow-app-changes-'))
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ repos: ['/fixture/repo'] }))
  app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root],
    cwd: root,
    env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '20', FLOW_APP_DEMO_MULTI: '1' } as Record<string, string>
  })
  page = await app.firstWindow()
  await page.setViewportSize({ width: 1280, height: 820 })
  await page.evaluate(() => localStorage.clear())
  mkdirSync(shots, { recursive: true })
})

test.afterAll(async () => {
  await closeApp(app)
  rmSync(userData, { recursive: true, force: true })
})

async function setTheme(theme: 'light' | 'dark') {
  await app.evaluate(({ nativeTheme }, t) => (nativeTheme.themeSource = t), theme)
  await page.emulateMedia({ colorScheme: theme })
}

async function shot(name: string) {
  for (const theme of ['light', 'dark'] as const) {
    await setTheme(theme)
    await page.waitForTimeout(200)
    await screenshot(page, join(shots, `changes-${name}-${theme}.png`))
  }
  await setTheme('light')
}

async function openChanges(title: string) {
  await page.getByTestId('nav-build').click()
  await page.getByTestId('tile').filter({ hasText: title }).locator('.tile-title').click()
  await expect(page.getByTestId('head-row')).toBeVisible()
  // View changes is the head row's: its "Changes", or the PR's size where there is one.
  await page.getByTestId('head-row').getByTestId('view-changes').or(page.getByTestId('head-row').getByTestId('pr-size')).click()
  await expect(page.getByTestId('changes')).toBeVisible()
}

const view = () => page.getByTestId('changes')
const listed = () => view().getByTestId('changes-file')
const diffOf = (path: string) => view().locator(`[data-testid=diff-file][data-path="${path}"]`)

/** How far a file's diff is from the top of the diffs pane. */
async function fromTop(path: string) {
  const pane = await view().getByTestId('changes-diffs').boundingBox()
  const file = await diffOf(path).boundingBox()
  return Math.abs(file!.y - pane!.y)
}

test('the summary, the files as a tree, and every kind of file', async () => {
  await openChanges('Rate limit the login endpoint')
  await expect(view().getByTestId('changes-summary')).toContainText('10 files changed')
  // The counts are the sum of the files'.
  await expect(view().getByTestId('changes-summary').getByTestId('counts')).toHaveText(/\+1,255\s*−14/)
  // Folders first, by name; a folder holding only a folder is one row.
  await expect(view().getByTestId('changes-folder')).toHaveText(['api', 'auth', 'legacy', 'config', 'docs/auth', 'scripts', 'web/public'])
  await expect(listed()).toHaveCount(10)
  await expect(listed().first()).toHaveAttribute('data-path', 'api/auth/blocklist.txt')
  await expect(listed().last()).toHaveAttribute('data-path', 'package-lock.json')
  await expect(view().getByTestId('diff-file')).toHaveCount(10)

  // A file of more than a thousand changed lines starts folded, with Show diff.
  const big = diffOf('api/auth/blocklist.txt')
  await expect(big).toHaveAttribute('data-folded', 'true')
  await expect(big.getByTestId('diff-large')).toContainText('A large change: 1,200 lines.')
  // A rename shows both paths; binary, permissions-only and generated files say why there are no lines.
  await expect(diffOf('docs/auth/login.md').getByTestId('diff-file-path')).toHaveText('docs/auth/LOGIN.md → docs/auth/login.md')
  await expect(diffOf('web/public/locked.png').getByTestId('diff-note')).toHaveText('A binary file; there are no lines to show.')
  await expect(diffOf('scripts/reset-limits.sh').getByTestId('diff-note')).toContainText('Only its permissions changed (100644 → 100755)')
  await expect(diffOf('package-lock.json').getByTestId('diff-note')).toHaveText('A generated file, not shown.')
  // Lines have both numbers, and the old file's missing last newline is said.
  const login = diffOf('api/auth/login.ts')
  await expect(login.getByTestId('diff-hunk')).toHaveCount(2)
  await expect(login.getByTestId('diff-hunk').nth(1)).toContainText('@@ -18,8 +19,10 @@ export const login = Router()')
  await expect(login.locator('[data-kind=add]')).toHaveCount(5)
  await expect(diffOf('config/limits.json')).toContainText('No newline at the end of the file')
  await shot('overview')

  await big.getByTestId('diff-show').click()
  await expect(big).toHaveAttribute('data-folded', 'false')
  await expect(big.locator('[data-kind=add]')).toHaveCount(1200)
  // Each file folds by its header.
  await big.getByTestId('diff-fold').click()
  await expect(big).toHaveAttribute('data-folded', 'true')
})

test('clicking a file brings its diff to the top; J and K move between files; the view follows the scroll', async () => {
  if (!(await view().isVisible())) await openChanges('Rate limit the login endpoint')
  // The view lies over the sidebar, which drags the window: with a real mouse a click on a file there was taken as a
  // drag (Playwright's clicks never go through that), so the view says it is not a drag region.
  expect(await view().evaluate((el) => getComputedStyle(el).getPropertyValue('-webkit-app-region'))).toBe('no-drag')
  await listed().filter({ hasText: 'login.md' }).click()
  await expect(listed().filter({ hasText: 'login.md' })).toHaveAttribute('aria-selected', 'true')
  await expect.poll(() => fromTop('docs/auth/login.md')).toBeLessThan(20)
  await expect(diffOf('docs/auth/login.md')).toHaveAttribute('aria-current', 'true')

  await page.keyboard.press('j')
  await expect(listed().filter({ hasText: 'reset-limits.sh' })).toHaveAttribute('aria-selected', 'true')
  await expect.poll(() => fromTop('scripts/reset-limits.sh')).toBeLessThan(20)
  await page.keyboard.press('k')
  await page.keyboard.press('k')
  await expect(listed().filter({ hasText: 'limits.json' }).first()).toHaveAttribute('aria-selected', 'true')
  await expect.poll(() => fromTop('config/limits.json')).toBeLessThan(20)
  // ↓ in the list moves too.
  await listed().filter({ hasText: 'limits.json' }).first().focus()
  await page.keyboard.press('ArrowDown')
  await expect(listed().filter({ hasText: 'login.md' })).toHaveAttribute('aria-selected', 'true')
  await expect(listed().filter({ hasText: 'login.md' })).toBeFocused()
  await expect.poll(() => fromTop('docs/auth/login.md')).toBeLessThan(20)

  // Scrolling the diffs marks the file at the top in the list.
  await view().getByTestId('changes-diffs').evaluate((el) => {
    const login = el.querySelector<HTMLElement>('[data-path="api/auth/login.ts"]')!
    el.scrollTop = login.offsetTop + 40
  })
  await expect(listed().filter({ hasText: 'login.ts' })).toHaveAttribute('aria-selected', 'true')
  await shot('selected')

  // A folder closes and opens.
  const legacy = view().getByTestId('changes-folder').filter({ hasText: 'legacy' })
  await legacy.click()
  await expect(listed()).toHaveCount(9)
  await legacy.click()
  await expect(listed()).toHaveCount(10)
})

test('Find a file narrows the tree and the diffs; Esc clears it, then closes the view', async () => {
  if (!(await view().isVisible())) await openChanges('Rate limit the login endpoint')
  const find = view().getByTestId('changes-filter')
  await find.fill('rate limit')
  await expect(listed()).toHaveCount(2)
  await expect(view().getByTestId('diff-file')).toHaveCount(2)
  // ↓ in the box moves through what it found.
  await page.keyboard.press('ArrowDown')
  await expect(listed().filter({ hasText: 'rate-limit.ts' })).toHaveAttribute('aria-selected', 'true')
  await find.fill('nothing-like-this')
  await expect(view().getByTestId('changes-no-match')).toHaveText('No file matches “nothing-like-this”.')
  await find.fill('lock')
  await expect(listed()).toHaveCount(3)
  await shot('filter')
  await page.keyboard.press('Escape')
  await expect(find).toHaveValue('')
  await expect(view()).toBeVisible()
  await expect(listed()).toHaveCount(10)
  await page.keyboard.press('Escape')
  await expect(view()).toHaveCount(0)
})

test('a change across repositories: the files by repository, the card’s own first', async () => {
  await openChanges('Export members as CSV')
  await expect(view().getByTestId('changes-summary')).toContainText('6 files changed in 3 repositories')
  const repos = view().getByTestId('changes-repo')
  await expect(repos).toHaveCount(3)
  expect(await repos.evaluateAll((els) => els.map((e) => e.getAttribute('data-repo')))).toEqual(['app', 'dashboard', 'cli'])
  await expect(repos.nth(1).getByTestId('changes-file')).toHaveText([/exports\.ts/, /ExportButton\.tsx/])
  // A linked repository's diff names it, and has its own paths.
  const cli = view().locator('[data-testid=diff-file][data-file-id="cli:src/commands/members-export.ts"]')
  await expect(cli).toContainText('cli')
  await expect(cli.getByTestId('diff-file-path')).toHaveText('src/commands/members-export.ts')
  await repos.nth(2).getByTestId('changes-file').click()
  await expect.poll(async () => {
    const pane = await view().getByTestId('changes-diffs').boundingBox()
    return Math.abs((await cli.boundingBox())!.y - pane!.y)
  }).toBeLessThan(20)
  await shot('repos')
  await page.keyboard.press('Escape')
  await expect(view()).toHaveCount(0)
})
