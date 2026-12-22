// Try it (design.md section 26), on the demo data's stand-in engine: one labelled button in the header that opens what
// fits the software - the browser pane for a web UI, a terminal for a CLI (with commands to try), the run log and a
// way to send it something for a service, the output and the mock cluster for a job - with ⌘T and ⌘K's "Try it". A
// change offers it once it is built, from Discussion until it is merged; never while it is planned or built (QA fresh
// P2). Reviews offer it too. Shots in dark and light at 1100 and 1440.
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeApp } from '../helpers/close-app.mts'
import { screenshot } from '../helpers/screenshot.mts'

const root = join(import.meta.dirname, '..', '..')
const shots = join(process.env.FLOW_APP_SHOTS || join(root, 'test-results', 'shots'), 'tryit')
let app: ElectronApplication
let page: Page
let userData: string

test.beforeAll(async () => {
  userData = mkdtempSync(join(tmpdir(), 'flow-app-tryit-'))
  app = await electron.launch({ args: [process.env.FLOW_APP_E2E_APP || root], cwd: root,
    env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '4',
      FLOW_APP_DEMO_KIND: JSON.stringify({ 'members-csv': 'cli', 'review-dark-mode': 'service', 'review-csv-import': 'job' }),
      FLOW_APP_DEMO_APP: JSON.stringify({ 'review-dark-mode': 'running', 'review-csv-import': 'running' }) } as Record<string, string> })
  await app.evaluate(({ shell }) => {
    shell.openExternal = async () => {}
  })
  page = await app.firstWindow()
  await page.setViewportSize({ width: 1100, height: 800 })
  mkdirSync(shots, { recursive: true })
})

test.afterAll(async () => {
  await closeApp(app)
  rmSync(userData, { recursive: true, force: true })
})

async function shot(name: string) {
  for (const [width, height] of [[1100, 800], [1440, 900]]) {
    await page.setViewportSize({ width, height })
    for (const theme of ['dark', 'light'] as const) {
      await app.evaluate(({ nativeTheme }, t) => {
        nativeTheme.themeSource = t
      }, theme)
      await page.emulateMedia({ colorScheme: theme })
      await page.waitForTimeout(150)
      await screenshot(page, join(shots, `${theme}-${width}-${name}.png`))
    }
  }
  await page.setViewportSize({ width: 1100, height: 800 })
}

const open = async (title: string, review = false) => {
  if (await page.getByTestId('back').count()) await page.getByTestId('back').click()
  await page.getByTestId(review ? 'nav-review' : 'nav-build').click()
  await page.getByText(title, { exact: true }).first().click()
  await expect(page.getByTestId('crumb')).toContainText(title)
}
const tryIt = () => page.getByTestId('try-it-header')

test('a CLI: Try it opens a terminal in the change, with commands to try', async () => {
  await open('Export members as CSV')
  await expect(tryIt()).toHaveText(/Try it/)
  await tryIt().click()
  const pane = page.getByTestId('try-pane')
  await expect(pane).toHaveAttribute('data-kind', 'cli')
  await expect(pane.getByTestId('try-toolbar')).toContainText('Terminal')
  await expect(pane).toContainText('Programs that ask for input get none.')
  await pane.getByTestId('try-suggestions').getByText('./bin/acme --help').click()
  await expect(pane.getByTestId('try-run').last()).toContainText('Usage: acme <command>')
  await pane.getByTestId('try-input').fill('acme serve')
  await pane.getByTestId('try-input').press('Enter')
  await expect(pane.getByTestId('try-stop')).toBeVisible()
  await expect(pane.getByTestId('try-run').last()).toContainText('listening for jobs')
  await shot('1-terminal')
  // The box is never refused while a command runs: what is typed waits its turn, said under the output, with Cancel.
  await expect(pane.getByTestId('try-input')).toBeEnabled()
  await pane.getByTestId('try-input').fill('acme version')
  await pane.getByTestId('try-input').press('Enter')
  await expect(pane.getByTestId('try-queued')).toContainText('Then, when this one ends:')
  await expect(pane.getByTestId('try-queued-item')).toHaveCount(1)
  await expect(pane.getByTestId('try-queued-item')).toContainText('$ acme version')
  await expect(pane.getByTestId('try-stop')).toBeVisible()
  await pane.getByTestId('try-queued-cancel').click()
  await expect(pane.getByTestId('try-queued')).toHaveCount(0)
  // Queued again, it runs once the running one ends (here, stopped).
  await pane.getByTestId('try-input').fill('nope')
  await pane.getByTestId('try-input').press('Enter')
  await expect(pane.getByTestId('try-queued-item')).toContainText('$ nope')
  await pane.getByTestId('try-stop').click()
  await expect(pane.getByTestId('try-exit').first()).toHaveText('Stopped')
  await expect(pane.getByTestId('try-exit').last()).toHaveText('Exited with code 127')
  await expect(pane.getByTestId('try-queued')).toHaveCount(0)
  // ↑ brings back what was run.
  await pane.getByTestId('try-input').press('ArrowUp')
  await pane.getByTestId('try-input').press('ArrowUp')
  await expect(pane.getByTestId('try-input')).toHaveValue('acme serve')
  await pane.getByTestId('try-input').fill('nope')
  await pane.getByTestId('try-input').press('Enter')
  await expect(pane.getByTestId('try-exit')).toHaveCount(3)
  await expect(pane.getByTestId('try-exit').last()).toHaveText('Exited with code 127')
})

test('Try it is the one button for the pane: pressed while open, a click or ⌘T closes it, ⌘K offers both', async () => {
  // No Browser button beside it: it would do the same thing (2026-12-14).
  await expect(page.getByTestId('browser-toggle')).toHaveCount(0)
  await expect(tryIt()).toHaveAttribute('aria-pressed', 'true')
  await tryIt().click()
  await expect(page.getByTestId('try-pane')).toHaveCount(0)
  await expect(tryIt()).toHaveAttribute('aria-pressed', 'false')
  await page.keyboard.press('ControlOrMeta+k')
  await expect(page.getByTestId('palette')).toContainText('Try it')
  await page.keyboard.press('Escape')
  await page.keyboard.press('ControlOrMeta+t')
  await expect(page.getByTestId('try-pane')).toBeVisible()
  await page.keyboard.press('ControlOrMeta+k')
  await expect(page.getByTestId('palette')).toContainText('Close the terminal')
  await page.keyboard.press('Escape')
  await page.keyboard.press('ControlOrMeta+t')
  await expect(page.getByTestId('try-pane')).toHaveCount(0)
  // ⌘B, which opened and closed the Browser, does what Try it does.
  await page.keyboard.press('ControlOrMeta+b')
  await expect(page.getByTestId('try-pane')).toBeVisible()
  await page.keyboard.press('ControlOrMeta+b')
  await expect(page.getByTestId('try-pane')).toHaveCount(0)
})

test('the top bar, closed and open, light and dark', async () => {
  await open('Show reports in the viewer’s timezone')
  const bar = page.getByTestId('page-header')
  for (const theme of ['light', 'dark'] as const) {
    await app.evaluate(({ nativeTheme }, t) => {
      nativeTheme.themeSource = t
    }, theme)
    await page.emulateMedia({ colorScheme: theme })
    await expect(tryIt()).toHaveAttribute('aria-pressed', 'false')
    // The pointer away from the bar, so no button shows its hover.
    await page.mouse.move(400, 500)
    await page.waitForTimeout(150)
    await screenshot(bar, join(shots, `topbar-${theme}-closed.png`))
    await tryIt().click()
    await expect(page.getByTestId('browser-pane')).toBeVisible()
    await expect(tryIt()).toHaveAttribute('aria-pressed', 'true')
    await expect(page.getByTestId('try-it-state')).toContainText('Running', { timeout: 10_000 })
    await page.mouse.move(400, 500)
    await page.waitForTimeout(150)
    await screenshot(bar, join(shots, `topbar-${theme}-open.png`))
    await tryIt().click()
    await expect(page.getByTestId('browser-pane')).toHaveCount(0)
  }
  // Nothing to try yet (a change still being planned): Try it is there all the same, saying so, and something on the
  // card that opens the pane (Do the step, Open in the app) starts the app as it does on any card; the same button
  // closes it again. No Browser button beside it.
  await open('Rate limit the login endpoint')
  await expect(page.getByTestId('browser-toggle')).toHaveCount(0)
  await expect(tryIt()).toHaveAttribute('data-state', 'not_built')
  await expect(page.getByTestId('try-it-state')).toHaveText(/Not built yet/)
  await page.mouse.move(400, 500)
  for (const theme of ['light', 'dark'] as const) {
    await app.evaluate(({ nativeTheme }, t) => {
      nativeTheme.themeSource = t
    }, theme)
    await page.emulateMedia({ colorScheme: theme })
    await page.waitForTimeout(150)
    await screenshot(bar, join(shots, `topbar-${theme}-not-built.png`))
  }
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('flow:open-in-pane', { detail: { task: 'login-rate-limit', path: '/' } })))
  await expect(tryIt()).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByTestId('browser-toggle')).toHaveCount(0)
  await expect(page.getByTestId('try-it-state')).toContainText('Running', { timeout: 10_000 })
  await tryIt().click()
  await expect(tryIt()).toHaveAttribute('aria-pressed', 'false')
  await expect(page.getByTestId('browser-pane')).toHaveCount(0)
  await app.evaluate(({ nativeTheme }) => (nativeTheme.themeSource = 'system'))
  await page.emulateMedia({ colorScheme: 'light' })
})

test('a service, on a review: its run log, and a way to send it something', async () => {
  await open('Dark mode for the dashboard', true)
  await expect(page.getByTestId('try-it-state')).toContainText('Running')
  await tryIt().click()
  const pane = page.getByTestId('try-pane')
  await expect(pane).toHaveAttribute('data-kind', 'service')
  await expect(pane.getByTestId('try-log')).toContainText('acme worker started')
  await expect(pane).toContainText('Send it something')
  await shot('2-service')
  await page.keyboard.press('ControlOrMeta+b')
})

test('a job, on a review: its output and the mock cluster', async () => {
  await open('Import members from CSV', true)
  await tryIt().click()
  const pane = page.getByTestId('try-pane')
  await expect(pane).toHaveAttribute('data-kind', 'job')
  await expect(pane.getByTestId('try-resources')).toContainText('In the mock cluster')
  await shot('3-job')
  await page.keyboard.press('ControlOrMeta+b')
})

test('a web UI opens in the browser pane, In review too; a change not built yet says so on Try it and in the pane it opens', async () => {
  await open('Show reports in the viewer’s timezone')
  await tryIt().click()
  await expect(page.getByTestId('browser-pane')).toBeVisible()
  await expect(page.getByTestId('try-pane')).toHaveCount(0)
  await page.keyboard.press('ControlOrMeta+b')
  // Planned, or being built: the button is never hidden for that. It says Not built yet, and a click (⌘T and ⌘B too)
  // opens the pane, which says why and starts nothing by itself; the app as it is now can still be started from there.
  await open('Add retries to webhook delivery')
  await expect(page.getByTestId('stepper')).toBeVisible()
  await expect(tryIt()).toBeEnabled()
  await expect(tryIt()).toHaveAttribute('data-state', 'not_built')
  await expect(tryIt()).toHaveText(/^Try it\s*·\s*Not built yet/)
  await expect(page.getByTestId('browser-toggle')).toHaveCount(0)
  await tryIt().click()
  const held = page.getByTestId('browser-pane').getByTestId('try-held')
  await expect(held).toContainText('Not built yet')
  await expect(held).toContainText('Flow hasn’t built this change, so there is nothing of it to try yet.')
  await expect(tryIt()).toHaveAttribute('aria-pressed', 'true')
  await page.waitForTimeout(600)
  await expect(page.getByTestId('browser-pane')).toHaveAttribute('data-state', /^(none|stopped)$/)
  await expect(tryIt()).toHaveAttribute('data-state', 'not_built')
  await shot('5-not-built')
  await page.keyboard.press('ControlOrMeta+t')
  await expect(page.getByTestId('browser-pane')).toHaveCount(0)
  await page.keyboard.press('ControlOrMeta+b')
  await expect(held).toBeVisible()
  await held.getByTestId('start-app').click()
  await expect(page.getByTestId('try-it-state')).toContainText(/Starting|Running/, { timeout: 10_000 })
  await expect(held).toHaveCount(0)
  await page.keyboard.press('ControlOrMeta+b')
  await expect(page.getByTestId('browser-pane')).toHaveCount(0)
})

test('⌘K and New change open over the pane, which is a sheet over the change at 1100 wide', async () => {
  await page.setViewportSize({ width: 1100, height: 800 })
  await open('Show reports in the viewer’s timezone')
  await tryIt().click()
  await expect(page.getByTestId('browser-pane')).toBeVisible()
  // What is under the middle of each dialog's box is the dialog itself, never the pane.
  const onTop = (testid: string) => page.getByTestId(testid).evaluate((el) => {
    const r = el.getBoundingClientRect()
    return [0.1, 0.5, 0.9].every((x) => el.contains(document.elementFromPoint(r.left + r.width * x, r.top + r.height / 2)))
  })
  await page.keyboard.press('ControlOrMeta+k')
  await expect(page.getByTestId('palette')).toBeVisible()
  expect(await onTop('palette-input')).toBe(true)
  await page.keyboard.press('Escape')
  await page.keyboard.press('ControlOrMeta+n')
  await expect(page.getByTestId('new-card')).toBeVisible()
  expect(await onTop('new-card')).toBe(true)
  await page.keyboard.press('Escape')
  // Esc closed only the dialog; ⌘B then closes the sheet.
  await expect(page.getByTestId('browser-split')).toHaveAttribute('data-layout', 'sheet')
  await page.keyboard.press('ControlOrMeta+b')
  await expect(page.getByTestId('browser-pane')).toBeHidden()
})

test('wider, Esc on ⌘K closes only ⌘K, and the full pane stays full', async () => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.keyboard.press('ControlOrMeta+b')
  await expect(page.getByTestId('browser-split')).toHaveAttribute('data-layout', 'split')
  await page.getByTestId('pane-expand').click()
  await expect(page.getByTestId('browser-split')).toHaveAttribute('data-layout', 'full')
  await page.keyboard.press('ControlOrMeta+k')
  await expect(page.getByTestId('palette')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('palette')).toBeHidden()
  await expect(page.getByTestId('browser-split')).toHaveAttribute('data-layout', 'full')
  await page.keyboard.press('ControlOrMeta+b')
  await expect(page.getByTestId('browser-pane')).toBeHidden()
})
