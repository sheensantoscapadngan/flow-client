// Replaying a test that ran commands (design.md section 41): on the demo card "Export orders as JSON from the command
// line" (FLOW_APP_DEMO_CLI=1), whose replays run for real in a real terminal of the tab (src/main/fixtures-replay-cli.ts:
// the engine's own player, lib/flowcommands.py, and a stand-in for acme's `shop`). Replay plays the test's commands one
// after the other beside its steps; Pause and take over, between two commands or while one runs, makes the terminal the
// person's for good; what can't be replayed says why. Replay is on the rows and on the recording too, quietly. Views go
// to docs/ux/replay-terminal-*.png and docs/ux/replay-rows-*.png.
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeApp } from '../helpers/close-app.mts'

const root = join(import.meta.dirname, '..', '..')
const shots = join(root, 'docs', 'ux')
const CARD = 'Export orders as JSON from the command line'
let app: ElectronApplication
let page: Page
let userData: string

test.beforeAll(async () => {
  userData = mkdtempSync(join(tmpdir(), 'flow-app-replay-cli-'))
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ repos: ['/fixture/repo'] }))
  app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root],
    cwd: root,
    env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '20',
      FLOW_APP_DEMO_CLI: '1' } as Record<string, string>
  })
  page = await app.firstWindow()
  page.on('pageerror', (e) => console.log('pageerror:', (e.stack ?? e.message).slice(0, 1500)))
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1360, 860))
  await page.setViewportSize({ width: 1360, height: 860 })
  await page.getByTestId('nav-build').click()
  await page.getByTestId('tile').filter({ hasText: CARD }).locator('.tile-title').click()
  await page.getByTestId('tab-behaviour').click()
  await expect(page.getByTestId('evidence-page')).toBeVisible()
})

test.afterAll(async () => {
  await closeApp(app)
  rmSync(userData, { recursive: true, force: true })
})

/** How the demo's next replays go (src/main/fixtures-replay-cli.ts). */
const demo = (op: string) => app.evaluate((_e, o) => void (globalThis as unknown as { flowDemoCommands: (op: string) => unknown }).flowDemoCommands(o), op)

async function shot(name: string) {
  for (const theme of ['light', 'dark'] as const) {
    await app.evaluate(({ nativeTheme }, t) => (nativeTheme.themeSource = t), theme)
    await page.emulateMedia({ colorScheme: theme })
    await page.waitForTimeout(300)
    const png = await app.evaluate(async ({ BrowserWindow }) =>
      (await BrowserWindow.getAllWindows().find((w) => !w.webContents.isOffscreen())!.capturePage()).toPNG().toString('base64'))
    writeFileSync(join(shots, `${name}-${theme}.png`), Buffer.from(png, 'base64'))
  }
  await app.evaluate(({ nativeTheme }) => (nativeTheme.themeSource = 'light'))
  await page.emulateMedia({ colorScheme: 'light' })
}

const pane = () => page.getByTestId('replay-pane')
const words = () => pane().getByTestId('replay-words')
/** It plays to its end, however busy the machine is. */
const finished = () => expect(words()).toHaveText('Replay finished. Take over to use it.', { timeout: 20_000 })
const screen = () => pane().getByTestId('terminal-screen').locator('.xterm-rows')
const states = () => pane().getByTestId('replay-step').evaluateAll((els) => els.map((e) => e.getAttribute('data-state')))
/** The behaviour's detail that `id` is a test of, opened from its row. */
async function detail(key: string) {
  await page.getByTestId('evidence-page').locator(`[data-testid="page-item"][data-key="${key}"]`).click()
  await expect(page.getByTestId('item-pane-body')).toHaveAttribute('data-item', key)
  return page.getByTestId('item-pane')
}

async function closeTab() {
  await page.getByTestId('browser-pane').locator('[data-testid=pane-tab][data-kind=replay]').getByTestId('close-tab').click()
  await expect(pane()).toHaveCount(0)
}

/** Presses Replay in a behaviour's detail, opened from its row unless it is open. */
async function replay(key: string) {
  const at = page.getByTestId('item-pane-body')
  if ((await at.count()) && (await at.getAttribute('data-item')) !== key) await page.getByTestId('item-back').click()
  const open = (await at.count()) ? page.getByTestId('item-pane') : await detail(key)
  await open.getByTestId('replay').click()
  await expect(pane()).toBeVisible()
}

const type = async (text: string) => {
  await pane().getByTestId('terminal-screen').click()
  await page.keyboard.type(text)
  await page.keyboard.press('Enter')
}

test('Replay plays a test’s commands one after the other in a terminal, beside its steps, to its end', async () => {
  await replay('scenario:T1')
  await expect(pane().getByTestId('replay-step')).toHaveText([/Every order is printed as JSON/, /Only the paid orders/, /An unknown format is refused/])
  // Each command under its step's name.
  await expect(pane().getByTestId('replay-command').first()).toHaveText('./bin/shop orders export --format json')
  await expect(words()).toHaveText(/^Replaying: .* · step \d of 3$/)
  await expect(pane().getByTestId('replay-take-over')).toHaveText('Pause and take over')
  await expect(screen()).toContainText('$ ./bin/shop orders export --format json')
  // Until it is taken over, nothing typed reaches it.
  await type('echo not-mine')
  await expect.poll(states).toEqual(['done', 'current', 'todo'])
  // Every column shows: none under the scrollbar.
  const box = pane().getByTestId('terminal-screen')
  const [right, columns] = await box.evaluate((el) => [el.getBoundingClientRect().right, el.querySelector('.xterm-screen')!.getBoundingClientRect().right])
  expect(columns).toBeLessThanOrEqual(right - 14)
  await shot('replay-terminal-playing')
  await finished()
  await expect.poll(states).toEqual(['done', 'done', 'done'])
  // The last command failed when the test ran too: it plays as it did then.
  await expect(screen()).toContainText("shop: unknown format 'xml'")
  await expect(screen()).not.toContainText('not-mine')
  await expect(pane().getByTestId('replay-note')).toHaveCount(0)
  await shot('replay-terminal-done')
})

test('taken over after its end, the terminal is the person’s, where the test ran', async () => {
  await pane().getByTestId('replay-take-over').click()
  await expect(words()).toHaveText('Yours now')
  await expect(pane().getByTestId('replay-take-over')).toHaveCount(0)
  await expect(screen()).toContainText('tester@build-box shop$')
  await expect.poll(states).toEqual(['done', 'done', 'done'])
  await type('./bin/shop orders export --format xml || echo mi"n"e')
  await expect(screen()).toContainText('mine')
  await shot('replay-terminal-yours')
  // Leaving its shell ends it, and says so.
  await type('exit')
  await expect(words()).toHaveText('This terminal has ended')
  await closeTab()
})

test('taken over between two commands: no other starts, and it is the person’s at once', async () => {
  await demo('gap')
  await replay('scenario:T1')
  await expect(screen()).toContainText('Exported 3 orders as JSON')
  await pane().getByTestId('replay-take-over').click()
  await expect(words()).toHaveText('Yours now')
  await expect.poll(states).toEqual(['here', 'todo', 'todo'])
  await type('echo mi"n"e')
  await expect(screen()).toContainText('mine')
  await expect(screen()).not.toContainText('--status paid')
  await closeTab()
  await demo('plain')
})

test('taken over while a command runs: the keys go to it, and once it ends the shell is the person’s', async () => {
  await demo('hold')
  await replay('scenario:T1')
  await expect(screen()).toContainText('Anything else to export?')
  await type('ABC-101')
  await expect(screen()).not.toContainText('Exporting')
  await pane().getByTestId('replay-take-over').click()
  await expect(words()).toHaveText('Yours now')
  await type('ABC-102')
  await expect(screen()).toContainText('Exporting ABC-102 too')
  await type('echo mi"n"e')
  await expect(screen()).toContainText('mine')
  await expect(screen()).not.toContainText('--status paid')
  await closeTab()
  await demo('plain')
})

test('while something else has the app it waits its turn, says what for, and Cancel calls it off', async () => {
  await demo('queue')
  await replay('scenario:T3')
  await expect(pane().getByTestId('replay-before')).toHaveText(/^Waiting for .* to finish$/)
  await expect(words()).toHaveText(/^Waiting its turn: /)
  // Nothing runs yet, so there is nothing to pause or take over.
  await expect(pane().getByTestId('replay-take-over')).toHaveCount(0)
  await shot('replay-terminal-waiting')
  await pane().getByTestId('replay-cancel').click()
  await expect(pane()).toHaveCount(0)
  // Asked again, it starts by itself once its turn comes.
  await page.getByTestId('item-pane').getByTestId('replay').click()
  await expect(pane().getByTestId('replay-before')).toHaveText(/^Waiting for /)
  await demo('free')
  await finished()
  await closeTab()
})

test('one that can’t start says why; one that can’t be replayed says so in its place, with what to do', async () => {
  await demo('gone')
  await page.getByTestId('item-pane').getByTestId('replay').click()
  await expect(words()).toHaveText('The replay didn’t start')
  await expect(pane().getByTestId('replay-note')).toContainText('Can’t replay this test: the folder it ran in is gone.')
  await expect(pane().getByTestId('replay-take-over')).toHaveCount(0)
  await closeTab()
  await demo('plain')
  await page.getByTestId('item-back').click()
  const cant = (await detail('problem:T9/c1')).getByTestId('replay-cant')
  await expect(cant).toHaveAttribute('data-reason', 'cant_replay.script_gone')
  await expect(cant.getByTestId('replay-cant-why')).toContainText('Can’t replay this test: a file it runs is gone.')
  await page.getByTestId('item-back').click()
})

const item = (key: string) => page.getByTestId('evidence-page').locator(`[data-testid="page-item"][data-key="${key}"]`)
/** The quiet Replay beside a row's or a tile's own button. */
const quiet = (key: string) => item(key).locator('xpath=..').getByTestId('replay-quiet')

test('what was seen is said once: a row whose title says it has no Saw, and its detail says it nowhere else', async () => {
  const row = item('problem:T9/c1')
  const title = (await row.getByTestId('item-title').textContent())!
  await expect(row.getByTestId('item-saw')).toHaveCount(0)
  await expect(row.getByTestId('item-expected')).toHaveText('Expected: --fields prints only the fields asked for')
  const open = await detail('problem:T9/c1')
  await expect(open.getByTestId('item-pane-title')).toHaveText(title)
  await expect(open.getByTestId('pane-saw')).toHaveText('Expected: --fields prints only the fields asked for')
  await expect(open.getByTestId('pane-caption').filter({ hasText: title })).toHaveCount(0)
  await page.getByTestId('item-back').click()
})

test('Replay is on the rows, quietly: one press plays the row’s test without opening it', async () => {
  await expect(quiet('scenario:T1')).toHaveText('Replay')
  await expect(quiet('scenario:T1')).toHaveAccessibleName(/^Replay: /)
  await shot('replay-rows')
  await quiet('scenario:T1').click()
  await expect(pane()).toBeVisible()
  await expect(page.getByTestId('item-pane')).toHaveCount(0)
  await expect(pane().getByTestId('replay-step')).toHaveCount(3)
  // Pressed while it plays, or once it has: the same tab, never a second one.
  await finished()
  await expect(page.getByTestId('browser-pane').locator('[data-testid=pane-tab][data-kind=replay]')).toHaveCount(1)
  await closeTab()
  // The row itself still opens with a click on its middle.
  await detail('scenario:T1')
})

test('Replay is on the recording too: its terminal’s bar runs the commands again, beside playing the recording', async () => {
  const term = page.getByTestId('item-pane').getByTestId('terminal').first()
  await expect(term.getByTestId('replay-quiet')).toHaveText('Replay')
  // Watching what was recorded is another thing, in other words.
  await term.getByTestId('terminal-play').click()
  await expect(term).toHaveAttribute('data-state', 'ended', { timeout: 30_000 })
  await expect(term.getByTestId('terminal-play')).toHaveText('Watch again')
  await shot('replay-recording')
  await demo('gap')
  await term.getByTestId('replay-quiet').click()
  await expect(pane()).toBeVisible()
  // While it plays, the detail says so in words once; on the recording it is the mark alone, and shows the same replay.
  await expect(page.getByTestId('item-pane').getByTestId('replay')).toHaveText('Show the replay')
  await expect(term.getByTestId('replay-quiet')).toHaveText('')
  await expect(term.getByTestId('replay-quiet')).toHaveAccessibleName(/^Show the replay: /)
  await demo('plain')
  await closeTab()
  await expect(term.getByTestId('replay-quiet')).toHaveText('Replay')
  await page.getByTestId('item-back').click()
})

test('a test with a page and commands plays both in the order they ran, in the one tab, and both are then there to look at', async () => {
  await demo('page')
  // The card's tests as they are now: asked again by the press.
  await replay('scenario:T3')
  const place = pane().getByTestId('replay-place')
  await expect(words()).toHaveText(/step 1 of 2$/)
  await expect(place).toHaveAttribute('data-show', 'page')
  await expect(pane().getByTestId('live-frame')).toBeVisible()
  await expect(pane().getByTestId('replay-step').first()).toHaveText(/The orders page lists the three orders/)
  await shot('replay-both-page')
  // Its command: the same tab turns to the terminal.
  await expect(place).toHaveAttribute('data-show', 'terminal', { timeout: 15_000 })
  await expect(screen()).toContainText("shop: unknown format 'xml'")
  await finished()
  await expect.poll(states).toEqual(['done', 'done'])
  await pane().getByTestId('replay-show-page').click()
  await expect(place).toHaveAttribute('data-show', 'page')
  await expect(pane().getByTestId('live-frame')).toBeVisible()
  await pane().getByTestId('replay-show-terminal').click()
  await expect(screen()).toContainText("shop: unknown format 'xml'")
  await shot('replay-both-done')
  // Taken over, both are the person's.
  await pane().getByTestId('replay-take-over').click()
  await expect(words()).toHaveText('Yours now')
  await type('echo mi"n"e')
  await expect(screen()).toContainText('mine')
  await closeTab()
  await demo('plain')
})
