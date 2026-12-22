// Setting up how a repository runs, from the app (qa #5, STACK.md "Setting it up"), on the demo data's stand-in
// agent: a card whose repo has no stack says so once, with "Set up how it runs"; the setup shows Claude's steps
// in the browser pane, opens a box only when Claude asks (with "Start empty" for the baseline data), and when it is
// ready the app starts in the pane. The pane's own "Set up how it runs" opens the same view, and Stop leaves a
// way to go on. The conversation behind it never shows: no prompt, no "What Claude did"; a failure says why in a
// line, with what it ran under Details. Shots in light and dark.
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeApp } from '../helpers/close-app.mts'
import { screenshot } from '../helpers/screenshot.mts'

const root = join(import.meta.dirname, '..', '..')
const shots = join(process.env.FLOW_APP_SHOTS || join(root, 'test-results', 'shots'), 'stack-setup')
let app: ElectronApplication
let page: Page
let userData: string

test.beforeAll(async () => {
  userData = mkdtempSync(join(tmpdir(), 'flow-app-setup-'))
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ repos: ['/fixture/repo'] }))
  app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root],
    cwd: root,
    env: {
      ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '4',
      FLOW_APP_DEMO_SPEED: '4', FLOW_APP_DEMO_APP: JSON.stringify({ 'members-csv': 'no_setup', 'average-empty-lists': 'no_setup' })
    } as Record<string, string>
  })
  page = await app.firstWindow()
  await page.setViewportSize({ width: 1360, height: 860 })
  await page.evaluate(() => localStorage.clear())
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

const pane = () => page.getByTestId('browser-pane')
const setup = () => pane().getByTestId('stack-setup')

test('the card says once that nothing was tested, and its button sets the repo up in the pane', async () => {
  await page.getByTestId('nav-build').click()
  await page.getByText('Export members as CSV', { exact: true }).first().click()
  // A note in the Next panel, with its button (design.md section 24).
  const stop = page.getByTestId('next').getByTestId('next-note').filter({ hasText: "Flow can't run it yet" })
  await expect(stop).toBeVisible()
  // In the app's words: no stacks, slots or Terminal commands.
  await expect(stop).not.toContainText(/stack|slot|flow stack/)
  await shot('1-card-stop')

  await expect(stop).toContainText('Set up how it runs')
  await stop.click()
  await expect(page.getByTestId('browser-split')).toHaveAttribute('data-layout', 'split')
  await expect(setup()).toBeVisible()
  // Claude's steps, as it reports them; no box while it works.
  await expect(setup().getByTestId('setup-step').first()).toContainText('Reading the repository')
  await expect(setup().getByTestId('setup-ask')).toHaveCount(0)
  await expect(setup().getByTestId('setup-step').filter({ hasText: 'Finding the services' })).toBeVisible()
  await hidesTheMachinery()
  // While it runs, the note is one line pointing at the pane.
  await expect(page.getByTestId('next').getByTestId('next-note').filter({ hasText: 'Setting up how it runs, in the pane' })).toBeVisible()
  await expect(stop).toHaveCount(0)
  await shot('2-working')

  // Claude asks: the box opens, with Start empty for the baseline data.
  await expect(setup().getByTestId('setup-ask')).toBeVisible({ timeout: 15_000 })
  await expect(setup()).toHaveAttribute('data-state', 'needs_you')
  await expect(setup().getByTestId('setup-question')).toContainText('Where the env file lives')
  await expect(setup().getByTestId('setup-step').filter({ hasText: 'Starting it once to check' })).toHaveAttribute('data-status', 'done')
  await expect(setup().getByTestId('setup-answer')).toBeFocused()
  // Only Claude's question: not the request Flow sent, not its work.
  await hidesTheMachinery()
  await shot('3-asks')

  // Start empty answers; Claude proves it; flow checks it; the app starts in the pane.
  await setup().getByTestId('setup-start-empty').click()
  await expect(setup().getByTestId('setup-ask')).toHaveCount(0)
  await expect(setup().getByTestId('setup-step').filter({ hasText: 'Starting the database empty' })).toBeVisible()
  // A build: its step says how long it should take while it runs, with the time so far, as one step.
  const build = setup().getByTestId('setup-step').filter({ hasText: 'Building the app image' })
  await expect(build).toHaveText(/^Building the app image, about 2 min · \d+:\d\d$/)
  await expect(build).toHaveAttribute('data-status', 'current')
  await expect(build).toHaveCount(1)
  await expect(build.getByTestId('setup-elapsed')).toHaveText(/0:0[1-9]/, { timeout: 2500 })
  await shot('3b-building')
  await expect(pane()).toHaveAttribute('data-state', /starting|running/, { timeout: 15_000 })
  await expect(setup()).toHaveCount(0)
  await expect(pane()).toHaveAttribute('data-state', 'running', { timeout: 15_000 })
  await expect(pane().getByTestId('browser-view')).toBeVisible()
  // The card no longer says it can't run.
  await expect(page.getByTestId('next').getByText("Flow can't run it yet")).toHaveCount(0, { timeout: 5_000 })
  await expect(page.getByTestId('next')).not.toContainText('Setting up')
  // What the setup left for the person: one quiet line on the card, where the setup line was.
  await expect(page.getByTestId('setup-left')).toHaveText('It runs here · Left for you: Sign-in with Google needs real keys in the env file.')
  await expect(page.getByTestId('next').getByTestId('setup-left')).toHaveCount(1)
  await shot('6-ready-left')
})

test("the pane's own button opens the same setup, and Stop leaves a way on", async () => {
  await page.getByTestId('back').click()
  await page.getByText('Make average handle empty lists', { exact: true }).first().click()
  if ((await page.getByTestId('try-it-header').getAttribute('aria-pressed')) !== 'true') await page.getByTestId('try-it-header').click()
  const empty = pane().getByTestId('app-no-setup')
  await expect(empty).toContainText("Flow can't run this yet")
  await expect(pane()).not.toContainText('flow stack init')
  await shot('4-pane-no-setup')
  await empty.getByTestId('setup').click()
  await expect(setup()).toBeVisible()
  await expect(setup().getByTestId('setup-stop')).toBeVisible()
  await setup().getByTestId('setup-stop').click()
  const ask = setup().getByTestId('setup-ask')
  await expect(ask).toContainText('Stopped.')
  await expect(ask.getByTestId('setup-retry')).toBeVisible()
  // The box to answer is only for Claude's questions (needs_you).
  await expect(setup().getByTestId('setup-answer')).toHaveCount(0)
  await expect(setup().getByTestId('setup-step').first()).toHaveAttribute('data-status', /done|left/)
  // A Stop is the person's own: no log to read, and nothing of the conversation behind it.
  await expect(setup().getByTestId('setup-details')).toHaveCount(0)
  await hidesTheMachinery()
  await shot('5-stopped')
})

test('a failure says why in a line, with Try again, and what it ran only under Details', async () => {
  // The stand-in's next build fails (src/main/fixtures.ts setupFails).
  await app.evaluate(() => {
    (globalThis as unknown as { __flowFixtures: { setupFails: string | null } }).__flowFixtures.setupFails =
      'npm ERR! code ECONNREFUSED\nnpm ERR! network request to https://registry.example.test failed'
  })
  await setup().getByTestId('setup-retry').click()
  await expect(setup()).toHaveAttribute('data-state', 'failed', { timeout: 15_000 })
  await expect(setup().getByTestId('setup-step').filter({ hasText: 'Building the app image' })).toHaveAttribute('data-status', 'failed')
  const ask = setup().getByTestId('setup-ask')
  await expect(ask.getByTestId('setup-why')).toHaveText("The app image didn't build: its Dockerfile needs a package registry this Mac can't reach.")
  await expect(ask.getByTestId('setup-retry')).toBeVisible()
  await expect(setup().getByTestId('setup-answer')).toHaveCount(0)
  // The log, folded: the command and what it said, never the request that started the setup.
  await expect(ask.getByTestId('setup-log')).toHaveCount(0)
  await shot('7-failed')
  await ask.getByTestId('setup-details').click()
  const log = ask.getByTestId('setup-log')
  await expect(log).toContainText('$ docker compose build api')
  await expect(log).toContainText('npm ERR! network request to https://registry.example.test failed')
  await expect(log).not.toContainText('Set up how this repository runs')
  await expect(log).not.toContainText('flow stack progress')
  await hidesTheMachinery()
  await shot('8-failed-details')
})

/** Nothing of the conversation behind the setup: the request Flow sent, a transcript, or a fold for one. */
async function hidesTheMachinery() {
  await expect(setup()).not.toContainText('What Claude did')
  await expect(setup()).not.toContainText('Set up how this repository runs')
  await expect(setup().getByTestId('chat')).toHaveCount(0)
  await expect(setup().getByTestId('user-message')).toHaveCount(0)
  await expect(setup().getByTestId('setup-work')).toHaveCount(0)
}
