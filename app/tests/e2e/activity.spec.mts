// Instant feedback (design.md section 30, "Always alive" and "Clicks answer at once"): while a step runs, the card's
// collapsed progress has the step's running clock and one live line with the latest thing its agents did and how long
// ago, with a dot that pulses per new action; open, the last actions newest first and each review's own latest action,
// never raw output; an older engine shows what it showed before; and a click answers at once, says it is still
// starting past 15 s, and that it didn't start past a minute, with Try again.
//
// Deterministic: the demo (FLOW_APP_DEMO_PROGRESS=activity) counts every time from FLOW_APP_DEMO_NOW, and the window's
// clock is fixed there (Playwright's clock.setFixedTime), so every age and clock reads exactly; a test moves the clock
// and the line follows within its one-second tick. Views go to docs/ux/progress-live-*.png in light and dark.
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeApp } from '../helpers/close-app.mts'

const root = join(import.meta.dirname, '..', '..')
const shots = join(root, 'docs', 'ux')
// A fixed moment for the demo's times and the window's clock.
const T = Date.UTC(2026, 11, 18, 10, 0, 0)

async function launch(env: Record<string, string>) {
  const userData = mkdtempSync(join(tmpdir(), 'flow-app-activity-'))
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ repos: ['/fixture/repo'] }))
  const app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root],
    cwd: root,
    env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '20',
      FLOW_APP_DEMO_NOW: String(T), ...env } as Record<string, string>
  })
  const page = await app.firstWindow()
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1280, 820))
  await page.setViewportSize({ width: 1280, height: 820 })
  await page.evaluate(() => localStorage.clear())
  await page.clock.setFixedTime(T)
  mkdirSync(shots, { recursive: true })
  return { app, page, userData }
}

async function shot(app: ElectronApplication, page: Page, name: string) {
  for (const theme of ['light', 'dark'] as const) {
    await app.evaluate(({ nativeTheme }, t) => (nativeTheme.themeSource = t), theme)
    await page.emulateMedia({ colorScheme: theme })
    await page.waitForTimeout(250)
    const png = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].capturePage()).toPNG().toString('base64'))
    writeFileSync(join(shots, `progress-${name}-${theme}.png`), Buffer.from(png, 'base64'))
  }
  await app.evaluate(({ nativeTheme }) => (nativeTheme.themeSource = 'light'))
  await page.emulateMedia({ colorScheme: 'light' })
}

// An internal name, which the person never sees: T2, R4, F3, B1, DC1, review-3.
const ID = /\b(?:[A-Z]{1,3}\d+|review-\d+)\b/
const tile = (page: Page, title: string) => page.getByTestId('tile').filter({ hasText: title })
/** The window's clock `s` seconds after T. */
const at = (page: Page, s: number) => page.clock.setFixedTime(T + s * 1000)
/** An action the engine writes for the card, `ago` seconds before T (negative: after). */
const act = (app: ElectronApplication, card: string, a: { text: string; kind?: string; open?: boolean; ago?: number }) =>
  app.evaluate((_e, [c, x]) => (globalThis as unknown as { flowDemoAct: (card: string, a: unknown) => void }).flowDemoAct(c as string, x), [card, a] as const)
/** How many times the card's light progress route was asked (src/main/fixtures.ts progress). */
const asked = (app: ElectronApplication, card: string) =>
  app.evaluate((_e, c) => ((globalThis as unknown as { flowProgressAsked?: Record<string, number> }).flowProgressAsked ?? {})[c] ?? 0, card)

test.describe('a running step that is always alive', () => {
  let app: ElectronApplication
  let page: Page
  let userData: string
  test.beforeAll(async () => {
    ({ app, page, userData } = await launch({ FLOW_APP_DEMO_PROGRESS: 'activity' }))
  })
  test.afterAll(async () => {
    await closeApp(app)
    rmSync(userData, { recursive: true, force: true })
  })

  test('collapsed: the step with its clock ticking, one line with the latest action and its age, ticking', async () => {
    await tile(page, 'Rate limit the login endpoint').click()
    const p = page.getByTestId('progress')
    await expect(p.getByTestId('progress-line')).toHaveText(/^1 of 5: build it · about .+ left$/)
    await expect(p.getByTestId('progress-clock')).toHaveText('4:12')
    const now = p.getByTestId('progress-now')
    await expect(now).toHaveText('Running the tests · 12 s ago')
    // Nothing raw on the card.
    await expect(p.getByTestId('progress-output')).toHaveCount(0)
    await expect(p.getByTestId('progress-output-toggle')).toHaveCount(0)
    await shot(app, page, 'live')
    // A second later both move on by themselves.
    await at(page, 1)
    await expect(p.getByTestId('progress-clock')).toHaveText('4:13')
    await expect(now).toHaveText('Running the tests · 13 s ago')
  })

  test('a new action shows within a second, the dot pulsing once for it; one still going says for how long', async () => {
    const p = page.getByTestId('progress')
    const dot = p.getByTestId('live-dot')
    const before = await dot.getAttribute('data-at')
    await act(app, 'login-rate-limit', { text: 'Editing login.ts', kind: 'edit', ago: -1 })
    await expect(p.getByTestId('progress-now')).toHaveText('Editing login.ts · just now')
    // The ring that goes out is keyed on the action: a new one replays it.
    await expect(dot).not.toHaveAttribute('data-at', before!)
    await expect(dot.locator('.live-ring')).toHaveCount(1)
    await act(app, 'login-rate-limit', { text: 'Running the tests', kind: 'run', open: true, ago: -1 })
    await at(page, 126)
    await expect(p.getByTestId('progress-now')).toHaveText('Running the tests · for 2 min')
    await expect(p.getByTestId('progress-now')).toHaveAttribute('data-open', '')
    await expect(p.getByTestId('progress-clock')).toHaveText('6:18')
  })

  test('the card asks for its progress alone every second while it runs, and not on a card where nothing runs', async () => {
    const first = await asked(app, 'login-rate-limit')
    await expect.poll(() => asked(app, 'login-rate-limit'), { timeout: 10_000 }).toBeGreaterThanOrEqual(first + 3)
    await page.getByTestId('back').click()
    await tile(page, 'Export members as CSV').click()
    await expect(page.getByTestId('next')).toBeVisible()
    expect(await asked(app, 'members-csv')).toBe(0)
    await page.getByTestId('back').click()
  })

  test('open: the steps, then the last actions newest first with their ages, in plain words', async () => {
    await at(page, 0)
    await tile(page, 'Rate limit the login endpoint').click()
    const p = page.getByTestId('progress')
    await p.getByTestId('progress-line').click()
    const acts = p.getByTestId('progress-action')
    await expect(acts.first()).toHaveText(/^Running the tests\s*(for \d+ s|just now)$/)
    await expect(acts.nth(1)).toHaveText(/^Editing login\.ts\s*(just now|\d+ s ago)$/)
    await expect(acts.nth(2)).toHaveText(/^Running the tests\s*12 s ago$/)
    await expect(acts.nth(3)).toHaveText(/^Editing rate-limit\.ts\s*1 min ago$/)
    await expect(acts).toHaveCount(7)
    await expect(p.getByTestId('progress-output')).toHaveCount(0)
    await expect(p.getByTestId('progress-last-output')).toHaveCount(0)
    await shot(app, page, 'live-open')
    await page.getByTestId('back').click()
  })

  test('a reviews step: each review under way says its own latest action', async () => {
    await page.getByTestId('nav-review').click()
    await tile(page, 'Add filters to search').click()
    const p = page.getByTestId('progress')
    await expect(p.getByTestId('progress-now')).toHaveText('Reading the tests · just now')
    await p.getByTestId('progress-line').click()
    const lanes = p.getByTestId('progress-inside-item')
    await expect(lanes).toHaveCount(10)
    await expect(lanes.nth(4).getByTestId('progress-inside-doing')).toHaveText('Searching the code · 12 s ago')
    await expect(lanes.nth(5).getByTestId('progress-inside-doing')).toHaveText('Reading the tests · just now')
    // Done and waiting ones have none.
    await expect(lanes.nth(0).getByTestId('progress-inside-doing')).toHaveCount(0)
    await expect(lanes.nth(9).getByTestId('progress-inside-doing')).toHaveCount(0)
    expect(await p.innerText()).not.toMatch(ID)
    await shot(app, page, 'live-reviews')
    await page.getByTestId('back').click()
  })
})

test.describe('an older engine', () => {
  let app: ElectronApplication
  let page: Page
  let userData: string
  test.beforeAll(async () => {
    ({ app, page, userData } = await launch({ FLOW_APP_DEMO_PROGRESS: 'activity', FLOW_APP_DEMO_OLD_ENGINE: '1', FLOW_APP_DEMO_NO_PROGRESS_ROUTE: '1' }))
  })
  test.afterAll(async () => {
    await closeApp(app)
    rmSync(userData, { recursive: true, force: true })
  })

  test('without the actions or the light route: the line and clock as before, no live line, never raw output', async () => {
    await tile(page, 'Rate limit the login endpoint').click()
    const p = page.getByTestId('progress')
    await expect(p.getByTestId('progress-line')).toHaveText(/^1 of 5: build it · about .+ left$/)
    await expect(p.getByTestId('progress-clock')).toHaveText('4:12')
    await expect(p.getByTestId('progress-now')).toHaveCount(0)
    await p.getByTestId('progress-line').click()
    await expect(p.getByTestId('progress-actions')).toHaveCount(0)
    await expect(p.getByTestId('progress-output')).toHaveCount(0)
    await expect(p.getByTestId('progress-last-output')).toHaveText('Last output 12 s ago')
    // The route is missing: asked once, then the card's status poll stands.
    await expect.poll(() => asked(app, 'login-rate-limit')).toBe(1)
    await at(page, 3)
    await expect(p.getByTestId('progress-clock')).toHaveText('4:15')
    expect(await asked(app, 'login-rate-limit')).toBe(1)
  })
})

test.describe('a click that answers at once', () => {
  let app: ElectronApplication
  let page: Page
  let userData: string
  test.beforeAll(async () => {
    // The engine takes Send plan for review and never starts it.
    ({ app, page, userData } = await launch({ FLOW_APP_DEMO_PROGRESS: 'activity', FLOW_APP_DEMO_SLOW_START: 'approve' }))
  })
  test.afterAll(async () => {
    await closeApp(app)
    rmSync(userData, { recursive: true, force: true })
  })

  test('a spinner and its own line at once; still starting past 15 s; didn’t start past a minute, with Try again', async () => {
    await tile(page, 'Add retries to webhook delivery').click()
    const next = page.getByTestId('next')
    const says = next.getByTestId('next-says')
    const primary = next.getByTestId('primary')
    await expect(primary).toHaveText(/^Approve plan/)
    await primary.click()
    // Under way from the click (design.md section 43): the panel says what was asked for, and its own line spins.
    await expect(says).toHaveText('Reviewing the plan. Nothing needed from you.')
    await expect(primary).toHaveCount(0)
    const line = next.getByTestId('starting-line')
    await expect(line).toHaveAttribute('data-phase', 'starting')
    await expect(line.locator('svg.animate-spin')).toHaveCount(1)
    await expect(line.getByTestId('starting-words')).toHaveText('Starting the plan review…')
    await at(page, 4)
    await expect(line).toContainText('0:04')
    await at(page, 16)
    await expect(line).toHaveAttribute('data-phase', 'slow')
    await expect(line.getByTestId('starting-words')).toHaveText('Still starting the plan review · Flow hasn’t picked it up yet')
    await expect(says).toHaveText('Reviewing the plan. Nothing needed from you.')
    await shot(app, page, 'starting-slow')
    // A minute passes: the window's clock, and the timers that give up on the start with it.
    await at(page, 61)
    await page.clock.fastForward(60_000)
    await expect(line).toHaveAttribute('data-phase', 'late')
    await expect(line.getByTestId('starting-words')).toHaveText('The plan review didn’t start within a minute.')
    // Nothing is under way any more: the panel offers its button again, and Try again presses it once more.
    await expect(says).not.toHaveText(/Reviewing the plan/)
    await expect(primary).toHaveText(/^Approve plan/)
    await expect(primary).toBeEnabled()
    await shot(app, page, 'starting-late')
    await line.getByTestId('starting-retry').click()
    await expect(next.getByTestId('starting-line')).toHaveAttribute('data-phase', 'starting')
    await expect(says).toHaveText('Reviewing the plan. Nothing needed from you.')
  })
})

test.describe('never an id in the progress', () => {
  let app: ElectronApplication
  let page: Page
  let userData: string
  test.beforeAll(async () => {
    ({ app, page, userData } = await launch({ FLOW_APP_DEMO_PROGRESS: 'testing' }))
  })
  test.afterAll(async () => {
    await closeApp(app)
    rmSync(userData, { recursive: true, force: true })
  })

  test('a test pass whose engine sent a scenario without its name, and a reviews step: names or plain words only', async () => {
    await tile(page, 'Rate limit the login endpoint').click()
    const p = page.getByTestId('progress')
    await p.getByTestId('progress-line').click()
    const items = p.getByTestId('progress-inside-item')
    await expect(items).toHaveCount(4)
    // T2 came without a name: the card's own title for it, else "A test".
    await expect(items.nth(1)).toHaveText(/^(A test|\S.*)\s*failed$/)
    for (const t of [await p.innerText(), await page.getByTestId('next').innerText()]) expect(t).not.toMatch(ID)
    await page.getByTestId('back').click()
  })
})

