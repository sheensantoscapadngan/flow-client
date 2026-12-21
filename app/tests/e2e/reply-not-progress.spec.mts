// A chat reply is not a row in the card's progress panel (design.md "One list of what needs you, whatever runs"): the
// panel lists Flow's work on the change (the review, a follow-up, a test pass), and the chat shows its own reply and
// stops it. On busy demo cards (FLOW_APP_DEMO_BUSY: a write-up and a test pass on each, and each reply listed on the
// card's registry while it runs, as the owner lists it), sending a message adds no row on a review or on a change, the
// reply is stopped from the chat, and a reply running in a chat that is not the open one is marked in the chat list.
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeApp } from '../helpers/close-app.mts'

const root = join(import.meta.dirname, '..', '..')
let app: ElectronApplication
let page: Page
let userData: string

test.beforeEach(async () => {
  userData = mkdtempSync(join(tmpdir(), 'flow-app-reply-'))
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ repos: ['/fixture/repo'] }))
  app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root], cwd: root,
    env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '20', FLOW_APP_DEMO_BUSY: '1' } as Record<string, string>
  })
  page = await app.firstWindow()
  page.on('pageerror', (e) => console.log('pageerror:', (e.stack ?? e.message).slice(0, 1500)))
  await page.setViewportSize({ width: 1240, height: 900 })
  await expect(page.getByTestId('board')).toBeVisible({ timeout: 15_000 })
})

test.afterEach(async () => {
  await closeApp(app)
  rmSync(userData, { recursive: true, force: true })
})

const box = () => page.getByTestId('composer-input')
const chip = (id: string) => page.locator(`[data-testid=chat-chip][data-id="${id}"]`)
const rows = () => page.getByTestId('work-entry')

/** The card's status as the app holds it says Flow is answering: the reply is on the card's registry. */
const listed = (card: string) => page.evaluate(async (name) => {
  const s = await (window as unknown as { flow: { task: (n: string) => Promise<{ entries?: { what?: { code?: string } }[] }> } }).flow.task(name)
  return (s.entries ?? []).map((e) => e.what?.code ?? '')
}, card)

test('on a review, a reply adds no row to the progress panel, is stopped from the chat, and is marked on its chat when another is open', async () => {
  await page.getByTestId('nav-review').click()
  await page.getByTestId('tile').filter({ hasText: 'Fix average' }).locator('.tile-title').click()
  await expect(page.getByTestId('head-row')).toBeVisible()
  await page.getByTestId('tab-conversation').click()
  await chip('review').click()
  await expect(rows()).toHaveCount(2)
  const before = (await rows().allTextContents()).map((t) => t.replace(/\d+ min left/, 'N min left'))
  const now = async () => (await rows().allTextContents()).map((t) => t.replace(/\d+ min left/, 'N min left'))

  await box().fill('Run the whole suite')
  await box().press('Enter')
  await expect(page.getByTestId('stop-turn')).toBeVisible()
  // The card's registry lists the reply; the panel does not.
  await expect.poll(() => listed('review-fix-average')).toContain('running.discuss')
  await expect(rows()).toHaveCount(2)
  expect(await now()).toEqual(before)
  await expect(page.getByTestId('next')).not.toContainText(/answering in the chat/i)

  // Another chat opened meanwhile: the chat Flow is answering in says so in the chat list, and is stopped there.
  await chip('c1').click()
  await expect(chip('c1')).toHaveAttribute('data-active', 'true')
  await expect(chip('review').getByTestId('chat-running')).toBeVisible()
  await expect(chip('c1').getByTestId('chat-running')).toHaveCount(0)
  await expect(page.getByTestId('stop-turn')).toHaveCount(0)
  await chip('review').click()
  await page.getByTestId('stop-turn').click()
  await expect(page.getByTestId('turn').last()).toHaveAttribute('data-state', 'stopped', { timeout: 10_000 })
  await expect(chip('review').getByTestId('chat-running')).toHaveCount(0)
  await expect.poll(() => listed('review-fix-average')).not.toContain('running.discuss')
  // The work on the review went on beside it, each with its own Stop.
  await expect(rows()).toHaveCount(2)
  await expect(rows().first().getByTestId('work-stop')).toBeVisible()
})

test('on a change, a reply in one of its chats adds no row to the progress panel and is stopped from the chat', async () => {
  await page.getByTestId('nav-build').click()
  await page.getByTestId('tile').filter({ hasText: 'Export members as CSV' }).locator('.tile-title').click()
  await expect(page.getByTestId('head-row')).toBeVisible()
  await page.getByTestId('tab-conversation').click()
  await chip('c1').click()
  const count = await rows().count()
  expect(count).toBeGreaterThan(0)

  await box().fill('Run the whole suite')
  await box().press('Enter')
  await expect(page.getByTestId('stop-turn')).toBeVisible()
  await expect.poll(() => listed('members-csv')).toContain('running.chat')
  await expect(rows()).toHaveCount(count)
  await expect(page.getByTestId('next')).not.toContainText(/answering in the chat/i)
  await expect(chip('c1').getByTestId('chat-running')).toBeVisible()

  await box().press('Escape')
  await expect(page.getByTestId('turn').last()).toHaveAttribute('data-state', 'stopped', { timeout: 10_000 })
  await expect(rows()).toHaveCount(count)
})
