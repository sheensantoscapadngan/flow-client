// Several repositories in one card (design.md section 20): New card's Repositories list, a chip per repository on
// tiles and in the card's head row, a row per repository on the PR tab, "Add a related PR" on a review, and a browser
// pane tab per running app, cross-repo contracts under Rules › Contracts, and the apps each test scenario exercised.
// Demo data (FLOW_APP_DEMO_MULTI=1) makes "Export members as CSV" span acme/app, its
// dashboard and its CLI. Each view is saved in light and dark to docs/ux/multi-*.png.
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

test.beforeAll(async () => {
  userData = mkdtempSync(join(tmpdir(), 'flow-app-multi-'))
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ repos: ['/fixture/repo'] }))
  app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root],
    cwd: root,
    // Which apps a test exercised, on the old Behaviour view's lines of proof, which a record from before 0.5.0 still gets.
    env: {
      ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_DEMO_OLD_VIEW: '1', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '20',
      FLOW_APP_DEMO_SPEED: '3', FLOW_APP_DEMO_MULTI: '1',
      FLOW_APP_DEMO_APP: JSON.stringify({ 'members-csv': 'running', 'invoices-empty-state': 'running' }),
      FLOW_APP_DEMO_WEB_APPS: 'invoices-empty-state'
    } as Record<string, string>
  })
  await app.evaluate(({ shell }) => {
    const g = globalThis as unknown as { __opened: string[] }
    g.__opened = []
    shell.openExternal = async (url: string) => {
      g.__opened.push(url)
    }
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

/** The window in light and dark, as the person sees it (webviews included: the native capture). */
async function shot(name: string) {
  for (const theme of ['light', 'dark'] as const) {
    await setTheme(theme)
    await page.waitForTimeout(250)
    const png = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].capturePage()).toPNG().toString('base64'))
    writeFileSync(join(shots, `multi-${name}-${theme}.png`), Buffer.from(png, 'base64'))
  }
  await setTheme('light')
}

/** Nothing in these boxes sticks out of them. */
async function overflowing(selector: string) {
  return page.evaluate((sel) => {
    const bad: string[] = []
    for (const box of document.querySelectorAll(sel)) {
      const b = box.getBoundingClientRect()
      for (const el of box.querySelectorAll('*')) {
        // Content inside a box that scrolls on its own (a request or response, code) is not spilling out of the row.
        let scrolls = false
        for (let p = el.parentElement; p && p !== box; p = p.parentElement) {
          if (/auto|scroll/.test(getComputedStyle(p).overflowX)) { scrolls = true; break }
        }
        if (scrolls) continue
        const r = el.getBoundingClientRect()
        if (r.width && (r.right > b.right + 1 || r.left < b.left - 1)) bad.push(`${el.tagName} "${(el.textContent ?? '').slice(0, 30)}"`)
      }
    }
    return bad
  }, selector)
}

const openCard = async (title: string, board: 'build' | 'review' = 'build') => {
  await page.getByTestId(`nav-${board}`).click()
  await page.getByTestId('tile').filter({ hasText: title }).locator('.tile-title').click()
  await expect(page.getByTestId('head-row')).toBeVisible()
}
const pane = () => page.getByTestId('browser-pane')

test('the board: a card across repositories has its repositories in one row, those with a PR first', async () => {
  await page.getByTestId('nav-build').click()
  const tile = page.getByTestId('tile').filter({ hasText: 'Export members as CSV' })
  await expect(tile.getByTestId('repo-chip')).toHaveText([/^dashboard\s*#12/, /^cli\s*#5/])
  await expect(tile.getByTestId('repo-chips-more')).toHaveText('+1')
  await expect(tile.getByTestId('repo-chips-more')).toHaveAttribute('title', /^acme\/app · No PR yet/)
  const rows = await tile.getByTestId('repo-chips').locator('> *').evaluateAll((els) => new Set(els.map((e) => Math.round(e.getBoundingClientRect().top))).size)
  expect(rows).toBe(1)
  // A card in one repository keeps its PR chip and nothing more.
  await expect(page.getByTestId('tile').filter({ hasText: 'Add retries to webhook delivery' }).getByTestId('repo-chips')).toHaveCount(0)
  expect(await overflowing('[data-testid="tile"]')).toEqual([])
  await shot('board')
})

test("the card's head row names every repository, and its PR details read as one change", async () => {
  await openCard('Export members as CSV')
  const head = page.getByTestId('head-row')
  await expect(head.getByTestId('repo-chip')).toHaveCount(3)
  // No branch slug after the chips: each chip has its branch in its tooltip.
  await expect(head.getByTestId('branch')).toHaveCount(0)
  await expect(head.locator('[data-testid=repo-chip][data-repo=cli]')).toHaveAttribute('title', /branch members-csv/)
  // A chip with a PR opens that PR on GitHub (issue #12); PR details beside the chips opens every PR's description and
  // checks (there is no Pull request tab, 2026-12-18), as Read the PR descriptions in ⋯ does.
  await head.locator('[data-testid=repo-chip][data-repo=dashboard]').click()
  await expect.poll(() => app.evaluate(() => (globalThis as unknown as { __opened: string[] }).__opened.at(-1)))
    .toBe('https://github.com/acme/dashboard/pull/12')
  await expect(page.getByTestId('tab-pr')).toHaveCount(0)
  await page.getByTestId('more').click()
  await expect(page.getByTestId('read-pr')).toHaveText('Read the PR descriptions')
  await page.keyboard.press('Escape')
  await head.getByTestId('repo-prs-open').click()
  const strip = page.getByTestId('pr-sheet').getByTestId('repo-pr-strip')
  await expect(strip.getByTestId('repo-pr-row')).toHaveCount(3)
  // Each row is the PR as it reads: its title, state and checks, not a branch name.
  await expect(strip.locator('[data-repo=dashboard]').getByTestId('repo-pr-title')).toHaveText('Dashboard: export members as CSV')
  await expect(strip.locator('[data-repo=cli]').getByTestId('repo-pr-title')).toHaveText('CLI: members export')
  await expect(strip.locator('[data-repo=dashboard]')).toContainText('#12')
  await expect(strip.locator('[data-repo=app]')).toContainText('No PR yet')
  await expect(strip).not.toContainText('members-csv')
  await expect(strip.locator('[data-repo=cli]')).toHaveAttribute('title', /branch members-csv · from release/)
  // One description at a time, picked by repository.
  const pick = page.getByTestId('repo-pr-pick')
  await expect(pick.getByRole('tab')).toHaveText(['dashboard', 'cli'])
  await expect(page.getByTestId('repo-pr-details')).toHaveAttribute('data-repo', 'dashboard')
  await expect(page.getByTestId('repo-pr-details')).toContainText('polls it until the file is ready')
  await expect(page.getByTestId('repo-pr-details').getByTestId('pr-description')).toBeVisible()
  expect(await overflowing('[data-testid="repo-pr-strip"], [data-testid="head-row"]')).toEqual([])
  await shot('card-pr')
  await pick.getByRole('tab', { name: 'cli' }).click()
  await expect(page.getByTestId('repo-pr-details')).toHaveAttribute('data-repo', 'cli')
  await expect(page.getByTestId('repo-pr-details')).toContainText('waits for the export and saves the file')
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('pr-sheet')).toHaveCount(0)
})

test('the browser pane has a tab per running app; the CLI runs against the app and has none', async () => {
  await openCard('Export members as CSV')
  if ((await page.getByTestId('try-it-header').getAttribute('aria-pressed')) !== 'true') await page.getByTestId('try-it-header').click()
  await expect(pane()).toHaveAttribute('data-state', 'running', { timeout: 10_000 })
  const tabs = pane().locator('[data-testid=pane-tab][data-kind=app]')
  await expect(tabs).toHaveCount(2)
  await expect(tabs).toHaveText(['app', 'dashboard'])
  await expect(tabs.first()).toHaveAttribute('aria-selected', 'true')
  await expect(pane().locator('[data-testid=browser-view]:not(.invisible)')).toHaveAttribute('partition', 'persist:slot-demo-1')
  await tabs.nth(1).click()
  await expect(tabs.nth(1)).toHaveAttribute('aria-selected', 'true')
  await expect(pane().locator('[data-testid=browser-view]:not(.invisible)')).toHaveAttribute('partition', 'persist:slot-demo-dashboard-2')
  await expect(pane().getByTestId('address')).toHaveValue('/')
  // Never a host or a port in the pane.
  expect(await pane().evaluate((el) => (el as HTMLElement).innerText)).not.toMatch(/localhost|:\d{4}/)
  await shot('pane-tabs')
  await tabs.first().click()
  await expect(pane().locator('[data-testid=browser-view]:not(.invisible)')).toHaveAttribute('partition', 'persist:slot-demo-1')
  await page.getByTestId('try-it-header').click()
})

test("a repository with several web apps has a tab for each, by the app's name", async () => {
  await openCard('Show an empty state on the invoices page')
  // Still being planned: nothing to try, so the pane opens as a page on the card opens it (openInPane), and a quiet
  // Browser button closes it.
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('flow:open-in-pane', { detail: { task: 'invoices-empty-state', path: '/' } })))
  await expect(page.getByTestId('browser-toggle')).toHaveAttribute('aria-pressed', 'true')
  await expect(pane()).toHaveAttribute('data-state', 'running', { timeout: 10_000 })
  const tabs = pane().locator('[data-testid=pane-tab][data-kind=app]')
  await expect(tabs).toHaveText(['shop', 'admin'])
  await expect(tabs.first()).toHaveAttribute('aria-selected', 'true')
  await expect(tabs.nth(1)).toHaveAttribute('title', 'admin · Running')
  const loaded = () => app.evaluate(({ webContents }) => webContents.getAllWebContents().filter((w) => w.getType() === 'webview').map((w) => w.getURL()))
  await expect.poll(async () => (await loaded()).some((u) => /\/\/slot1\.localhost:\d+\//.test(u))).toBe(true)
  await tabs.nth(1).click()
  await expect(tabs.nth(1)).toHaveAttribute('aria-selected', 'true')
  // The admin is the same slot under its own name: <app>.slot<N>.localhost.
  await expect.poll(async () => (await loaded()).some((u) => /\/\/admin\.slot1\.localhost:\d+\//.test(u))).toBe(true)
  await expect(pane().getByTestId('address')).toHaveValue('/')
  expect(await pane().evaluate((el) => (el as HTMLElement).innerText)).not.toMatch(/localhost|:\d{4}/)
  await shot('pane-web-apps')
  await tabs.first().click()
  await page.getByTestId('browser-toggle').click()
  await expect(page.getByTestId('browser-toggle')).toHaveCount(0)
})

/** The demo card across repositories on its Behaviour tab, with the browser pane closed. */
async function behaviourOf(title: string) {
  await page.getByTestId('nav-build').click()
  await page.getByTestId('tile').filter({ hasText: title }).locator('.tile-title').click()
  const toggle = page.getByTestId('try-it-header')
  await expect(toggle).toBeVisible()
  if ((await toggle.getAttribute('aria-pressed')) === 'true') await toggle.click()
  await page.getByTestId('tab-behaviour').click()
  return page.getByTestId('behaviour')
}

/** A fold of the Behaviour view, opened (a part that does not fold is left as it is). */
async function unfold(row: ReturnType<Page['getByTestId']>) {
  const button = row.getByTestId('show-row').first()
  if ((await button.count()) && (await button.getAttribute('aria-expanded')) !== 'true') await button.click()
}

test('How it’s built › What it touches leads where the repositories meet with whether they agree, the files behind Show where', async () => {
  await behaviourOf('Export members as CSV')
  await page.getByTestId('tab-built').click()
  const touches = page.getByTestId('how-built').getByTestId('what-it-touches')
  await expect(touches).toBeVisible()
  await unfold(touches.getByTestId('underneath-fold'))
  const across = touches.getByTestId('touches-seams').getByTestId('cross-repo-contracts')
  // A decided disagreement is listed and not counted; the review's own word is marked once, for the list.
  await expect(across).toContainText('4 places they meet, 1 that disagrees')
  await expect(across.getByTestId('not-checked')).toHaveText('Not checked against the code')
  const rows = across.getByTestId('cross-repo-contract')
  await expect(rows).toHaveCount(4)
  await expect(rows.nth(3).getByTestId('seam-decided')).toHaveText('You dropped it.')
  await expect(rows.nth(3)).not.toContainText('XR-2')
  // A sentence first, the repositories as plain chips, and no file until "Show where".
  await expect(rows.first().getByTestId('seam-what')).toHaveText("The dashboard's Export button and the app agree on what an export request carries")
  await expect(rows.first().getByTestId('repo-tag')).toHaveText(['dashboard', 'app'])
  await expect(rows.first().getByTestId('seam-where')).toHaveCount(0)
  await expect(across).not.toContainText('exports.ts')
  // The disagreement in words, without its finding's key.
  await expect(rows.nth(2)).toHaveAttribute('data-ok', 'false')
  await expect(rows.nth(2).getByTestId('seam-finding')).toHaveText('The docs promise Excel files; the app refuses anything but CSV')
  await expect(across).not.toContainText('XR-1')
  expect(await overflowing('[data-testid="cross-repo-contracts"]')).toEqual([])
  await across.evaluate((el) => el.scrollIntoView({ block: 'center' }))
  await shot('contracts')
  await rows.first().getByTestId('seam-where-toggle').click()
  await expect(rows.first().locator('[data-testid=code-ref][data-repo=dashboard]')).toContainText('exports.ts:14')
  await expect(rows.first().getByTestId('seam-where-toggle')).toHaveText('Hide where')
  await shot('contracts-where')
})

test('each test scenario says which apps it exercised, on every line of proof under the behaviours it proves', async () => {
  const view = await behaviourOf('Export members as CSV')
  const list = view.getByTestId('what-it-does')
  const row = (id: string) => view.getByTestId('behaviour-item').filter({ has: page.locator(`[data-testid="criterion"][data-behaviour-id="${id}"]`) }).first()
  await expect(list.getByTestId('behaviour-item').first()).toBeVisible()
  if (await list.getByTestId('show-more').count()) await list.getByTestId('show-more').click()
  if (await list.locator('[data-testid="proven-fold"][aria-expanded="false"]').count()) await list.getByTestId('proven-fold').click()
  for (const id of ['A1', 'A7']) {
    if ((await row(id).getAttribute('data-open')) === null) await row(id).getByTestId('behaviour-open').click()
    // A test shown in full under another row it proves is "Also shown by" here, opened in place with a click.
    const also = row(id).locator('[data-testid="evidence-also-name"][aria-expanded="false"]')
    while (await also.count()) await also.first().click()
  }
  // Under What proves it, each test as the record has it (design.md: its proof in place).
  const proof = (id: string, test: string) => row(id).getByTestId('behaviour-detail').locator(`[data-testid=evidence-item][data-kind=scenario][data-entity$="test:${test}"]`).first()
  await expect(proof('A1', 'T1').getByTestId('repo-tag')).toHaveText(['app', 'dashboard'])
  await expect(proof('A1', 'T1').getByTestId('ran-against')).toHaveAttribute('title', 'Ran against app and dashboard')
  await expect(proof('A7', 'T5').getByTestId('repo-tag')).toHaveText(['app', 'cli'])
  // Every row opened (what Evidence listed is each row's proof now): every test line says which apps it ran against.
  for (let i = 0; i < 40; i++) {
    const closed = list.locator('[data-testid="behaviour-open"][aria-expanded="false"]')
    if (!(await closed.count())) break
    await closed.first().click()
  }
  const tests = list.locator('[data-testid=row-proof-list] [data-testid=evidence-item][data-kind=scenario]')
  await expect(tests.first()).toBeVisible()
  expect(await tests.count()).toBeGreaterThan(0)
  for (const item of await tests.all()) await expect(item.getByTestId('ran-against')).toBeVisible()
  await expect(list.getByTestId('ran-against').filter({ hasText: 'cli' }).first()).toHaveAttribute('title', 'Ran against app and cli')
  expect(await overflowing('[data-testid="evidence-item"]')).toEqual([])
  // Each row closed again, for the tests after this one.
  for (let i = 0; i < 40; i++) {
    const open = list.locator('[data-testid="behaviour-open"][aria-expanded="true"]')
    if (!(await open.count())) break
    await open.first().click()
  }
})

test('New card across two repositories: a row each, a base each, and every worktree named', async () => {
  await page.getByTestId('nav-build').click()
  await page.getByTestId('new').click()
  const dialog = page.getByTestId('new-card')
  await expect(dialog.getByTestId('repo-row')).toHaveCount(0)
  await dialog.locator('textarea').fill('Sign in from the CLI')
  await dialog.getByTestId('add-repo').click()
  await expect(dialog.getByTestId('repo-row')).toHaveCount(1)
  await dialog.getByTestId('extra-repo-button').click()
  await dialog.getByTestId('extra-repo-search').fill('api')
  await expect(dialog.getByTestId('extra-repo-list').getByTestId('extra-repo-option')).toHaveCount(1)
  await dialog.getByTestId('extra-repo-search').press('Enter')
  await expect(dialog.getByTestId('extra-repo-value')).toHaveText('acme/api')
  await expect(dialog.getByTestId('extra-base-value')).toHaveText('main')
  await expect(dialog.getByTestId('summary')).toContainText('Clones acme/api, then new branch')
  // The rows line up: the first keeps the × slot the others have.
  const [b1, b2] = await Promise.all([dialog.getByTestId('base').first().boundingBox(), dialog.getByTestId('extra-base').first().boundingBox()])
  expect(Math.abs(b1!.x - b2!.x)).toBeLessThan(1)
  expect(Math.abs(b1!.width - b2!.width)).toBeLessThan(1)
  // One line per repository, its worktree's path in the tooltip.
  const rows = dialog.getByTestId('summary-worktrees').getByTestId('summary-repo')
  await expect(rows).toHaveCount(2)
  await expect(rows.last()).toHaveText('acme/api: new branch sign-in-from-the-cli from main')
  await expect(rows.last()).toHaveAttribute('title', '~/src/api-worktrees/sign-in-from-the-cli')
  expect(await overflowing('[data-testid="new-card"]')).toEqual([])
  await shot('new-card')
  // Removed again, the dialog is as it always was.
  await dialog.getByTestId('remove-repo').click()
  await expect(dialog.getByTestId('summary-worktrees')).toHaveCount(0)
  await dialog.getByTestId('add-repo').click()
  await dialog.getByTestId('extra-repo-button').click()
  await dialog.getByTestId('extra-repo-search').fill('api')
  await expect(dialog.getByTestId('extra-repo-list').getByTestId('extra-repo-option')).toHaveCount(1)
  await dialog.getByTestId('extra-repo-search').press('Enter')
  await expect(dialog.getByTestId('extra-repo-value')).toHaveText('acme/api')
  await dialog.getByTestId('start').click()
  await expect(page.getByTestId('head-row').getByTestId('repo-chip')).toHaveCount(2, { timeout: 15_000 })
  await expect(page.getByTestId('head-row').getByTestId('repo-chip').nth(1)).toHaveAttribute('data-repo', 'api')
})

test('a review: Add a related PR checks out the other side and the review covers both', async () => {
  await openCard('Fix average', 'review')
  await expect(page.getByTestId('head-row').getByTestId('repo-chips')).toHaveCount(0)
  await page.getByTestId('more').click()
  await page.getByTestId('add-related-pr').click()
  const box = page.getByTestId('related-pr')
  await expect(page.getByTestId('related-pr-input')).toBeFocused()
  await page.getByTestId('related-pr-input').fill('acme/cli')
  await page.getByTestId('related-pr-add').click()
  await expect(page.getByTestId('related-pr-error')).toHaveText("Paste the PR's GitHub link, or owner/name#123.")
  await page.getByTestId('related-pr-input').fill('https://github.com/acme/cli/pull/12')
  await expect(box).toContainText('The review then covers both')
  expect(await overflowing('[data-testid="related-pr"]')).toEqual([])
  await shot('related-pr')
  await page.getByTestId('related-pr-add').click()
  await expect(box).toHaveCount(0, { timeout: 10_000 })
  const chips = page.getByTestId('head-row').getByTestId('repo-chip')
  await expect(chips).toHaveCount(2)
  await expect(chips.nth(1)).toHaveAttribute('data-repo', 'cli')
  await shot('related-pr-added')
})

test('New review with a related PR: checked when typed, and the review covers both from the start', async () => {
  // The last test's toast is not part of this picture.
  if (await page.getByTestId('toast').count()) await page.getByTestId('toast').getByRole('button', { name: 'Dismiss' }).click()
  await page.getByTestId('nav-review').click()
  await page.getByTestId('new').click()
  const dialog = page.getByTestId('new-review')
  await expect(dialog.getByTestId('related-input')).toHaveCount(0)
  await page.getByTestId('pr-button').click()
  await page.locator('[data-testid=pr-list] [data-title="Requested from you"]').getByTestId('pr-option').filter({ hasText: 'Retry failed exports' }).click()
  await dialog.getByTestId('add-related').click()
  await expect(dialog.getByTestId('related-input')).toBeFocused()
  await dialog.getByTestId('related-input').fill('acme/app#4')
  await expect(dialog.getByTestId('related-problem')).toHaveText("That's this PR's repository. Add one from another repository.")
  await expect(dialog.getByTestId('start-review')).toBeDisabled()
  await dialog.getByTestId('related-input').fill('https://github.com/acme/cli/pull/12')
  await expect(dialog.getByTestId('related-problem')).toHaveCount(0)
  await expect(dialog.getByTestId('add-related')).toHaveText('Add another related PR')
  expect(await overflowing('[data-testid="new-review"]')).toEqual([])
  await shot('new-review')
  await dialog.getByTestId('start-review').click()
  const chips = page.getByTestId('head-row').getByTestId('repo-chip')
  await expect(chips).toHaveCount(2, { timeout: 10_000 })
  await expect(chips.nth(1)).toHaveAttribute('data-repo', 'cli')
})
