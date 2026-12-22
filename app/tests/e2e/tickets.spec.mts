// A card from a ticket (design.md section 11), on the demo data's stand-in engine: This Mac's Connections, connecting
// a source with a pasted key, the new card's one box (a ticket or words), and the ticket chip on the card. Links open
// only on the source's own https host, and never in a real browser from a test.
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeApp } from '../helpers/close-app.mts'
import { thisMachine } from '../helpers/os.mts'
import { screenshot } from '../helpers/screenshot.mts'

const root = join(import.meta.dirname, '..', '..')
const shots = join(process.env.FLOW_APP_SHOTS || join(root, 'test-results', 'shots'), 'tickets')
const URL = 'https://linear.app/acme/issue/ENG-142/archive-old-projects-from-the-sidebar'
let app: ElectronApplication
let page: Page
let userData: string

test.beforeAll(async () => {
  userData = mkdtempSync(join(tmpdir(), 'flow-app-tickets-'))
  // The repository used last comes first.
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ repos: ['/fixture/last-used', '/fixture/older'] }))
  app = await electron.launch({ args: [process.env.FLOW_APP_E2E_APP || root], cwd: root,
    env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '20' } as Record<string, string> })
  await app.evaluate(({ shell, nativeTheme }) => {
    const g = globalThis as unknown as { __opened: string[] }
    g.__opened = []
    shell.openExternal = async (url: string) => {
      g.__opened.push(url)
    }
    nativeTheme.themeSource = 'dark'
  })
  page = await app.firstWindow()
  await page.emulateMedia({ colorScheme: 'dark' })
  await page.setViewportSize({ width: 1100, height: 760 })
  mkdirSync(shots, { recursive: true })
})

test.afterAll(async () => {
  await closeApp(app)
  rmSync(userData, { recursive: true, force: true })
})

const opened = () => app.evaluate(() => (globalThis as unknown as { __opened: string[] }).__opened.splice(0))
const shot = (name: string) => screenshot(page, join(shots, `dark-${name}.png`))

test('New card: the repository used last, no tracker connected, and a description is enough', async () => {
  await page.getByTestId('nav-build').click()
  await page.getByTestId('new').click()
  const dialog = page.getByTestId('new-card')
  await expect(page.getByTestId('repo-value')).toHaveText('last-used')
  await expect(page.getByTestId('base-value')).toHaveText('main')
  // Nothing is made yet, so nothing is said about a branch.
  await expect(page.getByTestId('summary')).toHaveCount(0)
  await expect(page.getByTestId('start')).toBeDisabled()
  await shot('1-new-card-empty')
  // No tracker connected: the ticket list offers to connect one.
  await page.getByTestId('ticket-button').click()
  await expect(page.getByTestId('ticket-option')).toHaveText(['Connect Linear to pick your tickets'])
  await page.getByTestId('ticket-search').press('Escape')
  // A pasted ticket from a source not connected says so in the list.
  await page.getByTestId('ticket-button').click()
  await page.getByTestId('ticket-search').fill('ENG-142')
  await expect(page.getByTestId('ticket-list')).toContainText('Connect Linear to use this ticket.')
  await page.getByTestId('ticket-search').press('Escape')
  await expect(dialog).toBeVisible()
  await dialog.locator('textarea').fill('Make the invoices page show an empty state')
  await expect(page.getByTestId('summary')).toHaveText('New branch make-the-invoices-page-show-an-empty-sta from main')
  await expect(page.getByTestId('branch')).toHaveAttribute('title', /last-used-worktrees\/make-the-invoices-page-show-an-empty-sta\. Click to rename\.$/)
  await expect(page.getByTestId('start')).toBeEnabled()
  await shot('1b-new-card-description')
  // A click outside a dialog with something typed does nothing; Esc keeps what was typed; Cancel throws it away.
  await page.mouse.click(5, 300)
  await expect(dialog).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await page.getByTestId('new').click()
  await expect(dialog.locator('textarea')).toHaveValue('Make the invoices page show an empty state')
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  await page.getByTestId('new').click()
  await expect(dialog.locator('textarea')).toHaveValue('')
  await dialog.getByRole('button', { name: 'Cancel' }).click()
})

test('New card: repositories on this Mac and on GitHub, a pasted link, branches, and an edited branch name', async () => {
  await page.getByTestId('new').click()
  await page.getByTestId('repo-button').click()
  const list = page.getByTestId('repo-list')
  await expect(list.getByTestId('repo-section')).toHaveText([/^Recent/, new RegExp(`^On ${thisMachine}`), /^GitHub/])
  await expect(list.locator(`[data-title="On ${thisMachine}"]`)).toContainText('older')
  await expect(list.locator('[data-title="GitHub"]')).toContainText('acme/web')
  await expect(list.locator('[data-title="GitHub"]')).toContainText('Clones to ~/src/web')
  // Each list shows 8, then all of it when asked.
  const github = list.locator('[data-title="GitHub"]')
  await expect(github.getByTestId('repo-option')).toHaveCount(8)
  await github.getByTestId('repo-show-all').click()
  await expect(github.getByTestId('repo-option')).toHaveCount(11)
  await expect(github.getByTestId('repo-show-all')).toHaveCount(0)
  await expect(page.getByTestId('sso-org')).toHaveText([/^Authorize Flow's GitHub sign-in for globex/])
  await shot('2-repo-picker')
  await page.getByTestId('repo-search').fill('web')
  await expect(list.getByTestId('repo-option')).toHaveCount(1)
  await page.getByTestId('repo-search').press('Enter')
  await expect(page.getByTestId('repo-value')).toHaveText('acme/web')
  await expect(page.getByTestId('repo-button')).toContainText('Clones when you start')
  await expect(page.getByTestId('base-value')).toHaveText('trunk')
  await page.getByTestId('base-button').click()
  await expect(page.getByTestId('base-list').getByTestId('base-option')).toHaveText([/trunk\s*default/, 'next', 'release/4.2'])
  await page.getByTestId('base-search').fill('next')
  await page.getByTestId('base-search').press('Enter')
  await expect(page.getByTestId('base-value')).toHaveText('next')
  // A public repository by its link.
  await page.getByTestId('repo-button').click()
  await page.getByTestId('repo-search').fill('https://github.com/someone/public-thing')
  await expect(list.locator('[data-title="From the link"]')).toContainText('someone/public-thing')
  await shot('3-repo-from-link')
  await page.getByTestId('repo-search').press('Enter')
  await expect(page.getByTestId('repo-value')).toHaveText('someone/public-thing')
  await page.getByTestId('repo-button').click()
  await page.getByTestId('repo-search').fill('someone/missing-repo')
  await expect(list).toContainText(`GitHub has no repository someone/missing-repo that ${thisMachine} can see`)
  await page.getByTestId('repo-search').press('Escape')
  // The branch name is the description's, and can be changed in the summary.
  await page.getByTestId('new-card').locator('textarea').fill('Add dark mode')
  await expect(page.getByTestId('summary')).toHaveText('Clones someone/public-thing, then new branch add-dark-mode from main')
  await expect(page.getByTestId('branch')).toHaveAttribute('title', 'In ~/src/public-thing-worktrees/add-dark-mode. Click to rename.')
  await page.getByTestId('branch').click()
  await page.getByTestId('branch-input').fill('feature/dark')
  await page.getByTestId('branch-input').press('Enter')
  await expect(page.getByTestId('summary')).toContainText('new branch feature/dark from main')
  await expect(page.getByTestId('branch')).toHaveAttribute('title', 'In ~/src/public-thing-worktrees/feature-dark. Click to rename.')
  await shot('4-new-card-summary')
  // Started: flow clones it first, with progress, then plans. The clone is held at 35% until the strip has been
  // read, so a busy Mac can't let it finish first (the stand-in's clone takes under a second).
  await app.evaluate(() => {
    type Create = (req: { github?: string }, onLine: (l: unknown) => void) => Promise<string>
    const g = globalThis as unknown as { __flowFixtures: { createCard: Create; __createCard?: Create }; __cloneGo?: () => void }
    const f = g.__flowFixtures
    f.__createCard = f.createCard.bind(f)
    f.createCard = async (req, onLine) => {
      f.createCard = f.__createCard!
      onLine({ type: 'flow', event: 'clone', repo: req.github, percent: 35, text: 'Receiving objects' })
      await new Promise<void>((go) => (g.__cloneGo = go))
      return f.createCard(req, onLine)
    }
  })
  await page.getByTestId('start').click()
  await expect(page.getByTestId('clone-progress')).toBeVisible()
  // The page reads like the change it becomes (design.md section 24): its name, Planning, and the Next panel saying
  // it in words, with a thin bar. The first message shows as sent.
  await expect(page.getByTestId('change-title')).toBeVisible()
  await expect(page.getByTestId('stepper').locator('[data-step=planning]')).toHaveAttribute('data-status', 'now')
  await expect(page.getByTestId('next').getByTestId('next-says')).toHaveText('Cloning someone/public-thing · 35%. Nothing needed from you.')
  await expect(page.getByTestId('clone-bar')).toHaveAttribute('aria-valuenow', '35')
  await expect(page.getByTestId('user-message').first()).toContainText('Add dark mode')
  await shot('5-cloning')
  await app.evaluate(() => (globalThis as unknown as { __cloneGo: () => void }).__cloneGo())
  await expect(page.locator('[data-testid=turn][data-state=done]').last()).toBeVisible({ timeout: 15000 })
  await page.getByTestId('back').click()
})

test('This Mac connects a source with a pasted key, says as whom, and disconnects', async () => {
  await page.getByTestId('nav-machine').click()
  await page.locator('[data-testid=machine-row][data-machine=local]').getByTestId('machine-name').click()
  const linear = page.locator('[data-testid=connection][data-source=linear]')
  // Accounts fold like every group when all are signed in; open it to reach Linear.
  const accounts = page.locator('[data-testid=check-group][data-group="Accounts"]')
  if ((await accounts.count()) && (await accounts.getAttribute('data-open')) === 'false') await accounts.getByRole('button').first().click()
  await expect(page.getByTestId('connections')).toBeVisible()
  await expect(linear).toHaveAttribute('data-connected', 'false')
  await expect(linear.getByTestId('connection-account')).toHaveText(/^( · )?Not connected\.?$/)
  await linear.getByTestId('connection-connect').click()
  await expect(linear.getByTestId('connection-key')).toHaveAttribute('type', 'password')
  // Where the key lives: that source's own page, from the engine's data.
  await linear.getByTestId('connection-key-link').click()
  await expect.poll(opened).toEqual(['https://linear.app/settings/account/security'])
  await shot('2-this-mac-connect')
  // A key the source turns down: one clear line, still not connected.
  await linear.getByTestId('connection-key').fill('too-short')
  await linear.getByTestId('connection-save').click()
  await expect(linear.getByTestId('connection-error')).toHaveText('That key was not accepted. Copy it again from the key page and paste it here.')
  await expect(linear).toHaveAttribute('data-connected', 'false')
  await shot('3-this-mac-key-refused')
  await linear.getByTestId('connection-key').fill('stand-in-key-0123456789')
  await linear.getByTestId('connection-save').click()
  await expect(linear).toHaveAttribute('data-connected', 'true')
  await expect(linear.getByTestId('connection-account')).toHaveText(/^( · )?Connected as Demo Person\.?$/)
  await expect(linear.getByTestId('connection-error')).toHaveCount(0)
  await expect(page.getByTestId('machine')).not.toContainText('stand-in-key')
  await shot('4-this-mac-connected')
  await linear.getByTestId('connection-disconnect').click()
  await expect(linear).toHaveAttribute('data-connected', 'false')
  await linear.getByTestId('connection-connect').click()
  await linear.getByTestId('connection-key').fill('stand-in-key-0123456789')
  await linear.getByTestId('connection-save').click()
  await expect(linear).toHaveAttribute('data-connected', 'true')
})

test('only https pages on a connected source host open', async () => {
  const tryOpen = (url: string) => page.evaluate((u) => (window as unknown as { flow: { openSourceUrl: (u: string) => Promise<boolean> } }).flow.openSourceUrl(u), url)
  expect(await tryOpen('https://evil.example/linear.app')).toBe(false)
  expect(await tryOpen('http://linear.app/acme')).toBe(false)
  expect(await tryOpen('https://linear.app.evil.example/')).toBe(false)
  expect(await tryOpen(URL)).toBe(true)
  expect(await opened()).toEqual([URL])
})

test('New card lists the tickets assigned to you, and a pasted link; the card starts from the ticket', async () => {
  await page.getByTestId('nav-build').click()
  await page.getByTestId('new').click()
  await page.getByTestId('repo-button').click()
  await page.getByTestId('repo-search').fill('last-used')
  await page.getByTestId('repo-search').press('Enter')
  await page.getByTestId('ticket-button').click()
  const list = page.getByTestId('ticket-list')
  await expect(list.locator('[data-title="Assigned to you"]').getByTestId('ticket-option')).toHaveText([/Show who archived a project.*ENG-150/, /Archive old projects.*ENG-142/])
  await shot('6-ticket-picker')
  await page.getByTestId('ticket-search').fill(URL)
  await expect(list.locator('[data-title="From the link"]')).toContainText('Archive old projects from the sidebar')
  await page.getByTestId('ticket-search').press('Enter')
  const card = page.getByTestId('ticket-card')
  await expect(card).toContainText('ENG-142')
  await expect(card).toContainText('Archive old projects from the sidebar')
  await expect(card.getByTestId('ticket-state')).toHaveText('Todo')
  await expect(card.getByTestId('ticket-description')).toContainText('Projects nobody touches clutter the sidebar.')
  await expect(page.getByTestId('summary')).toHaveText('New branch eng-142-archive-old-projects from main')
  await expect(page.getByTestId('start')).toBeEnabled()
  await shot('7-new-card-ticket')
  await card.getByTestId('ticket-open').click()
  await expect.poll(opened).toEqual([URL])
  await page.getByTestId('start').click()
  await expect(page.getByTestId('change-title')).toHaveText('Archive old projects from the sidebar')
  await expect(page.locator('[data-testid=turn][data-state=done]').last()).toBeVisible({ timeout: 15000 })
  const chip = page.locator('.card-head').getByTestId('ticket-chip')
  await expect(chip).toHaveText('ENG-142')
  await expect(page.locator('.card-head')).toContainText('eng-142-archive-old-projects')
  await shot('8-card-from-ticket')
  await chip.click()
  await expect.poll(opened).toEqual([URL])
  // On the board too, as a chip that only shows (the tile opens the card).
  await page.getByTestId('back').click()
  const tile = page.getByTestId('tile').filter({ hasText: 'Archive old projects from the sidebar' })
  await expect(tile.getByTestId('ticket-chip')).toHaveText('ENG-142')
  await expect(tile.getByTestId('ticket-chip')).not.toHaveAttribute('role', 'link')
  await shot('9-board-ticket-chip')
  // The repository it was made in is now the one used last.
  await page.getByTestId('new').click()
  await expect(page.getByTestId('repo-value')).toHaveText('last-used')
  await page.getByTestId('new-card').getByRole('button', { name: 'Cancel' }).click()
})

test('New card connects a tracker inline', async () => {
  await page.getByTestId('nav-machine').click()
  await page.locator('[data-testid=machine-row][data-machine=local]').getByTestId('machine-name').click()
  await page.locator('[data-testid=connection][data-source=linear]').getByTestId('connection-disconnect').click()
  await page.getByTestId('nav-build').click()
  await page.getByTestId('new').click()
  await page.getByTestId('ticket-button').click()
  await page.getByTestId('ticket-option').filter({ hasText: 'Connect Linear' }).click()
  const key = page.getByTestId('new-card').getByTestId('connection-key')
  await expect(key).toHaveAttribute('placeholder', 'Paste your Linear API key')
  await expect(page.getByTestId('new-card').getByTestId('connection-key-link')).toHaveText('Get a key')
  // Esc goes back to the picker, and the dialog stays.
  await key.press('Escape')
  await expect(page.getByTestId('ticket-button')).toBeVisible()
  await expect(page.getByTestId('new-card')).toBeVisible()
  await page.getByTestId('ticket-button').click()
  await page.getByTestId('ticket-option').filter({ hasText: 'Connect Linear' }).click()
  await key.fill('stand-in-key-0123456789')
  await shot('10-inline-connect')
  await key.press('Enter')
  await expect(key).toHaveCount(0)
  await page.getByTestId('ticket-button').click()
  await expect(page.getByTestId('ticket-option')).toHaveCount(2)
  await page.getByTestId('ticket-search').press('Escape')
  await page.getByTestId('new-card').getByRole('button', { name: 'Cancel' }).click()
})
