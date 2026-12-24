// Flow's own ways, reached from a chat on the person's change (design.md section 53; shared/chatsteps.ts,
// fixtures-chatsteps.ts), on demo data. Asked to push, open the pull request, test or approve the plan, the reply has that
// step's own button under it, once, until something else is said or it is clicked. A change worked out in a chat is offered
// there. A finding decided in a chat is decided on its row. An edit asked for while Flow works on the code waits over that
// chat's box with Cancel, and in the Next panel only when that chat is not on screen.
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeApp } from '../helpers/close-app.mts'
import { screenshot } from '../helpers/screenshot.mts'

const root = join(import.meta.dirname, '..', '..')
const shots = join(root, 'test-results', 'shots')
let app: ElectronApplication
let page: Page
let userData: string

async function launch(more: Record<string, string> = {}) {
  userData = mkdtempSync(join(tmpdir(), 'flow-app-chat-steps-'))
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ repos: ['/fixture/repo'] }))
  app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root], cwd: root,
    env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '20', ...more } as Record<string, string>
  })
  page = await app.firstWindow()
  page.on('pageerror', (e) => console.log('pageerror:', (e.stack ?? e.message).slice(0, 1500)))
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1280, 860))
  await page.setViewportSize({ width: 1280, height: 860 })
  await expect(page.getByTestId('board')).toBeVisible({ timeout: 15_000 })
}

test.afterEach(async () => {
  await closeApp(app)
  rmSync(userData, { recursive: true, force: true })
})

const shoot = async (name: string) => {
  mkdirSync(shots, { recursive: true })
  await screenshot(page, join(shots, `chat-steps-${name}.png`))
}

async function openChat(title: string) {
  await page.getByTestId('nav-build').click()
  await page.getByTestId('tile').filter({ hasText: title }).locator('.tile-title').click()
  await expect(page.getByTestId('change-title')).toBeVisible()
  await page.getByTestId('tab-conversation').click()
}
async function say(text: string) {
  const turns = await page.getByTestId('user-message').count()
  await page.getByTestId('composer-input').fill(text)
  await page.getByTestId('composer-input').press('Enter')
  await expect(page.getByTestId('user-message')).toHaveCount(turns + 1)
  await expect(page.getByTestId('turn').last()).toHaveAttribute('data-state', 'done', { timeout: 20_000 })
}
const step = () => page.getByTestId('chat-step')
const go = () => step().getByTestId('chat-step-go')

test('a step asked for in a chat has its own button under the reply, until it is clicked or something else is said', async () => {
  await launch()
  await openChat('Export members as CSV')
  await say('Open the PR')
  await expect(step()).toHaveCount(1)
  await expect(go()).toHaveText(/Open the (pull request|PR now)/)
  await expect(page.getByTestId('chat-step-says')).toContainText(/final checks|Not done yet/)
  // Under the reply and in sight, with nothing to scroll to.
  await expect(go()).toBeInViewport({ ratio: 1 })
  await shoot('open-pr')
  await say('Does the export stream its rows?')
  await expect(step()).toHaveCount(0)

  await say('Run the tests')
  await expect(go()).toHaveText('Run the tests')
  await go().click()
  await expect(step()).toHaveCount(0)
  // The card says how it goes, as when its own button starts it.
  await expect(page.getByTestId('next')).toHaveAttribute('data-state', 'running', { timeout: 10_000 })

  await say('Rebase on main')
  await expect(page.getByTestId('chat-proposal').getByTestId('chat-proposal-main')).toHaveText(/^Bring this change up to date with/)
  await page.getByTestId('update-base-not-now').click()
  await expect(page.getByTestId('chat-proposal')).toHaveCount(0)
})

test('a push of edits nobody checked offers their check first, with one Done discussing, then the push', async () => {
  await launch()
  await openChat('Show reports in the viewer’s timezone')
  const start = page.getByTestId('chat-new')
  if (await start.isVisible()) await start.click()
  await say('Fix the label on the weekly report')
  await say('Push it')
  await expect(step()).toHaveAttribute('data-step', 'done_discussing')
  await expect(page.getByTestId('chat-done')).toHaveCount(1)
  await expect(step().getByTestId('chat-done')).toHaveText('Done discussing')
  await expect(page.getByTestId('chat-step-says')).toHaveText('Flow checks the edits made here first. Then you can push.')
  await expect(step().getByTestId('chat-done')).toBeInViewport({ ratio: 1 })
  await shoot('check-then-push')
  await step().getByTestId('chat-done').click()
  await expect(step()).toHaveAttribute('data-step', 'push', { timeout: 10_000 })
  await expect(go()).toHaveText('Push it')
  await shoot('push')
})

test('the plan’s chat offers the plan’s approval as the card does, and a change is worked out in a chat', async () => {
  await launch()
  await openChat('Add retries to webhook delivery')
  await say('Approve the plan')
  await expect(go()).toHaveText(await page.getByTestId('primary').innerText().then((t) => t.replace(/\s*⌘.*$/s, '').trim()))

  await openChat('Export members as CSV')
  await say('From now on, the export leaves out people who left')
  const offer = page.getByTestId('change-offer')
  await expect(offer.getByTestId('change-summary')).toHaveText(/The export leaves out people who left/i)
  await expect(offer.getByTestId('change-make')).toBeInViewport({ ratio: 1 })
  await shoot('change')
  await offer.getByTestId('change-make').click()
  await expect(page.getByTestId('change-offer').getByTestId('item-change')).toContainText('Changing to')
})

test('a finding decided in a chat is recorded under the reply, and decided on its row', async () => {
  await launch()
  await openChat('Make average handle empty lists')
  if (await page.getByTestId('chat-new').isVisible()) await page.getByTestId('chat-new').click()
  await say('Drop the finding: the caller never sends one')
  await expect(page.getByTestId('chat-recorded')).toContainText('Recorded: Drop it')
  await shoot('decided')
})

test('an edit asked for while Flow works on the code waits in its chat with Cancel, listed once', async () => {
  await launch({ FLOW_APP_DEMO_BUSY: '1' })
  await openChat('Export members as CSV')
  await say('Rename the Joined column to Member since')
  const waiting = page.getByTestId('chat-edits-waiting')
  await expect(waiting.getByTestId('chat-edit-kept')).toHaveText(['Rename the Joined column to Member since'])
  await expect(waiting.getByTestId('chat-edits-when')).toHaveText(/^Flow makes it here when the test pass finishes \(about \d+ min\)\.$/)
  const row = page.getByTestId('work-saved').and(page.locator('[data-kind="chat.edit"]'))
  await expect(row).toHaveCount(0)
  await say('Also right-align the numbers')
  await expect(waiting.getByTestId('chat-edit-kept')).toHaveCount(2)
  await shoot('edits-waiting')

  // On another tab the panel lists it, with Cancel; back in its chat it goes from the click.
  await page.getByTestId('tab-behaviour').click()
  await expect(row).toContainText('Making the edit you asked for in the chat · Saved: starts when the test pass finishes')
  await page.getByTestId('tab-conversation').click()
  await waiting.getByTestId('chat-edits-cancel').click()
  await expect(waiting).toHaveCount(0)
  await page.getByTestId('tab-behaviour').click()
  await expect(row).toHaveCount(0)
})
