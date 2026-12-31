// Live sessions' notes in a chat (design.md section 45), on the demo data's stand-in turns (src/main/fixtures-live.ts):
// a message that waits behind the same conversation open in a terminal says so, with Take it over (confirmed), and
// goes on once taken over; on an older chat, where an earlier Flow summarised the earlier messages for the agent, a
// note opens to that summary; the box frees the moment the answer is whole, while Flow's bookkeeping after it still
// runs, so the next message can be written and sent at once; and while the AI tool itself summarises the earlier
// messages, the reply's status line says so, Stop still works, and one quiet line stays under the reply once the
// messages were replaced. Views go to docs/ux/live-*.png, light and dark.
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeApp } from '../helpers/close-app.mts'

const root = join(import.meta.dirname, '..', '..')
const shots = join(root, 'docs', 'ux')
let app: ElectronApplication
let page: Page
let userData: string

test.beforeAll(async () => {
  userData = mkdtempSync(join(tmpdir(), 'flow-app-live-notes-'))
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ repos: ['/fixture/repo'] }))
  app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root],
    cwd: root,
    env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '4' } as Record<string, string>
  })
  await app.evaluate(({ shell }) => {
    shell.openExternal = async () => {}
  })
  page = await app.firstWindow()
  page.on('pageerror', (e) => console.log('pageerror:', (e.stack ?? e.message).slice(0, 1500)))
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1280, 820))
  await page.setViewportSize({ width: 1280, height: 820 })
})

test.afterAll(async () => {
  await closeApp(app)
  rmSync(userData, { recursive: true, force: true })
})

async function shot(name: string) {
  for (const theme of ['light', 'dark'] as const) {
    await app.evaluate(({ nativeTheme }, t) => (nativeTheme.themeSource = t), theme)
    await page.emulateMedia({ colorScheme: theme })
    await page.waitForTimeout(300)
    const png = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].capturePage()).toPNG().toString('base64'))
    writeFileSync(join(shots, `live-${name}-${theme}.png`), Buffer.from(png, 'base64'))
  }
  await app.evaluate(({ nativeTheme }) => (nativeTheme.themeSource = 'light'))
  await page.emulateMedia({ colorScheme: 'light' })
}

const box = () => page.getByTestId('composer-input')
const turns = () => page.getByTestId('turn')

async function ask(words: string) {
  await box().fill(words)
  await box().press('Enter')
}

/** The built card's chat (each test opens it, so one runs alone as well as after the others). */
async function openChat() {
  await page.getByTestId('nav-build').click()
  await page.getByTestId('tile').filter({ hasText: 'Export members as CSV' }).locator('.tile-title').click()
  await expect(page.getByTestId('head-row')).toBeVisible()
  await page.getByTestId('tab-conversation').click()
  await expect(page.getByTestId('chat-strip')).toBeVisible()
  await expect(box()).toBeVisible()
}

test('a message behind the conversation open in a terminal waits, says so, and goes on once taken over', async () => {
  await openChat()
  await ask('Are you there? Check the export once more')
  const waiting = page.getByTestId('chat-waiting')
  await expect(waiting).toHaveText(/This conversation is open in the terminal: your message goes on when that session ends\./)
  await expect(waiting).toHaveCount(1)
  // Still waiting: the turn has no answer, and Stop is the way out.
  await expect(turns().last()).toHaveAttribute('data-state', 'running')
  await expect(page.getByTestId('stop-turn')).toBeVisible()
  await shot('terminal')
  // Take it over asks first: nothing ends on one click.
  await waiting.getByTestId('chat-take-over').click()
  const confirm = page.getByTestId('chat-take-over-confirm')
  await expect(confirm).toBeVisible()
  await expect(confirm).toContainText('The session open in the terminal ends, and your message goes on here.')
  await confirm.getByRole('button', { name: 'Take it over' }).click()
  await expect(turns().last()).toHaveAttribute('data-state', 'done', { timeout: 15_000 })
  await expect(page.getByTestId('answer').last()).toContainText('initial value')
  // Once the message went on, the wait is no longer said.
  await expect(page.getByTestId('chat-waiting')).toHaveCount(0)
})

test('on an older chat, where Flow summarised the earlier messages, the note opens to what it gave the agent', async () => {
  await openChat()
  await ask('Remind me what we settled about the export')
  await expect(turns().last()).toHaveAttribute('data-state', 'done', { timeout: 15_000 })
  const note = page.getByTestId('chat-summary').last()
  await expect(note).toContainText('Earlier messages summarised for Flow')
  await expect(note).not.toContainText('an empty list exports a header row only')
  await note.getByRole('button', { name: 'Earlier messages summarised for Flow' }).click()
  await expect(note).toContainText('Settled: an empty list exports a header row only.')
  await expect(note).toContainText('They prefer short answers')
  await shot('summary')
})

test('the box frees the moment the answer is whole, while Flow finishes after it; a message sent then goes next', async () => {
  await openChat()
  await ask('And the empty list, what does the export write?')
  await expect(turns().last()).toHaveAttribute('data-state', 'done', { timeout: 15_000 })
  await expect(page.getByTestId('answer').last()).toContainText('initial value')
  // The stand-in's bookkeeping runs on for a while: the box is Send, not Stop, all along.
  await expect(page.getByTestId('stop-turn')).toHaveCount(0)
  await box().fill('Thanks. Now the dark theme')
  await expect(page.getByTestId('send')).toBeEnabled()
  await shot('answered')
  const before = await turns().count()
  await box().press('Enter')
  // It waits only for the bookkeeping, then goes out as the next turn, in order.
  await expect(page.getByTestId('user-message').last()).toContainText('Thanks. Now the dark theme', { timeout: 15_000 })
  await expect(turns()).toHaveCount(before + 1)
  await expect(turns().last()).toHaveAttribute('data-state', 'done', { timeout: 15_000 })
  await expect(page.getByTestId('queued')).toHaveCount(0)
})

// ------------------------------------------------------------------------------------------------ the tool summarises

const SUMMARISING = 'Summarising earlier messages…'
/** The last reply's status line (its work row), as it reads on the screen now; '' when the reply shows none. Read in
 * one look: counting the row and then reading it would wait for a row that went away in between. */
const statusLine = async () => ((await turns().last().getByTestId('work-row').allTextContents())[0] ?? '').trim()
/** Waits for the status line to read `want`, looking often: a state of the demo's lasts about a second. */
const statusReads = (want: string | RegExp) =>
  expect.poll(statusLine, { intervals: [40], timeout: 10_000 })[typeof want === 'string' ? 'toBe' : 'toMatch'](want as never)
const summaryNotes = () => turns().last().getByTestId('chat-summary')

test('while the AI tool summarises before its first words, the status line says so, then the reply arrives with one quiet line', async () => {
  await openChat()
  await ask('Go back over the whole export and tell me what we settled')
  await statusReads(SUMMARISING)
  await expect(turns().last()).toHaveAttribute('data-state', 'running')
  await expect(page.getByTestId('stop-turn')).toBeVisible()
  await shot('summarising')
  // The summary ends: the line goes back to its usual words before the reply's first ones.
  await statusReads('Starting…')
  await expect(turns().last()).toHaveAttribute('data-state', 'done', { timeout: 15_000 })
  await expect(turns().last().getByTestId('answer')).toContainText('an empty list writes the header row only')
  expect(await statusLine()).not.toContain(SUMMARISING)
  // One quiet line under that reply, with nothing to open: the tool keeps its own summary.
  await expect(summaryNotes()).toHaveCount(1)
  await expect(summaryNotes()).toHaveText('Earlier messages summarised for Flow')
  await expect(summaryNotes().locator('svg')).toHaveCount(0)
  await expect(summaryNotes().getByRole('button')).toBeDisabled()
  await shot('summarised')
})

test('after words and tool calls the status line says it too, and the line shows once, live and after the chat is opened again', async () => {
  await openChat()
  await ask('Check every column of the export against the plan')
  // The reply already holds words and a finished tool call: the summarising comes before anything else.
  await statusReads(SUMMARISING)
  await expect(turns().last().getByTestId('work-row')).toBeVisible()
  await statusReads('Working…')
  // It summarises a second time in the same reply.
  await statusReads(SUMMARISING)
  await expect(turns().last()).toHaveAttribute('data-state', 'done', { timeout: 15_000 })
  await expect(turns().last().getByTestId('answer')).toContainText('Every column matches')
  await expect(summaryNotes()).toHaveCount(1)
  await expect(summaryNotes().locator('svg')).toHaveCount(0)
  // Closed and opened again, the chat reads the same from what was kept.
  await page.getByTestId('nav-review').click()
  await openChat()
  await expect(turns().last().getByTestId('answer')).toContainText('Every column matches')
  await expect(summaryNotes()).toHaveCount(1)
  await expect(summaryNotes()).toHaveText('Earlier messages summarised for Flow')
  await expect(summaryNotes().locator('svg')).toHaveCount(0)
  await expect(turns().last()).not.toContainText(SUMMARISING)
})

test('Stop while the AI tool summarises ends the reply at once, and the next message is answered in the same chat', async () => {
  await openChat()
  await ask('Go back over the whole export once more')
  await statusReads(SUMMARISING)
  const before = await turns().count()
  await page.getByTestId('stop-turn').click()
  await expect(turns().last()).toHaveAttribute('data-state', 'stopped', { timeout: 5_000 })
  await expect(turns().last().getByTestId('turn-stopped')).toBeVisible()
  await expect(turns().last()).not.toContainText(SUMMARISING)
  await expect(summaryNotes()).toHaveCount(0)
  await expect(page.getByTestId('turn-failed')).toHaveCount(0)
  await ask('What does the export write for one member?')
  await expect(turns()).toHaveCount(before + 1)
  await expect(turns().last()).toHaveAttribute('data-state', 'done', { timeout: 15_000 })
  await expect(turns().last().getByTestId('answer')).toContainText('Here is how that part works today')
})

test('when the AI tool cannot summarise, the status line stops saying so, and the reply carries on or fails with Try again', async () => {
  await openChat()
  // It fails after the reply's first words, and the reply goes on.
  await ask('Carry on with the export')
  await statusReads(SUMMARISING)
  await expect(turns().last().getByTestId('answer').first()).toContainText('Carrying on with the export.')
  await statusReads('')
  await expect(turns().last()).toHaveAttribute('data-state', 'done', { timeout: 15_000 })
  await expect(turns().last().getByTestId('answer').last()).toContainText('one row for each member')
  await expect(summaryNotes()).toHaveCount(0)
  await expect(turns().last().getByTestId('turn-failed')).toHaveCount(0)

  // It fails, and the reply ends in an error.
  await ask('One more pass over the export')
  await statusReads(SUMMARISING)
  await expect(turns().last()).toHaveAttribute('data-state', 'failed', { timeout: 15_000 })
  await expect(turns().last().getByTestId('turn-error')).toHaveText('Flow couldn’t answer.')
  await expect(turns().last().getByTestId('turn-retry')).toHaveText('Try again')
  await expect(turns().last()).not.toContainText(SUMMARISING)
  await expect(summaryNotes()).toHaveCount(0)

  // The agent ends while it summarises before its first words: another answers, and no failure shows.
  await ask('Pick up where we left off')
  await statusReads(SUMMARISING)
  await statusReads('Starting…')
  await expect(turns().last()).toHaveAttribute('data-state', 'done', { timeout: 15_000 })
  await expect(turns().last().getByTestId('answer')).toContainText('Picking up from the export')
  await expect(turns().last().getByTestId('turn-failed')).toHaveCount(0)
  await expect(summaryNotes()).toHaveCount(0)

  // The agent ends while it summarises after its first words: the reply fails, as any other.
  await ask('Finish the long check of the export')
  await statusReads(SUMMARISING)
  await expect(turns().last()).toHaveAttribute('data-state', 'failed', { timeout: 15_000 })
  await expect(turns().last().getByTestId('turn-error')).toHaveText('Flow couldn’t answer.')
  await expect(turns().last().getByTestId('turn-retry')).toHaveText('Try again')
  await expect(turns().last()).not.toContainText(SUMMARISING)
  await expect(summaryNotes()).toHaveCount(0)
})
