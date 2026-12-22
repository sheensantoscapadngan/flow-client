// Replay a test in the app (design.md section 41, "In the app"), on the demo data's replay (src/main/fixtures-replay.ts)
// moved on by hand (FLOW_APP_DEMO_REPLAY=manual, globalThis.flowDemoReplay), so nothing races a clock: "Export members
// as CSV" has a recorded browser test (five steps) and one whose recording can't be replayed. Replay sits beside what
// the test captured, where Your step shows it (here a step the test waits on, FLOW_APP_DEMO_STEP); it opens a tab of its own in the pane with the steps
// beside the page (the demo's stand-in page, main/standin-browser.ts, through the same live view as a real browser),
// says where it is, and has one control, Pause and take over, after which the page is the person's for good: no Hand
// back, and Shift+Esc goes to the page. Its endings (played every step, a step it couldn't do, a setup that didn't
// work) and the refusals say so in plain words. Views go to docs/ux/replay-*.png.
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeApp } from '../helpers/close-app.mts'
import { openStep } from '../helpers/step.mts'

const root = join(import.meta.dirname, '..', '..')
const shots = join(root, 'docs', 'ux')
const NAME = 'An admin exports 2,400 members and gets the link'
let app: ElectronApplication
let page: Page
let userData: string

test.beforeAll(async () => {
  userData = mkdtempSync(join(tmpdir(), 'flow-app-replay-'))
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ repos: ['/fixture/repo'] }))
  app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root],
    cwd: root,
    env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '20',
      FLOW_APP_DEMO_REPLAY: 'manual', FLOW_APP_BROWSER_ENDPOINT: '', FLOW_APP_DEMO_STEP: 'members-csv' } as Record<string, string>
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

async function shot(name: string) {
  for (const theme of ['light', 'dark'] as const) {
    await app.evaluate(({ nativeTheme }, t) => (nativeTheme.themeSource = t), theme)
    await page.emulateMedia({ colorScheme: theme })
    await page.waitForTimeout(300)
    // The app's window, not the demo's offscreen stand-in page (main/standin-browser.ts).
    const png = await app.evaluate(async ({ BrowserWindow }) =>
      (await BrowserWindow.getAllWindows().find((w) => !w.webContents.isOffscreen())!.capturePage()).toPNG().toString('base64'))
    writeFileSync(join(shots, `replay-${name}-${theme}.png`), Buffer.from(png, 'base64'))
  }
  await app.evaluate(({ nativeTheme }) => (nativeTheme.themeSource = 'light'))
  await page.emulateMedia({ colorScheme: 'light' })
}

const pane = () => page.getByTestId('browser-pane')
const replayTab = () => pane().locator('[data-testid=pane-tab][data-kind=replay]')
const toolbar = () => pane().getByTestId('replay-toolbar')
const words = () => pane().getByTestId('replay-words')
const steps = () => pane().getByTestId('replay-step')
const stepStates = () => steps().evaluateAll((els) => els.map((e) => e.getAttribute('data-state')))

async function openCard() {
  await page.getByTestId('nav-build').click()
  await page.getByTestId('tile').filter({ hasText: 'Export members as CSV' }).locator('.tile-title').click()
  await expect(page.getByTestId('head-row')).toBeVisible()
}

/** A recorded test waiting on the person (FLOW_APP_DEMO_STEP), its Your step opened in its pane on the evidence page,
 * at its details: Replay is beside what it captured. */
async function testRow(id: string) {
  await openStep(page, id)
  const step = page.getByTestId('your-step-item').and(page.locator(`[data-id="${id}"]`))
  if (!(await step.getByTestId('your-step-did').count())) await step.getByTestId('your-step-details-toggle').click()
  return step
}

/** Starts a replay of the recorded test from the list of tests, and waits for its tab. */
async function replay() {
  await (await testRow('T1')).getByTestId('replay').click()
  // The step's pane closes, so the browser pane beside it is in reach.
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('item-pane')).toHaveCount(0)
  await expect(replayTab()).toHaveAttribute('aria-selected', 'true')
}

/** Closes the replay's tab (it ends the replay, or the person's turn); a step's pane over it closes first. */
async function closeReplay() {
  if (await page.getByTestId('item-pane').count()) await page.keyboard.press('Escape')
  await replayTab().getByTestId('close-tab').click()
  await expect(replayTab()).toHaveCount(0)
}

test('Replay beside what a recorded test captured, in its step', async () => {
  await openCard()
  const t1 = await testRow('T1')
  await expect(t1.getByTestId('shot').first()).toBeVisible()
  await expect(t1.getByTestId('replay')).toHaveText('Replay')
  await page.keyboard.press('Escape')
})

test('Replay opens its own tab: setting up, then each step as it plays, the done ones ticked', async () => {
  await openCard()
  await replay()
  // Setting up, said honestly: its data first, no page yet.
  await expect(words()).toHaveText(`Setting up: ${NAME}`)
  await expect(pane().getByTestId('replay-waiting')).toBeVisible()
  await expect(steps()).toHaveText([/Open Members/, /Click Export CSV/, /Confirm the export/, /Wait for the file/, /Get the email/])
  await expect.poll(stepStates).toEqual(['todo', 'todo', 'todo', 'todo', 'todo'])
  // The sign-in: its page shows, still setting up.
  await demo('next')
  await expect(pane().getByTestId('live-frame')).toBeVisible()
  await expect(words()).toHaveText(`Setting up: ${NAME}`)
  await expect(pane().getByTestId('replay-take-over')).toHaveText('Pause and take over')
  await demo('next')
  await expect(words()).toHaveText(`Replaying: ${NAME} · step 1 of 5`)
  await expect.poll(stepStates).toEqual(['current', 'todo', 'todo', 'todo', 'todo'])
  await demo('next')
  await expect(words()).toHaveText(`Replaying: ${NAME} · step 2 of 5`)
  await expect.poll(stepStates).toEqual(['done', 'current', 'todo', 'todo', 'todo'])
  // Flow drives it: the page takes no input, and the ring says so.
  await expect(pane().getByTestId('live-surface')).toHaveAttribute('data-taken', 'false')
  await expect(pane().getByTestId('live-ring')).toBeVisible()
  await expect(pane().getByTestId('browser-toolbar')).toHaveCount(0)
  await shot('playing')
})

test('Pause and take over: yours now, for good; no Hand back, and Shift+Esc goes to the page; closing the tab ends it', async () => {
  // Carries on from the replay at step 2.
  await expect(words()).toHaveText(`Replaying: ${NAME} · step 2 of 5`)
  await pane().getByTestId('replay-take-over').click()
  await expect(words()).toHaveText('Yours now')
  await expect(pane().getByTestId('replay-take-over')).toHaveCount(0)
  // The page is the person's, through the pane's take-over; the step list shows where the replay was.
  await expect(pane().getByTestId('live-surface')).toHaveAttribute('data-taken', 'true')
  await expect(pane().getByTestId('live-ring')).toHaveCount(0)
  await expect.poll(stepStates).toEqual(['done', 'here', 'todo', 'todo', 'todo'])
  expect(await demo('state')).toEqual({ playing: false, ended: 'taken_over', yours: true })
  // No way back: no Hand back (nor Take over) anywhere in the pane, and Shift+Esc is the page's.
  await expect(pane().getByTestId('takeover')).toHaveCount(0)
  await expect(pane().getByRole('button', { name: /hand back|continue/i })).toHaveCount(0)
  await pane().getByTestId('live-surface').press('Shift+Escape')
  await page.waitForTimeout(400)
  await expect(pane().getByTestId('live-surface')).toHaveAttribute('data-taken', 'true')
  await expect(words()).toHaveText('Yours now')
  await shot('yours')
  // Another tab and back: still theirs.
  await pane().locator('[data-testid=pane-tab][data-kind=app]').click()
  await replayTab().click()
  await expect(pane().getByTestId('live-surface')).toHaveAttribute('data-taken', 'true')
  // Closing the tab ends the person's turn, so Flow's own test runs can use the browser again.
  await closeReplay()
  await expect.poll(() => demo('state')).toEqual({ playing: false, ended: 'taken_over', yours: false })
})

test('played to the end: the page stays; Replay finished. Take over to use it.', async () => {
  await openCard()
  await replay()
  for (let i = 0; i < 7; i++) await demo('next')
  await expect(words()).toHaveText('Replay finished. Take over to use it.')
  await expect(toolbar()).toHaveAttribute('data-why', 'done')
  await expect.poll(stepStates).toEqual(['done', 'done', 'done', 'done', 'done'])
  await expect(pane().getByTestId('live-frame')).toBeVisible()
  await expect(pane().getByTestId('replay-take-over')).toHaveText('Take over')
  await shot('finished')
  // Take over is final here too.
  await pane().getByTestId('replay-take-over').click()
  await expect(words()).toHaveText('Yours now')
  await expect(pane().getByTestId('live-surface')).toHaveAttribute('data-taken', 'true')
  await expect.poll(stepStates).toEqual(['done', 'done', 'done', 'done', 'done'])
  expect(await demo('state')).toMatchObject({ ended: 'done', yours: true })
  await closeReplay()
  await expect.poll(() => demo('state')).toMatchObject({ yours: false })
})

test('a step it couldn’t do: which and why, the page left where it broke', async () => {
  await openCard()
  await replay()
  for (let i = 0; i < 3; i++) await demo('next')
  await expect(words()).toHaveText(`Replaying: ${NAME} · step 2 of 5`)
  await demo('break')
  await expect(words()).toHaveText('Replay broke at step 2 of 5')
  await expect(pane().getByTestId('replay-note')).toContainText('Couldn\'t do step 2, Click Export CSV: no Export CSV button on the page.')
  await expect(pane().getByTestId('replay-note')).toContainText('The page is left where it broke.')
  await expect.poll(stepStates).toEqual(['done', 'broke', 'todo', 'todo', 'todo'])
  await expect(pane().getByTestId('live-frame')).toBeVisible()
  await expect(pane().getByTestId('replay-take-over')).toHaveText('Take over')
  await shot('broke')
  await closeReplay()
})

test('a setup that didn’t work: said on the replay, with what may help', async () => {
  await openCard()
  await replay()
  await demo('fail-setup')
  await expect(words()).toHaveText('Couldn’t set up this test')
  const note = pane().getByTestId('replay-note')
  await expect(note).toContainText('Couldn\'t set up this test: the sign-in didn’t work: no Sign in button on the page.')
  // Plain words: no command, port, host or slot number (the app has no button that resets the app's data).
  await expect(note).toContainText('This doesn’t mark the test. Reset the app’s data and try again.')
  await expect(note.locator('code')).toHaveCount(0)
  await expect(note).not.toContainText(/flow |stack|slot|localhost|:\d{2,5}\b/)
  await expect.poll(stepStates).toEqual(['todo', 'todo', 'todo', 'todo', 'todo'])
  await closeReplay()
})

test('while Flow is testing, Replay is saved with Cancel, and opens once Flow’s browser is free', async () => {
  await openCard()
  await demo('busy')
  const t1 = await testRow('T1')
  // Taken back: nothing plays once the browser is free.
  await t1.getByTestId('replay').click()
  const line = t1.getByTestId('replay-refused')
  await expect(line).toHaveAttribute('data-phase', 'saved')
  await expect(line).toContainText('Saved: starts when')
  await line.getByTestId('replay-refused-cancel').click()
  await expect(line).toHaveCount(0)
  // Saved, then started as the test pass ends: its tab opens, as the press asked.
  await t1.getByTestId('replay').click()
  await expect(line).toHaveAttribute('data-phase', 'saved')
  await expect(replayTab()).toHaveCount(0)
  await demo('free')
  await expect(replayTab()).toHaveAttribute('aria-selected', 'true')
  await expect(line).toHaveCount(0)
  await closeReplay()
})

test('where this machine’s Flow has no browser of its own: no Replay, why, and that nothing here changes it', async () => {
  await demo('not-offered')
  // Out of sight and back: the card's replays are asked again.
  await page.getByTestId('nav-review').click()
  await openCard()
  const t1 = await testRow('T1')
  const cant = t1.getByTestId('replay-cant')
  await expect(cant).toHaveAttribute('data-reason', 'cant_replay.no_browser')
  await expect(cant.getByTestId('replay-cant-why')).toHaveText('Replay needs Flow’s own browser, which this machine’s Flow doesn’t run.')
  await expect(cant.getByTestId('replay-cant-then')).toHaveText('Nothing on this machine can change that.')
  await expect(cant.getByTestId('test-again')).toHaveCount(0)
  await expect(t1.getByTestId('replay')).toHaveCount(0)
})
