// Progress, not half-made lists (design.md "Progress, not machinery"): while a review runs, Behaviour, Decisions and
// How it's built wait for it with one calm state that says what Flow is doing (the Next panel's step and time left), and fill
// in once it is done; the Chat stays usable. A later round keeps the last round's content under one slim
// line. Demo data: FLOW_APP_DEMO_PROGRESS=review holds the reviewing card's `flow review` at the walkthrough step.
// Shots in light and dark.
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeApp } from '../helpers/close-app.mts'
import { screenshot } from '../helpers/screenshot.mts'

const root = join(import.meta.dirname, '..', '..')
const shots = join(process.env.FLOW_APP_SHOTS || join(root, 'test-results', 'shots'), 'run-gate')
let app: ElectronApplication
let page: Page
let userData: string

test.beforeAll(async () => {
  userData = mkdtempSync(join(tmpdir(), 'flow-app-rungate-'))
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ repos: ['/fixture/repo'] }))
  app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root],
    cwd: root,
    env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '4', FLOW_APP_DEMO_PROGRESS: 'review' } as Record<string, string>
  })
  page = await app.firstWindow()
  await page.setViewportSize({ width: 1360, height: 860 })
  await page.evaluate(() => localStorage.clear())
  // The app settles on a board after its first checks; a click before then is lost.
  await expect(page.getByTestId('board')).toBeVisible({ timeout: 15_000 })
  await page.waitForTimeout(1000)
})

test.afterAll(async () => {
  await closeApp(app)
  rmSync(userData, { recursive: true, force: true })
})

async function shot(name: string) {
  mkdirSync(shots, { recursive: true })
  for (const theme of ['light', 'dark'] as const) {
    await app.evaluate(({ nativeTheme }, t) => (nativeTheme.themeSource = t), theme)
    await page.emulateMedia({ colorScheme: theme })
    await page.waitForTimeout(200)
    await screenshot(page, join(shots, `${name}-${theme}.png`))
  }
  await app.evaluate(({ nativeTheme }) => (nativeTheme.themeSource = 'light'))
  await page.emulateMedia({ colorScheme: 'light' })
}

async function openReview(title: string) {
  await page.getByTestId('nav-review').click()
  await page.getByTestId('tile').filter({ hasText: title }).locator('.tile-title').click()
  await expect(page.getByTestId('change-title')).toHaveText(title)
}

/** Moves a demo review card on, as the engine would: `at` is its snapshot, `busy` the command holding it. */
async function setCard(title: string, to: { at?: number; busy?: string | null; endRun?: boolean }) {
  await app.evaluate((_e, [t, o]) => {
    const f = (globalThis as unknown as { __flowFixtures: { cards: Map<string, { name: string; title: string; at: number; busy?: string | null }>; demoProgress: { end: (n: string) => void } } }).__flowFixtures
    const c = [...f.cards.values()].find((x) => x.title === t)!
    if (o.endRun) f.demoProgress.end(c.name)
    if (o.at !== undefined) c.at = o.at
    if (o.busy !== undefined) c.busy = o.busy
  }, [title, to] as const)
}

const gate = () => page.getByTestId('run-gate')
const tab = (id: string) => page.getByTestId(`tab-${id}`)

test('while the review runs, its record tabs say what Flow is doing, and the Chat stays usable', async () => {
  await openReview('Add filters to search')
  // The Next panel's line, and the same step and time left on the tab.
  const line = page.getByTestId('next').getByTestId('progress-line')
  await expect(line).toContainText('3 of 3: write it up (4 of 12 parts)')
  // It opens on Behaviour (design.md section 32, 2026-12-18), which waits for the review under the author's words.
  await expect(tab('read')).toHaveAttribute('aria-current', 'page')
  await expect(tab('pr')).toHaveCount(0)
  await expect(gate()).toContainText('Flow is reviewing the change')
  await expect(gate().getByTestId('run-gate-progress')).toHaveText(/^3 of 3: write it up \(4 of 12 parts\) · (about \d+ min|less than a minute) left$/)
  await expect(gate()).toContainText('This fills in when the review is done. Nothing needed from you.')
  // Behaviour: the PR in its author's words meanwhile, above the wait; no walkthrough or reading banner half made.
  await expect(page.getByTestId('author-words')).toBeVisible()
  expect((await page.getByTestId('author-says').boundingBox())!.y).toBeLessThan((await gate().boundingBox())!.y)
  await expect(page.getByTestId('what-it-does')).toHaveCount(0)
  await expect(page.getByTestId('reading')).toHaveCount(0)
  await shot('1-behaviour-waiting')

  // Findings: no raw candidates to decide, however many the reviews wrote.
  await tab('decisions').click()
  await expect(gate()).toHaveAttribute('data-tab', 'decisions')
  await expect(page.getByTestId('findings')).toHaveCount(0)
  await expect(page.getByText('Not decided')).toHaveCount(0)
  await shot('2-decisions-waiting')

  // How it's built, where the record has it (Evidence's proof is on Behaviour now, 2026-12-18): it waits the same way.
  // A first round has none until the review writes it, so the tab is not there yet.
  if (await tab('built').count()) {
    await tab('built').click()
    await expect(gate()).toHaveAttribute('data-tab', 'built')
    await shot('3-built-waiting')
  }

  // What is not the run's: the chat.
  await tab('conversation').click()
  await expect(gate()).toHaveCount(0)
  await expect(page.getByTestId('chat')).toBeVisible()
})

test('once the review is done, the tabs fill in', async () => {
  await setCard('Add filters to search', { endRun: true, at: 1 })
  await tab('read').click()
  await expect(gate()).toHaveCount(0, { timeout: 10_000 })
  await expect(page.getByTestId('read').getByTestId('behaviour')).toBeVisible({ timeout: 15_000 })
  await tab('decisions').click()
  await expect(gate()).toHaveCount(0)
  await expect(page.getByTestId('findings-list')).toBeVisible()
  await shot('4-decisions-done')
  if (await tab('built').count()) {
    await tab('built').click()
    await expect(gate()).toHaveCount(0)
    await expect(page.getByTestId('run-gate-updating')).toHaveCount(0)
  }
})

test('a later round keeps the last one in view, under one slim line, until it is done', async () => {
  await openReview('Dark mode for the dashboard')
  await setCard('Dark mode for the dashboard', { busy: 'followup' })
  await tab('read').click()
  const updating = page.getByTestId('run-gate-updating')
  await expect(updating).toHaveText('Reviewing the new commits. This updates when it’s done.', { timeout: 10_000 })
  await expect(gate()).toHaveCount(0)
  await expect(page.getByTestId('read').getByTestId('behaviour')).toBeVisible({ timeout: 15_000 })
  await shot('5-round-updating')
  if (await tab('built').count()) {
    await tab('built').click()
    await expect(updating).toBeVisible()
    await expect(gate()).toHaveCount(0)
  }
  await setCard('Dark mode for the dashboard', { busy: null, at: 7 })
  // Done: the page follows the review to its next tab by itself; Behaviour has the round in it, no line.
  await expect(page.getByTestId('next-says')).not.toContainText('Checking the new commits', { timeout: 10_000 })
  await tab('read').click()
  await expect(updating).toHaveCount(0)
  await expect(page.getByTestId('read').getByTestId('behaviour')).toBeVisible({ timeout: 15_000 })
})
