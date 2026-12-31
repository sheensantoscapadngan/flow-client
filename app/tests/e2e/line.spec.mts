// A change that waits its turn (design.md section 55): on a machine whose turns are all taken (FLOW_APP_DEMO_LINE,
// main/fixtures-line.ts), Build on a plan saves its build, which waits in line. The card says where it stands and
// why, with no step and no clock, and offers the two ways out: Build next moves it first at once, even with Flow slow
// to answer; Take out of line takes the build back, and Build puts it in line again. Its tile says its place, never
// Running and never Needs you. Views go to docs/ux/line-*.png, light and dark, at the width of a small window.
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeApp } from '../helpers/close-app.mts'
import { screenshot } from '../helpers/screenshot.mts'
import { timeAnswer } from '../helpers/timing.mts'

const root = join(import.meta.dirname, '..', '..')
const shots = process.env.FLOW_APP_UX_SHOTS || join(root, 'docs', 'ux')
const CARD = 'Add retries to webhook delivery'
// One click may land on a busy frame of the test machine; none may wait for Flow (slowed to SLOW_MS here).
const CEILING = 250
const SLOW_MS = 2000
// Each test goes on from the one before it, on the same card.
test.describe.configure({ mode: 'serial' })
let app: ElectronApplication
let page: Page
let userData: string

test.beforeAll(async () => {
  userData = mkdtempSync(join(tmpdir(), 'flow-app-line-'))
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ repos: ['/fixture/repo'] }))
  app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root], cwd: root,
    env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '20',
      FLOW_APP_DEMO_LINE: 'webhook-retries' } as Record<string, string>
  })
  page = await app.firstWindow()
  page.on('pageerror', (e) => console.log('pageerror:', (e.stack ?? e.message).slice(0, 1500)))
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1134, 800))
  await page.setViewportSize({ width: 1134, height: 800 })
  mkdirSync(shots, { recursive: true })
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

/** Flow slowed for every request, or back to its own speed. */
async function slow(delay: number | null) {
  await app.evaluate((_e, d) => {
    const g = globalThis as { __flowNet?: Record<string, unknown> }
    g.__flowNet ??= {}
    for (const m of ['intent', 'cancelIntent', 'action']) {
      if (d == null) delete g.__flowNet[m]
      else g.__flowNet[m] = { delay: d }
    }
  }, delay)
}

const tile = () => page.getByTestId('tile').filter({ hasText: CARD })
const next = () => page.getByTestId('next')
const says = () => page.getByTestId('next-says')

async function openCard() {
  await page.getByTestId('nav-build').click()
  await tile().locator('.tile-title').click()
  await expect(page.getByTestId('head-row')).toBeVisible()
}

test('a build asked for waits its turn, says where it stands, and nothing runs', async () => {
  await openCard()
  await next().getByTestId('primary').click()
  await expect(says()).toHaveText('Waiting its turn: 2nd in line.')
  await expect(next()).toHaveAttribute('data-state', 'running')
  await expect(next().getByTestId('next-note')).toHaveText('Its machine works on 3 changes at a time. The build starts by itself when one of them is done or needs you.')
  // The two ways out are the panel's buttons, so the saved build is not listed a second time under it; a wait has no
  // step, no clock and no Stop.
  await expect(next().getByTestId('line-first')).toHaveText('Build next')
  await expect(next().getByTestId('line-leave')).toHaveText('Take out of line')
  await expect(next().getByTestId('work-saved')).toHaveCount(0)
  await expect(next().getByTestId('progress-line')).toHaveCount(0)
  await expect(next().getByTestId('stop-run')).toHaveCount(0)
  // Nothing overflows a small window.
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
  await shot('line-waiting')
})

test('its tile says its place, never Running and never Needs you', async () => {
  await page.getByTestId('nav-build').click()
  await expect(tile().getByTestId('tile-line')).toHaveText('2nd in line')
  await expect(tile().getByTestId('tile-running')).toHaveCount(0)
  await expect(tile().getByTestId('tile-needs')).toHaveCount(0)
  await shot('line-board')
})

test('Build next moves it first at once, however slow Flow is', async () => {
  await openCard()
  await slow(SLOW_MS)
  const t = await timeAnswer(page, () => next().getByTestId('line-first').click())
  console.log(`Build next answered in ${t.ms == null ? 'no time' : `${Math.round(t.ms)} ms`}`)
  expect(t.ms).not.toBeNull()
  expect(t.ms!).toBeLessThan(CEILING)
  await expect(says()).toHaveText('Waiting its turn: next in line.')
  // It is next already: nothing more to move, and it can still be taken out of the line.
  await expect(next().getByTestId('line-first')).toHaveCount(0)
  await expect(next().getByTestId('line-leave')).toBeVisible()
  await slow(null)
  // Flow's own answer says the same, on the card and, once the board reads it, on its tile.
  await page.waitForTimeout(SLOW_MS + 500)
  await expect(says()).toHaveText('Waiting its turn: next in line.')
  await page.getByTestId('nav-build').click()
  await expect(tile().getByTestId('tile-line')).toHaveText('Next in line', { timeout: 15_000 })
})

test('Take out of line takes the build back, and Build puts it in line again', async () => {
  await openCard()
  await next().getByTestId('line-leave').click()
  // The plan stays as it is: the card offers its build again, and nothing starts by itself.
  await expect(says()).not.toContainText('turn')
  await expect(next().getByTestId('line-leave')).toHaveCount(0)
  const build = next().getByTestId('primary')
  await expect(build).toBeVisible()
  await page.getByTestId('nav-build').click()
  await expect(tile().getByTestId('tile-line')).toHaveCount(0)
  await openCard()
  await page.waitForTimeout(400)
  await expect(says()).not.toContainText('turn')
  await next().getByTestId('primary').click()
  await expect(says()).toHaveText('Waiting its turn: 2nd in line.')
})
