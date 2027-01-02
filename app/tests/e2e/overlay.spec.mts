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
  await page.getByTestId('nav-chat').click()
  await expect(page.getByTestId('repo-chat-heading')).toHaveText('How do invoice totals add up?')
  await app.evaluate(({ ipcMain }) => {
    const g = globalThis as { __uploads?: { after: number; refused: string } }
    const real = (ipcMain as unknown as { _invokeHandlers: Map<string, (...a: unknown[]) => unknown> })._invokeHandlers.get('repo-chat-upload')!
    ipcMain.removeHandler('repo-chat-upload')
    ipcMain.handle('repo-chat-upload', async (...a) => {
      const how = { after: 0, refused: '', ...g.__uploads }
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

const box = (p: Page) => p.getByTestId('composer-input')
const quotes = () => over.getByTestId('overlay-quote')
const picked = () => over.getByTestId('overlay-shot')
const title = () => over.getByTestId('overlay-chat-title')
const said = (p: Page) => p.getByTestId('user-message')
/** What a window shows the person said, without the time: the other one has a message a moment later, or a minute. */
const words = async (p: Page) => (await said(p).allInnerTexts()).map((t) => t.replace(/\s*\d+:\d+\s*[AP]M$/, ''))
/** No answer runs in either window, and both show the same conversation. */
async function settled() {
  for (const p of [over, page]) await expect(p.getByTestId('chat')).toHaveAttribute('data-busy', 'false', { timeout: 20_000 })
  await expect(async () => {
    expect(await words(over)).toEqual(await words(page))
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

test('with nothing highlighted, a picture of the window comes along, and goes with the question', async () => {
  await pictures('T1-2-after.png')
  await pressAt('Safari')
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
  await expect(picked()).toHaveText('Flow couldn’t take a picture of Safari.')
  await box(over).fill('What about refunds?')
  await box(over).press('Enter')
  await expect(said(over).last()).toContainText('What about refunds?')
  await expect(said(over).last().getByTestId('sent-file')).toHaveCount(0)
  await settled()
  // One that fails after the question went and the window was hidden: the question is back in the box, with why, and the
  // window back in sight.
  await pictures(null, 800)
  await pressAt('Safari')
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
  const here = await title().innerText()
  await pictures('T1-2-after.png')
  await uploads(300, 'Mail')
  await pressAt('Safari')
  await box(over).fill('Which one is right?')
  await pressAt('Mail', 8)
  await expect(picked()).toHaveCount(2)
  await inSight(true)
  await box(over).press('Enter')
  // Another chat is picked meanwhile: nothing of the question is there.
  await over.getByTestId('overlay-chat').click()
  await over.getByTestId('overlay-pick').filter({ hasText: 'Could people download' }).click()
  await over.waitForTimeout(600)
  await expect(chips()).toHaveCount(0)
  await expect(picked()).toHaveCount(0)
  await expect(box(over)).toHaveValue('')
  await uploads()
  await inSight(false)
  await over.getByTestId('overlay-chat').click()
  await over.getByTestId('overlay-pick').filter({ hasText: here }).click()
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
  await pictures(null, 1000)
  await pressAt('Safari')
  await box(over).fill('Not now')
  await box(over).press('Enter')
  await expect(said(over).last()).toContainText('Not now')
  await over.getByTestId('chat').getByTestId('stop-turn').click()
  await expect(box(over)).toHaveValue('Not now', { timeout: 800 })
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
  await settled()
})

test('the chat read again later still shows its pictures', async () => {
  await page.reload()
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
