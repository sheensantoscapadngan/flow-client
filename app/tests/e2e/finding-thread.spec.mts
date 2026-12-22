// A finding decided in its own thread is decided as its row's button would decide it (design.md section 19, "Decided
// in conversation"): the thread's agent records it through its tool once the person has decided, never while they are
// still weighing it; the reply says "Recorded: … · Change", and the row folds where it is, as after a click, saying it
// was decided in conversation, while the next one opens. Opening it from that line shows the conversation; Change from
// the chat opens its choices again. Demo data: the stand-in agent of fixtures-decide.ts (threadFinding). No screenshot.
import { _electron as electron, expect, test, type ElectronApplication, type Locator, type Page } from '@playwright/test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeApp } from '../helpers/close-app.mts'

const root = join(import.meta.dirname, '..', '..')
const CARD = 'Make average handle empty lists'
let app: ElectronApplication
let page: Page
let userData: string

test.beforeAll(async () => {
  userData = mkdtempSync(join(tmpdir(), 'flow-app-finding-thread-'))
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ repos: ['/fixture/repo'] }))
  app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root], cwd: root,
    env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '20',
      FLOW_APP_DEMO_FINDINGS: 'average-empty-lists' } as Record<string, string>
  })
  page = await app.firstWindow()
  page.on('pageerror', (e) => console.log('pageerror:', (e.stack ?? e.message).slice(0, 1500)))
  await page.setViewportSize({ width: 1240, height: 860 })
})

test.afterAll(async () => {
  await closeApp(app)
  rmSync(userData, { recursive: true, force: true })
})

const row = (title: string) => page.getByTestId('finding').filter({ hasText: title })
/** Whether a finding's row is open: its title is the button that opens it. */
const expanded = (r: Locator) => r.locator('button[aria-expanded]').first()

async function send(r: Locator, words: string) {
  const box = r.getByTestId('finding-thread').locator('textarea')
  await box.fill(words)
  await box.press('Enter')
}

test('a finding decided in its thread folds its row as a click does, saying so, with Change from the chat', async () => {
  await page.getByTestId('nav-build').click()
  await page.getByTestId('tile').filter({ hasText: CARD }).first().click()
  await expect(page.getByTestId('head-row')).toBeVisible()
  await expect(page.getByTestId('next')).toContainText('3 serious findings need your decision.')
  await page.getByTestId('next').getByTestId('primary').click()
  await expect(page.getByTestId('finding')).toHaveCount(3)
  const first = row('Off by one in average()')
  if (!(await first.getByTestId('finding-thread').isVisible())) await expanded(first).click()

  // Still weighing it: the agent answers and records nothing.
  await send(first, 'Is this worth fixing?')
  await expect(first.getByTestId('chat')).toHaveAttribute('data-busy', 'false', { timeout: 10_000 })
  await expect(first.getByTestId('chat').getByTestId('turn')).toHaveCount(1)
  await expect(first.getByTestId('chat-recorded')).toHaveCount(0)
  await expect(expanded(first)).toHaveAttribute('aria-expanded', 'true')

  // Decided there: recorded as its Drop would be. The row folds where it is, saying what was decided and where, and
  // the next one still to decide opens, as after a click.
  await send(first, 'Drop it, the report rounds it again anyway')
  await expect(first.getByTestId('finding-decided')).toHaveText('Won’t fix', { timeout: 10_000 })
  await expect(expanded(first)).toHaveAttribute('aria-expanded', 'false')
  await expect(first.getByTestId('finding-conversation')).toHaveText('Decided in conversation')
  await expect(page.getByTestId('finding').first()).toHaveAttribute('data-decided', 'drop')
  await expect(expanded(row('Rounding drops the last digit'))).toHaveAttribute('aria-expanded', 'true')
  await expect(page.getByTestId('next')).toContainText('2 serious findings need your decision.')

  // That line opens the row on its conversation, which says what was recorded under the reply, and the reason.
  await first.getByTestId('finding-conversation').click()
  await expect(expanded(first)).toHaveAttribute('aria-expanded', 'true')
  await expect(first.getByTestId('finding-conversation')).toHaveCount(0)
  await expect(first.getByTestId('chat-recorded')).toContainText('Recorded: Drop')
  await expect(first.getByTestId('finding-decided-why')).toContainText('the report rounds it again anyway')

  // Change from the chat: the row's choices again, ready to decide.
  await first.getByTestId('chat-recorded-change').click()
  await expect(first.getByTestId('decide-drop')).toBeVisible()
  await first.getByTestId('decide-defer').click()
  await first.getByLabel('Reason').fill('A separate change covers the report')
  await first.getByTestId('decide-save').click()
  // Decided on the row now: it no longer says it was decided in conversation.
  await expect(first.getByTestId('finding-decided')).not.toHaveText('Won’t fix')
  await expect(first.getByTestId('finding-conversation')).toHaveCount(0)
})
