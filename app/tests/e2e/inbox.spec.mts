// The Review board's inbox (design.md section 6) on demo data (FLOW_APP_DEMO_INBOX=1: five PRs waiting on you across
// three repositories): they show up by themselves in "Waiting for you", the board's first column, and in the sidebar's
// count; a tile opens a light preview read from GitHub with no card or worktree made; Start review turns the tile into
// a card; Not for me hides one; a PR that arrives shows without a reload; signed out, the column says how to sign in.
// Views go to docs/ux/review-inbox-*.png in light and dark.
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeApp } from '../helpers/close-app.mts'

const root = join(import.meta.dirname, '..', '..')
const shots = join(root, 'docs', 'ux')
let app: ElectronApplication
let page: Page
let userData: string

type Demo = { mode: string; arrive: () => void }
type Fixtures = { inboxDemo: Demo; tasks: () => Promise<{ name: string; kind?: string }[]> }

test.beforeAll(async () => {
  userData = mkdtempSync(join(tmpdir(), 'flow-app-inbox-'))
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ repos: ['/fixture/repo'] }))
  app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root],
    cwd: root,
    env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '20',
      FLOW_APP_DEMO_INBOX: '1' } as Record<string, string>
  })
  page = await app.firstWindow()
  await size(1440, 900)
  await page.evaluate(() => localStorage.clear())
  mkdirSync(shots, { recursive: true })
})

test.afterAll(async () => {
  await closeApp(app)
  rmSync(userData, { recursive: true, force: true })
})

/** The window and the page at one size, so a shot shows what a person sees at that width. */
async function size(width: number, height: number) {
  await app.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setContentSize(w, h), [width, height])
  await page.setViewportSize({ width, height })
}

async function shot(name: string) {
  for (const theme of ['light', 'dark'] as const) {
    await app.evaluate(({ nativeTheme }, t) => (nativeTheme.themeSource = t), theme)
    await page.emulateMedia({ colorScheme: theme })
    await page.waitForTimeout(300)
    const png = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].capturePage()).toPNG().toString('base64'))
    writeFileSync(join(shots, `review-inbox-${name}-${theme}.png`), Buffer.from(png, 'base64'))
  }
  await app.evaluate(({ nativeTheme }) => (nativeTheme.themeSource = 'light'))
  await page.emulateMedia({ colorScheme: 'light' })
}

const reviewCards = () => app.evaluate(async () => {
  const f = (globalThis as unknown as { __flowFixtures: Fixtures }).__flowFixtures
  return (await f.tasks()).filter((t) => t.kind === 'review').map((t) => t.name).sort()
})
const column = () => page.getByTestId('column-waiting')
const tile = (key: string) => page.locator(`[data-testid=inbox-tile][data-key="${key}"]`)

test('the PRs waiting on you show up by themselves in the first column, and in the sidebar count', async () => {
  await page.getByTestId('nav-review').click()
  await expect(page.locator('.board .column-head').first()).toHaveText(/^Waiting for you/)
  await expect(column().getByTestId('inbox-tile')).toHaveCount(5)
  const first = column().getByTestId('inbox-tile').first()
  await expect(first).toContainText('acme/app#31')
  await expect(first).toContainText('Cache the pricing table')
  await expect(first.getByTestId('inbox-why')).toHaveText('devon · asked you')
  await expect(first.getByTestId('inbox-size')).toHaveText('6 files · +148 −22')
  await expect(first).toContainText('Checks pass')
  await expect(tile('acme/web#44').getByTestId('inbox-why')).toHaveText('priya · asked Frontend')
  await expect(tile('acme/web#44')).toContainText('Checks failing')
  await expect(tile('acme/billing#102').getByTestId('inbox-why')).toHaveText('renovate · assigned to you')
  await expect(tile('acme/app#27').getByTestId('re-requested')).toHaveText('Re-requested')
  // Nothing is read ahead: no PR carries the marks of what it changes until someone asks (a PR not for you costs nothing).
  await expect(column().getByTestId('inbox-chip')).toHaveCount(0)
  const yours = await page.getByTestId('column-your_turn').getByTestId('tile').count()
  // Your turn means the person is needed: each of its tiles says so, as a change's does (QA fresh P3).
  await expect(page.getByTestId('column-your_turn').getByTestId('tile-needs')).toHaveCount(yours)
  await expect(page.getByTestId('column-waiting_on_author').getByTestId('tile-needs')).toHaveCount(0)
  await expect(page.getByTestId('nav-review').locator('.count')).toHaveText(String(yours + 5))
  await shot('board')
})

test('a tile opens a preview read from GitHub, with no card or worktree made', async () => {
  const before = await reviewCards()
  await tile('acme/app#31').click()
  await expect(page.getByTestId('page-header')).toContainText('Cache the pricing table')
  await expect(page.getByTestId('preview-description')).toContainText('keeps the table in memory for five minutes')
  // What it changes is read only when asked: one quiet button, nothing running.
  await expect(page.getByTestId('glance-read')).toHaveText('Read what it changes')
  await expect(page.getByTestId('preview-glance')).toHaveCount(0)
  await expect(page.getByTestId('glance-running')).toHaveCount(0)
  await shot('preview-unread')
  // Asked: running for a moment, then a few sentences and each area.
  await page.getByTestId('glance-read').click()
  const glance = page.getByTestId('preview-glance')
  await expect(glance).toContainText('From the diff, before the review. Not checked against the code')
  await expect(glance.getByTestId('glance-summary')).toContainText('keeps the plan table for five minutes', { timeout: 10_000 })
  await expect(glance.locator('[data-testid=glance-area]')).toHaveCount(5)
  await expect(glance.getByTestId('glance-underneath')).toContainText('DatabaseNone')
  await expect(glance.getByTestId('glance-underneath')).toContainText('Config and envreads PRICING_CACHE_TTL, default 300 seconds')
  // A list in the description has its markers.
  await expect(page.getByTestId('preview-description').locator('ul')).toHaveCSS('list-style-type', 'disc')
  await expect(page.getByTestId('preview-area')).toHaveCount(4)
  await expect(page.getByTestId('preview-area').first()).toContainText('src/billing/')
  // The files are one click away, under the areas.
  await expect(page.getByTestId('preview-files')).toHaveCount(0)
  await expect(page.getByTestId('preview-files-toggle')).toHaveText('Files (6)')
  await expect(page.getByTestId('preview-checks')).toContainText('3 passed')
  await expect(page.getByTestId('preview-reviewers')).toContainText('ana')
  await expect(page.getByTestId('preview-reviewers')).toContainText('Approved')
  await expect(page.getByTestId('preview-facts')).toContainText('3 comments so far')
  await expect(page.getByTestId('start-review')).toBeVisible()
  await expect(page.getByTestId('not-for-me')).toBeVisible()
  expect(await reviewCards()).toEqual(before)
  await shot('preview')
  await page.getByTestId('preview-files-toggle').click()
  await expect(page.getByTestId('preview-files')).toContainText('src/billing/pricing-cache.ts')
})

test('a PR that changes the database says what, in its preview', async () => {
  await page.getByTestId('back').click()
  await tile('acme/app#27').click()
  await page.getByTestId('glance-read').click()
  const under = page.getByTestId('glance-underneath')
  await expect(under).toContainText('Databasenew column webhook_deliveries.attempts · migration 20261211_delivery_attempts.sql', { timeout: 10_000 })
  await expect(page.locator('[data-testid=glance-area][data-changed=true]')).toHaveCount(2)
  // One row per reviewer: the latest review, and asked again.
  await expect(page.getByTestId('preview-reviewer')).toHaveText(['tessChanges requested, asked again'])
  await shot('preview-database')
  // Narrower, the title gives way and the header's buttons stay whole inside the window.
  await size(1100, 820)
  for (const id of ['start-review', 'not-for-me']) {
    const box = (await page.getByTestId(id).boundingBox())!
    expect(box.x).toBeGreaterThanOrEqual(0)
    expect(box.x + box.width).toBeLessThanOrEqual(1100)
  }
  await expect(page.getByTestId('start-review')).toContainText('Start review')
  await size(1440, 900)
  await page.getByTestId('back').click()
  await tile('acme/app#31').click()
  // Read once, it shows at once on the next visit.
  await expect(page.getByTestId('glance-summary')).toBeVisible()
})

test('Start review (Enter) turns the tile into a card', async () => {
  const before = await reviewCards()
  await page.locator('body').click({ position: { x: 600, y: 400 } })
  await page.keyboard.press('Enter')
  await expect(page.getByTestId('column-waiting')).toBeVisible()
  await expect(tile('acme/app#31')).toHaveAttribute('data-starting', 'true')
  await expect(tile('acme/app#31')).toContainText('Starting review')
  await shot('starting')
  await expect(tile('acme/app#31')).toHaveCount(0, { timeout: 10_000 })
  await expect(page.getByTestId('tile').filter({ hasText: 'Cache the pricing table' })).toHaveCount(1)
  expect((await reviewCards()).length).toBe(before.length + 1)
  await expect(column().getByTestId('inbox-tile')).toHaveCount(4)
})

test('Not for me hides a PR, here only', async () => {
  await tile('acme/billing#102').click()
  await expect(page.getByTestId('page-header')).toContainText('Bump the Stripe client to v14')
  await page.getByTestId('not-for-me').click()
  await expect(page.getByTestId('toast')).toContainText('comes back if your review is asked again')
  await expect(tile('acme/billing#102')).toHaveCount(0)
  await expect(column().getByTestId('inbox-tile')).toHaveCount(3)
})

test('a PR that arrives shows without a reload', async () => {
  await app.evaluate(() => (globalThis as unknown as { __flowFixtures: Fixtures }).__flowFixtures.inboxDemo.arrive())
  await expect(tile('acme/app#36')).toBeVisible({ timeout: 5000 })
  await expect(column().getByTestId('inbox-tile').first()).toHaveAttribute('data-key', 'acme/app#36')
})

test('a PR you reviewed comes back to you once its author pushes; one with nothing new waits on its author', async () => {
  await app.evaluate(() => {
    (globalThis as unknown as { __flowFixtures: Fixtures }).__flowFixtures.inboxDemo.mode = 'reviewed'
  })
  await page.reload()
  await page.getByTestId('nav-review').click()
  const pushed = tile('acme/app#29')
  await expect(pushed).toBeVisible({ timeout: 10_000 })
  await expect(column().locator('[data-testid=inbox-tile][data-key="acme/app#29"]')).toHaveCount(1)
  await expect(pushed.getByTestId('inbox-why')).toHaveText('priya · you asked for changes')
  await expect(pushed.getByTestId('new-commits')).toHaveText('2 new commits since your review')
  await expect(pushed.getByTestId('re-requested')).toHaveCount(0)
  // Approved, and nothing pushed since: the author's turn, beside the review cards there, and not in the count.
  const quiet = page.getByTestId('column-waiting_on_author').locator('[data-testid=inbox-tile][data-key="acme/web#40"]')
  await expect(quiet).toBeVisible()
  await expect(quiet.getByTestId('inbox-why')).toHaveText('devon · you approved')
  await expect(quiet.getByTestId('new-commits')).toHaveCount(0)
  await expect(column().locator('[data-key="acme/web#40"]')).toHaveCount(0)
  const waiting = await column().getByTestId('inbox-tile').count()
  const yours = await page.getByTestId('column-your_turn').getByTestId('tile').count()
  await expect(page.getByTestId('nav-review').locator('.count')).toHaveText(String(yours + waiting))
  await expect(page.getByTestId('inbox-sso-banner')).toHaveCount(0)
  await shot('reviewed')
  await pushed.click()
  await expect(page.getByTestId('page-header')).toContainText('Move invoices to the new queue')
  await page.getByTestId('back').click()
})

test('signed out of GitHub, the column says so, with the command to copy', async () => {
  await app.evaluate(() => {
    (globalThis as unknown as { __flowFixtures: Fixtures }).__flowFixtures.inboxDemo.mode = 'signed-out'
  })
  // The board's waiting ask answers when a PR arrives; opening the app again asks at once.
  await page.reload()
  await page.getByTestId('nav-review').click()
  await expect(column().getByTestId('inbox-signed-out')).toContainText('Sign in to GitHub to see the PRs waiting for you', { timeout: 10_000 })
  await expect(column().getByTestId('copy-command')).toHaveText('gh auth login')
  await expect(column().getByTestId('inbox-tile')).toHaveCount(0)
  await shot('signed-out')
})

test('a PR in an organization with single sign-on still shows, with where to sign in', async () => {
  await app.evaluate(() => {
    (globalThis as unknown as { __flowFixtures: Fixtures }).__flowFixtures.inboxDemo.mode = 'sso'
  })
  await page.reload()
  await page.getByTestId('nav-review').click()
  const gateway = tile('northwind/gateway#5977')
  await expect(gateway).toBeVisible({ timeout: 10_000 })
  await expect(gateway).toContainText('Document turning off strict host checks for local SSH')
  await expect(gateway.getByTestId('inbox-why')).toHaveText('docs-bot[bot] · assigned to you')
  // Said plainly, inside the tile it holds up, with where to sign in; no loose note under it (2026-12-13).
  await expect(gateway.getByTestId('inbox-sso')).toHaveText('northwind requires single sign-on before Flow can read this pull request. · Sign in to northwind')
  await expect(gateway.getByTestId('sso-sign-in')).toHaveText('Sign in to northwind')
  await expect(column().getByTestId('inbox-org')).toHaveCount(0)
  await expect(column()).not.toContainText('gh ')
  // GitHub's search leaves the organization's other PRs out without a word: one banner over the board says so, with
  // GitHub's own page to allow it, which opens in the browser (Flow never signs in itself).
  const banner = page.getByTestId('inbox-sso-banner')
  await expect(banner).toHaveCount(1)
  await expect(banner).toContainText('northwind hides its pull requests from Flow until you allow it.')
  await expect(banner.getByTestId('sso-authorize')).toHaveText('Authorize')
  await app.evaluate(({ shell }) => {
    shell.openExternal = async (url: string) => void ((globalThis as unknown as { __opened: string[] }).__opened ??= []).push(url)
  })
  await banner.getByTestId('sso-authorize').click()
  expect(await app.evaluate(() => (globalThis as unknown as { __opened?: string[] }).__opened ?? [])).toEqual(['https://github.com/orgs/northwind/sso?authorization_request=A1b2C3'])
  await shot('sso')
  // Its preview asks GitHub for nothing more: it says what signing in brings, and there is no review to start yet.
  await gateway.click()
  await expect(page.getByTestId('preview-sso')).toContainText('northwind requires single sign-on before Flow can read this pull request')
  await expect(page.getByTestId('preview-sso').getByTestId('sso-sign-in')).toHaveText('Sign in to northwind')
  await expect(page.getByTestId('start-review')).toHaveCount(0)
  await expect(page.getByTestId('preview-glance')).toHaveCount(0)
  await shot('preview-sso')
})

// The review lens (docs/review-lens.md): no detail only on hover, and raw errors only behind Details.
test('a start that failed says so plainly on its tile, with the raw error behind a visible Details, never a tooltip', async () => {
  await app.evaluate(() => {
    type X = { prs: { startError: string | null }[] }
    const f = (globalThis as unknown as { __flowFixtures: { inbox: (o?: unknown) => Promise<X> } }).__flowFixtures
    const inbox = f.inbox.bind(f)
    f.inbox = async (o?: unknown) => {
      const x = await inbox(o)
      if (x.prs[0]) x.prs[0].startError = "Error invoking remote method 'inbox-start': Error: flow review-start: git fetch origin pull/7/head exited 128\nfatal: could not read from remote repository"
      return x
    }
  })
  await page.reload()
  await page.getByTestId('nav-review').click()
  const failed = page.getByTestId('inbox-start-failed').first()
  await expect(failed).toBeVisible({ timeout: 10_000 })
  await expect(failed).toContainText("Couldn't start:")
  await expect(failed.locator('[title]')).toHaveCount(0)
  await expect(failed.getByTestId('inbox-start-error')).toHaveCount(0)
  await failed.getByTestId('inbox-start-details').click()
  await expect(failed.getByTestId('inbox-start-error')).toContainText('fatal: could not read from remote repository')
  // Details opens on the tile; it does not open the preview.
  await expect(page.getByTestId('preview-description')).toHaveCount(0)
  await shot('start-failed')
  await failed.getByTestId('inbox-start-details').click()
  await expect(failed.getByTestId('inbox-start-error')).toHaveCount(0)
})
