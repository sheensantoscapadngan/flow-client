// Find and search (design.md section 44), on the demo data: ⌘F on a card finds its words on every tab and in every
// chat, closed ones included, and goes there (the tab, the row unfolded, the chat, the words marked); ⌘F anywhere
// else finds on the page; ⌘K lists what the cards say, under In cards, and opens the card at it. Saved to
// docs/ux/search-card-*.png and docs/ux/search-palette-*.png.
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
  userData = mkdtempSync(join(tmpdir(), 'flow-app-search-'))
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ repos: ['/fixture/repo'] }))
  app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root], cwd: root,
    env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '20' } as Record<string, string>
  })
  page = await app.firstWindow()
  await page.setViewportSize({ width: 1440, height: 900 })
})

test.afterAll(async () => {
  await closeApp(app)
  rmSync(userData, { recursive: true, force: true })
})

async function shot(name: string) {
  for (const theme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: theme })
    await app.evaluate(({ nativeTheme }, t) => { nativeTheme.themeSource = t }, theme)
    await page.waitForTimeout(150)
    await screenshot(page, join(shots, `${name}-${theme}.png`))
  }
  await page.emulateMedia({ colorScheme: 'light' })
  await app.evaluate(({ nativeTheme }) => { nativeTheme.themeSource = 'light' })
}

const bar = () => page.getByTestId('find-bar')
const field = () => page.getByTestId('find-input')
const hits = () => page.getByTestId('find-hit')

async function openCard(title: string) {
  await page.getByTestId('nav-build').click()
  await page.getByTestId('tile').filter({ hasText: title }).locator('.tile-title').click()
  await expect(page.getByTestId('head-row')).toBeVisible()
}

/** The words marked as the one gone to, and whether they are in the window's sight. */
const current = () => page.evaluate(() => {
  const h = (CSS as unknown as { highlights: Map<string, Set<Range>> }).highlights.get('flow-find-current')
  const r = h ? [...h][0] : null
  if (!r) return null
  const box = r.getBoundingClientRect()
  return { text: r.toString().toLowerCase(), seen: box.height > 0 && box.top >= 0 && box.bottom <= innerHeight }
})

test('⌘F on a card finds a folded row on another tab and a closed chat, and goes to each', async () => {
  await openCard('Export members as CSV')
  await page.getByTestId('tab-decisions').click()
  await expect(page.getByTestId('tab-decisions')).toHaveAttribute('aria-current', 'page')

  // The bar opens at once, on the card, the keyboard in it.
  const t0 = Date.now()
  await page.keyboard.press('ControlOrMeta+f')
  await expect(bar()).toBeVisible()
  expect(Date.now() - t0).toBeLessThan(1_000)
  await expect(bar()).toHaveAttribute('data-mode', 'card')
  await expect(field()).toBeFocused()

  // A behaviour's "now", only shown with its row open, on Behaviour while Decisions is shown.
  await page.keyboard.type('the file is deleted')
  const row = page.locator('[data-testid=find-hit][data-tab=behaviour]').first()
  await expect(row).toBeVisible()
  await expect(page.locator('[data-testid=find-group][data-group=Behaviour]')).toBeVisible()
  await expect(page.getByTestId('find-count')).toHaveText(/\d+ match/)
  await row.click()
  await expect(page.getByTestId('tab-behaviour')).toHaveAttribute('aria-current', 'page')
  await expect.poll(current).toEqual({ text: 'the file is deleted', seen: true })
  await expect(page.getByTestId('find-count')).toHaveText(/^1 of \d+$/)

  // The words of a closed chat: listed under it, and going there opens it at the turn.
  await field().fill('members table')
  const said = page.locator('[data-testid=find-group][data-group="Chat · Column order in the file (closed)"]')
  await expect(said).toBeVisible()
  await shot('search-card')
  await said.getByTestId('find-hit').first().click()
  await expect(page.getByTestId('tab-conversation')).toHaveAttribute('aria-current', 'page')
  await expect(page.getByTestId('chat')).toContainText('Name, email, then joined')
  await expect.poll(current).toEqual({ text: 'members table', seen: true })

  // Enter goes on to the next, Shift+Enter back; nothing found says so; Esc closes and the marks go.
  await field().fill('export')
  await expect(hits().first()).toBeVisible()
  await field().press('Enter')
  await expect(page.getByTestId('find-count')).toHaveText(/^1 of \d+$/)
  await field().press('Enter')
  await expect(page.getByTestId('find-count')).toHaveText(/^2 of \d+$/)
  await field().press('Shift+Enter')
  await expect(page.getByTestId('find-count')).toHaveText(/^1 of \d+$/)
  await field().fill('zzzz nothing')
  await expect(page.getByTestId('find-empty')).toHaveText('Nothing on this card says “zzzz nothing”')
  await page.keyboard.press('Escape')
  // A test's pane the search opened on Behaviour closes first, then the bar.
  if (await bar().count()) await page.keyboard.press('Escape')
  await expect(bar()).toHaveCount(0)
  await expect(page.getByTestId('head-row')).toBeVisible()
  expect(await current()).toBeNull()
})

test('⌘F on the board finds on the page', async () => {
  await page.getByTestId('nav-build').click()
  await page.keyboard.press('ControlOrMeta+f')
  await expect(bar()).toHaveAttribute('data-mode', 'page')
  await expect(field()).toBeFocused()
  await page.keyboard.type('members')
  // The tile's title, counted once: the bar's own field is not part of the page.
  const tiles = await page.getByTestId('tile').filter({ hasText: /members/i }).count()
  await expect(page.getByTestId('find-count')).toHaveText(/^[1-9]\d* match(es)?$/)
  expect(Number((await page.getByTestId('find-count').textContent())!.split(' ')[0])).toBeGreaterThanOrEqual(tiles)
  // Typing stays in the field while the page is searched.
  await page.keyboard.type(' as')
  await expect(field()).toHaveValue('members as')
  await expect(field()).toBeFocused()
  await field().press('Enter')
  await expect(page.getByTestId('find-count')).toHaveText(/^1 of [1-9]\d*$/)
  await expect.poll(current).toEqual({ text: 'members as', seen: true })
  await expect(field()).toBeFocused()
  await field().fill('zzzz nothing')
  await expect(page.getByTestId('find-count')).toHaveText('No matches')
  await page.keyboard.press('Escape')
  await expect(bar()).toHaveCount(0)
  expect(await current()).toBeNull()
})

test('⌘K lists what the cards say under In cards and opens the card there', async () => {
  await page.getByTestId('nav-build').click()
  await page.keyboard.press('ControlOrMeta+k')
  await expect(page.getByTestId('palette')).toBeVisible()
  await page.getByTestId('palette-input').fill('members table')
  // Nothing else matches: In cards answers after a moment, and nothing says "Nothing matches" meanwhile.
  const hit = page.getByTestId('palette-hit').filter({ hasText: 'Column order in the file' }).first()
  await expect(hit).toBeVisible()
  await expect(page.getByTestId('palette-empty')).toHaveCount(0)
  await expect(hit).toContainText('Export members as CSV')
  await expect(page.getByTestId('palette')).toContainText('In cards')
  await shot('search-palette')
  await hit.click()
  await expect(page.getByTestId('palette')).toHaveCount(0)
  await expect(page.getByRole('heading', { level: 1, name: 'Export members as CSV' })).toBeVisible()
  await expect(page.getByTestId('tab-conversation')).toHaveAttribute('aria-current', 'page')
  await expect(page.getByTestId('chat')).toContainText('Name, email, then joined')
  await expect(bar()).toHaveAttribute('data-mode', 'card')
  await expect(field()).toHaveValue('members table')
  await expect.poll(current).toEqual({ text: 'members table', seen: true })
  await page.keyboard.press('Escape')
  await expect(bar()).toHaveCount(0)

  // The keys are in ⌘K's list.
  await page.keyboard.press('ControlOrMeta+k')
  await page.getByTestId('palette-input').fill('keys')
  await expect(page.getByTestId('palette-item').filter({ hasText: 'Find on this change or review, or on the page' })).toBeVisible()
  await expect(page.getByTestId('palette-item').filter({ hasText: 'Search inside every change and review' })).toBeVisible()
  await page.keyboard.press('Escape')
})
