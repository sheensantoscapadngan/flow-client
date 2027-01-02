// Ask from anywhere (design.md section 59) on the demo data: what a press of the shortcut opens, with text it is given
// in place of another app's. The shortcut itself, reading another app's text and floating over it are macOS's, and a
// test run takes nothing from the person's Mac. Views go to docs/ux/overlay-*.png in light and dark.
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeApp } from '../helpers/close-app.mts'
import { screenshot } from '../helpers/screenshot.mts'

const root = join(import.meta.dirname, '..', '..')
const shots = join(root, 'docs', 'ux')
let app: ElectronApplication
/** Flow's own window, and the small one. */
let page: Page
let over: Page
let userData: string

test.skip(process.platform !== 'darwin', 'On a Mac only for now')
// Answers are slow enough (a second or two) for a busy machine to see them run.

interface Brought { quote: { app: string; text: string } | null; blocked: boolean }
const press = (quote: Brought['quote'], blocked = false) =>
  app.evaluate((_e, o) => (globalThis as unknown as { __flowOverlay: { open: (o: Brought) => void } }).__flowOverlay.open(o), { quote, blocked })

test.beforeAll(async () => {
  userData = mkdtempSync(join(tmpdir(), 'flow-app-overlay-'))
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ repos: ['/fixture/repo'] }))
  app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root],
    cwd: root,
    env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '0.4', FLOW_APP_DEMO_FILES: '1' } as Record<string, string>
  })
  await app.evaluate(({ shell, BrowserWindow }) => {
    const g = globalThis as { __external?: string[]; __hidden?: number }
    g.__external = []
    g.__hidden = 0
    shell.openExternal = async (u: string) => void g.__external!.push(u)
    const hide = BrowserWindow.prototype.hide
    BrowserWindow.prototype.hide = function () {
      g.__hidden!++
      hide.call(this)
    }
  })
  page = await app.firstWindow()
  await page.getByTestId('nav-chat').click()
  await expect(page.getByTestId('repo-chat-heading')).toHaveText('How do invoice totals add up?')
  const opened = app.waitForEvent('window')
  await press({ app: 'Notes', text: 'Orders over 50 ship free.\nDoes that include returns?' })
  over = await opened
  for (const p of [page, over]) p.on('pageerror', (e) => console.log('pageerror:', (e.stack ?? e.message).slice(0, 1500)))
})

test.afterAll(async () => {
  await closeApp(app)
  rmSync(userData, { recursive: true, force: true })
})

async function shot(name: string) {
  for (const theme of ['light', 'dark'] as const) {
    await over.emulateMedia({ colorScheme: theme })
    await screenshot(over, join(shots, `overlay-${name}-${theme}.png`))
  }
  await over.emulateMedia({ colorScheme: 'light' })
}

const box = (p: Page) => p.getByTestId('composer-input')
const quotes = () => over.getByTestId('overlay-quote')
const title = () => over.getByTestId('overlay-chat-title')
const said = (p: Page) => p.getByTestId('user-message')
/** No answer runs in either window, and both show the same conversation. */
async function settled() {
  for (const p of [over, page]) await expect(p.getByTestId('chat')).toHaveAttribute('data-busy', 'false', { timeout: 20_000 })
  await expect(async () => {
    expect(await said(over).allInnerTexts()).toEqual(await said(page).allInnerTexts())
  }).toPass({ timeout: 10_000 })
}

test('a press opens the chat used last, the highlighted text above the box and the cursor in it', async () => {
  await expect(over.getByTestId('overlay-quote-text')).toHaveText('Orders over 50 ship free.\nDoes that include returns?', { useInnerText: true })
  await expect(quotes()).toContainText('From Notes')
  await expect(title()).toHaveText('How do invoice totals add up?')
  await expect(box(over)).toBeFocused()
  await expect(over.getByTestId('jump-latest')).toHaveCount(0)
  await shot('quote')
})

test('another press lets go of text nothing was said about, and keeps it once something is typed', async () => {
  await press({ app: 'Notes', text: 'Returns are free too.' })
  await expect(quotes()).toHaveCount(1)
  await expect(quotes()).toContainText('Returns are free too.')
  await box(over).fill('Is this')
  await press({ app: 'Mail', text: 'Gift cards never expire.' })
  await expect(quotes()).toHaveCount(2)
  // The same text again is the same quote.
  await press({ app: 'Mail', text: 'Gift cards never expire.' })
  await expect(quotes()).toHaveCount(2)
  await over.getByTestId('overlay-quote-remove').last().click()
  await expect(quotes()).toHaveCount(1)
  await expect(box(over)).toBeFocused()
  await expect(box(over)).toHaveValue('Is this')
})

test('the question and its answer show here and in Flow as they run, the text as a quote', async () => {
  await box(over).fill('Is this correct?')
  await box(over).press('Enter')
  await expect(quotes()).toHaveCount(0)
  for (const p of [over, page]) {
    await expect(said(p).last().getByTestId('message-quote')).toContainText('Returns are free too.')
    await expect(said(p).last()).toContainText('Is this correct?')
    await expect(said(p).last()).not.toContainText('>')
    await expect(p.getByTestId('chat')).toHaveAttribute('data-busy', 'true')
  }
  await settled()
  for (const p of [over, page]) await expect(p.getByTestId('chat')).toContainText('the stand-in answers every chat this way')
  await shot('answer')
})

test('Esc hides the window and the answer carries on', async () => {
  const hidden = () => app.evaluate(() => (globalThis as { __hidden?: number }).__hidden)
  await box(over).fill('And in winter?')
  await box(over).press('Enter')
  await expect(over.getByTestId('chat')).toHaveAttribute('data-busy', 'true')
  const before = (await hidden())!
  await box(over).press('Escape')
  await expect.poll(hidden).toBe(before + 1)
  await expect(over.getByTestId('chat')).toHaveAttribute('data-busy', 'true')
  await settled()
  await expect(over.getByTestId('chat')).not.toContainText('Stopped')
})

test('a message sent in Flow shows here too, and Stop here gives back what waits there', async () => {
  await box(page).fill('And for gift cards?')
  await box(page).press('Enter')
  await expect(said(over).last()).toContainText('And for gift cards?')
  await box(page).fill('And for vouchers?')
  await box(page).press('Enter')
  await expect(page.getByTestId('queued')).toHaveCount(1)
  await over.getByTestId('chat').getByRole('button', { name: /stop/i }).click()
  await expect(box(page)).toHaveValue('And for vouchers?')
  await settled()
  await box(page).fill('')
})

test('messages sent in both windows go one after the other', async () => {
  await box(page).fill('One?')
  await box(page).press('Enter')
  await expect(over.getByTestId('chat')).toHaveAttribute('data-busy', 'true')
  for (const [p, text] of [[page, 'Two?'], [over, 'Three?'], [page, 'Four?'], [over, 'Five?']] as const) {
    await box(p).fill(text)
    await box(p).press('Enter')
  }
  const sent = async (p: Page) => (await said(p).allInnerTexts()).flatMap((t) => /^(One|Two|Three|Four|Five)\?/.exec(t)?.[1] ?? [])
  for (const p of [over, page]) await expect.poll(async () => [...(await sent(p))].sort(), { timeout: 30_000 }).toEqual(['Five', 'Four', 'One', 'Three', 'Two'])
  await settled()
  const order = await sent(page)
  expect(order[0]).toBe('One')
  expect(order.indexOf('Two')).toBeLessThan(order.indexOf('Four'))
  expect(order.indexOf('Three')).toBeLessThan(order.indexOf('Five'))
})

test('a link opens in the browser, and a file in Flow beside the chat', async () => {
  const external = () => app.evaluate(() => (globalThis as { __external?: string[] }).__external!)
  await over.getByTestId('chat-link').filter({ hasText: 'the number format guide' }).click()
  await expect.poll(external).toEqual(['https://example.com/docs/number-format'])
  await page.getByTestId('nav-build').click()
  await over.getByTestId('file-chip').filter({ hasText: 'demo.html' }).first().click()
  await expect(page.getByTestId('repo-chat-heading')).toHaveText('How do invoice totals add up?')
  await expect(page.getByTestId('chat-pane')).toContainText('demo.html')
})

test('New chat starts one about the same repositories, titled by the question, and the menu goes back', async () => {
  const before = await title().innerText()
  const about = await over.getByTestId('overlay-chat').locator('span').nth(1).innerText()
  await over.getByTestId('overlay-chat').click()
  await shot('chats')
  await over.getByTestId('overlay-new').click()
  await expect(title()).toHaveText('New chat')
  await expect(over.getByTestId('overlay-chat')).toContainText(about)
  await press({ app: 'Notes', text: 'Orders over 50 ship free.' })
  await box(over).fill('Since when?')
  await box(over).press('Enter')
  await expect(title()).toHaveText('Since when?', { timeout: 20_000 })
  await over.getByTestId('overlay-chat').click()
  await over.getByTestId('overlay-pick').filter({ hasText: before }).click()
  await expect(title()).toHaveText(before)
})

test('Open in Flow opens that chat in Flow\'s window, and what is ready to build says so', async () => {
  await over.getByTestId('overlay-chat').click()
  await over.getByTestId('overlay-pick').filter({ hasText: 'Could people download' }).click()
  await expect(over.getByTestId('overlay-ready')).toContainText('Ready to build: Download invoices as PDF')
  await over.getByTestId('overlay-open-chat').click()
  await expect(page.getByTestId('repo-chat-heading')).toHaveText('Could people download their invoices as PDFs?')
})

test('without macOS\'s permission it opens all the same, and says what to turn on', async () => {
  await press(null, true)
  await expect(over.getByTestId('overlay-blocked')).toContainText('Accessibility')
  await expect(box(over)).toBeFocused()
  await shot('blocked')
  await press(null)
  await expect(over.getByTestId('overlay-blocked')).toHaveCount(0)
})

test('Settings has the shortcut, takes other keys, and refuses ones apps use', async () => {
  await page.getByTestId('nav-settings').click()
  const keys = page.getByTestId('ask-anywhere-keys')
  await expect(keys).toContainText('⌥Space')
  await page.getByTestId('ask-anywhere-change').click()
  await page.keyboard.press('Meta+KeyJ')
  await expect(keys).toContainText('Apps use that one themselves')
  await page.keyboard.press('Control+KeyJ')
  await expect(keys).toContainText('Shortcut: ⌃J')
  await expect(keys).not.toContainText('Apps use that one themselves')
  await page.getByTestId('ask-anywhere').scrollIntoViewIfNeeded()
  for (const theme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: theme })
    await screenshot(page.getByTestId('ask-anywhere'), join(shots, `overlay-settings-${theme}.png`))
  }
  await page.getByTestId('ask-anywhere-on').uncheck()
  await expect(keys).toHaveCount(0)
  // Kept for the next start.
  await page.reload()
  await page.getByTestId('nav-settings').click()
  await expect(page.getByTestId('ask-anywhere-on')).not.toBeChecked()
})

test('⌘W hides the window with what is typed in it, and one whose page ended is made again', async () => {
  const hidden = () => app.evaluate(() => (globalThis as { __hidden?: number }).__hidden!)
  await press({ app: 'Notes', text: 'Orders over 50 ship free.' })
  await box(over).fill('Is this')
  const was = await hidden()
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => w.isAlwaysOnTop())!.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'W', modifiers: ['meta'] }))
  await expect.poll(hidden).toBe(was + 1)
  await expect(box(over)).toHaveValue('Is this')
  await expect(quotes()).toHaveCount(1)
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => w.isAlwaysOnTop())!.webContents.forcefullyCrashRenderer())
  await expect.poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(1)
  const again = app.waitForEvent('window')
  await press({ app: 'Notes', text: 'Returns are free too.' })
  over = await again
  await expect(quotes()).toContainText('Returns are free too.')
  await expect(box(over)).toBeFocused()
})
