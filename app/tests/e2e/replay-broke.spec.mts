// A replay that couldn't do a step, called out for the person (design.md section 41, "A replay that broke"), on the
// demo data's replay (src/main/fixtures-replay.ts) moved on by hand (FLOW_APP_DEMO_REPLAY=manual), so nothing races a
// clock. "Export members as CSV" has a recorded browser test; its replay breaks at step 2. The test then says "Replay
// broke at step 2" with the step and why, on its line in the list of tests and on the behaviour rows it proves, which
// are no longer proven; it joins what needs the person (the Next panel and the Behaviour tab's count); it is not a
// failure, and nothing tests it again by itself. Test again beside the call-out, the person's click alone, clears it,
// as does a later replay that plays every step. A setup that didn't work marks nothing. Views go to
// docs/ux/replay-broke-*.png.
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeApp } from '../helpers/close-app.mts'

const root = join(import.meta.dirname, '..', '..')
const shots = join(root, 'docs', 'ux')
const NAME = 'An admin exports 2,400 members and gets the link'
const WHY = `The replay of the test “${NAME}” broke at step 2: no Export CSV button on the page.`
let app: ElectronApplication
let page: Page
let userData: string

test.beforeAll(async () => {
  userData = mkdtempSync(join(tmpdir(), 'flow-app-replay-broke-'))
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ repos: ['/fixture/repo'] }))
  app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root],
    cwd: root,
    // A broken replay on the old Behaviour view's rows and tests list, which a record from before 0.5.0 still gets.
    env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_DEMO_OLD_VIEW: '1', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '20',
      FLOW_APP_DEMO_REPLAY: 'manual', FLOW_APP_DEMO_OPEN: 'members-csv', FLOW_APP_BROWSER_ENDPOINT: '' } as Record<string, string>
  })
  page = await app.firstWindow()
  page.on('pageerror', (e) => console.log('pageerror:', (e.stack ?? e.message).slice(0, 1500)))
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1360, 860))
  await page.setViewportSize({ width: 1360, height: 860 })
})

test.afterAll(async () => {
  await closeApp(app)
  rmSync(userData, { recursive: true, force: true })
})

/** The demo replay, moved by hand; answers where it is. */
const demo = (op: string) =>
  app.evaluate((_e, o) => (globalThis as unknown as { flowDemoReplay: (op: string) => { playing: boolean; ended: string | null; yours: boolean } }).flowDemoReplay(o), op)

async function shot(name: string, el: () => ReturnType<Page['getByTestId']>) {
  for (const theme of ['light', 'dark'] as const) {
    await app.evaluate(({ nativeTheme }, t) => (nativeTheme.themeSource = t), theme)
    await page.emulateMedia({ colorScheme: theme })
    await page.waitForTimeout(300)
    await el().scrollIntoViewIfNeeded()
    const png = await app.evaluate(async ({ BrowserWindow }) =>
      (await BrowserWindow.getAllWindows().find((w) => !w.webContents.isOffscreen())!.capturePage()).toPNG().toString('base64'))
    writeFileSync(join(shots, `replay-broke-${name}-${theme}.png`), Buffer.from(png, 'base64'))
  }
  await app.evaluate(({ nativeTheme }) => (nativeTheme.themeSource = 'light'))
  await page.emulateMedia({ colorScheme: 'light' })
}

const pane = () => page.getByTestId('browser-pane')
const replayTab = () => pane().locator('[data-testid=pane-tab][data-kind=replay]')
const words = () => pane().getByTestId('replay-words')
const next = () => page.getByTestId('next')
const badge = () => page.getByTestId('tab-behaviour').locator('.badge')

async function openCard() {
  await page.getByTestId('nav-build').click()
  await page.getByTestId('tile').filter({ hasText: 'Export members as CSV' }).locator('.tile-title').click()
  await expect(page.getByTestId('head-row')).toBeVisible()
  await page.getByTestId('tab-behaviour').click()
}

/** The list of tests on Behaviour, open; the test's line. */
async function testLine(id: string) {
  const fold = page.getByTestId('tests-fold')
  if ((await fold.getAttribute('data-open')) === null) await fold.getByTestId('tests-fold-toggle').click()
  return fold.locator(`[data-testid=test-row][data-id="${id}"]`)
}

/** The behaviour row A1 ("an admin exports…"), which the recorded test alone proves. */
function behaviourRow() {
  return page.getByTestId('what-it-does').getByTestId('behaviour-item').filter({ has: page.locator('[data-behaviour-id="A1"]') }).first()
}

async function replayTo(phases: number) {
  const row = await testLine('T1')
  if (!(await row.getByTestId('test-detail').count())) await row.getByTestId('test-row-toggle').click()
  await row.getByTestId('test-detail').getByTestId('replay').click()
  await expect(replayTab()).toHaveAttribute('aria-selected', 'true')
  for (let i = 0; i < phases; i++) await demo('next')
}

async function closeReplay() {
  await replayTab().getByTestId('close-tab').click()
  await expect(replayTab()).toHaveCount(0)
}

test('a setup that didn’t work is said on the replay only: the test and its behaviours are not marked', async () => {
  await openCard()
  const before = await badge().count() ? await badge().innerText() : '0'
  await replayTo(0)
  await demo('fail-setup')
  await expect(words()).toHaveText('Couldn’t set up this test')
  await closeReplay()
  const row = await testLine('T1')
  await expect(row.getByTestId('replay-broke')).toHaveCount(0)
  await expect(page.getByTestId('replay-broke')).toHaveCount(0)
  await expect(next()).not.toContainText('broke')
  expect(await badge().count() ? await badge().innerText() : '0').toBe(before)
})

test('a replay that broke: called out on the test, on the behaviour row it proves, and in what needs you; never a failure, never retried', async () => {
  await openCard()
  const before = await badge().count() ? Number(await badge().innerText()) : 0
  await replayTo(3)
  await expect(words()).toHaveText(`Replaying: ${NAME} · step 2 of 5`)
  await demo('break')
  await expect(words()).toHaveText('Replay broke at step 2 of 5')
  await closeReplay()

  // On the test's line: which step and why, in plain words, with Replay and Test again; the test still passed.
  const row = await testLine('T1')
  const call = row.getByTestId('replay-broke')
  await expect(call).toBeVisible()
  await expect(call.getByTestId('replay-broke-title')).toHaveText('Replay broke at step 2')
  await expect(call.getByTestId('replay-broke-reason')).toHaveText('Click Export CSV: no Export CSV button on the page.')
  await expect(call).toContainText('Flow doesn’t test it again by itself.')
  await expect(call.getByTestId('test-again')).toHaveText('Test again')
  await expect(call.getByTestId('replay')).toHaveText('Replay')
  await expect(row).toHaveAttribute('data-result', 'pass')
  await expect(row.getByTestId('test-result')).not.toHaveClass(/text-failed/)
  // Test again once, beside the call-out: not on the line as well.
  await expect(row.getByTestId('test-again')).toHaveCount(1)
  await shot('test', () => row)

  // On the behaviour row it proves: no longer proven ("Replay broke"), why in the engine's words, the call-out inside.
  const b = behaviourRow()
  await expect(b.getByTestId('evidence-chip')).toHaveText('Replay broke')
  await expect(b.getByTestId('why-not')).toContainText(WHY)
  if ((await b.getAttribute('data-open')) === null) await b.getByTestId('behaviour-open').click()
  await expect(b.getByTestId('replay-broke').first()).toBeVisible()
  await expect(b.getByTestId('replay-broke').first().getByTestId('replay-broke-title')).toHaveText('Replay broke at step 2')
  await shot('behaviour', () => b)

  // What needs you: a note in the Next panel, and one more on the Behaviour tab's count; it holds nothing.
  const note = next().getByTestId('next-note').filter({ hasText: `The replay of “${NAME}” broke at step 2` })
  await expect(note).toHaveCount(1)
  await expect(note).toContainText('See where it broke')
  await expect(badge()).toHaveText(String(before + 1))
  // No words of the engine: no test id, no command.
  for (const t of [await call.innerText(), await note.innerText(), await b.getByTestId('why-not').innerText()]) expect(t).not.toMatch(/\bT\d\b|flow |replay_broke/)

  // Nothing starts by itself: no test run, the call-out stays.
  await page.waitForTimeout(1500)
  await expect(page.getByTestId('retesting')).toHaveCount(0)
  await expect(row).toHaveAttribute('data-result', 'pass')
  await expect(call).toBeVisible()

  // See where it broke opens the test's line.
  await note.click()
  await expect(row.getByTestId('replay-broke')).toBeInViewport()
})

test('Test again beside the call-out clears it once the test has run', async () => {
  await openCard()
  const row = await testLine('T1')
  await row.getByTestId('replay-broke').getByTestId('test-again').click()
  await expect(row.getByTestId('replay-broke')).toHaveCount(0, { timeout: 15_000 })
  await expect(page.getByTestId('replay-broke')).toHaveCount(0)
  await expect(row).toHaveAttribute('data-result', 'pass')
  await expect(page.getByTestId('evidence-chip').filter({ hasText: 'Replay broke' })).toHaveCount(0)
  await expect(next()).not.toContainText('broke')
})

test('a later replay that plays every step clears it too', async () => {
  await openCard()
  await replayTo(3)
  await demo('break')
  await closeReplay()
  await expect((await testLine('T1')).getByTestId('replay-broke')).toBeVisible()
  await replayTo(7)
  await expect(words()).toHaveText('Replay finished. Take over to use it.')
  await closeReplay()
  await expect((await testLine('T1')).getByTestId('replay-broke')).toHaveCount(0)
  await expect(next()).not.toContainText('broke')
})
