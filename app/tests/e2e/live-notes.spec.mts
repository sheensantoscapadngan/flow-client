// Live sessions' notes in a chat (design.md section 45), on the demo data's stand-in turns (src/main/fixtures-live.ts):
// a message that waits behind the same conversation open in a terminal says so, with Take it over (confirmed), and
// goes on once taken over; where Flow summarised the earlier messages for the agent, a note opens to that summary;
// and the box frees the moment the answer is whole, while Flow's bookkeeping after it still runs, so the next message
// can be written and sent at once. Views go to docs/ux/live-*.png, light and dark.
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

test('where Flow summarised the earlier messages, the note opens to what it gave the agent', async () => {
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
