// A conversation keeps its room (design.md section 24, "Over a conversation"; shared/room.ts): on the Chat tab of a
// change and of a review, what sits above the conversation is bounded. The Next panel always shows its sentence and
// its buttons; under them at most three lines, the rest behind "Show N more"; opened, it shows everything and scrolls
// in place, and at least ROOM_MIN of the conversation stays in sight.
//
// The guard opens the Chat tab of every demo card and review, and of the ones with much to say (a stop whose error
// runs to several lines, a panel with six lines, reviews that did not finish with their logs, a stopped review's
// log: FLOW_APP_DEMO_LONG_PANEL, _REVIEW_FAILED, _REVIEW_RUNNING), in a window as wide as a person's with a card
// beside other things (1134x720) and in the app's narrowest (980x640), and fails when less of the conversation shows
// than FLOOR says. Screenshots go to test-results/shots/room-*.png.
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeApp } from '../helpers/close-app.mts'
import { screenshot } from '../helpers/screenshot.mts'
import { sizeWindow } from '../helpers/sizes.mts'

const { ABOVE_OPEN, FIRST, FOLD_LINE, REST_LINES, ROOM_MIN, SAYS_LINES } = createRequire(import.meta.url)('../../src/shared/room.ts') as typeof import('../../src/shared/room')
const root = join(import.meta.dirname, '..', '..')
const shots = join(root, 'test-results', 'shots')
let app: ElectronApplication | undefined
let page: Page
let userData: string

const LONG = { FLOW_APP_DEMO_LONG_PANEL: 'login-rate-limit:stop,members-csv:notes', FLOW_APP_DEMO_REVIEW_FAILED: 'review-fix-average', FLOW_APP_DEMO_REVIEW_RUNNING: 'review-billing-retries' }

// The least of the conversation that shows under a folded panel, by window. The top bar, the card's head, the tabs,
// the chat row and the message box take about 400px of any window; the panel takes at most its sentence (three lines),
// three lines more and its padding. What is left is 30% of a 1134x720 window, and no less than an opened panel leaves
// (ROOM_MIN) in the narrowest window the app allows.
const WINDOWS = [
  { width: 1134, height: 720, floor: Math.round(720 * 0.3) },
  { width: 980, height: 640, floor: ROOM_MIN }
]

async function launch(env: Record<string, string>, width: number, height: number) {
  userData = mkdtempSync(join(tmpdir(), 'flow-app-room-'))
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ repos: ['/fixture/repo'] }))
  app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root], cwd: root,
    env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '1', ...env } as Record<string, string>
  })
  page = await app.firstWindow()
  await sizeWindow(app, page, width, height)
}

test.afterEach(async () => {
  await closeApp(app)
  app = undefined
  rmSync(userData, { recursive: true, force: true })
})

const panel = () => page.getByTestId('next')
const more = () => page.getByTestId('room-more')

/** The sizes the rule is about, in the page's px: how much of the conversation shows (the transcript, without the
 * message box), where the part above it ends on the page, and the panel's sentence and lines. */
const sizes = () => page.evaluate(() => {
  const log = document.querySelector('[data-testid="chat"] [role="log"]')
  const above = document.querySelector('[data-above-conversation]')
  const pageRect = above?.parentElement?.getBoundingClientRect()
  const says = document.querySelector<HTMLElement>('[data-testid="next"] [data-testid="next-says"]')
  const lines = document.querySelector<HTMLElement>('[data-testid="next"] [data-testid="room-lines"]')
  return {
    room: log ? [...log.querySelectorAll<HTMLElement>('[data-conversation-footer]')].reduce((left, foot) => left - foot.offsetHeight, log.clientHeight) : null,
    page: pageRect?.height ?? 0,
    above: above && pageRect ? above.getBoundingClientRect().bottom - pageRect.top : 0,
    says: says ? { height: says.clientHeight, line: parseFloat(getComputedStyle(says).lineHeight) } : null,
    lines: lines?.clientHeight ?? 0
  }
})

/** Every tile's title on a board. */
async function titles(nav: string): Promise<string[]> {
  await page.getByTestId(nav).click()
  await expect(page.getByTestId('tile').first()).toBeVisible()
  return page.getByTestId('tile').locator('.tile-title').allTextContents()
}

async function openChat(nav: string, title: string) {
  await page.getByTestId(nav).click()
  await page.getByTestId('tile').filter({ hasText: title }).first().locator('.tile-title').click()
  await expect(page.getByTestId('crumb')).toHaveText(title)
  await page.getByTestId('tab-conversation').click()
  await expect(page.getByTestId('chat')).toBeVisible()
}

/** The rule, on the card that is open: folded as it opens, then opened and folded again when it has a fold. */
async function keepsItsRoom(what: string, floor: number) {
  const folded = await sizes()
  expect(folded.room, `${what}: the page shows a conversation`).not.toBeNull()
  expect(folded.room!, `${what}: the conversation under the folded panel`).toBeGreaterThanOrEqual(floor)
  if (await panel().count()) {
    expect(folded.lines, `${what}: the panel's lines, folded`).toBeLessThanOrEqual(Math.max(REST_LINES, FIRST))
    expect(folded.says!.height, `${what}: the panel's sentence, folded`).toBeLessThanOrEqual(Math.ceil(SAYS_LINES * folded.says!.line))
    // Its buttons, and every line that is not folded, are on the screen.
    for (const button of await panel().locator('button:not([inert] button)').all()) await expect(button, `${what}: a button of the panel`).toBeInViewport()
  }
  if (!(await more().count())) return
  await more().click()
  await expect(more()).toHaveAttribute('aria-expanded', 'true')
  const opened = await sizes()
  expect(opened.room!, `${what}: the conversation under the opened panel`).toBeGreaterThanOrEqual(Math.min(ROOM_MIN, folded.room!) - 1)
  expect(opened.above, `${what}: the part above the conversation, opened`).toBeLessThanOrEqual(Math.max(folded.above, opened.page * ABOVE_OPEN) + 1)
  await more().click()
  await expect(more()).toHaveAttribute('aria-expanded', 'false')
  expect((await sizes()).room, `${what}: folded again`).toBe(folded.room)
}

for (const w of WINDOWS) {
  test(`${w.width}x${w.height}: every demo card and review keeps its conversation's room`, async () => {
    test.setTimeout(240_000)
    for (const env of [{}, LONG]) {
      await launch(env, w.width, w.height)
      for (const nav of ['nav-build', 'nav-review'])
        for (const title of await titles(nav)) {
          await openChat(nav, title)
          await keepsItsRoom(`${title}${env === LONG ? ' (with much to say)' : ''}`, w.floor)
        }
      await closeApp(app)
      app = undefined
      rmSync(userData, { recursive: true, force: true })
    }
  })
}

test('a panel with six lines shows two and folds the rest; every line is one click away, by mouse and by keyboard', async () => {
  await launch(LONG, 1134, 720)
  await openChat('nav-build', 'Export members as CSV')
  const notes = panel().getByTestId('next-note')
  // The sentence and the button, then two lines and the fold line.
  await expect(panel().getByTestId('next-says')).toBeInViewport()
  await expect(panel().getByTestId('primary')).toBeInViewport()
  // Five notes and Test everything again. One of the folded lines needs the person, and the fold line says so.
  await expect(notes).toHaveCount(5)
  await expect(more()).toContainText('Show 4 more')
  await expect(more().getByTestId('room-more-needs')).toContainText('1 needs you')
  await expect(more()).toHaveAttribute('aria-expanded', 'false')
  const shown = () => notes.evaluateAll((all) => all.filter((n) => !n.closest('[inert]')).map((n) => n.textContent))
  expect(await shown()).toHaveLength(2)
  // No line is cut in half: the lines end where the second one does.
  expect((await sizes()).lines).toBeLessThanOrEqual(REST_LINES - FOLD_LINE)
  const second = await notes.nth(1).evaluate((n) => n.closest('li')!.getBoundingClientRect().bottom)
  const cut = await page.getByTestId('room-lines').evaluate((el) => el.getBoundingClientRect().bottom)
  expect(Math.abs(cut - second)).toBeLessThan(1)
  await shoot('notes-folded')

  // Tab from the last line that shows goes to the fold line, never into a folded line; Enter opens it and the focus
  // stays where it was.
  await notes.nth(1).focus()
  await page.keyboard.press('Tab')
  await expect(more()).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(more()).toHaveAttribute('aria-expanded', 'true')
  await expect(more()).toHaveText('Show less')
  await expect(more()).toBeFocused()
  expect(await shown()).toHaveLength(5)
  for (const n of await notes.all()) await expect(n).toBeInViewport()
  await shoot('notes-open')

  // The panel says the same lines on every tab: here opened, there as it always was.
  const lines = await notes.allTextContents()
  await page.getByTestId('tab-behaviour').click()
  await expect(more()).toHaveCount(0)
  expect(await notes.allTextContents()).toEqual(lines)
  for (const n of await notes.all()) await expect(n).toBeVisible()

  // Back on the chat it is as it was left, and Show less folds it again.
  await page.getByTestId('tab-conversation').click()
  await expect(more()).toHaveAttribute('aria-expanded', 'true')
  await more().click()
  await expect(more()).toContainText('Show 4 more')
  expect(await shown()).toHaveLength(2)

  // The last build's log opens under its line, inside the opened panel, and folds away with the rest.
  await more().click()
  await notes.filter({ hasText: 'See what it did' }).click()
  await expect(page.getByTestId('attempt-log')).toContainText('dependency failed to start')
  // In sight where the lines scroll in place: its last words, not only its first pixel.
  await expect(page.getByTestId('attempt-log-text')).toBeInViewport({ ratio: 0.2 })
  expect((await sizes()).room!).toBeGreaterThanOrEqual(ROOM_MIN - 1)
  await shoot('log-open')
  await more().click()
  // The log stands where Test everything again did.
  await expect(more()).toContainText('Show 4 more')
  await expect(page.getByTestId('attempt-log')).not.toBeInViewport()
  await shoot('log-folded')
})

test('a line the person opens inside the panel opens the panel: a log never opens out of sight', async () => {
  await launch(LONG, 1134, 720)
  await openChat('nav-review', 'Retry failed card payments')
  await panel().getByTestId('stop-run').click()
  await page.getByTestId('confirm-stop-ok').click()
  await expect(panel()).toHaveAttribute('data-state', 'needs_you')
  // Two lines: nothing to fold.
  await expect(more()).toHaveCount(0)
  const note = panel().getByTestId('next-note').filter({ hasText: 'You stopped the last review' })
  await note.click()
  await expect(page.getByTestId('attempt-log')).toContainText('Interrupted.')
  await expect(page.getByTestId('attempt-log-text')).toBeInViewport({ ratio: 0.2 })
  await expect(more()).toHaveAttribute('aria-expanded', 'true')
  expect((await sizes()).room!).toBeGreaterThanOrEqual(ROOM_MIN - 1)
  // Closed again from its line: two lines, and no fold line.
  await note.click()
  await expect(page.getByTestId('attempt-log')).toHaveCount(0)
  await expect(more()).toHaveCount(0)
})

test('what Flow is doing now is never behind the fold: a run far past its usual time keeps its two lines, and its steps open inside the panel', async () => {
  for (const w of WINDOWS) {
    await launch({ FLOW_APP_DEMO_PROGRESS: 'late' }, w.width, w.height)
    await openChat('nav-build', 'Rate limit the login endpoint')
    const line = panel().getByTestId('progress-line')
    await expect(line).toBeInViewport()
    await expect(panel().getByTestId('progress-late')).toBeInViewport()
    await expect(more()).toHaveCount(0)
    // The run's own line may be taller than three lines (FIRST), and the conversation gives that much.
    await keepsItsRoom(`a run far past its usual time, ${w.width}x${w.height}`, w.floor - (FIRST - REST_LINES))
    if (w === WINDOWS[0]) await shoot('late-folded')
    // Its steps open under the line, inside the panel, which opens with them and scrolls in place.
    await line.click()
    await expect(panel().getByTestId('progress-step').first()).toBeInViewport()
    await expect(more()).toHaveAttribute('aria-expanded', 'true')
    expect((await sizes()).room!).toBeGreaterThanOrEqual(ROOM_MIN - 1)
    if (w === WINDOWS[0]) await shoot('late-open')
    await closeApp(app)
    app = undefined
    rmSync(userData, { recursive: true, force: true })
  }
})

test('a stop whose error is long: three lines of it and the buttons, the rest behind Show all', async () => {
  await launch(LONG, 1134, 720)
  await openChat('nav-build', 'Rate limit the login endpoint')
  await expect(panel()).toHaveAttribute('data-state', 'stopped')
  const says = panel().getByTestId('next-says')
  await expect(says).toContainText('Building stopped: the build could not start the app for its tests')
  const cut = await sizes()
  expect(cut.says!.height).toBeLessThanOrEqual(Math.ceil(SAYS_LINES * cut.says!.line))
  await expect(panel().getByTestId('primary')).toHaveText('Try again')
  await expect(panel().getByTestId('primary')).toBeInViewport()
  await expect(more()).toHaveText('Show all')
  await shoot('stop-folded')
  await more().click()
  await expect(more()).toHaveText('Show less')
  // The whole sentence, to its last word.
  expect(await says.evaluate((el) => el.scrollHeight - el.clientHeight)).toBeLessThanOrEqual(1)
  await expect(panel().getByTestId('primary')).toBeInViewport()
  expect((await sizes()).room!).toBeGreaterThanOrEqual(ROOM_MIN - 1)
  await shoot('stop-open')
  // On another tab the sentence is whole, as it always was.
  await page.getByTestId('tab-behaviour').click()
  await expect(more()).toHaveCount(0)
  expect(await says.evaluate((el) => el.scrollHeight - el.clientHeight)).toBeLessThanOrEqual(1)
})

test('reviews that did not finish: Show details opens the panel on their logs, in place, and the conversation stays', async () => {
  await launch(LONG, 1134, 720)
  await openChat('nav-review', 'Fix average')
  await expect(panel().getByTestId('next-says')).toContainText("reviews didn't finish")
  const before = (await sizes()).room!
  await panel().getByTestId('next-secondary').click()
  await expect(page.getByTestId('failed-reviews')).toBeInViewport()
  await expect(more()).toHaveText('Show less')
  const opened = await sizes()
  expect(opened.room!).toBeGreaterThanOrEqual(ROOM_MIN - 1)
  expect(opened.room!).toBeLessThan(before)
  await shoot('failed-open')
  // The logs scroll in place: the panel's lines are a scroller once they are taller than their room.
  expect(await page.getByTestId('room-lines').evaluate((el) => getComputedStyle(el).overflowY)).toBe('auto')
  // Folded, the logs are one line away, and the conversation has its room back but for that line.
  await more().click()
  await expect(more()).toHaveText('Show 1 more')
  expect((await sizes()).room!).toBeGreaterThanOrEqual(before - FOLD_LINE - 8)
  await shoot('failed-folded')
  // Hide details: the panel is as it was.
  await panel().getByTestId('next-secondary').click()
  await expect(page.getByTestId('failed-reviews')).toHaveCount(0)
  expect((await sizes()).room).toBe(before)
})

test('the same at about 1470x900, light and dark', async () => {
  await launch(LONG, 1470, 900)
  await openChat('nav-build', 'Export members as CSV')
  // Folded, more than 40% of the window is the conversation.
  expect((await sizes()).room!).toBeGreaterThanOrEqual(900 * 0.4)
  await shoot('notes-folded-large')
  await more().click()
  await shoot('notes-open-large')
  await openChat('nav-build', 'Rate limit the login endpoint')
  expect((await sizes()).room!).toBeGreaterThanOrEqual(900 * 0.4)
  await shoot('stop-folded-large')
  await more().click()
  await shoot('stop-open-large')
})

async function shoot(name: string) {
  mkdirSync(shots, { recursive: true })
  for (const theme of ['light', 'dark'] as const) {
    await app!.evaluate(({ nativeTheme }, t) => (nativeTheme.themeSource = t), theme)
    await page.emulateMedia({ colorScheme: theme })
    await page.waitForTimeout(150)
    await screenshot(page, join(shots, `room-${name}-${theme}.png`))
  }
  await app!.evaluate(({ nativeTheme }) => (nativeTheme.themeSource = 'light'))
  await page.emulateMedia({ colorScheme: 'light' })
}
