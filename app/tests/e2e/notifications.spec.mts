// Notifications (design.md "Notifications") in the demo data, where they are recorded and never shown
// (main/notifier.ts RecordingNotifier, `__flowNotified`). FLOW_APP_NOTICES=quick watches the demo boards, with short
// waits. A card comes to need the person with the window hidden, then with none at all: one notification, in the words
// of its Next panel, and a click opens the card where that panel's button goes. A chat reply is told, and its click opens
// the very conversation it is in: a chat, or a thread where it was asked, however its panel was left. Settings'
// Notifications: the switches, a test, and what it says when macOS refuses. FLOW_APP_NOTICES=ask is a Mac where nobody
// answered yet (every other run counts as answered): the bar at the top through its whole path, and Settings agreeing.
// Views go to docs/ux/notifications-*.png in light and dark.
import { _electron as electron, expect, test, type ElectronApplication, type Locator, type Page } from '@playwright/test'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeApp } from '../helpers/close-app.mts'
import { screenshot } from '../helpers/screenshot.mts'

const root = join(import.meta.dirname, '..', '..')
const shots = join(root, 'docs', 'ux')
const narrow = process.env.FLOW_APP_SHOTS || join(root, 'test-results', 'shots')
let app: ElectronApplication
let page: Page
let userData: string

type Sent = { id: string; title: string; body: string; sound: boolean; gone: boolean }
type Main = {
  __flowNotified: { sent: Sent[]; count: number; prepared: number; tried: number; refuse: boolean; asking: boolean; click: (id?: string) => boolean }
  __flowNet?: Record<string, unknown>
  __flowNetCalls?: Record<string, number>
  __flowFeed: { send: (l: unknown) => void; board: () => boolean }
  __flowFixtures: { task: (name: string) => Promise<{ task: unknown }> }
}

async function launch(notices: 'quick' | 'ask' = 'quick', demo: Record<string, string> = {}) {
  app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root], cwd: root,
    env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '20',
      FLOW_APP_DEMO_FEED: '1', FLOW_APP_NOTICES: notices, ...demo } as Record<string, string>
  })
  page = await app.firstWindow()
  await sized(page)
}
test.beforeEach(async () => {
  userData = mkdtempSync(join(tmpdir(), 'flow-app-notices-'))
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ repos: ['/fixture/repo'] }))
  await launch()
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

/** The card being built, waiting on the person: listed so, its status that of the demo card `like`, with a finding to
 * decide unless said. */
const needsDeciding = (like = 'average-empty-lists') => app.evaluate((_e, like) => {
  const g = globalThis as unknown as Main
  g.__flowNet ??= {}
  g.__flowNet.tasks = { change: (v: { name: string }[]) => v.map((t) => (t.name === 'login-rate-limit'
    ? { ...t, running: false, working: null, phase: 'needs_you', needsYou: 1, next: { action: 'needs-you', why: 'a finding to decide', state: 'needs_you' } } : t)) }
  g.__flowNet.task = { change: async (v: { task: unknown }, name: string) => (name === 'login-rate-limit' ? { ...(await g.__flowFixtures.task(like)), task: v.task } : v) }
  g.__flowFeed.send({ type: 'board', rev: 2 })
}, like)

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

/** A card's page, from its board. */
async function openCard(title: string, board: 'build' | 'review' = 'build') {
  await page.getByTestId(`nav-${board}`).click()
  await page.getByTestId('tile').filter({ hasText: title }).first().locator('.tile-title').click()
  await expect(page.getByTestId('head-row')).toBeVisible()
}
const panel = (p = page) => p.getByTestId('inline-ask')
const chips = () => page.getByTestId('ask-dock-chip')
const told = async (n = 1) => {
  await expect.poll(async () => (await sent()).length, { timeout: 20_000 }).toBe(n)
  return (await sent())[n - 1]
}
/** Whole on the screen: neither scrolled away nor under the window's edge. */
const inView = (el: Locator) => expect.poll(() => el.evaluate((e) => {
  const b = e.getBoundingClientRect()
  return b.height > 0 && b.top >= 0 && b.top < innerHeight - 20 && b.left >= 0 && b.right <= innerWidth + 1
})).toBe(true)

/** A question asked on the last decision on the record of a built card: the page is scrolled down to it. */
async function askOnDecision() {
  await openCard('Export members as CSV')
  await page.getByTestId('tab-decisions').click()
  await page.getByTestId('decisions-record-line').click()
  const row = page.getByTestId('decisions-record-rows').getByTestId('decision').last()
  const id = (await row.getAttribute('data-ask-row'))!
  await row.focus()
  await page.keyboard.press('a')
  await panel().locator('textarea').fill('What else did we weigh here?')
  await panel().locator('textarea').press('Enter')
  return id
}
/** The panel is open at that decision, with the question and Flow's answer, on the tab it was asked on. */
async function atDecision(id: string, p = page) {
  await expect(p.getByTestId('tab-decisions')).toHaveAttribute('aria-current', 'page')
  await expect(panel(p)).toHaveCount(1)
  await expect(panel(p)).toHaveAttribute('data-thread', `members-csv/${id}`)
  await expect(panel(p)).toContainText('What else did we weigh here?')
  await expect(panel(p).getByTestId('answer').last()).toBeVisible()
  await inView(panel(p))
}

test('a reply in a thread whose panel was left open: the click leaves it open, where it was asked', async () => {
  await settled()
  const id = await askOnDecision()
  const one = await told()
  expect(one.title).toBe('Export members as CSV')
  // What it is about, in its own words; never an id, nor "the chat" it isn't in.
  expect(one.body).toMatch(/^Flow replied about “.{4,90}”\.$/)
  await click()
  await atDecision(id)
  await inView(page.locator(`[data-testid=decision][data-ask-row="${id}"]`))
  // It stays: nothing on its way moves the page off it, nor puts it on the dock.
  await page.waitForTimeout(1000)
  await atDecision(id)
  await expect(chips()).toHaveCount(0)
})

test('a reply in a thread minimized, or closed, with the person on another page: the click opens it at its decision', async () => {
  await settled()
  const id = await askOnDecision()
  await panel().getByTestId('ask-minimize').click()
  await page.getByTestId('nav-review').click()
  await told()
  await click()
  await atDecision(id)
  await inView(page.locator(`[data-testid=decision][data-ask-row="${id}"]`))
  await expect(page.locator(`[data-testid=decision][data-ask-row="${id}"]`)).toHaveAttribute('data-asking', '')
  await expect(chips()).toHaveCount(0)

  // Closed: no chip is left, and the click opens it all the same, from the card's own Chat tab.
  await panel().locator('textarea').fill('And what would change our mind?')
  await panel().locator('textarea').press('Enter')
  await panel().getByTestId('inline-close').click()
  await expect(chips()).toHaveCount(0)
  await page.getByTestId('tab-conversation').click()
  await told(2)
  await click()
  await atDecision(id)
  await expect(panel()).toContainText('And what would change our mind?')
})

test('a reply in a thread with no window at all: the click makes one, with the thread open', async () => {
  test.skip(process.platform !== 'darwin', 'On Linux closing the last window quits the app.')
  await settled()
  const id = await askOnDecision()
  await page.close()
  await told()
  const opened = app.waitForEvent('window')
  await click()
  const next = await opened
  await sized(next)
  await atDecision(id, next)
})

test('a reply in one of a card’s chats: the click opens that chat, not the one shown last', async () => {
  await settled()
  await openCard('Add retries to webhook delivery')
  await page.getByTestId('tab-conversation').click()
  await page.getByTestId('chat-new').click()
  const chat = page.getByTestId('chat-chip').last()
  await expect(chat).toHaveAttribute('data-active', 'true')
  const id = await chat.getAttribute('data-id')
  await page.getByTestId('composer-input').first().fill('How are failed deliveries logged today?')
  await page.keyboard.press('Enter')
  // Back on Plan, then away: Plan is what the card would open on.
  await page.locator('[data-testid=chat-chip][data-id=plan]').getByRole('button').first().click()
  await page.getByTestId('nav-review').click()
  expect((await told()).body).toBe('Flow replied in the chat.')
  await click()
  await expect(page.getByTestId('tab-conversation')).toHaveAttribute('aria-current', 'page')
  await expect(page.locator(`[data-testid=chat-chip][data-id="${id}"]`)).toHaveAttribute('data-active', 'true')
  await expect(page.getByTestId('user-message')).toContainText('How are failed deliveries logged today?')
})

test('on a review: a reply in a finding’s own thread opens that row at it, and one asked on its changes opens them', async () => {
  await settled()
  await openCard('Fix average', 'review')
  await page.getByTestId('tab-decisions').click()
  // One folded away with the tidy-ups, so the row is not on the page until it is unfolded.
  await page.getByTestId('tidy-toggle').click()
  const row = page.getByTestId('tidy').getByTestId('finding-row').last()
  const key = await row.getAttribute('data-entity')
  const title = await row.getByTestId('finding-title').textContent()
  await row.getByTestId('finding-ask').click()
  await row.locator('textarea').fill('Is this worth raising?')
  await row.locator('textarea').press('Enter')
  await page.getByTestId('nav-build').click()
  expect((await told()).body).toContain(title!.slice(0, 40))
  await click()
  await expect(page.getByTestId('tab-decisions')).toHaveAttribute('aria-current', 'page')
  const there = page.locator(`[data-testid=finding-row][data-entity="${key}"]`)
  await expect(there.getByTestId('thread')).toContainText('Is this worth raising?')
  await inView(there)
  // In its row, and there only.
  await expect(panel()).toHaveCount(0)

  // Asked on the changes themselves, over the card's page.
  await page.getByTestId('head-row').getByTestId('view-changes').or(page.getByTestId('head-row').getByTestId('pr-size')).click()
  const line = page.getByTestId('changes').getByText('const sum_values')
  await line.selectText()
  await line.dispatchEvent('mouseup')
  await page.getByTestId('selection-ask').getByRole('button', { name: 'Ask' }).click()
  await panel().locator('textarea').fill('Why is this here?')
  await panel().locator('textarea').press('Enter')
  const key2 = await panel().getAttribute('data-thread')
  await panel().getByTestId('ask-minimize').click()
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('changes')).toHaveCount(0)
  await page.getByTestId('nav-build').click()
  await told(2)
  await click()
  await expect(page.getByTestId('changes')).toBeVisible()
  await expect(panel()).toHaveAttribute('data-thread', key2!)
  await expect(panel()).toContainText('Why is this here?')
  await inView(panel())
})

test('a reply in a plan review point’s own thread opens that row at it, though another opens by itself', async () => {
  await closeApp(app)
  await launch('quick', { FLOW_APP_DEMO_PLAN_REVIEW: 'webhook-retries' })
  await settled()
  await openCard('Add retries to webhook delivery')
  await page.getByTestId('tab-decisions').click()
  const row = page.getByTestId('plan-review-row').last()
  await expect(row.getByTestId('plan-review-row-body')).toHaveCount(0)
  await row.getByTestId('plan-review-row-open').click()
  const key = await row.getAttribute('data-entity')
  await row.getByTestId('plan-review-ask').click()
  await row.getByTestId('plan-review-thread').locator('textarea').fill('What would break without it?')
  await row.getByTestId('plan-review-thread').locator('textarea').press('Enter')
  await page.getByTestId('nav-review').click()
  expect((await told()).body).toMatch(/^Flow replied about “.{4,90}”\.$/)
  await click()
  const there = page.locator(`[data-testid=plan-review-row][data-entity="${key}"]`)
  await expect(there.getByTestId('plan-review-thread')).toContainText('What would break without it?')
  await inView(there.getByTestId('plan-review-row-open'))
  await expect(panel()).toHaveCount(0)
})

test('a card whose Next panel asks for a click, not a place: the panel is brought into view and marked, and nothing is pressed', async () => {
  await settled()
  await page.setViewportSize({ width: 1280, height: 420 })
  // Its plan is ready to approve, and the person had left the card scrolled down past its panel.
  await needsDeciding('webhook-retries')
  const one = await told()
  expect(one.body).toBe('The plan is ready. Read it, then approve it to start the build.')
  await openCard(one.title)
  await page.getByTestId('tab-behaviour').click()
  await page.locator('.content').evaluate((el) => el.scrollTo(0, el.scrollHeight))
  await expect.poll(() => page.getByTestId('next').evaluate((el) => el.getBoundingClientRect().bottom)).toBeLessThan(0)
  await click(one.id)
  const next = page.getByTestId('next')
  await expect(next.getByTestId('next-says')).toHaveText(one.body)
  await expect(next).toHaveAttribute('data-focused', 'true')
  await inView(next)
  // Still waiting for the person's own click.
  await expect(next.getByTestId('primary')).toHaveText(/Approve/)
  await expect(next).not.toHaveAttribute('data-focused', 'true')
})

test('a reply that landed behind other windows, its panel put on the dock since: the chip says it is new, until it is seen', async () => {
  await settled()
  // The window has not the keyboard (a hidden one here always says it has).
  const keyboard = (has: boolean) => page.evaluate((h) => {
    document.hasFocus = () => h
    if (h) window.dispatchEvent(new Event('focus'))
  }, has)
  // The first answer they watch come in; the next one comes with them at another app.
  const id = await askOnDecision()
  await told()
  await keyboard(false)
  await panel().locator('textarea').fill('And what would change our mind?')
  await panel().locator('textarea').press('Enter')
  await told(2)
  // Another card's page, without a look at this one.
  await page.getByTestId('nav-review').click()
  await expect(chips().getByTestId('ask-unread')).toHaveCount(1)
  // Opened again and looked at, it is new no more.
  await chips().locator('button').first().click()
  await atDecision(id)
  await keyboard(true)
  await panel().getByTestId('ask-minimize').click()
  await expect(chips()).toHaveCount(1)
  await expect(chips().getByTestId('ask-unread')).toHaveCount(0)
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
    // One got through, so macOS's own question is known to be answered.
    .toEqual({ on: true, sound: false, cards: true, prs: false, chats: true, ...(process.platform === 'darwin' && { macAnswered: true }) })

  // macOS refuses the next one: said here and in the bar at the top, with the way to its settings, until one gets
  // through. (Linux never says it refused one.)
  if (process.platform === 'darwin') {
    await now({ refuse: true })
    await box.getByTestId('notices-test').click()
    await expect(row(box)).toHaveAttribute('data-held', 'blocked')
    await expect(row(box)).toContainText('Notifications are off for Flow in macOS')
    await expect(page.getByTestId('notice-bar')).toHaveAttribute('data-bar', 'blocked')
    await expect(system).toBeVisible()
    await box.getByTestId('notices-kinds').click()
    await shot('refused')
    await now({ refuse: false })
    await box.getByTestId('notices-test').click()
    await expect(row(box)).not.toHaveAttribute('data-held', 'blocked')
    await expect(page.getByTestId('notice-bar')).toHaveCount(0)
  }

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
  // Switched on again on a Mac, one is sent to see whether it works.
  await expect.poll(async () => (await sent()).length).toBe(said + (process.platform === 'darwin' ? 1 : 0))
})

const row = (box: Locator) => box.getByTestId('notices-test-row')
const now = (how: { refuse?: boolean; asking?: boolean }) => app.evaluate((_e, h) => void Object.assign((globalThis as unknown as Main).__flowNotified, h), how)
const touched = () => app.evaluate(() => {
  const n = (globalThis as unknown as Main).__flowNotified
  return n.prepared + n.tried
})
/** The person comes back to Flow. */
const back = () => app.evaluate(({ app }) => void app.emit('browser-window-focus', {}, null))
const kept = () => (JSON.parse(readFileSync(join(userData, 'settings.json'), 'utf8')) as { notices?: unknown }).notices

test.describe('a Mac where nobody answered yet', () => {
  test.skip(process.platform !== 'darwin', 'Linux asks nobody, so there is no bar.')
  test.beforeEach(async () => {
    await closeApp(app)
    await launch('ask')
  })

  test('Flow asks, macOS is asked, it refuses, and it gets through: the bar says each, and Settings the same', async () => {
    const bar = page.getByTestId('notice-bar')
    const box = page.getByTestId('notifications')
    // The demo's cards need the person: Flow asks, and nothing touched macOS's notifications. The icon counts already.
    await expect(bar).toHaveText('Get notified when a card needs you, even with Flow in the background.Not nowTurn on')
    await expect.poll(badge).toBeGreaterThan(0)
    expect(await touched()).toBe(0)
    await expect(page.getByRole('status').filter({ has: bar })).toHaveCount(1)
    await barShot('ask')
    await page.getByTestId('nav-settings').click()
    await expect(box.getByTestId('notices-on')).not.toBeChecked()
    await expect(row(box)).toHaveCount(0)

    // Turn on, by keyboard. macOS is asking: said at once, in both.
    await now({ asking: true })
    await bar.getByTestId('notice-bar-on').focus()
    await page.keyboard.press('Enter')
    await expect(bar).toHaveText('macOS is asking whether Flow can notify you. Choose Allow, at the top right of your screen.')
    await expect(box.getByTestId('notices-on')).toBeChecked()
    await expect(row(box)).toHaveAttribute('data-held', 'asking')
    await expect(row(box)).toContainText('macOS is asking whether Flow can notify you')
    await expect(box.getByTestId('notices-system')).toBeVisible()
    await page.getByTestId('nav-build').click()
    await barShot('asking')

    // They choose Don't Allow: the next one is refused. System Settings, and back, still off: it stays.
    await now({ asking: false, refuse: true })
    await expect(bar).toHaveText('Notifications are off for Flow in macOS. Allow them in System Settings.Not nowOpen System Settings')
    await barShot('blocked')
    await page.getByTestId('nav-settings').click()
    await expect(row(box)).toHaveAttribute('data-held', 'blocked')
    await bar.getByTestId('notice-bar-system').click()
    await back()
    await expect(bar).toHaveAttribute('data-bar', 'blocked')
    expect(await sent()).toEqual([])

    // Allowed there: back in Flow, the confirmation gets through and the bar goes, everywhere.
    await now({ refuse: false })
    await back()
    await expect(bar).toHaveCount(0)
    await expect(row(box)).not.toHaveAttribute('data-held', 'blocked')
    expect((await sent()).map((s) => s.title)).toEqual(['Flow can notify you'])
  })

  test('Not now is for good, for both questions, and the switch in Settings is the way back', async () => {
    await page.getByTestId('notice-bar-no').click()
    const bar = () => page.getByTestId('notice-bar')
    await expect(bar()).toHaveCount(0)
    await expect.poll(badge).toBe(0)
    await closeApp(app)
    await launch('ask')
    const box = page.getByTestId('notifications')
    await page.getByTestId('nav-settings').click()
    await expect(box.getByTestId('notices-on')).not.toBeChecked()
    await page.waitForTimeout(1000)
    await expect(bar()).toHaveCount(0)
    expect(await touched()).toBe(0)

    // Ticked: the same as Turn on. Allowed, there is no bar at all, and Settings says one was sent.
    await box.getByTestId('notices-on').check()
    await expect(box.getByTestId('notices-test-says')).toContainText("Sent. If you didn't see it")
    await expect(bar()).toHaveCount(0)
    expect((await sent()).map((s) => s.title)).toEqual(['Flow can notify you'])

    // Refused later, and Not now: only Settings says so from then on, until the switch is ticked again.
    await now({ refuse: true })
    await box.getByTestId('notices-test').click()
    await bar().getByTestId('notice-bar-no').click()
    await expect(bar()).toHaveCount(0)
    await expect(row(box)).toHaveAttribute('data-held', 'blocked')
    await expect.poll(kept).toMatchObject({ on: true, hushed: true })
    await back()
    await box.getByTestId('notices-test').click()
    await page.waitForTimeout(500)
    await expect(bar()).toHaveCount(0)
    await box.getByTestId('notices-on').uncheck()
    await box.getByTestId('notices-on').check()
    await expect(bar()).toHaveAttribute('data-bar', 'blocked')
  })
})

/** The top of the window with the bar, wide and narrow, in light and dark; the wide ones are the docs'. */
async function barShot(name: string) {
  const shown = page.getByTestId('notice-bar')
  for (const width of [1280, 800]) {
    await page.setViewportSize({ width, height: 420 })
    for (const theme of ['light', 'dark'] as const) {
      await dressed(theme)
      // Nothing cut off or pushed out, however narrow.
      expect(await shown.evaluate((el) => [el, ...el.querySelectorAll('*')].every((x) => x.scrollWidth <= x.clientWidth + 1 || !x.clientWidth))).toBe(true)
      await screenshot(page, width === 1280 ? join(shots, `notifications-bar-${name}-${theme}.png`) : join(narrow, `notifications-bar-${name}-${theme}-${width}.png`))
    }
  }
  await dressed('light')
  await page.setViewportSize({ width: 1280, height: 900 })
}

/** The section in light and dark. */
async function shot(name: string) {
  mkdirSync(shots, { recursive: true })
  const el = page.getByTestId('notifications')
  await el.scrollIntoViewIfNeeded()
  for (const theme of ['light', 'dark'] as const) {
    await dressed(theme)
    await screenshot(el, join(shots, `notifications-${name}-${theme}.png`))
  }
  await dressed('light')
}

async function dressed(theme: 'light' | 'dark') {
  await app.evaluate(({ nativeTheme }, t) => (nativeTheme.themeSource = t), theme)
  await page.emulateMedia({ colorScheme: theme })
  await page.waitForTimeout(250)
}
