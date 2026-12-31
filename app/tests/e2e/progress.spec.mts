// Progress for everything that takes time (lib/flowprogress.py, shared/progress.ts): a thin bar and one line under a
// card's stage dots that moves step by step with the time left, the same bar along a board tile's bottom edge, the
// sidebar's count of cards working, the Dock's bar, final checks' steps in the Next panel once Open the pull request
// starts them, and a change that has gone quiet (stalled, with the panel's one Stop), run far past its usual time
// (late, said beside that Stop) or lost its command (stopped, with Try again); and the home server's own long work: a
// PR's glance, Start review from the inbox, and starting a card's app. Demo data: FLOW_APP_DEMO_PROGRESS=1 (the
// building card runs through its steps, Finish takes its three, and starts and glances take a few seconds), "stalled"
// and "late". Views go to
// docs/ux/progress-*.png in light and dark.
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeApp } from '../helpers/close-app.mts'

const root = join(import.meta.dirname, '..', '..')
const shots = join(root, 'docs', 'ux')

async function launch(env: Record<string, string>) {
  const userData = mkdtempSync(join(tmpdir(), 'flow-app-progress-'))
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ repos: ['/fixture/repo'] }))
  const app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root],
    cwd: root,
    env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '20', ...env } as Record<string, string>
  })
  const page = await app.firstWindow()
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1280, 820))
  await page.setViewportSize({ width: 1280, height: 820 })
  await page.evaluate(() => localStorage.clear())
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

const tile = (page: Page, title: string) => page.getByTestId('tile').filter({ hasText: title })

test.describe('progress that moves', () => {
  let app: ElectronApplication
  let page: Page
  let userData: string
  test.beforeAll(async () => {
    ({ app, page, userData } = await launch({ FLOW_APP_DEMO_PROGRESS: '1', FLOW_APP_DEMO_STEP_MS: '6000' }))
  })
  test.afterAll(async () => {
    await closeApp(app)
    rmSync(userData, { recursive: true, force: true })
  })

  test('the board: a bar along the working card’s bottom edge, time left on hover, and the sidebar’s count', async () => {
    const t = tile(page, 'Rate limit the login endpoint')
    await expect(t.getByTestId('tile-progress')).toBeVisible()
    await expect(t.getByTestId('tile-progress')).toHaveAttribute('title', /^Building · \d of 5: .+ · (about \d+ min left|less than a minute left|longer than usual)$/)
    await expect(tile(page, 'Export members as CSV').getByTestId('tile-progress')).toHaveCount(0)
    // The sidebar marks the cards that run, as their tiles do: the review being read runs too, though it writes no
    // progress here (shared/running.ts runsNow).
    await expect(page.getByTestId('nav-build').getByTestId('nav-working')).toHaveText('1')
    await expect(page.getByTestId('nav-review').getByTestId('nav-working')).toHaveText('1')
    // The Dock's bar is set to the furthest-along running command.
    await expect.poll(() => app.evaluate(() => (globalThis as { flowDockProgress?: number }).flowDockProgress ?? -2)).toBeGreaterThan(0)
    // The bar fills as it goes: a shot once it is a fair way along.
    await expect.poll(async () => Number(await t.getByTestId('tile-progress-bar').getAttribute('aria-valuenow')), { timeout: 15_000 }).toBeGreaterThan(30)
    await shot(app, page, 'tile')
  })

  test('the card: a thin bar and one line under the stage dots that moves step by step', async () => {
    await tile(page, 'Rate limit the login endpoint').click()
    const p = page.getByTestId('progress')
    await expect(p).toBeVisible()
    const line = p.getByTestId('progress-line')
    // The sentence says it is building; the line under it, the step and roughly how long is left, without saying
    // "Building" again (QA fresh P14).
    await expect(page.getByTestId('next-says')).toHaveText('Building. Nothing needed from you.')
    await expect(line).toHaveText(/^\d of 5: .+ · (about \d+ min left|less than a minute left|longer than usual)$/)
    const first = Number(await p.getAttribute('data-step'))
    // It moves on by itself with the stand-in, a step every few seconds.
    await expect.poll(async () => Number(await p.getAttribute('data-step')), { timeout: 15_000 }).toBeGreaterThan(first)
    await expect.poll(async () => Number(await p.getAttribute('data-step')), { timeout: 15_000 }).toBeGreaterThanOrEqual(3)
    // Inside the reviews and the test pass, what is happening in plain words, in place of a bare count.
    await expect(line).toHaveText(/^[345] of 5: (review it · (\d+ of 10 reviews done · .+ still running|all 10 reviews done)|fix what the reviews found|try it end to end · (setting up the app and its data|trying “.+” \(\d of 4\).*)) · /)
    const bar = p.getByTestId('progress-bar')
    expect(Number(await bar.getAttribute('aria-valuenow'))).toBeGreaterThanOrEqual(40)
    await shot(app, page, 'header')
    // Under it, one live line: the latest thing its agents did and how long ago; the step's clock beside the line.
    await expect(p.getByTestId('progress-now')).toHaveText(/^.+ · (just now|\d+ s ago)$/)
    await expect(p.getByTestId('progress-clock')).toHaveText(/^\d+:\d\d$/)
    // The line opens to the steps, each done one with how long it took, and the last actions in plain words.
    await line.click()
    const steps = p.getByTestId('progress-step')
    await expect(steps).toHaveCount(5)
    await expect(steps.first()).toHaveAttribute('data-state', 'done')
    await expect(steps.first()).toContainText(/Build it\s*\d+ s$/)
    await expect(p.locator('[data-testid="progress-step"][data-state="current"]')).toContainText('so far')
    await expect(p.getByTestId('progress-action').first()).toHaveText(/^\S.+(just now|\d+ s ago)$/)
    // Never the raw output.
    await expect(p.getByTestId('progress-output')).toHaveCount(0)
    await expect(p.getByTestId('progress-output-toggle')).toHaveCount(0)
    await shot(app, page, 'steps')
    await page.getByTestId('back').click().catch(() => page.keyboard.press('Escape'))
  })

  test('Open the pull request runs final checks with their steps in the Next panel, never a bare spinner, and the change finishes after them', async () => {
    await page.getByTestId('nav-build').click()
    await tile(page, 'Export members as CSV').click()
    const next = page.getByTestId('next')
    await expect(next.getByTestId('primary')).toHaveText('Open the pull request')
    await next.getByTestId('primary').click()
    // The demo card has behaviours not read yet: the PR opens all the same, with no question (design.md section 28).
    await expect(page.getByTestId('confirm-unread')).toHaveCount(0)
    // Running: nothing to press but Stop, and the steps on the panel's line (design.md section 24).
    await expect(next).toHaveAttribute('data-state', 'running', { timeout: 5000 })
    await expect(next.getByTestId('primary')).toHaveCount(0)
    await expect(next.locator('svg.animate-spin')).toHaveCount(0)
    await expect(page.getByTestId('progress-line')).toHaveText(/^1 of 3: run the tests again/)
    await shot(app, page, 'finish')
    await expect(page.getByTestId('progress-line')).toHaveText(/^2 of 3: check what changed/, { timeout: 10_000 })
    await expect(page.getByTestId('progress')).toHaveCount(0, { timeout: 20_000 })
  })

  test('Send plan for review shows its steps in place of the button, so it never starts twice, then the change builds', async () => {
    await page.getByTestId('nav-build').click()
    await tile(page, 'Add retries to webhook delivery').click()
    const next = page.getByTestId('next')
    await expect(next.getByTestId('primary')).toHaveText(/^Send plan for review/)
    await next.getByTestId('primary').click()
    // Running: no button to send it again, only Stop, and approve's steps with the time left.
    await expect(next).toHaveAttribute('data-state', 'running', { timeout: 5000 })
    await expect(next.getByTestId('next-says')).toHaveText('Reviewing the plan. Nothing needed from you.')
    await expect(next.getByTestId('primary')).toHaveCount(0)
    await expect(next.getByTestId('stop-run')).toHaveCount(1)
    await expect(page.getByTestId('progress-line')).toHaveText(/^1 of 2: tidy the plan's wording · (about \d+ min left|less than a minute left|longer than usual)$/)
    await shot(app, page, 'approve')
    await expect(page.getByTestId('progress-line')).toHaveText(/^2 of 2: review the plan · /, { timeout: 15_000 })
    // Approved, it goes on to build, as `flow approve` goes on to the run.
    await expect(next.getByTestId('next-says')).toHaveText(/^Building/, { timeout: 20_000 })
  })
})

// A build lists only the steps its review lanes make it run (lib/flowprogress.py steps_for): the card draws the list
// the engine sends, so four steps are four rows, counted and filled as four.
for (const [mode, labels] of [
  ['quick', ['Build it', 'Review it', 'Fix what the reviews found', 'Try it end to end']],
  ['simple', ['Build it', 'Check it is as simple as it can be', 'Fix what the reviews found', 'Try it end to end']]
] as const) {
  test(`a build whose lanes leave a step out (${mode}) shows four steps, none skipped, from 1 of 4 to 4 of 4`, async () => {
    const { app, page, userData } = await launch({ FLOW_APP_DEMO_PROGRESS: mode, FLOW_APP_DEMO_STEP_MS: '8000' })
    try {
      const t = tile(page, 'Rate limit the login endpoint')
      await expect(t.getByTestId('tile-progress')).toHaveAttribute('title', /^Building · \d of 4: /)
      await t.click()
      const p = page.getByTestId('progress')
      const line = p.getByTestId('progress-line')
      await expect(line).toHaveText(/^1 of 4: build it · (about \d+ min left|less than a minute left)$/)
      await line.click()
      const steps = p.getByTestId('progress-step')
      await expect(steps).toHaveCount(4)
      for (const [i, label] of labels.entries()) await expect(steps.nth(i)).toContainText(label)
      // A step left out is no row at all: nothing says Skipped, and no reason is given for it.
      await expect(p.locator('[data-testid="progress-step"][data-state="skipped"]')).toHaveCount(0)
      await expect(p.getByTestId('progress-skipped-why')).toHaveCount(0)
      await expect(p.getByTestId('progress-steps')).not.toContainText('Skipped')
      await shot(app, page, `four-steps-${mode}`)
      // It moves through its four steps, and the bar fills by quarters: the last step is its last quarter (a
      // finished build's bar is full: unit/progress.test.ts).
      const bar = async () => Number(await p.getByTestId('progress-bar').getAttribute('aria-valuenow'))
      await expect(line).toHaveText(/^2 of 4: /, { timeout: 15_000 })
      expect(await bar()).toBeGreaterThanOrEqual(25)
      expect(await bar()).toBeLessThan(50)
      await expect(p).toHaveAttribute('data-step', '4', { timeout: 30_000 })
      await expect(line).toHaveText(/^4 of 4: try it end to end/)
      await expect(steps).toHaveCount(4)
      expect(await bar()).toBeGreaterThanOrEqual(75)
    } finally {
      await closeApp(app)
      rmSync(userData, { recursive: true, force: true })
    }
  })
}

test.describe('progress that went quiet', () => {
  let app: ElectronApplication
  let page: Page
  let userData: string
  test.beforeAll(async () => {
    ({ app, page, userData } = await launch({ FLOW_APP_DEMO_PROGRESS: 'stalled' }))
  })
  test.afterAll(async () => {
    await closeApp(app)
    rmSync(userData, { recursive: true, force: true })
  })

  test('stalled: nothing done for minutes while it runs names the last action and since when, amber, with the one Stop', async () => {
    await expect(tile(page, 'Rate limit the login endpoint').getByTestId('tile-progress')).toHaveAttribute('data-state', 'stalled')
    await tile(page, 'Rate limit the login endpoint').click()
    const p = page.getByTestId('progress')
    await expect(p).toHaveAttribute('data-state', 'stalled')
    await expect(p.getByTestId('progress-line')).toHaveText('3 of 5: review it · 4 of 10 reviews done · impact and robustness still running')
    await expect(p.getByTestId('progress-now')).toHaveText('Nothing new for 6 min · last: Reading the tests')
    await expect(p.getByTestId('progress-now')).toHaveAttribute('data-state', 'stalled')
    // One Stop, the Next panel's (QA L7): none on the line beside it.
    const stop = page.getByTestId('next').getByTestId('stop-run')
    await expect(stop).toHaveCount(1)
    await expect(page.getByTestId('progress-stop')).toHaveCount(0)
    await p.getByTestId('progress-line').click()
    await expect(p.getByTestId('progress-why')).toContainText('still running')
    // The reviews step lists each review with how it stands.
    const lanes = p.getByTestId('progress-inside-item')
    await expect(lanes).toHaveCount(10)
    await expect(lanes.first()).toHaveText(/^Bugs\s*done in \d+ min$/)
    await expect(lanes.nth(4)).toHaveText(/^Impact\s*running, \d+ min so far\s*Searching the code · 6 min ago$/)
    await expect(lanes.nth(9)).toHaveText(/^Integrations\s*waiting$/)
    await shot(app, page, 'stalled')
    await stop.click()
    await expect(page.getByTestId('confirm-stop').or(page.getByRole('dialog'))).toBeVisible()
    await page.keyboard.press('Escape')
  })

  test('stopped: a command whose process is gone says it stopped, with Try again', async () => {
    await page.getByTestId('nav-build').click()
    await tile(page, 'Export members as CSV').click()
    const next = page.getByTestId('next')
    await expect(next).toHaveAttribute('data-state', 'stopped')
    await expect(next.getByTestId('next-says')).toHaveText('Final checks stopped before finishing.')
    await expect(next.getByTestId('primary')).toHaveText('Try again')
    await expect(page.getByTestId('stop-run')).toHaveCount(0)
    await shot(app, page, 'stopped')
  })
})

test.describe('a step far past its usual time', () => {
  let app: ElectronApplication
  let page: Page
  let userData: string
  test.beforeAll(async () => {
    ({ app, page, userData } = await launch({ FLOW_APP_DEMO_PROGRESS: 'late' }))
  })
  test.afterAll(async () => {
    await closeApp(app)
    rmSync(userData, { recursive: true, force: true })
  })

  test('late: the card says it is much longer than usual, and what usual is, beside the one Stop; nothing stops it', async () => {
    await tile(page, 'Rate limit the login endpoint').click()
    const p = page.getByTestId('progress')
    await expect(p).toHaveAttribute('data-state', 'running')
    await expect(p.getByTestId('progress-line')).toHaveText('3 of 5: review it · 4 of 10 reviews done · impact and robustness still running · much longer than usual')
    await expect(p.getByTestId('progress-late')).toHaveText('Still running, much longer than usual (usually about 10 min). You can let it finish or stop it.')
    const stop = page.getByTestId('next').getByTestId('stop-run')
    await expect(stop).toHaveCount(1)
    await expect(page.getByTestId('progress-stop')).toHaveCount(0)
    await p.getByTestId('progress-line').click()
    const lanes = p.getByTestId('progress-inside-item')
    await expect(lanes.nth(4)).toHaveText(/^Impact\s*running, 4 h 35 min so far · usually about 10 min/)
    await expect(lanes.first()).toHaveText(/^Bugs\s*done in \d+ min$/)
    await shot(app, page, 'late')
    await stop.click()
    await expect(page.getByTestId('confirm-stop').or(page.getByRole('dialog'))).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(p.getByTestId('progress-late')).toBeVisible()
  })
})

test.describe('a follow-up round on a review card', () => {
  let app: ElectronApplication
  let page: Page
  let userData: string
  test.beforeAll(async () => {
    ({ app, page, userData } = await launch({ FLOW_APP_DEMO_PROGRESS: 'round' }))
  })
  test.afterAll(async () => {
    await closeApp(app)
    rmSync(userData, { recursive: true, force: true })
  })

  test('its steps name the work, a pass it did not run shows skipped with why, and no time left is guessed', async () => {
    await page.getByTestId('nav-review').click()
    await tile(page, 'Add filters to search').locator('.tile-title').click()
    const p = page.getByTestId('progress').first()
    const line = p.getByTestId('progress-line')
    // The step that runs, by its own name, and no "min left": nothing earlier to go by.
    await expect(line).toContainText('6 of 6: check the walkthrough')
    await expect(line).not.toContainText('left')
    await line.click()
    const steps = p.getByTestId('progress-step')
    await expect(steps).toHaveCount(6)
    await expect(steps.nth(0)).toContainText('Check your comments')
    await expect(steps.nth(1)).toContainText('Review the new commits')
    await expect(steps.nth(2)).toContainText('Confirm findings')
    await expect(steps.nth(3)).toContainText('Update the walkthrough')
    await expect(steps.nth(3)).toHaveAttribute('data-state', 'done')
    // The pass Flow did not run: skipped, with the reason in words on the card, never done or running.
    await expect(steps.nth(4)).toHaveAttribute('data-state', 'skipped')
    await expect(steps.nth(4)).toContainText('Try it end to end')
    await expect(steps.nth(4)).toContainText('Skipped')
    await expect(steps.nth(4).getByTestId('progress-skipped-why')).toHaveText("priya isn't a member of this repository, so Flow hasn't run their code.")
    await expect(steps.nth(5)).toHaveAttribute('data-state', 'current')
    await expect(steps.nth(5)).toContainText('Check the walkthrough')
  })
})

test.describe('progress inside a test pass', () => {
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

  test('trying it end to end says which scenario it is trying, by name, and how the others went; never the raw output', async () => {
    await tile(page, 'Rate limit the login endpoint').click()
    const p = page.getByTestId('progress')
    const line = p.getByTestId('progress-line')
    await expect(line).toHaveText(/^5 of 5: try it end to end · trying “Another account is not locked” \(3 of 4\) · 1 passed, 1 failed · (about \d+ min left|longer than usual)$/)
    await line.click()
    await expect(p.getByTestId('progress-inside')).toHaveText('Trying “Another account is not locked” (3 of 4) · 1 passed, 1 failed')
    const items = p.getByTestId('progress-inside-item')
    await expect(items).toHaveCount(4)
    // Each by its name, never its id.
    await expect(items.nth(0)).toHaveText(/^Five wrong passwords lock the login for a minute\s*passed$/)
    await expect(items.nth(1)).toHaveAttribute('data-state', 'fail')
    await expect(items.nth(2)).toHaveText(/trying now\s*Using the app in the browser · for \d+ s$/)
    await expect(items.nth(3)).toHaveText(/waiting$/)
    await expect(p.getByTestId('progress-output')).toHaveCount(0)
    await expect(p.getByTestId('progress-actions')).toBeVisible()
    await shot(app, page, 'testing')
  })
})

test.describe('the home server’s own long work', () => {
  let app: ElectronApplication
  let page: Page
  let userData: string
  test.beforeAll(async () => {
    ({ app, page, userData } = await launch({ FLOW_APP_DEMO_PROGRESS: '1', FLOW_APP_DEMO_INBOX: '1', FLOW_APP_DEMO_STEP_MS: '4000' }))
  })
  test.afterAll(async () => {
    await closeApp(app)
    rmSync(userData, { recursive: true, force: true })
  })
  const inboxTile = (key: string) => page.locator(`[data-testid=inbox-tile][data-key="${key}"]`)

  test('the glance says how far along it is while it reads the diff', async () => {
    await page.getByTestId('nav-review').click()
    await inboxTile('acme/app#31').click()
    await page.getByTestId('glance-read').click()
    const p = page.getByTestId('glance-progress')
    await expect(p).toContainText(/^Reading the PR · [12] of 2: (read the PR and its diff|say what it changes) · less than a minute left$/)
    await expect(p.getByTestId('progress-bar')).toBeVisible()
    await shot(app, page, 'glance')
    await expect(page.getByTestId('glance-summary')).toBeVisible({ timeout: 15_000 })
  })

  test('Start review: the tile and the button say how far along the start is, never a bare spinner', async () => {
    await page.getByTestId('start-review').click()
    const t = inboxTile('acme/app#31')
    await expect(t.getByTestId('tile-progress')).toHaveAttribute('title', /^Starting the review · [12] of 2: (get the code|make the review card)/)
    await expect.poll(async () => Number(await t.getByTestId('tile-progress-bar').getAttribute('aria-valuenow')), { timeout: 8000 }).toBeGreaterThan(25)
    await shot(app, page, 'inbox-start')
    await t.click()
    const button = page.getByTestId('start-review')
    await expect(button.getByTestId('button-progress')).toBeVisible()
    await expect(button.locator('svg.animate-spin')).toHaveCount(0)
    await page.getByTestId('back').click()
    await expect(inboxTile('acme/app#31')).toHaveCount(0, { timeout: 15_000 })
  })

  test('starting the app: a bar and the time left instead of only a clock', async () => {
    await page.getByTestId('nav-build').click()
    await tile(page, 'Export members as CSV').click()
    // Try it opens the pane and starts it.
    await page.getByTestId('try-it-header').click()
    const pane = page.getByTestId('browser-pane')
    await expect(pane.getByTestId('app-progress')).toBeVisible()
    await expect(pane.getByTestId('app-time-left')).toHaveText(/^about \d+ min left$/)
    await shot(app, page, 'app-start')
    await expect(pane).toHaveAttribute('data-state', 'running', { timeout: 15_000 })
  })
})
