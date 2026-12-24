// The first tests (design.md section 51): while the reviews still run, Behaviour shows whether the main few of the
// plan's tests worked, as they come in, with what was seen and their pictures, and the Next panel says so in one quiet
// line. They ask nothing, each can be asked about or changed, and when they could not run one quiet line says why. On
// demo data (fixtures-reviewing.ts, FLOW_APP_DEMO_REVIEWING, which names how they stand and is moved along here), all
// invented. Saved in light and dark to docs/ux/first-tests-*.png.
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
  userData = mkdtempSync(join(tmpdir(), 'flow-app-first-tests-'))
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ repos: ['/fixture/repo'] }))
  app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root], cwd: root,
    env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '20', FLOW_APP_DEMO_REVIEWING: 'waiting' } as Record<string, string>
  })
  page = await app.firstWindow()
  page.on('pageerror', (e) => console.log('pageerror:', (e.stack ?? e.message).slice(0, 1500)))
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1280, 860))
  await page.setViewportSize({ width: 1280, height: 860 })
  await expect(page.getByTestId('board')).toBeVisible({ timeout: 15_000 })
  await page.getByTestId('nav-build').click()
  await page.getByTestId('tile').filter({ hasText: 'Rate limit the login endpoint' }).locator('.tile-title').click()
  await page.getByTestId('tab-behaviour').click()
})

test.afterAll(async () => {
  await closeApp(app)
  rmSync(userData, { recursive: true, force: true })
})

/** Moves the demo along: the card's next read of its status has it. */
const stand = (how: string) => app.evaluate((_e, h) => void (process.env.FLOW_APP_DEMO_REVIEWING = h), how)

async function shoot(name: string) {
  await page.mouse.move(5, 5)
  for (const theme of ['light', 'dark'] as const) {
    await app.evaluate(({ nativeTheme }, t) => (nativeTheme.themeSource = t), theme)
    await page.emulateMedia({ colorScheme: theme })
    await page.waitForTimeout(250)
    await screenshot(page, join(shots, `first-tests-${name}-${theme}.png`))
  }
  await app.evaluate(({ nativeTheme }) => (nativeTheme.themeSource = 'light'))
  await page.emulateMedia({ colorScheme: 'light' })
}

const first = () => page.getByTestId('first-tests')
const row = (id: string) => first().locator(`[data-testid=first-test][data-id=${id}]`)
const notes = () => page.getByTestId('next').getByTestId('next-note')

test('waiting for the app, then results as they come in', async () => {
  await expect(first()).toHaveAttribute('data-state', 'waiting')
  await expect(first().getByTestId('first-test')).toHaveCount(3)
  await expect(notes()).toHaveCount(1) // what Flow chose
  await stand('running')
  await expect(first()).toHaveAttribute('data-state', 'running', { timeout: 15_000 })
  await expect(row('T1')).toHaveAttribute('data-result', 'worked')
  await expect(row('T1').getByTestId('first-test-saw')).toContainText('Try again in 12 minutes')
  await expect(row('T1').getByTestId('first-test-picture')).toHaveCount(0) // pictures land with the report
  await expect(row('T2').getByTestId('first-test-mark')).toHaveText('Trying it now')
  await expect(row('T3').getByTestId('first-test-mark')).toHaveText('Next')
  await expect(notes()).toHaveCount(1)
  await expect(page.getByTestId('try-it-state')).toContainText('Not built yet')
  await shoot('running')
})

test('once they are in, one quiet line leads to them, and each can be looked at, asked about or changed', async () => {
  await page.getByTestId('tab-decisions').click()
  await stand('done')
  const next = page.getByTestId('next')
  await expect(notes().first()).toHaveText("The first tests are in: 2 worked, 1 didn't yet", { timeout: 15_000 })
  await expect(next).toHaveAttribute('data-state', 'running')
  await expect(next.getByTestId('next-says')).toContainText('Nothing needed from you')
  await notes().first().click()
  await expect(first()).toHaveAttribute('data-state', 'done')
  await expect(row('T3').getByTestId('first-test-mark')).toHaveText("Didn't work yet")
  await expect(row('T3').getByTestId('first-test-picture').locator('img')).toBeVisible()
  await shoot('done')

  // It runs, so there is something to try, and Try it says that it may still change.
  await expect(page.getByTestId('try-it-state')).toContainText('Still being built')
  await page.getByTestId('try-it-header').click()
  await expect(page.getByTestId('try-held')).toContainText('it may change')
  await expect(page.getByTestId('try-held').getByTestId('start-app')).toBeVisible()
  await page.getByTestId('try-it-header').click()
  await expect(page.getByTestId('try-held')).toHaveCount(0)

  await row('T1').getByTestId('first-test-picture').click()
  const viewer = page.getByTestId('media-viewer')
  await expect(viewer.getByTestId('viewer-caption')).toContainText('2 of 2')
  await page.keyboard.press('ArrowLeft')
  await expect(viewer.getByTestId('viewer-caption')).toContainText('1 of 2')
  await page.keyboard.press('Escape')
  await expect(viewer).toHaveCount(0)

  await row('T3').hover()
  await row('T3').getByTestId('change-this').click()
  await expect(page.getByTestId('inline-ask')).toBeVisible()
  await page.keyboard.press('Escape')
})

test('after a fix they say they were seen before it, and when they could not run one line says why', async () => {
  await stand('changed')
  await expect(first()).toHaveAttribute('data-changed', 'true', { timeout: 15_000 })
  await expect(first().getByTestId('first-tests-line')).toHaveText('Seen before the latest changes to the code. They run again at the end.')
  await stand('none')
  await expect(page.getByTestId('first-tests-none')).toHaveText("The first tests didn't run: the app didn't start. They run at the end, as usual.", { timeout: 15_000 })
  await expect(first()).toHaveCount(0)
  await expect(notes()).toHaveCount(1)
  await shoot('none')
})
