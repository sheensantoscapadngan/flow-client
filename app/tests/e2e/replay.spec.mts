// Replay a test in the app (design.md section 41, "In the app"), on the demo data's replay (src/main/fixtures-replay.ts)
// moved on by hand (FLOW_APP_DEMO_REPLAY=manual, globalThis.flowDemoReplay), so nothing races a clock: "Export members
// as CSV" has a recorded browser test (five steps) and one whose recording can't be replayed. Replay sits beside the
// test's video on its behaviour row and in the list of tests; it opens a tab of its own in the pane with the steps
// beside the page (the demo's stand-in page, main/standin-browser.ts, through the same live view as a real browser),
// says where it is, and has one control, Pause and take over, after which the page is the person's for good: no Hand
// back, and Shift+Esc goes to the page. Its endings (played every step, a step it couldn't do, a setup that didn't
// work) and the refusals say so in plain words. Views go to docs/ux/replay-*.png.
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeApp } from '../helpers/close-app.mts'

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
    // Replay beside a test's video on the old Behaviour view's rows and tests list, which a record from before 0.5.0 still gets.
    env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_DEMO_OLD_VIEW: '1', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '20',
      FLOW_APP_DEMO_REPLAY: 'manual', FLOW_APP_BROWSER_ENDPOINT: '' } as Record<string, string>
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
  await page.getByTestId('tab-behaviour').click()
}

/** The list of tests on Behaviour, with a test opened to its run. */
async function testRow(id: string) {
  const fold = page.getByTestId('tests-fold')
  if ((await fold.getAttribute('data-open')) === null) await fold.getByTestId('tests-fold-toggle').click()
  const row = fold.locator(`[data-testid=test-row][data-id="${id}"]`)
  if (!(await row.getByTestId('test-detail').count())) await row.getByTestId('test-row-toggle').click()
  return row.getByTestId('test-detail')
}

/** Starts a replay of the recorded test from the list of tests, and waits for its tab. */
async function replay() {
  await (await testRow('T1')).getByTestId('replay').click()
  await expect(replayTab()).toHaveAttribute('aria-selected', 'true')
}

/** Closes the replay's tab (it ends the replay, or the person's turn). */
async function closeReplay() {
  await replayTab().getByTestId('close-tab').click()
  await expect(replayTab()).toHaveCount(0)
}

test('Replay beside a recorded test’s video; Can’t replay this test, with why, for a refused one; nothing for one without', async () => {
  await openCard()
  // On the behaviour row its test proves: the test, opened in place under the row.
  const list = page.getByTestId('what-it-does')
  await expect(list.getByTestId('behaviour-item').first()).toBeVisible()
  if (await list.locator('[data-testid="proven-fold"][aria-expanded="false"]').count()) await list.getByTestId('proven-fold').click()
  const row = page.getByTestId('behaviour-item').filter({ has: page.locator('[data-behaviour-id="A1"]') }).first()
  if ((await row.getAttribute('data-open')) === null) await row.getByTestId('behaviour-open').click()
  const proof = row.getByTestId('behaviour-proof')
  // The test shows in full under the first row it proves, as the tab lists them (rows that need the person first), and
  // by name under the others: on A1 it is either.
  const also = proof.getByTestId('evidence-also-name').filter({ hasText: NAME })
  const own = proof.getByTestId('evidence-item').filter({ has: page.getByTestId('evidence-item-toggle').filter({ hasText: NAME }) })
  await expect(also.or(own).first()).toBeVisible()
  let t1 = proof.getByTestId('evidence-also-peek')
  if (await also.count()) {
    if ((await also.getAttribute('aria-expanded')) === 'false') await also.click()
  } else {
    const toggle = own.getByTestId('evidence-item-toggle')
    if ((await toggle.getAttribute('aria-expanded')) === 'false') await toggle.click()
    t1 = own
  }
  await expect(t1.getByTestId('evidence-video').first()).toBeVisible()
  await expect(t1.getByTestId('replay')).toHaveText('Replay')
  // In the list of tests: the recorded one, the refused one (why on hover), and one with no recording.
  await expect((await testRow('T1')).getByTestId('replay')).toBeVisible()
  const cant = (await testRow('T2')).getByTestId('replay-cant')
  await expect(cant).toHaveText('Can’t replay this test')
  await expect(cant).toHaveAttribute('title', 'Can’t replay this test: it answers a dialog the page opened.')
  await expect((await testRow('T2')).getByTestId('replay')).toHaveCount(0)
  await expect((await testRow('T3')).getByTestId('replay')).toHaveCount(0)
  await expect((await testRow('T3')).getByTestId('replay-cant')).toHaveCount(0)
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

test('where this machine’s Flow has no browser of its own: no Replay, and the line why', async () => {
  await demo('not-offered')
  // Out of sight and back: the card's replays are asked again.
  await page.getByTestId('nav-review').click()
  await openCard()
  const t1 = await testRow('T1')
  await expect(t1.getByTestId('replay-not-offered')).toHaveText("Replay needs Flow's own browser, which this machine's Flow doesn't run.")
  await expect(t1.getByTestId('replay')).toHaveCount(0)
})
