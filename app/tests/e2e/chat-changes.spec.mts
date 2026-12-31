// Several changes from one chat (design.md section 37) on the demo data's stand-in engine (src/main/fixtures-chats.ts,
// FLOW_APP_DEMO_CHANGES=1): a chat that settled on several changes lists each as its own row above the message box;
// Build this on a row starts that one, Build all that can start now the ready ones, "start 1 and 2" opens the sheet
// with those; each row says Starting at once, then links to its card as soon as the card exists; one that got no card
// says why and offers Try again; a long list scrolls in place and folds; one change alone is the prompt it always was.
// Each test has its own app, so what one starts never shows in another. Views go to docs/ux/chat-changes-*.png in
// light and dark.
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

/** What a spec holds back or breaks in the demo's starts (src/main/fixtures-chats.ts chatDemo). */
type Knobs = { holdCards?: boolean; holdPlan?: boolean; planFails?: boolean; goneRepo?: string; goneBase?: string; unreached?: string; draftFails?: boolean }
type Started = { chat: string; changes: { change: string; title: string; notes: string; repos: string[]; bases: Record<string, string | undefined> }[] }

async function launch(env: Record<string, string> = {}, size = { width: 1280, height: 820 }) {
  userData = mkdtempSync(join(tmpdir(), 'flow-app-chat-changes-'))
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ repos: ['/fixture/repo'] }))
  app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root],
    cwd: root,
    env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '4', FLOW_APP_DEMO_CHANGES: '1', ...env } as Record<string, string>
  })
  await app.evaluate(({ shell }) => {
    shell.openExternal = async () => {}
  })
  page = await app.firstWindow()
  page.on('pageerror', (e) => console.log('pageerror:', (e.stack ?? e.message).slice(0, 1500)))
  await app.evaluate(({ BrowserWindow }, s) => BrowserWindow.getAllWindows()[0].setContentSize(s.width, s.height), size)
  await page.setViewportSize(size)
  await page.getByTestId('nav-chat').click()
  await expect(page.getByTestId('chats-page')).toBeVisible()
}

test.afterEach(async () => {
  // Nothing is left held, so the app closes with no start still waiting.
  await set({ holdCards: false, holdPlan: false }).catch(() => {})
  await closeApp(app)
  rmSync(userData, { recursive: true, force: true })
})

const set = (knobs: Knobs) => app.evaluate((_e, k) => {
  const g = globalThis as { __flowChatDemo?: Record<string, unknown> }
  Object.assign((g.__flowChatDemo ??= {}), k)
}, knobs)
const starts = () => app.evaluate(() => ((globalThis as { __flowChatDemo?: { starts?: unknown[] } }).__flowChatDemo?.starts ?? []) as unknown[]) as Promise<Started[]>

async function shot(name: string) {
  for (const theme of ['light', 'dark'] as const) {
    await app.evaluate(({ nativeTheme }, t) => (nativeTheme.themeSource = t), theme)
    await page.emulateMedia({ colorScheme: theme })
    await page.waitForTimeout(250)
    const png = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].capturePage()).toPNG().toString('base64'))
    writeFileSync(join(shots, `chat-changes-${name}-${theme}.png`), Buffer.from(png, 'base64'))
  }
  await app.evaluate(({ nativeTheme }) => (nativeTheme.themeSource = 'light'))
  await page.emulateMedia({ colorScheme: 'light' })
}

/** Nothing on the page scrolls sideways. */
async function noSideways() {
  const wide = await page.evaluate(() => {
    const c = document.querySelector('.content')!
    return c.scrollWidth - c.clientWidth
  })
  expect(wide).toBeLessThanOrEqual(1)
}

const box = () => page.getByTestId('composer-input')
const chats = () => page.getByTestId('repo-chat-row')
const rows = () => page.getByTestId('chat-change')
const row = (title: string) => rows().filter({ hasText: title })
const titles = () => page.getByTestId('chat-change-title')
const sheet = () => page.getByTestId('build-sheet')
const inSheet = () => page.getByTestId('build-change')
const openChat = async (title: string) => {
  await page.getByTestId('nav-chat').click()
  await chats().filter({ hasText: title }).click()
  await expect(page.getByTestId('repo-chat-heading')).toHaveText(title)
}
const say = async (text: string) => {
  await box().fill(text)
  await box().press('Enter')
}
const answered = () => expect(page.getByTestId('turn').last()).toHaveAttribute('data-state', 'done', { timeout: 30_000 })
const cardLinks = () => page.getByTestId('chat-change-card')
/** The card of a change that was started alone opens in Build, on its conversation. */
const opened = async (title: string) => {
  await expect(page.getByTestId('crumb')).toHaveText(title, { timeout: 30_000 })
  await expect(page.getByTestId('tab-conversation')).toHaveAttribute('aria-current', 'page', { timeout: 30_000 })
}
/** Whether the demo's chat about three changes is answering now, as the list of chats has it. */
const chatRunning = () => page.evaluate(async () => ((await (window as unknown as { flow: { repoChats: { list: () => Promise<{ title: string; running: boolean }[] | null> } } }).flow.repoChats.list()) ?? [])
  .some((c) => c.title === 'Invoices, exports and a weekly summary' && c.running))

const THREE = 'Invoices, exports and a weekly summary'
const TWO_REPOS = 'Refunds across the app and the API'
const SEVEN = 'Tidy up the billing pages'
const TWELVE = 'Ideas for the orders page'
const WAITING = 'A digest and its settings'
const NO_REPO = 'Two small ideas'
const STOPPED = 'Archive old projects'
const ONE = 'Could people download their invoices as PDFs?'
const BUILT = 'Empty states across the billing pages'

test('T1: several settled changes show as rows, each with its title, one line, Build this and Not yet', async () => {
  await launch()
  await openChat(THREE)
  await expect(titles()).toHaveText(['Invoice PDFs', 'Export orders as CSV', 'Weekly summary email'])
  await expect(page.getByTestId('chat-change-line')).toHaveText(['Each invoice can be downloaded as a PDF.', 'People download their orders as a CSV file.', 'A weekly email sums up the exports.'])
  for (const n of [0, 1, 2]) {
    await expect(rows().nth(n).getByTestId('chat-ready-build')).toHaveText('Build this')
    await expect(rows().nth(n).getByTestId('chat-not-yet')).toHaveText('Not yet')
  }
  // What a change waits for is on its row; the others say nothing of waiting.
  await expect(row('Weekly summary email').getByTestId('chat-change-waits')).toHaveText('After the export')
  await expect(page.getByTestId('chat-change-waits')).toHaveCount(1)
  await expect(page.getByTestId('chat-changes-line')).toHaveText('3 changes to build')
  // The single prompt is for a chat with one change.
  await expect(page.getByTestId('chat-ready')).toHaveCount(0)
  await noSideways()
  await shot('rows')
})

test('T2: Build this on a row starts only that change, and its card opens in Build', async () => {
  await launch()
  await openChat(THREE)
  await row('Export orders as CSV').getByTestId('chat-ready-build').click()
  await expect(sheet()).toBeVisible()
  await expect(page.getByTestId('build-heading')).toHaveText('Build this')
  await expect(inSheet()).toHaveCount(1)
  await expect(page.getByTestId('build-title')).toHaveValue('Export orders as CSV')
  await page.getByTestId('build-title').fill('Export orders as a CSV file')
  await expect(page.getByTestId('build-start')).toHaveText(/Start building/)
  await page.getByTestId('build-start').click()
  await opened('Export orders as a CSV file')
  await expect(page.getByTestId('nav-build')).toHaveAttribute('aria-current', 'page')
  // Back in the chat: its row links to the card, and the other two are still offered.
  await openChat(THREE)
  await expect(rows()).toHaveCount(3)
  await expect(row('Export orders as a CSV file').getByTestId('chat-change-card')).toHaveText('Building: Export orders as a CSV file')
  await expect(row('Export orders as a CSV file').getByTestId('chat-ready-build')).toHaveCount(0)
  await expect(row('Invoice PDFs').getByTestId('chat-ready-build')).toBeVisible()
  await expect(row('Weekly summary email').getByTestId('chat-ready-build')).toBeVisible()
  await expect(page.getByTestId('chat-changes-line')).toHaveText('2 changes to build')
  expect((await starts()).map((s) => s.changes.map((c) => c.change))).toEqual([['ch2']])
})

test('T3, T12, T16: every ready change starts in one click; the person stays in the chat, and each row links to its card', async () => {
  await launch()
  await openChat(THREE)
  await expect(page.getByTestId('chat-build-all')).toHaveText('Build all that can start now')
  await page.getByTestId('chat-build-all').click()
  // The sheet lists the two ready changes only, each to check and edit.
  await expect(page.getByTestId('build-heading')).toHaveText('Build 2 changes')
  await expect(inSheet()).toHaveCount(2)
  await expect(page.getByTestId('build-title')).toHaveCount(2)
  await expect(page.getByTestId('build-title').nth(0)).toHaveValue('Invoice PDFs')
  await expect(page.getByTestId('build-title').nth(1)).toHaveValue('Export orders as CSV')
  await page.getByTestId('build-title').nth(0).fill('Invoices as PDF files')
  await page.getByTestId('build-notes').nth(1).fill('Export the orders table as a CSV file, one row per order.')
  await expect(page.getByTestId('build-start')).toHaveText(/Start 2 changes/)
  await noSideways()
  await shot('sheet-several')
  await page.getByTestId('build-start').click()
  // The chat stays, its box ready; both rows end linked to their cards, the waiting one untouched.
  await expect(sheet()).toHaveCount(0)
  await expect(page.getByTestId('repo-chat')).toBeVisible()
  await expect(cardLinks()).toHaveText(['Building: Invoices as PDF files', 'Building: Export orders as CSV'], { timeout: 30_000 })
  await expect(page.getByTestId('nav-chat')).toHaveAttribute('aria-current', 'page')
  await expect(box()).toBeEnabled()
  await expect(row('Weekly summary email').getByTestId('chat-ready-build')).toBeVisible()
  await expect(page.getByTestId('chat-building')).toHaveText(['Building: Invoices as PDF files', 'Building: Export orders as CSV'])
  // The list of chats names the newest and says how many more.
  await expect(chats().filter({ hasText: THREE }).getByTestId('repo-chat-row-building')).toHaveText('Building: Export orders as CSV and 1 more')
  await expect(chats().filter({ hasText: BUILT }).getByTestId('repo-chat-row-building')).toHaveText('Building: Show an empty state on the invoices page')
  await shot('started')
  // One request carried both, with the words the sheet held.
  const sent = await starts()
  expect(sent).toHaveLength(1)
  expect(sent[0].changes.map((c) => [c.change, c.title])).toEqual([['ch1', 'Invoices as PDF files'], ['ch2', 'Export orders as CSV']])
  expect(sent[0].changes[1].notes).toBe('Export the orders table as a CSV file, one row per order.')
  // A started row opens its card, planned from the notes the sheet held.
  await cardLinks().nth(1).click()
  await expect(page.getByTestId('crumb')).toHaveText('Export orders as CSV')
  await expect(page.getByTestId('user-message').first()).toContainText('Export the orders table as a CSV file, one row per order.')
})

test('T4: a change taken out of the sheet is not started, and stays in the chat', async () => {
  await launch()
  await openChat(SEVEN)
  await page.getByTestId('chat-build-all').click()
  // Six are ready; the seventh waits and is left out.
  await expect(inSheet()).toHaveCount(6)
  for (let n = 0; n < 4; n++) await page.getByTestId('build-remove').last().click()
  await expect(inSheet()).toHaveCount(2)
  await expect(page.getByTestId('build-start')).toHaveText(/Start 2 changes/)
  await page.getByTestId('build-start').click()
  await expect(cardLinks()).toHaveCount(2, { timeout: 30_000 })
  await expect(rows()).toHaveCount(7)
  await expect(row('Loading rows on the invoices table').getByTestId('chat-ready-build')).toBeVisible()
  await expect(page.getByTestId('chat-changes-line')).toHaveText('5 changes to build')
  expect((await starts())[0].changes.map((c) => c.change)).toEqual(['ch1', 'ch2'])
})

test('T5: "start 1 and 2" opens the sheet with those two, and nothing starts until the click', async () => {
  await launch()
  await openChat(THREE)
  await say('Start 1 and 2.')
  await expect(sheet()).toBeVisible({ timeout: 30_000 })
  await expect(page.getByTestId('build-title').nth(0)).toHaveValue('Invoice PDFs')
  await expect(page.getByTestId('build-title').nth(1)).toHaveValue('Export orders as CSV')
  await expect(inSheet()).toHaveCount(2)
  await page.keyboard.press('Escape')
  await expect(sheet()).toHaveCount(0)
  await expect(rows()).toHaveCount(3)
  await expect(page.getByTestId('chat-ready-build')).toHaveCount(3)
  await expect(page.getByTestId('chat-building')).toHaveCount(0)
  expect(await starts()).toEqual([])
})

test('T6: the sheet never opens on another page, on return or after a reload', async () => {
  await launch({ FLOW_APP_SPEED: '0.1' })
  await openChat(THREE)
  await say('Start 1 and 2.')
  await expect(page.getByTestId('turn').last()).toHaveAttribute('data-state', 'running')
  // Somewhere else before the answer ends.
  await page.getByTestId('nav-build').click()
  expect(await chatRunning()).toBe(true)
  await expect.poll(chatRunning, { timeout: 60_000 }).toBe(false)
  await page.waitForTimeout(600)
  await expect(sheet()).toHaveCount(0)
  await openChat(THREE)
  await answered()
  await page.waitForTimeout(600)
  await expect(sheet()).toHaveCount(0)
  await page.reload()
  await openChat(THREE)
  await answered()
  await page.waitForTimeout(600)
  await expect(sheet()).toHaveCount(0)
  // The rows are there to start from.
  await expect(page.getByTestId('chat-ready-build')).toHaveCount(3)
})
test('T8, T9: the rows follow the talk, and a pass that fails keeps them', async () => {
  await launch()
  await openChat(THREE)
  await say('Call 2 “Export orders as a spreadsheet”, drop 3, and add “Audit log for exports”.')
  await expect(titles()).toHaveText(['Invoice PDFs', 'Export orders as a spreadsheet', 'Audit log for exports'], { timeout: 30_000 })
  // The untouched row keeps its words.
  await expect(row('Invoice PDFs').getByTestId('chat-change-line')).toHaveText('Each invoice can be downloaded as a PDF.')
  await say('Demo: the pass fails.')
  await expect(page.getByTestId('turn')).toHaveCount(4)
  await answered()
  await page.waitForTimeout(800)
  await expect(titles()).toHaveText(['Invoice PDFs', 'Export orders as a spreadsheet', 'Audit log for exports'])
})

test('T10, T11: Not yet sets one change aside until it is asked for; a started change is not offered again', async () => {
  await launch()
  await openChat(THREE)
  await row('Weekly summary email').getByTestId('chat-not-yet').click()
  // Gone at once, the others stay.
  await expect(titles()).toHaveText(['Invoice PDFs', 'Export orders as CSV'])
  await say('Which page lists the orders?')
  await answered()
  await page.waitForTimeout(600)
  await expect(titles()).toHaveText(['Invoice PDFs', 'Export orders as CSV'])
  await say('Let’s build Weekly summary email after all.')
  await expect(titles()).toHaveText(['Invoice PDFs', 'Export orders as CSV', 'Weekly summary email'], { timeout: 30_000 })
  // Started, it links to its card and is never offered again, whatever is said of it.
  await row('Invoice PDFs').getByTestId('chat-ready-build').click()
  await page.getByTestId('build-start').click()
  await opened('Invoice PDFs')
  await openChat(THREE)
  await say('Let’s build the invoice PDFs.')
  await answered()
  await page.waitForTimeout(800)
  await expect(rows()).toHaveCount(3)
  await expect(row('Invoice PDFs').getByTestId('chat-change-card')).toBeVisible()
  await expect(row('Invoice PDFs').getByTestId('chat-ready-build')).toHaveCount(0)
})

test('T13, T37: Build this at the top offers the ready changes, else the waiting ones, else the ones set aside, else a draft; or says everything has started', async () => {
  await launch()
  await openChat(THREE)
  await page.getByTestId('chat-build').click()
  await expect(inSheet()).toHaveCount(2)
  await expect(page.getByTestId('build-title').nth(1)).toHaveValue('Export orders as CSV')
  await page.keyboard.press('Escape')
  // Every row waits: the waiting ones.
  await openChat(WAITING)
  await page.getByTestId('chat-build').click()
  await expect(inSheet()).toHaveCount(2)
  await expect(page.getByTestId('build-title').nth(0)).toHaveValue('Send a weekly digest')
  await expect(page.getByTestId('build-waits').nth(0)).toHaveText('After the scheduler. You can start it now all the same.')
  await page.keyboard.press('Escape')
  // Its only change set aside: that one.
  await openChat(ONE)
  await page.getByTestId('chat-not-yet').click()
  await expect(page.getByTestId('chat-ready')).toHaveCount(0)
  await page.getByTestId('chat-build').click()
  await expect(inSheet()).toHaveCount(1)
  await expect(page.getByTestId('build-title')).toHaveValue('Download invoices as PDF')
  await page.keyboard.press('Escape')
  // Everything settled has started: the sheet says so, links to the cards and starts nothing.
  await openChat(BUILT)
  await page.getByTestId('chat-build').click()
  await expect(page.getByTestId('build-all-started')).toContainText('Everything this chat settled has started.')
  await expect(page.getByTestId('build-started-card')).toHaveText(['Building: Show an empty state on the invoices page'])
  await expect(page.getByTestId('build-start')).toHaveCount(0)
  await shot('all-started')
  await page.getByTestId('build-cancel').click()
  await expect(sheet()).toHaveCount(0)
  // Something new, not agreed to: only that is drafted, from the conversation.
  await say('What about the payment methods page?')
  await answered()
  await page.getByTestId('chat-build').click()
  await expect(page.getByTestId('build-drafting')).toBeVisible()
  await expect(page.getByTestId('build-title')).toHaveValue('What about the payment methods page', { timeout: 15_000 })
  await expect(page.getByTestId('build-notes')).not.toHaveValue(/Which billing pages/)
  expect(await starts()).toEqual([])
})

test('T14: one change looks as it did, with Not yet and the same sheet', async () => {
  await launch()
  await openChat(ONE)
  await expect(page.getByTestId('chat-ready')).toHaveText(/^Ready to build: Download invoices as PDFNot yetBuild this$/)
  await expect(rows()).toHaveCount(0)
  await expect(page.getByTestId('chat-changes')).toHaveCount(0)
  await page.getByTestId('chat-ready-build').click()
  await expect(page.getByTestId('build-heading')).toHaveText('Build this')
  await expect(sheet()).toContainText('A new change in acme/app. Its plan starts from everything said in this chat.')
  await expect(sheet().locator('label')).toHaveText([/^Title/, /^Notes/])
  await expect(page.getByTestId('build-remove')).toHaveCount(0)
  await expect(page.getByTestId('build-repos')).toHaveCount(0)
  await expect(page.getByTestId('build-base-value')).toHaveText('main')
  await expect(page.getByTestId('build-start')).toHaveText(/Start building/)
  await page.keyboard.press('Escape')
  await page.getByTestId('chat-not-yet').click()
  await expect(page.getByTestId('chat-ready')).toHaveCount(0)
})

test('T15: a long list scrolls in place and folds to one line, which stays folded, in the narrowest window', async () => {
  await launch({}, { width: 980, height: 640 })
  await openChat(SEVEN)
  await expect(rows()).toHaveCount(7)
  // The list scrolls by itself; the last answer and the box stay in view.
  const list = page.getByTestId('chat-change-list')
  expect(await list.evaluate((el) => el.scrollHeight > el.clientHeight + 4)).toBe(true)
  await expect(page.getByTestId('turn').last()).toBeInViewport()
  await expect(box()).toBeInViewport()
  await noSideways()
  await shot('long')
  await list.evaluate((el) => el.scrollTo(0, el.scrollHeight))
  await expect(row('Link each invoice to its order')).toBeInViewport()
  await expect(row('Link each invoice to its order').getByTestId('chat-change-waits')).toHaveText('After the loading rows')
  await expect(box()).toBeInViewport()
  await page.getByTestId('chat-changes-fold').click()
  await expect(page.getByTestId('chat-changes')).toHaveAttribute('data-folded', 'true')
  await expect(page.getByTestId('chat-changes-line')).toHaveText('7 changes to build')
  await expect(rows()).toHaveCount(0)
  await shot('folded')
  await page.reload()
  await openChat(SEVEN)
  await expect(page.getByTestId('chat-changes')).toHaveAttribute('data-folded', 'true')
  await expect(page.getByTestId('chat-changes-line')).toHaveText('7 changes to build')
  await page.getByTestId('chat-changes-fold').click()
  await expect(rows()).toHaveCount(7)
})

test('T17: a started row says Starting at once, and links to its card while planning has not answered, also after a reload', async () => {
  await launch()
  await set({ holdCards: true, holdPlan: true })
  await openChat(THREE)
  await page.getByTestId('chat-build-all').click()
  await page.getByTestId('build-start').click()
  // At once, before any card exists.
  await expect(page.locator('[data-testid=chat-change][data-state=starting]')).toHaveCount(2)
  await expect(page.getByTestId('chat-change-starting')).toHaveText(['Starting', 'Starting'])
  await shot('starting')
  await set({ holdCards: false })
  // The cards exist; planning is still held back.
  await expect(cardLinks()).toHaveText(['Building: Invoice PDFs', 'Building: Export orders as CSV'], { timeout: 30_000 })
  await page.reload()
  await openChat(THREE)
  await expect(cardLinks()).toHaveText(['Building: Invoice PDFs', 'Building: Export orders as CSV'])
  await cardLinks().first().click()
  await expect(page.getByTestId('crumb')).toHaveText('Invoice PDFs')
})

test('T18: one change cannot start and says why; the other starts, and Try again makes the first one’s card', async () => {
  await launch()
  await set({ goneRepo: 'acme/api' })
  await openChat(TWO_REPOS)
  await page.getByTestId('chat-build-all').click()
  await expect(inSheet()).toHaveCount(3)
  await page.getByTestId('build-remove').last().click()
  await page.getByTestId('build-start').click()
  await expect(row('Show a refund button on an order').getByTestId('chat-change-card')).toBeVisible({ timeout: 30_000 })
  const failed = row('Refund an order through the API')
  await expect(failed).toHaveAttribute('data-state', 'failed')
  await expect(failed.getByTestId('chat-change-failed')).toHaveText('acme/api is no longer on this machine.')
  await expect(failed.getByTestId('chat-change-retry')).toHaveText('Try again')
  await shot('failed')
  // Put back, Try again makes its card.
  await set({ goneRepo: '' })
  await failed.getByTestId('chat-change-retry').click()
  await expect(failed.getByTestId('chat-change-card')).toHaveText('Building: Refund an order through the API', { timeout: 30_000 })
  await expect(page.getByTestId('chat-change-failed')).toHaveCount(0)
})

test('T19: a start that never reaches Flow puts the rows back with why, and lists no card', async () => {
  await launch()
  await set({ unreached: 'ssh: connect to host mini port 22: Operation timed out' })
  await openChat(THREE)
  await page.getByTestId('chat-build-all').click()
  await page.getByTestId('build-start').click()
  await expect(page.getByTestId('chat-change-failed')).toHaveCount(2)
  await expect(page.getByTestId('chat-change-failed').first()).toContainText(/reach/i)
  await expect(row('Invoice PDFs').getByTestId('chat-ready-build')).toBeVisible()
  await expect(row('Export orders as CSV').getByTestId('chat-ready-build')).toBeVisible()
  await expect(cardLinks()).toHaveCount(0)
  await expect(page.getByTestId('chat-building')).toHaveCount(0)
})

test('T20: a change that waits for another can be started all the same', async () => {
  await launch()
  await openChat(THREE)
  await row('Weekly summary email').getByTestId('chat-ready-build').click()
  await expect(page.getByTestId('build-waits')).toHaveText('After the export. You can start it now all the same.')
  await expect(page.getByTestId('build-start')).toBeEnabled()
  await page.getByTestId('build-start').click()
  await opened('Weekly summary email')
})

test('T21, T40: each card covers only its change’s repositories, and each repository has its own base branch', async () => {
  await launch()
  await openChat(TWO_REPOS)
  // A change for the API only: one base branch, the one the chat read there.
  await row('Log each refund').getByTestId('chat-ready-build').click()
  await expect(page.locator('[data-testid=build-repo-toggle][aria-pressed=true]')).toHaveText(['acme/api'])
  await expect(page.getByTestId('build-bases')).toHaveCount(0)
  await expect(page.getByTestId('build-base-value')).toHaveText('feature/refunds')
  await expect(page.getByTestId('build-base-note')).toContainText('This chat read feature/refunds, so the change starts from it')
  await page.keyboard.press('Escape')
  // Two changes that cover both: one picker for each repository, and a pick holds for both changes.
  await page.getByTestId('chat-build-all').click()
  await page.getByTestId('build-remove').last().click()
  await expect(inSheet()).toHaveCount(2)
  // The first is the app's alone; the person corrects it to cover the API too.
  await inSheet().nth(0).locator('[data-testid=build-repo-toggle][data-repo="acme/api"]').click()
  await expect(inSheet().nth(0).locator('[data-testid=build-repo-toggle][aria-pressed=true]')).toHaveText(['acme/app', 'acme/api'])
  await expect(page.getByTestId('build-base-row')).toHaveCount(2)
  await expect(page.getByTestId('build-base-value')).toHaveText('release/2.4')
  await expect(page.getByTestId('build-base-2-value')).toHaveText('feature/refunds')
  await page.getByTestId('build-base-2-button').click()
  await page.getByTestId('build-base-2-option').filter({ hasText: 'release/2.0' }).click()
  await expect(page.getByTestId('build-base-2-value')).toHaveText('release/2.0')
  await expect(page.getByTestId('build-base-note').locator('span')).toHaveText([
    'acme/app starts from release/2.4, the branch this chat read of it.', 'acme/api starts from release/2.0, not feature/refunds, the branch this chat read of it.'])
  await noSideways()
  await shot('sheet-bases')
  await page.getByTestId('build-start').click()
  await expect(cardLinks()).toHaveCount(2, { timeout: 30_000 })
  const sent = (await starts())[0]
  expect(sent.changes.map((c) => c.repos)).toEqual([['acme/app', 'acme/api'], ['acme/app', 'acme/api']])
  expect(sent.changes.map((c) => c.bases)).toEqual([{ 'acme/app': 'release/2.4', 'acme/api': 'release/2.0' }, { 'acme/app': 'release/2.4', 'acme/api': 'release/2.0' }])
  // The one for the API only starts from the branch the chat read there, with no pick.
  await row('Log each refund').getByTestId('chat-ready-build').click()
  await page.getByTestId('build-start').click()
  await opened('Log each refund')
  const alone = (await starts())[1].changes[0]
  expect([alone.repos, alone.bases]).toEqual([['acme/api'], { 'acme/api': 'feature/refunds' }])
})

test('T23: a chat with no repository asks where once, and both cards are made there', async () => {
  await launch()
  await openChat(NO_REPO)
  await page.getByTestId('chat-build-all').click()
  await expect(inSheet()).toHaveCount(2)
  await expect(page.getByTestId('build-repo')).toHaveCount(1)
  await expect(page.getByTestId('build-repo')).toContainText('where to build them')
  await expect(page.getByTestId('build-repo-pick-value')).toHaveText('acme/app')
  await page.getByTestId('build-start').click()
  await expect(cardLinks()).toHaveText(['Building: Add a changelog page', 'Building: Add a status badge'], { timeout: 30_000 })
  await expect(page.getByTestId('repo-chat-repo')).toHaveText(['acme/app'])
  expect((await starts())[0].changes.map((c) => c.repos)).toEqual([['acme/app'], ['acme/app']])
})

test('T26: Start is off while a title is empty', async () => {
  await launch()
  await openChat(THREE)
  await page.getByTestId('chat-build-all').click()
  await page.getByTestId('build-title').nth(1).fill('')
  await expect(page.getByTestId('build-start')).toBeDisabled()
  await page.getByTestId('build-title').nth(1).fill('Export orders')
  await expect(page.getByTestId('build-start')).toBeEnabled()
})

test('T28: a Flow that only knows one draft offers it, starts it and shows no error', async () => {
  await launch({ FLOW_APP_DEMO_OLD_CHANGES: '1' })
  await openChat(ONE)
  await expect(page.getByTestId('chat-ready-title')).toHaveText('Download invoices as PDF')
  // The chats with several changes show the one that Flow proposes.
  await openChat(THREE)
  await expect(page.getByTestId('chat-ready-title')).toHaveText('Invoice PDFs')
  await expect(rows()).toHaveCount(0)
  await page.getByTestId('chat-ready-build').click()
  await expect(inSheet()).toHaveCount(1)
  await page.getByTestId('build-start').click()
  await opened('Invoice PDFs')
  await expect(page.getByTestId('toast')).toHaveCount(0)
  await openChat(THREE)
  await expect(page.getByTestId('chat-building')).toHaveText(['Building: Invoice PDFs'])
  // Its proposal went with the build; the next one comes from the talk, and Not yet sets it aside as before.
  await expect(page.getByTestId('chat-ready')).toHaveCount(0)
  await say('Let’s build the export next.')
  await expect(page.getByTestId('chat-ready-title')).toHaveText('Export orders as CSV', { timeout: 30_000 })
  await page.getByTestId('chat-not-yet').click()
  await expect(page.getByTestId('chat-ready')).toHaveCount(0)
  await expect(page.getByTestId('toast')).toHaveCount(0)
})

test('T30, T42: the link replaces the prompt while planning still runs, and goes at the person’s next message', async () => {
  await launch()
  await set({ holdPlan: true })
  await openChat(ONE)
  await page.getByTestId('chat-ready-build').click()
  await page.getByTestId('build-title').fill('Download an invoice as a PDF')
  await page.getByTestId('build-start').click()
  // New change's own page, planning held back; back in the chat the link is where the prompt was.
  await expect(page.getByTestId('change-title')).toHaveText('Download an invoice as a PDF')
  await openChat(ONE)
  await expect(page.getByTestId('chat-built')).toHaveText('Building: Download an invoice as a PDF', { timeout: 30_000 })
  await expect(page.getByTestId('chat-ready')).toHaveCount(0)
  await shot('built')
  await page.getByTestId('chat-change-card').click()
  await expect(page.getByTestId('crumb')).toHaveText('Download an invoice as a PDF')
  await set({ holdPlan: false })
  // The person's next message: the line goes, the link at the top stays.
  await openChat(ONE)
  await expect(page.getByTestId('chat-built')).toBeVisible()
  await say('Thanks.')
  await expect(page.getByTestId('chat-built')).toHaveCount(0)
  await answered()
  await page.waitForTimeout(800)
  await expect(page.getByTestId('chat-built')).toHaveCount(0)
  await expect(page.getByTestId('chat-ready')).toHaveCount(0)
  await expect(page.getByTestId('chat-building')).toHaveText(['Building: Download an invoice as a PDF'])
})

test('T31: the chat keeps its link when planning fails', async () => {
  await launch()
  await set({ planFails: true })
  await openChat(ONE)
  await page.getByTestId('chat-ready-build').click()
  await page.getByTestId('build-start').click()
  await opened('Download invoices as PDF')
  await openChat(ONE)
  await expect(page.getByTestId('chat-built')).toHaveText('Building: Download invoices as PDF')
  await expect(page.getByTestId('chat-ready')).toHaveCount(0)
  await page.getByTestId('chat-change-card').click()
  await expect(page.getByTestId('crumb')).toHaveText('Download invoices as PDF')
})

test('T33, T34: a change that got no card keeps its prompt and says why, after leaving, coming back and a reload', async () => {
  await launch()
  // Flow stopped before it made the card: the prompt is back and says so; Try again makes the card.
  await openChat(STOPPED)
  await expect(page.getByTestId('chat-ready')).toHaveAttribute('data-state', 'failed')
  await expect(page.getByTestId('chat-change-failed')).toHaveText('Flow stopped before it made the card.')
  await shot('stopped')
  await page.getByTestId('chat-change-retry').click()
  await expect(page.getByTestId('chat-built')).toHaveText('Building: Archive old projects from the sidebar', { timeout: 30_000 })
  expect((await starts()).flatMap((s) => s.changes.map((c) => c.change))).toEqual(['ch1'])
  // A base branch that is gone: the reason stays with the change.
  await set({ goneBase: 'feature/refunds' })
  await openChat(TWO_REPOS)
  await row('Log each refund').getByTestId('chat-ready-build').click()
  await page.getByTestId('build-start').click()
  // No card was made: the person is back in the chat, where the row says why and offers Try again, never left on a
  // page that can only say it failed.
  const failed = row('Log each refund')
  await expect(failed.getByTestId('chat-change-failed')).toHaveText('acme/api has no branch feature/refunds to start from.', { timeout: 30_000 })
  await expect(page.getByTestId('repo-chat-heading')).toHaveText(TWO_REPOS)
  await expect(failed.getByTestId('chat-change-retry')).toBeVisible()
  await expect(page.getByTestId('next')).toHaveCount(0)
  await openChat(THREE)
  await openChat(TWO_REPOS)
  await expect(failed.getByTestId('chat-change-failed')).toHaveText('acme/api has no branch feature/refunds to start from.')
  await page.reload()
  await openChat(TWO_REPOS)
  await expect(failed.getByTestId('chat-change-failed')).toHaveText('acme/api has no branch feature/refunds to start from.')
  // Another base branch, and the card is made; the reason goes.
  await failed.getByTestId('chat-ready-build').click()
  await page.getByTestId('build-base-button').click()
  await page.getByTestId('build-base-option').filter({ hasText: 'release/2.0' }).click()
  await page.getByTestId('build-start').click()
  await opened('Log each refund')
  await openChat(TWO_REPOS)
  await expect(failed.getByTestId('chat-change-card')).toBeVisible()
  await expect(page.getByTestId('chat-change-failed')).toHaveCount(0)
})

test('T35: a chat on another machine links to its card there while planning still runs', async () => {
  await launch({ FLOW_APP_DEMO_MACHINES: '1' })
  await set({ holdPlan: true })
  await page.getByTestId('repo-chat-new').click()
  await page.getByTestId('chat-repo').click()
  await page.getByTestId('chat-repo-search').fill('acme/app')
  await page.getByTestId('chat-repo-option').filter({ hasText: 'acme/app' }).first().click()
  await page.getByTestId('chat-on-button').click()
  await page.locator('[data-testid=chat-on-machine][data-machine="inference-2"]').click()
  await page.getByTestId('chat-start').click()
  await expect(page.getByTestId('repo-chat-machine')).toBeVisible()
  await say('Let’s build an export of the members list.')
  await expect(page.getByTestId('chat-ready')).toBeVisible({ timeout: 30_000 })
  await page.getByTestId('chat-ready-build').click()
  await page.getByTestId('build-title').fill('Export the members list')
  await page.getByTestId('build-start').click()
  await expect(page.getByTestId('change-title')).toHaveText('Export the members list')
  await page.getByTestId('nav-chat').click()
  await expect(page.getByTestId('chat-built')).toHaveText('Building: Export the members list', { timeout: 30_000 })
  await page.getByTestId('chat-change-card').click()
  await expect(page.getByTestId('crumb')).toHaveText('Export the members list')
  await expect(page.getByTestId('head-row').getByTestId('machine-label')).toHaveText('inference-2')
})

test('T36: a chat deleted while its cards are being made shows no error, and the cards are still made', async () => {
  await launch()
  await set({ holdCards: true })
  await openChat(THREE)
  await page.getByTestId('chat-build-all').click()
  await page.getByTestId('build-start').click()
  await expect(page.getByTestId('chat-change-starting')).toHaveCount(2)
  await page.getByTestId('more').click()
  await page.getByTestId('repo-chat-delete').click()
  await page.getByTestId('repo-chat-delete-confirm-ok').click()
  await expect(chats().filter({ hasText: THREE })).toHaveCount(0)
  await set({ holdCards: false })
  await page.getByTestId('nav-build').click()
  await expect(page.getByTestId('tile').filter({ hasText: 'Invoice PDFs' })).toHaveCount(1, { timeout: 30_000 })
  await expect(page.getByTestId('tile').filter({ hasText: 'Export orders as CSV' })).toHaveCount(1, { timeout: 30_000 })
  await expect(page.getByTestId('toast')).toHaveCount(0)
  await page.getByTestId('nav-chat').click()
  await expect(chats().filter({ hasText: THREE })).toHaveCount(0)
})

test('T41: a message sent while cards are being made never alters a change that was started', async () => {
  await launch({ FLOW_APP_SPEED: '0.5' })
  await set({ holdCards: true })
  await openChat(THREE)
  await page.getByTestId('chat-build-all').click()
  await page.getByTestId('build-start').click()
  await expect(page.getByTestId('chat-change-starting')).toHaveCount(2)
  // At once: rename one of the started changes and drop the other; then Not yet on the third before the answer ends.
  await say('Call 1 “Invoices by email”, and drop 2.')
  await expect(page.getByTestId('turn').last()).toHaveAttribute('data-state', 'running')
  await row('Weekly summary email').getByTestId('chat-not-yet').click()
  await expect(row('Weekly summary email')).toHaveCount(0)
  await answered()
  await set({ holdCards: false })
  await expect(cardLinks()).toHaveText(['Building: Invoice PDFs', 'Building: Export orders as CSV'], { timeout: 30_000 })
  await page.waitForTimeout(800)
  await expect(rows()).toHaveCount(2)
  await expect(row('Weekly summary email')).toHaveCount(0)
})

test('T42: started rows stay while another change is offered, then go at the next message; the links at the top stay', async () => {
  await launch()
  await openChat(WAITING)
  await row('Send a weekly digest').getByTestId('chat-ready-build').click()
  await page.getByTestId('build-start').click()
  await opened('Send a weekly digest')
  await openChat(WAITING)
  await say('Good.')
  await answered()
  await page.waitForTimeout(800)
  // Still beside the one offered.
  await expect(rows()).toHaveCount(2)
  await expect(row('Send a weekly digest').getByTestId('chat-change-card')).toBeVisible()
  await row('Let people turn the digest off').getByTestId('chat-ready-build').click()
  await page.getByTestId('build-start').click()
  await opened('Let people turn the digest off')
  await openChat(WAITING)
  await expect(cardLinks()).toHaveCount(2)
  // Only started rows are left: the folded line names the newest and says how many more.
  await page.getByTestId('chat-changes-fold').click()
  await expect(page.getByTestId('chat-changes-line')).toHaveText('Building: Let people turn the digest off and 1 more')
  await page.getByTestId('chat-changes-fold').click()
  await say('Thanks.')
  await expect(rows()).toHaveCount(0)
  await answered()
  await page.waitForTimeout(800)
  await expect(rows()).toHaveCount(0)
  await expect(page.getByTestId('chat-changes')).toHaveCount(0)
  await expect(page.getByTestId('chat-building')).toHaveText(['Building: Send a weekly digest', 'Building: Let people turn the digest off'])
})

test('T43: started changes do not use up the limit of twelve', async () => {
  await launch()
  await openChat(TWELVE)
  await expect(page.getByTestId('chat-changes-line')).toHaveText('12 changes to build')
  // A thirteenth is not offered while twelve are.
  await say('Add “Pin an order to the top”.')
  await answered()
  await page.waitForTimeout(800)
  await expect(rows()).toHaveCount(12)
  await say('Start 1 and 2.')
  await expect(sheet()).toBeVisible({ timeout: 30_000 })
  await page.getByTestId('build-start').click()
  await expect(cardLinks()).toHaveCount(2, { timeout: 30_000 })
  await expect(page.getByTestId('chat-changes-line')).toHaveText('10 changes to build')
  await say('Add “Pin an order to the top” and add “Hide cancelled orders”.')
  await expect(rows()).toHaveCount(14, { timeout: 30_000 })
  await expect(row('Pin an order to the top').getByTestId('chat-ready-build')).toBeVisible()
  await expect(row('Hide cancelled orders').getByTestId('chat-ready-build')).toBeVisible()
  await page.getByTestId('chat-changes-fold').click()
  await expect(page.getByTestId('chat-changes-line')).toHaveText('12 changes to build')
})

test('T44: a draft from Build this at the top is kept, follows the conversation, and becomes the prompt once the talk settles it', async () => {
  await launch()
  await page.getByTestId('repo-chat-new').click()
  await page.getByTestId('chat-start').click()
  await expect(page.getByTestId('repo-chat-heading')).toHaveText('New chat')
  await say('Could we let people archive old projects from the sidebar?')
  await answered()
  await expect(page.getByTestId('chat-ready')).toHaveCount(0)
  await page.getByTestId('chat-build').click()
  await expect(page.getByTestId('build-drafting')).toBeVisible()
  await expect(page.getByTestId('build-title')).toHaveValue('Let people archive old projects from the sidebar', { timeout: 15_000 })
  await page.keyboard.press('Escape')
  // A closed draft shows no prompt of its own; the button gives the same draft again.
  await expect(page.getByTestId('chat-ready')).toHaveCount(0)
  await page.getByTestId('chat-build').click()
  await expect(page.getByTestId('build-title')).toHaveValue('Let people archive old projects from the sidebar')
  await expect(page.getByTestId('build-notes')).not.toHaveValue(/older than a year/)
  await page.keyboard.press('Escape')
  // A correction, not agreed to: the draft is rewritten from the conversation.
  await say('Only projects older than a year.')
  await answered()
  await expect(page.getByTestId('chat-ready')).toHaveCount(0)
  await page.getByTestId('chat-build').click()
  await expect(page.getByTestId('build-notes')).toHaveValue(/Only projects older than a year/, { timeout: 15_000 })
  await page.getByTestId('build-start').click()
  await opened('Let people archive old projects from the sidebar')
  expect((await starts()).flatMap((s) => s.changes.map((c) => c.change))).toEqual(['ch1'])

  // In another chat, a message that settles the draft: it shows as the one prompt, and starts once.
  await page.getByTestId('nav-chat').click()
  await page.getByTestId('repo-chat-new').click()
  await page.getByTestId('chat-start').click()
  await expect(page.getByTestId('repo-chat-heading')).toHaveText('New chat')
  await say('Could we show a badge on new invoices?')
  await answered()
  await page.getByTestId('chat-build').click()
  await expect(page.getByTestId('build-title')).toHaveValue('Show a badge on new invoices', { timeout: 15_000 })
  await page.keyboard.press('Escape')
  await say('Sounds good, do it.')
  await expect(page.getByTestId('chat-ready-title')).toHaveText('Show a badge on new invoices', { timeout: 30_000 })
  await expect(page.getByTestId('chat-ready')).toHaveCount(1)
  await page.getByTestId('chat-ready-build').click()
  await page.getByTestId('build-start').click()
  await opened('Show a badge on new invoices')
  expect((await starts()).flatMap((s) => s.changes.map((c) => c.change))).toEqual(['ch1', 'ch1'])
})

test('the rows and the sheet fit a window about 1134 px wide', async () => {
  await launch({}, { width: 1134, height: 760 })
  await openChat(THREE)
  await expect(rows()).toHaveCount(3)
  await noSideways()
  for (const r of await rows().all()) await expect(r.getByTestId('chat-ready-build')).toBeInViewport()
  await shot('rows-1134')
  await page.getByTestId('chat-build-all').click()
  await expect(sheet()).toBeInViewport()
  await expect(page.getByTestId('build-start')).toBeInViewport()
  await shot('sheet-1134')
})

// ------------------------------------------------------------------------------------------------ after a start fails

test('a lone start that makes no card brings the person back to the chat, which spells the repository as it is', async () => {
  await launch()
  await set({ goneRepo: 'acme/api' })
  await openChat(TWO_REPOS)
  await row('Refund an order through the API').getByTestId('chat-ready-build').click()
  await page.getByTestId('build-start').click()
  const failed = row('Refund an order through the API')
  await expect(failed.getByTestId('chat-change-failed')).toHaveText('acme/api is no longer on this machine.', { timeout: 30_000 })
  await expect(page.getByTestId('repo-chat-heading')).toHaveText(TWO_REPOS)
  await expect(page.getByText(/Acme\/api/)).toHaveCount(0)
  // It is announced, because it has just appeared.
  await expect(failed.getByTestId('chat-change-failed')).toHaveAttribute('role', 'alert')
  // Try again is right there, and makes the card once the repository is back: the row links to it.
  await set({ goneRepo: '' })
  await failed.getByTestId('chat-change-retry').click()
  await expect(failed.getByTestId('chat-change-card')).toHaveText('Building: Refund an order through the API', { timeout: 30_000 })
  await expect(page.getByTestId('chat-change-failed')).toHaveCount(0)
})

test('Try again starts from the base the person picked, after a reload too', async () => {
  await launch()
  await set({ goneBase: 'release/2.0' })
  await openChat(THREE)
  await row('Invoice PDFs').getByTestId('chat-ready-build').click()
  await page.getByTestId('build-base-button').click()
  await page.getByTestId('build-base-option').filter({ hasText: 'release/2.0' }).click()
  await page.getByTestId('build-start').click()
  const failed = row('Invoice PDFs')
  await expect(failed.getByTestId('chat-change-failed')).toContainText('release/2.0', { timeout: 30_000 })
  expect((await starts()).at(-1)!.changes[0].bases).toEqual({ 'acme/app': 'release/2.0' })
  // The branch is back. The app knows nothing of the pick any more: Flow kept it with the change.
  await set({ goneBase: '' })
  await page.reload()
  await openChat(THREE)
  // On open the reason was there already: it is not announced again.
  await expect(failed.getByTestId('chat-change-failed')).not.toHaveAttribute('role', 'alert')
  await failed.getByTestId('chat-change-retry').click()
  await expect(failed.getByTestId('chat-change-card')).toHaveText('Building: Invoice PDFs', { timeout: 30_000 })
  const again = (await starts()).at(-1)!.changes[0]
  expect(again.bases).toEqual({ 'acme/app': 'release/2.0' })
})

test('Try again after a start that never reached Flow sends what the sheet held: its title, notes and base', async () => {
  await launch()
  await set({ unreached: 'ssh: connect to host mini port 22: Operation timed out' })
  await openChat(THREE)
  await row('Invoice PDFs').getByTestId('chat-ready-build').click()
  await page.getByTestId('build-title').fill('Invoices as PDF files')
  await page.getByTestId('build-notes').fill('Only the newest invoice, for now.')
  await page.getByTestId('build-base-button').click()
  await page.getByTestId('build-base-option').filter({ hasText: 'release/2.0' }).click()
  await page.getByTestId('build-start').click()
  const failed = row('Invoice PDFs')
  await expect(failed.getByTestId('chat-change-failed')).toContainText(/reach/i, { timeout: 30_000 })
  await expect(page.getByTestId('repo-chat-heading')).toHaveText(THREE)
  expect(await starts()).toEqual([])
  await set({ unreached: '' })
  await failed.getByTestId('chat-change-retry').click()
  await expect(row('Invoices as PDF files').getByTestId('chat-change-card')).toHaveText('Building: Invoices as PDF files', { timeout: 30_000 })
  const sent = (await starts()).at(-1)!.changes[0]
  expect(sent).toMatchObject({ change: 'ch1', title: 'Invoices as PDF files', notes: 'Only the newest invoice, for now.', bases: { 'acme/app': 'release/2.0' } })
})

test('a folded list still says that a change didn’t start', async () => {
  await launch()
  await set({ goneRepo: 'acme/api' })
  await openChat(TWO_REPOS)
  await page.getByTestId('chat-build-all').click()
  await page.getByTestId('build-remove').last().click()
  await page.getByTestId('build-start').click()
  await expect(row('Refund an order through the API')).toHaveAttribute('data-state', 'failed', { timeout: 30_000 })
  await expect(page.getByTestId('chat-changes-failed')).toHaveText('· 1 didn’t start')
  await page.getByTestId('chat-changes-fold').click()
  await expect(rows()).toHaveCount(0)
  await expect(page.getByTestId('chat-changes-line')).toHaveText('2 changes to build')
  await expect(page.getByTestId('chat-changes-failed')).toHaveText('· 1 didn’t start')
  await expect(page.getByTestId('chat-changes-failed')).toBeInViewport()
  await shot('folded-failed')
  // Fixed: the line says nothing of it any more.
  await set({ goneRepo: '' })
  await page.getByTestId('chat-changes-fold').click()
  await row('Refund an order through the API').getByTestId('chat-change-retry').click()
  await expect(row('Refund an order through the API').getByTestId('chat-change-card')).toBeVisible({ timeout: 30_000 })
  await expect(page.getByTestId('chat-changes-failed')).toHaveCount(0)
})

// ------------------------------------------------------------------------------------------------ Build this at the top

test('Build this at the top takes the click while Flow answers: the sheet waits for the answer, with Cancel', async () => {
  await launch({ FLOW_APP_SPEED: '1' })
  await openChat(THREE)
  await say('Is the export one file per month?')
  await expect(page.getByTestId('turn').last()).toHaveAttribute('data-state', 'running', { timeout: 15_000 })
  // Never off because Flow is busy.
  await expect(page.getByTestId('chat-build')).toBeEnabled()
  await page.getByTestId('chat-build').click()
  await expect(page.getByTestId('build-waiting')).toHaveText('Flow is still answering. It writes what to build when its answer ends.')
  await expect(page.getByTestId('build-start')).toBeDisabled()
  // Cancel closes it, and nothing was asked of Flow.
  await page.getByTestId('build-cancel').click()
  await expect(sheet()).toHaveCount(0)
  await answered()
  await say('And the summary goes out on Mondays?')
  await expect(page.getByTestId('turn').last()).toHaveAttribute('data-state', 'running', { timeout: 15_000 })
  await page.getByTestId('chat-build').click()
  await expect(page.getByTestId('build-waiting')).toBeVisible()
  // The answer ends: the sheet fills in with what the button offers then, by itself.
  await expect(inSheet()).toHaveCount(2, { timeout: 60_000 })
  await expect(page.getByTestId('build-waiting')).toHaveCount(0)
  await expect(page.getByTestId('build-title').nth(0)).toHaveValue('Invoice PDFs')
  await expect(page.getByTestId('build-start')).toBeEnabled()
  expect(await starts()).toEqual([])
})

test('a draft Flow could not write leaves a title and notes to fill in, and Start builds them', async () => {
  await launch()
  await set({ draftFails: true })
  await openChat(BUILT)
  await say('What about the payment methods page?')
  await answered()
  await page.getByTestId('chat-build').click()
  await expect(page.getByTestId('build-error')).toContainText('Write it here yourself.', { timeout: 15_000 })
  await expect(page.getByTestId('build-title')).toHaveValue('')
  await expect(page.getByTestId('build-title')).toBeFocused()
  await expect(page.getByTestId('build-start')).toBeDisabled()
  await page.getByTestId('build-title').fill('Empty state on the payment methods page')
  await page.getByTestId('build-notes').fill('Show a short line and an Add button when there are none.')
  await expect(page.getByTestId('build-start')).toBeEnabled()
  await page.getByTestId('build-start').click()
  await opened('Empty state on the payment methods page')
  await expect(page.getByTestId('toast')).toHaveCount(0)
})

test('Build this at the top names a change whose card is still being made as starting, not as started', async () => {
  await launch()
  await openChat(BUILT)
  await say('What about the payment methods page?')
  await answered()
  await page.getByTestId('chat-build').click()
  await expect(page.getByTestId('build-title')).toHaveValue('What about the payment methods page', { timeout: 15_000 })
  await set({ holdCards: true })
  await page.getByTestId('build-start').click()
  await openChat(BUILT)
  await expect(page.getByTestId('chat-starting')).toContainText('What about the payment methods page')
  await page.getByTestId('chat-build').click()
  await expect(page.getByTestId('build-all-started')).toContainText('Everything this chat settled is starting or has started.')
  await expect(page.getByTestId('build-starting-change')).toHaveText('Starting: What about the payment methods page')
  await expect(page.getByTestId('build-started-card')).toHaveText(['Building: Show an empty state on the invoices page'])
  await page.getByTestId('build-cancel').click()
  // The card exists: the sheet says started, and links to both.
  await set({ holdCards: false })
  await expect(page.getByTestId('chat-built')).toContainText('What about the payment methods page', { timeout: 30_000 })
  await page.getByTestId('chat-build').click()
  await expect(page.getByTestId('build-all-started')).toContainText('Everything this chat settled has started.')
  await expect(page.getByTestId('build-starting-change')).toHaveCount(0)
  await expect(page.getByTestId('build-started-card')).toHaveCount(2)
})

test('on a Flow that keeps one proposal the sheet offers only what its request can carry', async () => {
  await launch({ FLOW_APP_DEMO_OLD_CHANGES: '1' })
  await openChat(TWO_REPOS)
  await page.getByTestId('chat-ready-build').click()
  await expect(inSheet()).toHaveCount(1)
  // One base, the first repository's; no repositories to turn off, and no second picker.
  await expect(page.getByTestId('build-base')).toHaveCount(1)
  await expect(page.getByTestId('build-bases')).toHaveCount(0)
  await expect(page.getByTestId('build-base-2')).toHaveCount(0)
  await expect(page.getByTestId('build-repos')).toHaveCount(0)
  await expect(page.getByTestId('build-repo-toggle')).toHaveCount(0)
})

// ------------------------------------------------------------------------------------------------ room

test('the list of chats cuts a long title, never how many more it is building', async () => {
  await launch({}, { width: 1134, height: 720 })
  await openChat(TWELVE)
  await say('Start 1 and 2.')
  await expect(sheet()).toBeVisible({ timeout: 30_000 })
  await page.getByTestId('build-title').nth(1).fill('Let people filter the orders by the month they were placed in and by who placed them')
  await page.getByTestId('build-start').click()
  await expect(cardLinks()).toHaveCount(2, { timeout: 30_000 })
  const line = chats().filter({ hasText: TWELVE }).getByTestId('repo-chat-row-building')
  await expect(line).toHaveText('Building: Let people filter the orders by the month they were placed in and by who placed them and 1 more')
  // On screen: the title is cut, and "and 1 more" is whole, inside the row.
  const [rowBox, more] = [(await chats().filter({ hasText: TWELVE }).boundingBox())!, line.getByTestId('repo-chat-row-more')]
  const moreBox = (await more.boundingBox())!
  expect(moreBox.x + moreBox.width).toBeLessThanOrEqual(rowBox.x + rowBox.width)
  expect(await more.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true)
  expect(await line.getByTestId('repo-chat-row-newest').evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true)
  await expect(more).toBeInViewport({ ratio: 1 })
})

for (const size of [{ width: 1134, height: 720 }, { width: 980, height: 640 }]) {
  test(`the conversation keeps about two fifths of a ${size.width}x${size.height} window, however long the list of changes`, async () => {
    await launch({}, size)
    for (const [chat, n] of [[SEVEN, 7], [TWELVE, 12]] as const) {
      await openChat(chat)
      await expect(rows()).toHaveCount(n)
      const [head, list] = [(await page.getByTestId('repo-chat-head').boundingBox())!, (await page.getByTestId('chat-changes').boundingBox())!]
      // What is left for the conversation: from under the chat's header to the list of changes.
      const room = list.y - (head.y + head.height)
      expect(room, `${chat}: ${Math.round(room)} px of ${size.height}`).toBeGreaterThanOrEqual(size.height * 0.38)
      // The list scrolls in place, and the box under it is whole.
      expect(await page.getByTestId('chat-change-list').evaluate((el) => el.scrollHeight > el.clientHeight + 4)).toBe(true)
      await expect(box()).toBeInViewport({ ratio: 1 })
      await page.getByTestId('chat-change-list').evaluate((el) => el.scrollTo(0, el.scrollHeight))
      await expect(rows().last()).toBeInViewport()
    }
    if (size.width === 1134) await shot('long-1134')
  })
}

test('three changes show whole in a 1134x720 window, with nothing to scroll', async () => {
  await launch({}, { width: 1134, height: 720 })
  await openChat(THREE)
  await expect(rows()).toHaveCount(3)
  expect(await page.getByTestId('chat-change-list').evaluate((el) => el.scrollHeight <= el.clientHeight + 1)).toBe(true)
  for (const row of await rows().all()) await expect(row).toBeInViewport({ ratio: 1 })
  const [head, list] = [(await page.getByTestId('repo-chat-head').boundingBox())!, (await page.getByTestId('chat-changes').boundingBox())!]
  expect(list.y - (head.y + head.height)).toBeGreaterThanOrEqual(720 * 0.38)
})

test('the sheet’s Start and Cancel stay in view with many changes, and the list scrolls inside it', async () => {
  await launch({}, { width: 1134, height: 720 })
  await openChat(SEVEN)
  await page.getByTestId('chat-build-all').click()
  expect(await inSheet().count()).toBeGreaterThanOrEqual(3)
  // Once it has opened (it grows a little as it appears).
  await page.waitForTimeout(300)
  const dialog = (await sheet().boundingBox())!
  for (const id of ['build-start', 'build-cancel']) {
    await expect(page.getByTestId(id)).toBeInViewport({ ratio: 1 })
    const b = (await page.getByTestId(id).boundingBox())!
    expect(b.y + b.height).toBeLessThanOrEqual(dialog.y + dialog.height)
  }
  expect(dialog.y + dialog.height).toBeLessThanOrEqual(720)
  const body = page.getByTestId('build-body')
  expect(await body.evaluate((el) => el.scrollHeight > el.clientHeight + 4)).toBe(true)
  // The last change is reached by scrolling the list; the buttons have not moved.
  const before = (await page.getByTestId('build-start').boundingBox())!
  await inSheet().last().scrollIntoViewIfNeeded()
  await expect(inSheet().last().getByTestId('build-title')).toBeInViewport()
  expect((await page.getByTestId('build-start').boundingBox())!.y).toBe(before.y)
  await shot('sheet-many-1134')
})

test('a lone change that waits says what for, never that it is ready', async () => {
  await launch()
  await openChat(WAITING)
  await row('Let people turn the digest off').getByTestId('chat-not-yet').click()
  await expect(page.getByTestId('chat-ready')).toHaveText(/^After the scheduler: Send a weekly digestNot yetBuild this$/)
  await expect(page.getByTestId('chat-change-waits')).toHaveText('After the scheduler')
  await expect(page.getByTestId('chat-ready')).not.toContainText('Ready to build')
  await shot('waits-alone')
})

test('the sheet keeps the keyboard, and gives it back to the button that opened it', async () => {
  await launch()
  await openChat(THREE)
  const opener = row('Invoice PDFs').getByTestId('chat-ready-build')
  await opener.click()
  await expect(page.getByTestId('build-title')).toBeFocused()
  // Tab goes round inside the sheet, both ways, and never to the page under it.
  for (let i = 0; i < 12; i++) {
    await page.keyboard.press('Tab')
    expect(await page.evaluate(() => Boolean(document.activeElement?.closest('[data-testid=build-sheet]')))).toBe(true)
  }
  await page.getByTestId('build-title').focus()
  await page.keyboard.press('Shift+Tab')
  await expect(page.getByTestId('build-start')).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(page.getByTestId('build-title')).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(sheet()).toHaveCount(0)
  await expect(opener).toBeFocused()
  // The same from the button at the top.
  await page.getByTestId('chat-build').click()
  await expect(sheet()).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('chat-build')).toBeFocused()
})
