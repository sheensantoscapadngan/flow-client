// Notifications (design.md "Notifications") in the demo data, where they are recorded and never shown
// (main/notifier.ts RecordingNotifier, `__flowNotified`). FLOW_APP_NOTICES=quick watches the demo boards, with short
// waits. A card comes to need the person with the window hidden, then with none at all: one notification, in the words
// of its Next panel, and a click opens the card where that panel's button goes. A chat reply is told. Settings'
// Notifications: the switches, a test, and what it says when the system refuses. Views go to
// docs/ux/notifications-*.png in light and dark.
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeApp } from '../helpers/close-app.mts'
import { screenshot } from '../helpers/screenshot.mts'

const root = join(import.meta.dirname, '..', '..')
const shots = join(root, 'docs', 'ux')
let app: ElectronApplication
let page: Page
let userData: string

type Sent = { id: string; title: string; body: string; sound: boolean; gone: boolean }
type Main = {
  __flowNotified: { sent: Sent[]; count: number; refuse: boolean; click: (id?: string) => boolean }
  __flowNet?: Record<string, unknown>
  __flowNetCalls?: Record<string, number>
  __flowFeed: { send: (l: unknown) => void; board: () => boolean }
  __flowFixtures: { task: (name: string) => Promise<{ task: unknown }> }
}

test.beforeEach(async () => {
  userData = mkdtempSync(join(tmpdir(), 'flow-app-notices-'))
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ repos: ['/fixture/repo'] }))
  app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root], cwd: root,
    env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '20',
      FLOW_APP_DEMO_FEED: '1', FLOW_APP_NOTICES: 'quick' } as Record<string, string>
  })
  page = await app.firstWindow()
  await sized(page)
})
test.afterEach(async () => {
  await closeApp(app)
  rmSync(userData, { recursive: true, force: true })
})

const sized = async (p: Page) => {
  await p.setViewportSize({ width: 1280, height: 900 })
  await expect(p.getByTestId('nav-build')).toBeVisible()
}
const sent = () => app.evaluate(() => (globalThis as unknown as Main).__flowNotified.sent)
const badge = () => app.evaluate(() => (globalThis as unknown as Main).__flowNotified.count)
const click = (id?: string) => app.evaluate((_e, i) => (globalThis as unknown as Main).__flowNotified.click(i), id)
const sidebar = async (p = page) => (await Promise.all(['nav-build', 'nav-review'].map((id) => p.getByTestId(id).locator('.count').textContent({ timeout: 1000 }).catch(() => '0'))))
  .reduce((n, t) => n + Number(t), 0)

/** The card being built, waiting on a finding: listed so, its status that of the demo card with one to decide. */
const needsDeciding = () => app.evaluate(() => {
  const g = globalThis as unknown as Main
  g.__flowNet ??= {}
  g.__flowNet.tasks = { change: (v: { name: string }[]) => v.map((t) => (t.name === 'login-rate-limit'
    ? { ...t, running: false, working: null, phase: 'needs_you', needsYou: 1, next: { action: 'needs-you', why: 'a finding to decide', state: 'needs_you' } } : t)) }
  g.__flowNet.task = { change: async (v: { task: unknown }, name: string) => (name === 'login-rate-limit' ? { ...(await g.__flowFixtures.task('average-empty-lists')), task: v.task } : v) }
  g.__flowFeed.send({ type: 'board', rev: 2 })
})

/** Past the first listing, which tells nothing of the demo cards that wait already. */
async function settled(p = page) {
  await expect.poll(() => app.evaluate(() => (globalThis as unknown as Main).__flowFeed.board())).toBe(true)
  await expect.poll(badge).toBeGreaterThan(0)
  await expect.poll(async () => (await badge()) - (await sidebar(p))).toBe(0)
  await p.waitForTimeout(1500)
  expect(await sent()).toEqual([])
}

test('a card that comes to need the person with the window hidden is told once, and a click opens it where it is decided', async () => {
  await settled()
  const before = await badge()
  await needsDeciding()
  await expect.poll(async () => (await sent()).length).toBe(1)
  const [one] = await sent()
  expect(one).toMatchObject({ body: 'A serious finding needs your decision.', sound: true, gone: false })
  await expect.poll(badge).toBe(before + 1)
  await expect.poll(sidebar).toBe(before + 1)
  // More lines about the same thing: still one.
  for (let i = 3; i < 6; i++) {
    await app.evaluate((_e, rev) => (globalThis as unknown as Main).__flowFeed.send({ type: 'board', rev }), i)
    await page.waitForTimeout(400)
  }
  expect(await sent()).toHaveLength(1)

  await click()
  // The card, on Decisions, at the finding: where the Next panel's own button goes. Its words are the panel's.
  await expect(page.getByTestId('change-title')).toHaveText(one.title)
  await expect(page.getByTestId('next-says')).toHaveText(one.body)
  await expect(page.getByTestId('tab-decisions')).toHaveAttribute('aria-current', 'page')
  expect((await sent())[0].gone).toBe(true)
})

test('with no window at all, a click makes one, on the card', async () => {
  test.skip(process.platform !== 'darwin', 'On Linux closing the last window quits the app.')
  await settled()
  await page.close()
  await needsDeciding()
  await expect.poll(async () => (await sent()).length).toBe(1)
  const [one] = await sent()
  const opened = app.waitForEvent('window')
  await click()
  const next = await opened
  await sized(next)
  await expect(next.getByTestId('change-title')).toHaveText(one.title)
  await expect(next.getByTestId('tab-decisions')).toHaveAttribute('aria-current', 'page')
})

test('a reply in a card’s chat is told while Flow is not in front, and a click opens the chat', async () => {
  await settled()
  await page.getByTestId('tile').filter({ hasText: 'webhook' }).first().locator('.tile-title').click()
  const title = await page.getByTestId('change-title').textContent()
  await page.getByTestId('tab-conversation').click()
  await page.getByTestId('composer-input').first().fill('Does it retry on a timeout too?')
  await page.keyboard.press('Enter')
  await page.getByTestId('nav-review').click()
  await expect.poll(async () => (await sent()).map((s) => [s.title, s.body]), { timeout: 20_000 }).toEqual([[title, 'Flow replied in the chat.']])
  await click()
  await expect(page.getByTestId('change-title')).toHaveText(title!)
  await expect(page.getByTestId('tab-conversation')).toHaveAttribute('aria-current', 'page')
})

test("Settings' Notifications: on by default, kinds behind a row, a test, what it says when refused, and off at once", async () => {
  await settled()
  await page.getByTestId('nav-settings').click()
  const box = page.getByTestId('notifications')
  await expect(box).toBeVisible()
  await expect(box.getByTestId('notices-on')).toBeChecked()
  await expect(box.getByTestId('notices-sound')).toBeChecked()
  await expect(box.getByTestId('notices-kinds')).toContainText('Cards, pull requests, chat replies')
  await expect(box.getByTestId('notices-cards')).toHaveCount(0)
  // On a Mac the way to the system's own page is there before anything was sent or refused.
  const system = box.getByTestId('notices-system')
  await expect(system).toHaveCount(process.platform === 'darwin' ? 1 : 0)
  await shot('closed')

  // A test shows one, and says so; it claims no permission it can't read.
  await box.getByTestId('notices-test').click()
  await expect.poll(async () => (await sent()).map((s) => s.title)).toEqual(['Flow can notify you'])
  await expect(box.getByTestId('notices-test-says')).toContainText("Sent. If you didn't see it")
  if (process.platform === 'darwin') await expect(system).toBeVisible()
  await shot('sent')
  await click('test')
  await expect(box).toBeVisible()

  await box.getByTestId('notices-kinds').click()
  await box.getByTestId('notices-prs').uncheck()
  await box.getByTestId('notices-sound').uncheck()
  await shot('kinds')
  await expect.poll(() => (JSON.parse(readFileSync(join(userData, 'settings.json'), 'utf8')) as { notices?: unknown }).notices)
    .toEqual({ on: true, sound: false, cards: true, prs: false, chats: true })

  // The system refuses the next one: said here, with the way to its settings.
  await app.evaluate(() => void ((globalThis as unknown as Main).__flowNotified.refuse = true))
  await box.getByTestId('notices-test').click()
  await expect(box.getByTestId('notices-refused')).toBeVisible()
  if (process.platform === 'darwin') {
    await expect(box.getByTestId('notices-refused')).toContainText("macOS didn't show Flow's last notification")
    await expect(system).toBeVisible()
  }
  await box.getByTestId('notices-kinds').click()
  await shot('refused')
  await app.evaluate(() => void ((globalThis as unknown as Main).__flowNotified.refuse = false))
  await box.getByTestId('notices-test').click()
  await expect(box.getByTestId('notices-refused')).toHaveCount(0)

  // Off: the rest of the section goes, the icon is clear, and a card that needs the person says nothing.
  const said = (await sent()).length
  await box.getByTestId('notices-on').uncheck()
  await expect(box.getByTestId('notices-sound')).toHaveCount(0)
  await expect.poll(badge).toBe(0)
  await needsDeciding()
  await page.waitForTimeout(1500)
  expect(await sent()).toHaveLength(said)
  await box.getByTestId('notices-on').check()
  await expect.poll(badge).toBeGreaterThan(0)
  await expect(box.getByTestId('notices-sound')).not.toBeChecked()
})

/** The section in light and dark. */
async function shot(name: string) {
  mkdirSync(shots, { recursive: true })
  const el = page.getByTestId('notifications')
  await el.scrollIntoViewIfNeeded()
  for (const theme of ['light', 'dark'] as const) {
    await app.evaluate(({ nativeTheme }, t) => (nativeTheme.themeSource = t), theme)
    await page.emulateMedia({ colorScheme: theme })
    await page.waitForTimeout(250)
    await screenshot(el, join(shots, `notifications-${name}-${theme}.png`))
  }
  await app.evaluate(({ nativeTheme }) => (nativeTheme.themeSource = 'light'))
  await page.emulateMedia({ colorScheme: 'light' })
}
