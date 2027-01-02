// Ask from anywhere (design.md section 59) on the demo data: what a press of the shortcut opens, with text it is given
// in place of another app's, and one of the demo's screens in place of its window. The shortcut itself, reading another
// app and floating over it are macOS's, and a test run takes nothing from the person's Mac. Views go to
// docs/ux/overlay-*.png in light and dark.
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeApp } from '../helpers/close-app.mts'
import { screenshot } from '../helpers/screenshot.mts'
import { expectWhole, whole } from '../helpers/whole.mts'

const root = join(import.meta.dirname, '..', '..')
const shots = join(root, 'docs', 'ux')
let app: ElectronApplication
/** Flow's own window, and the small one. */
let page: Page
let over: Page
let userData: string

test.skip(process.platform !== 'darwin', 'On a Mac only for now')
// Answers are slow enough (a second or two) for a busy machine to see them run.

interface Brought { quote: { app: string; text: string } | null; blocked: boolean; window: { id: number; app: string } | null; pictures: boolean }
type Pressed = { __flowOverlay: { open: (o: Brought) => void; pictures: (take: (window: number) => Promise<Uint8Array | null>) => void } }
const press = (quote: Brought['quote'], blocked = false, window: Brought['window'] = null, pictures = true) =>
  app.evaluate((_e, o) => (globalThis as unknown as Pressed).__flowOverlay.open(o), { quote, blocked, window, pictures })
/** A press with nothing highlighted, at a window of this app. */
const pressAt = (name: string, id = 7) => press(null, false, { id, app: name })
/** What a picture of a window is from here on: this file, after a moment; none at all without one. */
const pictures = (file: string | null, after = 0) => app.evaluate((_e, [b64, ms]) => (globalThis as unknown as Pressed).__flowOverlay.pictures(async () => {
  await new Promise((done) => setTimeout(done, ms))
  return b64 === null ? null : new Uint8Array(Buffer.from(b64, 'base64'))
}), [file && readFileSync(join(root, 'fixtures', 'behaviour', 'members-csv', 'test-shots', file)).toString('base64'), after] as const)

/** Whether the person is in Flow's own window: the test browser says so of every page. */
const flowInFront = (yes: boolean) => page.evaluate((yes) => {
  document.hasFocus = () => yes
  if (yes) window.dispatchEvent(new Event('focus'))
}, yes)

test.beforeAll(async () => {
  userData = mkdtempSync(join(tmpdir(), 'flow-app-overlay-'))
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ repos: ['/fixture/repo'] }))
  app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root],
    cwd: root,
    env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '0.4', FLOW_APP_DEMO_FILES: '1' } as Record<string, string>
  })
  await app.evaluate(({ shell, BrowserWindow }) => {
    const g = globalThis as { __external?: string[]; __hidden?: number; __back?: number }
    g.__external = []
    g.__hidden = 0
    g.__back = 0
    shell.openExternal = async (u: string) => void g.__external!.push(u)
    const hide = BrowserWindow.prototype.hide
    BrowserWindow.prototype.hide = function () {
      g.__hidden!++
      hide.call(this)
    }
    BrowserWindow.prototype.showInactive = () => void g.__back!++
  })
  page = await app.firstWindow()
  await flowInFront(false)
  await page.getByTestId('nav-chat').click()
  await expect(page.getByTestId('repo-chat-heading')).toHaveText('How do invoice totals add up?')
  await app.evaluate(({ ipcMain }) => {
    const g = globalThis as { __uploads?: { after: number; refused: string }; __uploaded?: string[] }
    g.__uploaded = []
    const real = (ipcMain as unknown as { _invokeHandlers: Map<string, (...a: unknown[]) => unknown> })._invokeHandlers.get('repo-chat-upload')!
    ipcMain.removeHandler('repo-chat-upload')
    ipcMain.handle('repo-chat-upload', async (...a) => {
      const how = { after: 0, refused: '', ...g.__uploads }
      g.__uploaded!.push(`${a[1]} ${(a[2] as { name: string }).name}`)
      await new Promise((done) => setTimeout(done, how.after))
      return how.refused && (a[2] as { name: string }).name.startsWith(how.refused) ? { ok: false, error: 'The disk is full.' } : real(...a)
    })
  })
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

/** How uploads to a chat go from here on: after a moment, refused for files named so. */
const uploads = (after = 0, refused = '') => app.evaluate((_e, v) => void ((globalThis as { __uploads?: unknown }).__uploads = v), { after, refused })

/** The demo's engine: how its next call goes, and how often it was asked for a new chat. */
const net = (o: object) => app.evaluate((_e, v) => void ((globalThis as { __flowNet?: object }).__flowNet = v), o)
const made = () => app.evaluate(() => (globalThis as { __flowNetCalls?: Record<string, number> }).__flowNetCalls?.repoChatNew ?? 0)
/** The window reads the chats now, as it does every few seconds. */
const flowReads = () => over.evaluate(() => void document.dispatchEvent(new Event('visibilitychange')))
/** The chats there are, as the engine keeps them: `title: the repositories`. */
type Kept = { id: string; title: string; closed: boolean; machine?: string | null; repos: { name: string; github: string | null }[] }
const kept = () => app.evaluate(async () => await (globalThis as unknown as { __flowFixtures: { repoChats: () => Promise<Kept[]> } }).__flowFixtures.repoChats())

const INVOICES = 'How do invoice totals add up?'
const box = (p: Page) => p.getByTestId('composer-input')
const quotes = () => over.getByTestId('overlay-quote')
const picked = () => over.getByTestId('overlay-shot')
const title = () => over.getByTestId('overlay-chat-title')
const said = (p: Page) => p.getByTestId('user-message')
const recent = () => over.getByTestId('overlay-recent').getByTestId('repo-chat-row')
/** The repositories a new chat is to be about. */
const about = () => over.getByTestId('chat-about-repo')
/** Picks a repository in the search the row over the box opens. */
async function pickRepo(name: string) {
  await expect(over.getByTestId('chat-about-search-search')).toBeFocused()
  await over.getByTestId('chat-about-search-search').fill(name)
  await over.getByTestId('chat-about-search-option').filter({ hasText: name }).first().click()
  await expect(box(over)).toBeFocused()
}
/** The window is in this chat, through the search at the top when it is in another. */
async function at(name: string) {
  if ((await title().innerText()) === name) return
  await over.getByTestId('overlay-chat').click()
  await over.getByTestId('overlay-chats-search').fill(name)
  await over.getByTestId('overlay-chats-search').press('Enter')
  await expect(title()).toHaveText(name)
  await expect(box(over)).toBeFocused()
}
/** The window is hidden with nothing typed, and the next press opens a new chat. */
async function afresh() {
  await box(over).fill('')
  await box(over).press('Escape')
}
/** What a window shows the person said, without the time: the other one has a message a moment later, or a minute. */
const words = async (p: Page) => (await said(p).allInnerTexts()).map((t) => t.replace(/\s*\d+:\d+\s*[AP]M$/, ''))
/** No answer runs in either window, and both show the same conversation. */
async function settled() {
  for (const p of [over, page]) await expect(p.getByTestId('chat')).toHaveAttribute('data-busy', 'false', { timeout: 20_000 })
  await expect(async () => {
    expect(await words(over)).toEqual(await words(page))
  }).toPass({ timeout: 10_000 })
}

test('a press opens a new chat: the highlighted text above the box, the cursor in it, and nothing made yet', async () => {
  await expect(over.getByTestId('overlay-quote-text')).toHaveText('Orders over 50 ship free.\nDoes that include returns?', { useInnerText: true })
  await expect(quotes()).toContainText('From Notes')
  await expect(title()).toHaveText('New chat')
  await expect(box(over)).toBeFocused()
  // About what the chat used last is about, with the chats to go on with above: not a closed one.
  await expect(about()).toHaveText(['acme/app'])
  await expect(recent()).toHaveCount(3)
  await expect(recent().first()).toContainText(INVOICES)
  await expect(recent().first()).toContainText(/acme\/app· .+ago/)
  await expect(over.getByTestId('overlay-recent')).not.toContainText('A weekly digest')
  // Nothing of other machines for someone who has none.
  await expect(over.getByTestId('chat-on')).toHaveCount(0)
  await expect(over.getByTestId('overlay-open-chat')).toHaveCount(0)
  expect(await made()).toBe(0)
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
  await expect(title()).toHaveText('New chat')
})

test('a click on a chat goes on with it, with what is typed, highlighted, pictured and attached', async () => {
  await pictures('T1-2-after.png')
  await pressAt('Safari')
  await expect(picked()).toHaveAttribute('data-state', 'there')
  await over.getByTestId('composer-file').setInputFiles({ name: 'totals.csv', mimeType: 'text/csv', buffer: Buffer.from('order,total\n42,50') })
  await expect(over.getByTestId('attachment-chip')).toHaveAttribute('data-state', 'ready')
  await recent().filter({ hasText: INVOICES }).click()
  await expect(title()).toHaveText(INVOICES)
  await expect(box(over)).toHaveValue('Is this')
  await expect(box(over)).toBeFocused()
  await expect(quotes()).toContainText('Returns are free too.')
  await expect(picked()).toHaveCount(1)
  // The file is that chat's now.
  await expect(over.getByTestId('attachment-chip')).toContainText('totals.csv')
  await expect(over.getByTestId('attachment-chip')).toHaveAttribute('data-state', 'ready')
  const id = (await kept()).find((c) => c.title === INVOICES)!.id
  expect(await app.evaluate(() => (globalThis as { __uploaded?: string[] }).__uploaded)).toEqual([`${id} totals.csv`])
  expect(await made()).toBe(0)
  await over.getByTestId('attachment-remove').click()
  await over.getByTestId('overlay-shot-remove').click()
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

test('with nothing highlighted, a picture of the window comes along, and goes with the question', async () => {
  await pictures('T1-2-after.png')
  await pressAt('Safari')
  await at(INVOICES)
  await expect(quotes()).toHaveCount(0)
  await expect(picked()).toHaveAttribute('data-state', 'there')
  await expect(picked()).toContainText('Picture of Safari')
  await expect(box(over)).toBeFocused()
  await expect(box(over)).toHaveAttribute('placeholder', 'Ask about this')
  await shot('picture')
  // What goes along can be looked at first.
  await over.getByTestId('overlay-shot-open').click()
  await expect(over.getByTestId('lightbox')).toBeVisible()
  await over.keyboard.press('Escape')
  await expect(over.getByTestId('lightbox')).toHaveCount(0)
  await expect(box(over)).toBeFocused()
  // A picture alone asks nothing.
  await box(over).press('Enter')
  await expect(picked()).toHaveCount(1)
  await box(over).fill('Why are there two totals here?')
  await box(over).press('Enter')
  await expect(picked()).toHaveCount(0)
  for (const p of [over, page]) {
    await expect(said(p).last()).toContainText('Why are there two totals here?')
    await expect(said(p).last().getByTestId('sent-image')).toBeVisible()
  }
  await settled()
})

test('a question sent while the picture is being taken shows as sent at once, and waits for it', async () => {
  await pictures('T1-2-after.png', 1500)
  await pressAt('Safari')
  await at(INVOICES)
  await expect(picked()).toHaveAttribute('data-state', 'taking')
  await box(over).fill('And on this one?')
  await box(over).press('Enter')
  await expect(said(over).last()).toContainText('And on this one?', { timeout: 1000 })
  await expect(said(over).last().getByTestId('sent-file')).toHaveText('Safari.png')
  await expect(said(over).last().getByTestId('sent-image')).toBeVisible()
  await expect(said(page).last().getByTestId('sent-image')).toBeVisible()
  await settled()
})

test('a picture that can\'t be taken says so, and never holds the question back', async () => {
  await pictures(null)
  await pressAt('Safari')
  await at(INVOICES)
  await expect(picked()).toHaveText('Flow couldn’t take a picture of Safari.')
  await box(over).fill('What about refunds?')
  await box(over).press('Enter')
  await expect(said(over).last()).toContainText('What about refunds?')
  await expect(said(over).last().getByTestId('sent-file')).toHaveCount(0)
  await settled()
  // One that fails after the question went and the window was hidden: the question is back in the box, with why, and the
  // window back in sight.
  await pictures(null, 2500)
  await pressAt('Safari')
  await at(INVOICES)
  await box(over).fill('And credit notes?')
  await box(over).press('Enter')
  await expect(said(over).last()).toContainText('And credit notes?')
  await box(over).press('Escape')
  await expect(box(over)).toHaveValue('And credit notes?')
  await expect(over.getByTestId('chat-error')).toHaveText('Flow couldn’t take a picture of Safari.')
  await expect.poll(() => app.evaluate(() => (globalThis as { __back?: number }).__back)).toBe(1)
  await expect(picked()).toHaveCount(0)
  await box(over).fill('')
})

/** The window counts as on the screen, or not: in a test run it never is. */
const inSight = (yes: boolean) => app.evaluate(({ BrowserWindow }, v) => {
  const g = globalThis as { __visible?: () => boolean }
  g.__visible ??= BrowserWindow.prototype.isVisible
  BrowserWindow.prototype.isVisible = v ? () => true : g.__visible
}, yes)
const chips = () => over.getByTestId('attachment-chip')

test('a question that could not go has its pictures in its own chat\'s box again, each once', async () => {
  await pictures('T1-2-after.png')
  await uploads(300, 'Mail')
  await pressAt('Safari')
  await at(INVOICES)
  await box(over).fill('Which one is right?')
  await pressAt('Mail', 8)
  await expect(picked()).toHaveCount(2)
  await inSight(true)
  await box(over).press('Enter')
  // Another chat is picked meanwhile: nothing of the question is there.
  await at('Could people download their invoices as PDFs?')
  await over.waitForTimeout(600)
  await expect(chips()).toHaveCount(0)
  await expect(picked()).toHaveCount(0)
  await expect(box(over)).toHaveValue('')
  await uploads()
  await inSight(false)
  await at(INVOICES)
  await expect(box(over)).toHaveValue('Which one is right?')
  await expect(over.getByTestId('chat-error')).toContainText('The disk is full.')
  await expect(chips()).toHaveCount(2)
  for (const i of [0, 1]) await expect(chips().nth(i)).toHaveAttribute('data-state', 'ready')
  await box(over).press('Enter')
  await expect(said(over).last().getByTestId('sent-image')).toHaveCount(2)
  await settled()
})

test('Stop gives a question back at once with its picture, whether it was uploading or waiting its turn', async () => {
  const stop = () => over.getByTestId('chat').getByTestId('stop-turn').click()
  await pictures('T1-2-after.png')
  await uploads(4000)
  await pressAt('Safari')
  await at(INVOICES)
  await box(over).fill('Is this one right?')
  await box(over).press('Enter')
  await expect(said(over).last()).toContainText('Is this one right?')
  await stop()
  await expect(box(over)).toHaveValue('Is this one right?', { timeout: 1500 })
  await expect(chips()).toHaveCount(1)
  await uploads()
  await over.getByTestId('attachment-remove').click()
  // One still being taken: it shows in the box as on its way, and the question waits for it there.
  await pictures('T1-2-after.png', 1200)
  await pressAt('Safari')
  await box(over).fill('And this one?')
  await box(over).press('Enter')
  await expect(said(over).last()).toContainText('And this one?')
  await stop()
  await expect(box(over)).toHaveValue('And this one?', { timeout: 800 })
  await expect(chips()).toHaveAttribute('data-state', 'uploading')
  await box(over).press('Enter')
  await expect(box(over)).toHaveValue('And this one?')
  await expect(chips()).toHaveAttribute('data-state', 'ready')
  await over.getByTestId('attachment-remove').click()
  await pictures('T1-2-after.png')
  await box(over).fill('First?')
  await box(over).press('Enter')
  await uploads(1500)
  await pressAt('Safari')
  await box(over).fill('Then this?')
  await box(over).press('Enter')
  await expect(over.getByTestId('queued')).toHaveCount(1)
  await stop()
  await expect(box(over)).toHaveValue('Then this?')
  await expect(chips()).toHaveCount(1)
  await expect(chips()).toHaveAttribute('data-state', 'ready')
  await uploads()
  await over.getByTestId('attachment-remove').click()
  await box(over).fill('')
  await settled()
})

test('once a question was stopped, a picture of it that fails never brings the window back', async () => {
  const shown = () => app.evaluate(() => (globalThis as { __back?: number }).__back)
  const before = await shown()
  await pictures(null, 3000)
  await pressAt('Safari')
  await at(INVOICES)
  await box(over).fill('Not now')
  await box(over).press('Enter')
  await expect(said(over).last()).toContainText('Not now')
  await over.getByTestId('chat').getByTestId('stop-turn').click()
  await expect(box(over)).toHaveValue('Not now', { timeout: 2000 })
  await box(over).press('Escape')
  await expect(chips()).toHaveAttribute('data-state', 'failed')
  await expect(over.getByTestId('composer-note')).toHaveText('Flow couldn’t take a picture of Safari. Remove it to send.')
  await over.waitForTimeout(200)
  expect(await shown()).toBe(before)
  await over.getByTestId('attachment-remove').click()
  await box(over).fill('')
})

test('a question sent before its chat was read is never lost when its turn could not begin', async () => {
  await app.evaluate(() => {
    const g = globalThis as unknown as { __flowNet?: object; __flowFixtures: { turn: unknown }; __turn?: unknown }
    g.__flowNet = { transcript: { delay: 800, times: 1 } }
    g.__turn = g.__flowFixtures.turn
    g.__flowFixtures.turn = async (_id: string, _s: string, _m: string, _f: string[], line: (l: object) => void) => {
      line({ type: 'flow', event: 'read_branch', repo: 'shop', branch: 'main' })
      await new Promise((done) => setTimeout(done, 1500))
      line({ type: 'flow', event: 'exit', code: 1 })
    }
  })
  await page.reload()
  await page.getByTestId('nav-chat').click()
  await box(page).fill('Which branch is this?')
  await box(page).press('Enter')
  await expect(said(page).last()).toContainText('Which branch is this?')
  await expect(box(page)).toHaveValue('Which branch is this?', { timeout: 6000 })
  await expect(page.getByTestId('chat-error')).toHaveText('Flow stopped before it finished.')
  // What was said before is there, and the question once: in the box.
  await expect(said(page).filter({ hasText: 'How do invoice totals add up? Show me.' })).toHaveCount(1)
  await expect(said(page).filter({ hasText: 'Which branch is this?' })).toHaveCount(0)
  await app.evaluate(() => {
    const g = globalThis as unknown as { __flowFixtures: { turn: unknown }; __turn?: unknown }
    g.__flowFixtures.turn = g.__turn
  })
  await box(page).fill('')
  // The small window saw it run, and reads the chat again as well.
  await over.reload()
  await at(INVOICES)
  await settled()
})

test('the chat read again later still shows its pictures', async () => {
  await page.reload()
  await flowInFront(false)
  await page.getByTestId('nav-chat').click()
  const sent = said(page).filter({ hasText: 'Why are there two totals here?' }).getByTestId('sent-image').locator('img')
  await expect(sent).toHaveAttribute('src', /^flow-file:\/\/sent\//)
  await expect.poll(() => sent.evaluate((el: HTMLImageElement) => el.naturalWidth)).toBeGreaterThan(100)
  await expect(said(page).filter({ hasText: 'Why are there two totals here?' }).getByTestId('sent-file')).toHaveCount(0)
})

test('one picture of each window at most, and one is a click away with highlighted text', async () => {
  await pictures('T1-2-after.png')
  await pressAt('Safari')
  await pressAt('Safari')
  await expect(picked()).toHaveCount(1)
  await box(over).fill('Compare')
  await pressAt('Safari')
  await expect(picked()).toHaveCount(1)
  await pressAt('Mail', 8)
  await expect(picked()).toHaveCount(2)
  await over.getByTestId('overlay-shot-remove').first().click()
  await over.getByTestId('overlay-shot-remove').first().click()
  await expect(picked()).toHaveCount(0)
  await expect(box(over)).toBeFocused()
  await box(over).fill('')
  await press({ app: 'Notes', text: 'Orders over 50 ship free.' }, false, { id: 9, app: 'Notes' })
  await expect(quotes()).toHaveCount(1)
  await expect(picked()).toHaveCount(0)
  await over.getByTestId('overlay-add-picture').click()
  await expect(picked()).toHaveAttribute('data-state', 'there')
  await expect(over.getByTestId('overlay-add-picture')).toHaveCount(0)
  await shot('quote-picture')
  await over.getByTestId('overlay-shot-remove').click()
  await over.getByTestId('overlay-quote-remove').click()
})

test('Esc hides the window and the answer carries on', async () => {
  const hidden = () => app.evaluate(() => (globalThis as { __hidden?: number }).__hidden)
  await at(INVOICES)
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

test('a press goes on in the chat while an answer runs there or came since, and opens a new one after that', async () => {
  // The answer of the last question came after the window was hidden: it is there to read.
  await press(null)
  await expect(title()).toHaveText(INVOICES)
  await expect(over.getByTestId('chat')).toContainText('And in winter?')
  await box(over).fill('And in spring?')
  await box(over).press('Enter')
  await box(over).press('Escape')
  await press({ app: 'Notes', text: 'Orders over 50 ship free.' })
  await expect(quotes()).toHaveCount(1)
  await expect(title()).toHaveText(INVOICES)
  await expect(said(over).last()).toContainText('And in spring?')
  await settled()
  await over.getByTestId('overlay-quote-remove').click()
  // They have seen it, and hide the window while Flow still finishes up after it.
  await box(over).press('Escape')
  await press(null)
  await expect(title()).toHaveText('New chat')
  await expect(box(over)).toBeFocused()
  // Words not sent, in any chat, are where they were.
  await at(INVOICES)
  await box(over).fill('And in')
  await box(over).press('Escape')
  await press(null)
  await expect(title()).toHaveText(INVOICES)
  await expect(box(over)).toHaveValue('And in')
  await box(over).fill('')
})

test('a chat they went on with or read in Flow is not opened again by a press', async () => {
  // Asked there and answered there, with this window hidden.
  await at(INVOICES)
  await box(over).press('Escape')
  await box(page).fill('And in autumn?')
  await box(page).press('Enter')
  await expect(said(page).last()).toContainText('And in autumn?')
  await settled()
  await press({ app: 'Notes', text: 'Orders over 50 ship free.' })
  await expect(quotes()).toHaveCount(1)
  await expect(title()).toHaveText('New chat')
  await over.getByTestId('overlay-quote-remove').click()
  // Asked here, and the answer read there.
  await at(INVOICES)
  await flowInFront(false)
  await box(over).fill('And at night?')
  await box(over).press('Enter')
  await expect(said(over).last()).toContainText('And at night?')
  await box(over).press('Escape')
  await settled()
  await flowInFront(true)
  const seen = (p: Page) => p.evaluate(() => localStorage.getItem('flow.chats.seen'))
  await expect.poll(async () => (await seen(over)) === (await seen(page))).toBe(true)
  await press(null)
  await expect(title()).toHaveText('New chat')
  // The same with another chat opened there since.
  await flowInFront(false)
  await at(INVOICES)
  await box(over).fill('And on holidays?')
  await box(over).press('Enter')
  await expect(said(over).last()).toContainText('And on holidays?')
  await box(over).press('Escape')
  await settled()
  await flowInFront(true)
  const rows = page.getByTestId('repo-chat-row')
  await rows.filter({ hasNotText: INVOICES }).first().click()
  await expect(said(page).filter({ hasText: 'And on holidays?' })).toHaveCount(0)
  await expect.poll(async () => (await seen(over)) === (await seen(page))).toBe(true)
  await press(null)
  await expect(title()).toHaveText('New chat')
  await rows.filter({ hasText: INVOICES }).first().click()
  await expect(said(page).last()).toContainText('And on holidays?')
  // Asked here, and nobody has read the answer.
  await flowInFront(false)
  await at(INVOICES)
  await box(over).fill('And on Sundays?')
  await box(over).press('Enter')
  await expect(said(over).last()).toContainText('And on Sundays?')
  await box(over).press('Escape')
  await settled()
  await press(null)
  await expect(title()).toHaveText(INVOICES)
})

test('a message sent in Flow shows here too, and Stop here gives back what waits there', async () => {
  await box(page).fill('And for gift cards?')
  await box(page).press('Enter')
  await expect(said(over).last()).toContainText('And for gift cards?')
  await box(page).fill('And for vouchers?')
  await box(page).press('Enter')
  await expect(page.getByTestId('queued')).toHaveCount(1)
  await over.getByTestId('chat').getByTestId('stop-turn').click()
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
  // Under the text highlighted before, when one of them took it along.
  const sent = async (p: Page) => (await said(p).allInnerTexts()).flatMap((t) => /^(One|Two|Three|Four|Five)\?/m.exec(t)?.[1] ?? [])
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

test('New chat in a chat keeps what is typed and brought, and is made once it is sent', async () => {
  const before = await made()
  await pictures('T1-2-after.png')
  await pressAt('Safari')
  await at(INVOICES)
  await box(over).fill('Since when?')
  await press({ app: 'Notes', text: 'Orders over 50 ship free.' })
  // A file still uploading there comes along too.
  await uploads(8000)
  await over.getByTestId('composer-file').setInputFiles({ name: 'totals.csv', mimeType: 'text/csv', buffer: Buffer.from('order,total\n42,50') })
  await expect(chips()).toHaveAttribute('data-state', 'uploading')
  await uploads()
  await over.getByTestId('overlay-chat').click()
  await whole(over.getByTestId('overlay-chats'))
  await shot('chats')
  await over.getByTestId('overlay-chats-option').filter({ hasText: 'New chat' }).click()
  await expect(title()).toHaveText('New chat')
  await expect(box(over)).toHaveValue('Since when?')
  await expect(box(over)).toBeFocused()
  await expect(quotes()).toHaveCount(1)
  await expect(picked()).toHaveAttribute('data-state', 'there')
  await expect(chips()).toHaveCount(1)
  await expect(chips()).toHaveAttribute('data-state', 'ready')
  await expect(about()).toHaveText(['acme/app'])
  expect(await made()).toBe(before)
  // The engine takes its time, and the files theirs: the message shows as sent all the same.
  await net({ repoChatNew: { delay: 1500, times: 1 } })
  await uploads(700)
  await box(over).press('Enter')
  await expect(said(over)).toHaveCount(1, { timeout: 1000 })
  await expect(said(over)).toContainText('Since when?')
  await expect(said(over).getByTestId('message-quote')).toContainText('Orders over 50 ship free.')
  await expect(said(over).getByTestId('sent-image')).toBeVisible()
  await expect(over.getByTestId('chat')).toHaveAttribute('data-busy', 'true')
  await expect(box(over)).toHaveValue('')
  await expect(quotes()).toHaveCount(0)
  await expect(picked()).toHaveCount(0)
  await expect(chips()).toHaveCount(0)
  // The next one can be typed meanwhile.
  await box(over).fill('And until when?')
  expect(await title().innerText()).toBe('New chat')
  await expect(title()).toHaveText('Since when?', { timeout: 5000 })
  // Flow calls it by its repository until the first answer is there; here it is called what was asked.
  for (let i = 0; i < 8; i++) {
    await flowReads()
    expect(await title().innerText()).toBe('Since when?')
    await over.waitForTimeout(100)
  }
  await uploads()
  await expect(box(over)).toHaveValue('And until when?')
  await expect(box(over)).toBeFocused()
  await box(over).fill('')
  await expect(said(over)).toHaveCount(1)
  await expect(over.getByTestId('chat')).toContainText('the stand-in answers every chat this way', { timeout: 20_000 })
  await expect(said(over).getByTestId('sent-image')).toBeVisible()
  // One chat, about the same repository, with its files, in Flow's own list too.
  expect(await made()).toBe(before + 1)
  const c = (await kept()).find((x) => x.title === 'Since when?')!
  expect(c.repos.map((x) => x.github)).toEqual(['acme/app'])
  const uploaded = (await app.evaluate(() => (globalThis as { __uploaded?: string[] }).__uploaded))!
  expect(uploaded.filter((u) => u.startsWith(c.id)).sort()).toEqual([`${c.id} Safari.png`, `${c.id} totals.csv`])
  await page.getByTestId('nav-chat').click()
  await expect(page.getByTestId('repo-chat-row').filter({ hasText: 'Since when?' })).toBeVisible()
  await at(INVOICES)
})

test('a chat that could not be made gives back the question, the text and the pictures, with why', async () => {
  const back = () => app.evaluate(() => (globalThis as { __back?: number }).__back!)
  await afresh()
  await pressAt('Safari')
  await expect(title()).toHaveText('New chat')
  await expect(picked()).toHaveAttribute('data-state', 'there')
  await shot('new-picture')
  await box(over).fill('Is this one right?')
  await press({ app: 'Notes', text: 'Orders over 50 ship free.' })
  await over.getByTestId('composer-file').setInputFiles({ name: 'totals.csv', mimeType: 'text/csv', buffer: Buffer.from('order,total\n42,50') })
  await expect(chips()).toHaveAttribute('data-state', 'ready')
  await net({ repoChatNew: { delay: 2000, fail: 'The disk is full.', times: 1 } })
  const shown = await back()
  await box(over).press('Enter')
  await expect(said(over)).toContainText('Is this one right?')
  // Hidden meanwhile: it is back in sight.
  await box(over).press('Escape')
  await expect(box(over)).toHaveValue('Is this one right?')
  await expect(said(over)).toHaveCount(0)
  await expect(over.getByTestId('overlay-error')).toHaveText('Couldn\'t start a chat: the disk is full.')
  await expect(quotes()).toHaveCount(1)
  await expect(picked()).toHaveAttribute('data-state', 'there')
  await expect(chips()).toContainText('totals.csv')
  await expect(chips()).toHaveAttribute('data-state', 'ready')
  await expect.poll(back).toBe(shown + 1)
  await shot('not-made')
  // Sent again, it goes whole.
  await box(over).press('Enter')
  await expect(title()).toHaveText('Is this one right?')
  await expect(over.getByTestId('overlay-error')).toHaveCount(0)
  await expect(said(over).getByTestId('message-quote')).toBeVisible()
  await expect(said(over).getByTestId('sent-image')).toBeVisible()
  await expect(said(over)).toContainText('totals.csv')
  await expect(over.getByTestId('chat')).toHaveAttribute('data-busy', 'false', { timeout: 20_000 })
})

test('Stop while the chat is being made gives the question back at once, and leaves no chat behind', async () => {
  await afresh()
  await press({ app: 'Notes', text: 'Orders over 50 ship free.' })
  const before = (await kept()).length
  await net({ repoChatNew: { delay: 2500, times: 1 } })
  await box(over).fill('Not now')
  await box(over).press('Enter')
  await expect(said(over)).toContainText('Not now')
  await over.getByTestId('chat').getByTestId('stop-turn').click()
  await expect(box(over)).toHaveValue('Not now', { timeout: 1500 })
  await expect(quotes()).toHaveCount(1)
  await expect(over.getByTestId('overlay-error')).toHaveCount(0)
  await over.waitForTimeout(3000)
  expect((await kept()).length).toBe(before)
  await expect(title()).toHaveText('New chat')
  await expect(box(over)).toHaveValue('Not now')
  // Sent again before that chat is there, with another repository: it goes to one of its own.
  await pictures('T1-2-after.png', 4000)
  await over.getByTestId('overlay-quote-remove').click()
  await box(over).fill('')
  await pressAt('Safari')
  await expect(picked()).toHaveAttribute('data-state', 'taking')
  await net({ repoChatNew: { delay: 1200, times: 1 } })
  await box(over).fill('Why now?')
  await box(over).press('Enter')
  await over.getByTestId('chat').getByTestId('stop-turn').click()
  await expect(box(over)).toHaveValue('Why now?')
  // The picture still being taken then is there in the end.
  await expect(picked()).toHaveAttribute('data-state', 'taking')
  await about().getByTestId('chat-about-pick').click()
  await pickRepo('acme/web')
  await box(over).press('Enter')
  await expect(title()).toHaveText('Why now?')
  await over.waitForTimeout(1600)
  await expect(title()).toHaveText('Why now?')
  await expect(over.getByTestId('chat')).toContainText('the stand-in answers every chat this way', { timeout: 20_000 })
  expect((await kept()).length).toBe(before + 1)
  expect((await kept()).find((c) => c.title === 'Why now?')!.repos.map((r) => r.github)).toEqual(['acme/web'])
  await expect(over.getByTestId('chat')).toHaveAttribute('data-busy', 'false', { timeout: 20_000 })
  await afresh()
  await pictures('T1-2-after.png', 4000)
  await pressAt('Safari')
  await expect(title()).toHaveText('New chat')
  await expect(picked()).toHaveAttribute('data-state', 'taking')
  await net({ repoChatNew: { delay: 400, fail: 'The disk is full.', times: 1 } })
  await box(over).fill('Not now')
  await box(over).press('Enter')
  await expect(over.getByTestId('overlay-error')).toBeVisible()
  await expect(picked()).toHaveAttribute('data-state', 'taking')
  await expect(picked()).toHaveAttribute('data-state', 'there')
  await over.getByTestId('overlay-shot-remove').click()
  // Stopped while its picture uploads, the chat is there, and goes when they start another with the question.
  await pictures('T1-2-after.png')
  await pressAt('Safari')
  await expect(picked()).toHaveAttribute('data-state', 'there')
  await uploads(8000)
  await box(over).press('Enter')
  await expect(title()).toHaveText('Not now')
  await expect(said(over).getByTestId('sent-image')).toBeVisible()
  await over.getByTestId('chat').getByTestId('stop-turn').click()
  await expect(box(over)).toHaveValue('Not now')
  await expect(chips()).toHaveAttribute('data-state', 'uploading')
  await uploads()
  expect((await kept()).length).toBe(before + 2)
  await over.getByTestId('overlay-chat').click()
  await over.getByTestId('overlay-chats-option').filter({ hasText: 'New chat' }).click()
  await expect(title()).toHaveText('New chat')
  await expect(box(over)).toHaveValue('Not now')
  await expect(chips()).toHaveAttribute('data-state', 'ready')
  await expect.poll(async () => (await kept()).length).toBe(before + 1)
  // One they opened in Flow meanwhile stays, with what they type there.
  await uploads(8000)
  await box(over).press('Enter')
  await expect(title()).toHaveText('Not now')
  await over.getByTestId('chat').getByTestId('stop-turn').click()
  await expect(box(over)).toHaveValue('Not now')
  await uploads()
  await flowInFront(true)
  await over.getByTestId('overlay-open-chat').click()
  await expect(said(page)).toHaveCount(0)
  await box(page).fill('Later, perhaps')
  await press(null)
  await over.getByTestId('overlay-chat').click()
  await over.getByTestId('overlay-chats-option').filter({ hasText: 'New chat' }).click()
  await expect(title()).toHaveText('New chat')
  await over.waitForTimeout(500)
  expect((await kept()).length).toBe(before + 2)
  await expect(box(page)).toHaveValue('Later, perhaps')
  await box(page).fill('')
  await flowInFront(false)
  await over.getByTestId('attachment-remove').click()
  await press({ app: 'Notes', text: 'Orders over 50 ship free.' })
  await expect(quotes()).toHaveCount(1)
  await at(INVOICES)
  await over.getByTestId('overlay-chat').click()
  await over.getByTestId('overlay-chats-option').filter({ hasText: 'New chat' }).click()
})

test('a new chat is about the repositories picked for it: another, more, or none', async () => {
  await expect(about()).toHaveText(['acme/app'])
  // Another in its place.
  await about().getByTestId('chat-about-pick').click()
  await whole(over.getByTestId('chat-about-search'))
  await shot('repositories')
  // Esc closes the list, and not the window.
  const hidden = () => app.evaluate(() => (globalThis as { __hidden?: number }).__hidden)
  const was = await hidden()
  await over.keyboard.press('Escape')
  await expect(about()).toHaveText(['acme/app'])
  await expect(box(over)).toBeFocused()
  expect(await hidden()).toBe(was)
  await about().getByTestId('chat-about-pick').click()
  await pickRepo('acme/web')
  await expect(about()).toHaveText(['acme/web'])
  // What is typed and brought stays.
  await expect(box(over)).toHaveValue('Not now')
  await expect(quotes()).toHaveCount(1)
  // A branch's link that goes on into a folder is the branch.
  await about().getByTestId('chat-about-pick').click()
  await over.getByTestId('chat-about-search-search').fill('https://github.com/acme/app/tree/release/2.4/src')
  await over.getByTestId('chat-about-search-search').press('Enter')
  await expect(about()).toHaveText(['acme/app · release/2.4'])
  await about().getByTestId('chat-about-pick').click()
  await pickRepo('acme/web')
  for (const name of ['acme/billing', 'acme/api']) {
    await over.getByTestId('chat-about-add').click()
    await pickRepo(name)
  }
  await expect(about()).toHaveText(['acme/web', 'acme/billing', 'acme/api'])
  await expect(over.getByTestId('chat-about-add')).toHaveCount(0)
  await shot('three-repositories')
  await over.getByTestId('chat-about-remove').nth(1).click()
  await expect(about()).toHaveText(['acme/web', 'acme/api'])
  await box(over).fill('Do these two agree?')
  await box(over).press('Enter')
  await expect(title()).toHaveText('Do these two agree?')
  expect((await kept()).find((c) => c.title === 'Do these two agree?')!.repos.map((r) => r.github)).toEqual(['acme/web', 'acme/api'])
  await expect(over.getByTestId('chat')).toHaveAttribute('data-busy', 'false', { timeout: 20_000 })
  // The next one starts about the same, and may be about none.
  await afresh()
  await press(null)
  await expect(about()).toHaveText(['acme/web', 'acme/api'])
  await over.getByTestId('chat-about-remove').first().click()
  await over.getByTestId('chat-about-remove').first().click()
  await expect(over.getByTestId('chat-about')).toHaveText('New chatAdd a repository')
  await box(over).fill('What is a good name for this?')
  await box(over).press('Enter')
  await expect(title()).toHaveText('What is a good name for this?')
  expect((await kept()).find((c) => c.title === 'What is a good name for this?')!.repos).toEqual([])
  await expect(over.getByTestId('chat')).toHaveAttribute('data-busy', 'false', { timeout: 20_000 })
  // Going on with another chat starts the next new one from that.
  await at(INVOICES)
  await afresh()
  await press(null)
  await expect(about()).toHaveText(['acme/app'])
})

test('in Flow, a file still uploading when another chat is opened is there on the way back', async () => {
  const row = (name: string) => page.getByTestId('repo-chat-row').filter({ hasText: name })
  await page.getByTestId('nav-chat').click()
  await row('Is this one right?').click()
  await uploads(8000)
  await page.getByTestId('composer-file').setInputFiles({ name: 'totals.csv', mimeType: 'text/csv', buffer: Buffer.from('order,total\\n42,50') })
  await expect(page.getByTestId('attachment-chip')).toHaveAttribute('data-state', 'uploading')
  await uploads()
  await row('Since when?').click()
  await expect(page.getByTestId('attachment-chip')).toHaveCount(0)
  await row('Is this one right?').click()
  await expect(page.getByTestId('attachment-chip')).toHaveCount(1)
  await expect(page.getByTestId('attachment-chip')).toHaveAttribute('data-state', 'ready')
  await page.getByTestId('attachment-remove').click()
})

test('Open in Flow opens that chat in Flow\'s window, and what is ready to build says so', async () => {
  await at('Could people download their invoices as PDFs?')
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
  // Pictures have a permission of their own, asked for when one was wanted, until the person says not to.
  await press({ app: 'Notes', text: 'Orders over 50 ship free.' }, false, { id: 9, app: 'Notes' }, false)
  await expect(over.getByTestId('overlay-blocked')).toHaveCount(0)
  await expect(over.getByTestId('overlay-add-picture')).toHaveCount(0)
  await press(null, false, { id: 7, app: 'Safari' }, false)
  await expect(over.getByTestId('overlay-blocked')).toContainText(/Screen (Recording|& System Audio Recording)/)
  await shot('blocked-pictures')
  await over.getByTestId('overlay-no-pictures').click()
  await press(null, false, { id: 7, app: 'Safari' }, false)
  await expect(picked()).toHaveCount(0)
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

test('every open chat can be found at the top, and however much is brought, the box stays in the window', async () => {
  await app.evaluate(async () => {
    const f = (globalThis as unknown as { __flowFixtures: { repoChatNew: (r: object[]) => Promise<{ id: string }>; repoChatSet: (id: string, op: string, title: string) => Promise<unknown> } }).__flowFixtures
    for (let i = 1; i <= 12; i++) {
      const c = await f.repoChatNew([{ github: 'acme/a-repository-with-quite-a-long-name' }, { github: 'acme/billing', branch: 'feature/a-branch-with-a-long-name-of-its-own' }, { github: 'acme/api' }])
      await f.repoChatSet(c.id, 'rename', `Report ${String(i).padStart(2, '0')}: how the quarterly numbers are put together from their parts`)
    }
  })
  await over.getByTestId('overlay-shot-remove').or(over.getByTestId('overlay-quote-remove')).first().click()
  await afresh()
  await press(null)
  // The newest few over the box; all of them at the top.
  await expect(recent().filter({ hasText: 'Report' })).toHaveCount(8)
  const open = (await kept()).filter((c) => !c.closed)
  await over.getByTestId('overlay-chat').click()
  await expect(over.getByTestId('overlay-chats-option')).toHaveCount(open.length + 1)
  await whole(over.getByTestId('overlay-chats'))
  await over.getByTestId('overlay-chats-search').fill('empty billing acme/api')
  await expect(over.getByTestId('overlay-chats-option')).toHaveCount(1)
  await shot('search')
  await over.getByTestId('overlay-chats-search').fill('nothing like it')
  await expect(over.getByTestId('overlay-chats-empty')).toHaveText('No chat matches')
  // Esc closes the search, and not the window.
  await over.keyboard.press('Escape')
  await expect(title()).toHaveText('New chat')
  await expect(box(over)).toBeFocused()
  await at('Report 01: how the quarterly numbers are put together from their parts')
  await box(over).fill('Is this')
  await pictures('T1-2-after.png')
  for (const [i, name] of ['Safari', 'Mail'].entries()) {
    await pressAt(name, i + 1)
    await expect(picked()).toHaveCount(i + 1)
  }
  for (const [i, text] of ['Orders over 50 ship free.', 'Returns are free too.'].entries()) {
    await press({ app: 'Notes', text: `${text}\n`.repeat(12).trim() })
    await expect(quotes()).toHaveCount(i + 1)
  }
  const fits = async () => {
    await expectWhole(over.getByTestId('composer'))
    expect(await over.evaluate(() => [document.documentElement.scrollHeight - innerHeight, document.documentElement.scrollWidth - innerWidth])).toEqual([0, 0])
    // The one just brought is in sight.
    await expect(quotes().last()).toBeInViewport({ ratio: 0.9 })
  }
  await fits()
  await over.getByTestId('overlay-chat').click()
  await over.getByTestId('overlay-chats-option').filter({ hasText: 'New chat' }).click()
  await expect(about()).toHaveCount(3)
  await fits()
  await expectWhole(over.getByTestId('chat-about'))
  await shot('full')
})

test('someone with other machines picks where a new chat runs, and the next one starts there', async () => {
  const data = mkdtempSync(join(tmpdir(), 'flow-app-overlay-machines-'))
  writeFileSync(join(data, 'settings.json'), JSON.stringify({ repos: ['/fixture/repo'] }))
  const first = app
  const was = over
  app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root],
    cwd: root,
    env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: data, FLOW_APP_SPEED: '0.4', FLOW_APP_DEMO_MACHINES: '1' } as Record<string, string>
  })
  try {
    await expect((await app.firstWindow()).getByTestId('nav-chat')).toBeVisible()
    const opened = app.waitForEvent('window')
    await press({ app: 'Notes', text: 'Orders over 50 ship free.' })
    over = await opened
    await expect(over.getByTestId('chat-on-value')).toHaveText('Runs on this Mac')
    await over.getByTestId('chat-on-button').click()
    await expectWhole(over.getByTestId('chat-on-menu'))
    await over.locator('[data-testid=chat-on-machine][data-machine="build-box"]').click()
    await expect(over.getByTestId('chat-on-value')).toHaveText('Runs on build-box')
    await expect(box(over)).toBeFocused()
    await expect(about()).toHaveText(['acme/app'])
    await shot('machine')
    await box(over).fill('Is this right there?')
    await box(over).press('Enter')
    await expect(title()).toHaveText('Is this right there?')
    await expect(over.getByTestId('overlay-chat')).toContainText('build-box')
    expect((await kept()).find((c) => c.title === 'Is this right there?')).toMatchObject({ machine: 'build-box', repos: [{ github: 'acme/app' }] })
    await expect(over.getByTestId('chat')).toHaveAttribute('data-busy', 'false', { timeout: 20_000 })
    await afresh()
    await press(null)
    await expect(title()).toHaveText('New chat')
    await expect(about()).toHaveText(['acme/app'])
    await expect(over.getByTestId('chat-on-value')).toHaveText('Runs on build-box')
    await expect(recent().first()).toContainText('build-box')
    // Once that machine is removed, the next one is about the same repository here.
    await (await app.firstWindow()).evaluate(() => (window as unknown as { flow: { machines: { forget: (host: string) => Promise<unknown> } } }).flow.machines.forget('build-box'))
    await press(null)
    await expect(over.getByTestId('chat-on-value')).toHaveText('Runs on this Mac')
    await expect(about()).toHaveText(['acme/app'])
    await box(over).fill('And here?')
    await box(over).press('Enter')
    await expect(title()).toHaveText('And here?')
    const here = (await kept()).find((c) => c.title === 'And here?')!
    expect(here.machine ?? null).toBeNull()
    expect(here.repos).toMatchObject([{ github: 'acme/app' }])
    await expect(over.getByTestId('chat')).toHaveAttribute('data-busy', 'false', { timeout: 20_000 })
  } finally {
    await closeApp(app)
    rmSync(data, { recursive: true, force: true })
    app = first
    over = was
  }
})
