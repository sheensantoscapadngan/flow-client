// A screenshot the person takes, offered to Flow (design.md section 59): the card in the corner, and what asking brings.
// A demo screen stands in for the screenshot; taking one for real, and the card over other apps, are macOS's. Views go
// to docs/ux/screenshot-*.png in light and dark.
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeApp } from '../helpers/close-app.mts'
import { screenshot } from '../helpers/screenshot.mts'

test.skip(process.platform !== 'darwin', 'On a Mac only for now')

const root = join(import.meta.dirname, '..', '..')
const shots = join(root, 'docs', 'ux')
let app: ElectronApplication
let page: Page
let card: Page
let over: Page
let userData: string

type Driven = { __flowOverlay: { open: (o: object) => void; press: () => Promise<void>; taken: (png: Uint8Array) => void; pictures: (take: () => Promise<Uint8Array>) => void } }
const picture = (file: string) => readFileSync(join(root, 'fixtures', 'behaviour', 'members-csv', 'test-shots', file)).toString('base64')
const take = (file = 'T1-2-after.png') => app.evaluate((_e, b64) => (globalThis as unknown as Driven).__flowOverlay.taken(new Uint8Array(Buffer.from(b64, 'base64'))), picture(file))
/** A press with nothing highlighted, at a window macOS lets Flow take a picture of. */
const press = (quote: object | null = null) => app.evaluate((_e, quote) => (globalThis as unknown as Driven).__flowOverlay.open({ quote, blocked: false, window: { id: 7, app: 'Safari' }, pictures: true }), quote)
/** How often the card was asked to show, and to go. */
const counts = () => app.evaluate(() => (globalThis as unknown as { __card: { shown: number; hidden: number } }).__card)
/** The pointer is on the card, or nowhere near it. */
const pointer = (on: boolean) => app.evaluate(({ screen, BrowserWindow }, on) => {
  const b = BrowserWindow.getAllWindows().find((w) => w.getTitle() === 'Screenshot')!.getBounds()
  screen.getCursorScreenPoint = () => (on ? { x: b.x + 10, y: b.y + 10 } : { x: 0, y: 0 })
}, on)
const picked = () => over.getByTestId('overlay-shot')
const box = () => over.getByTestId('composer-input')

test.beforeAll(async () => {
  userData = mkdtempSync(join(tmpdir(), 'flow-app-screenshots-'))
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ repos: ['/fixture/repo'] }))
  app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root],
    cwd: root,
    env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '0.4' } as Record<string, string>
  })
  page = await app.firstWindow()
  await expect(page.getByTestId('nav-chat')).toBeVisible()
  await app.evaluate(({ BrowserWindow }) => {
    const g = globalThis as unknown as { __card: { shown: number; hidden: number } }
    g.__card = { shown: 0, hidden: 0 }
    // It takes its place each time it shows; in a test run that is all there is to see of it.
    const place = BrowserWindow.prototype.setBounds
    BrowserWindow.prototype.setBounds = function (...a) {
      if (this.getTitle() === 'Screenshot') g.__card.shown++
      place.apply(this, a)
    }
    const hide = BrowserWindow.prototype.hide
    BrowserWindow.prototype.hide = function () {
      if (this.getTitle() === 'Screenshot') g.__card.hidden++
      hide.call(this)
    }
  })
  await app.evaluate((_e, b64) => (globalThis as unknown as Driven).__flowOverlay.pictures(async () => new Uint8Array(Buffer.from(b64, 'base64'))), picture('T2-1-loading.png'))
  const opened = app.waitForEvent('window')
  await take()
  card = await opened
  const second = app.waitForEvent('window')
  await expect(card.getByTestId('shot-card')).toBeVisible()
  await shot(card, 'card')
  await card.getByTestId('shot-card-ask').click()
  over = await second
})

test.afterAll(async () => {
  await closeApp(app)
  rmSync(userData, { recursive: true, force: true })
})

async function shot(p: Page, name: string) {
  for (const theme of ['light', 'dark'] as const) {
    await p.emulateMedia({ colorScheme: theme })
    await screenshot(p, join(shots, `screenshot-${name}-${theme}.png`))
  }
  await p.emulateMedia({ colorScheme: 'light' })
}

test('Ask Flow on the card opens the small window with the screenshot above the box', async () => {
  await expect(picked()).toHaveAttribute('data-state', 'there')
  await expect(picked()).toHaveText('Your screenshot')
  await expect(box()).toBeFocused()
  expect((await counts()).hidden).toBeGreaterThan(0)
  await shot(over, 'asked')
  await box().fill('Why is this total wrong?')
  await box().press('Enter')
  await expect(picked()).toHaveCount(0)
  await expect(over.getByTestId('user-message').last().getByTestId('sent-image')).toBeVisible()
  await expect(over.getByTestId('chat')).toHaveAttribute('data-busy', 'false', { timeout: 20_000 })
})

test('the shortcut brings the screenshot in place of the window\'s picture, and only once', async () => {
  await take()
  await expect(card.getByTestId('shot-card')).toContainText('⌥Space')
  await press()
  await expect(picked()).toHaveCount(1)
  await expect(picked()).toHaveText('Your screenshot')
  await over.getByTestId('overlay-shot-remove').click()
  await press()
  await expect(picked()).toHaveText('Picture of Safari')
  await over.getByTestId('overlay-shot-remove').click()
  // Text highlighted as well: both.
  await take()
  await press({ app: 'Notes', text: 'Orders over 50 ship free.' })
  await expect(picked()).toHaveText('Your screenshot')
  await expect(over.getByTestId('overlay-quote')).toHaveCount(1)
  await over.getByTestId('overlay-shot-remove').click()
  await over.getByTestId('overlay-quote-remove').click()
})

test('each screenshot brings the card, the same picture taken again too', async () => {
  const { shown } = await counts()
  for (const n of [1, 2]) {
    await take()
    await expect.poll(async () => (await counts()).shown).toBe(shown + n)
  }
})

test('a screenshot put back on the clipboard after a press is no new one, and one taken right then is', async () => {
  const shown = (await counts()).shown + 1
  await take()
  await expect.poll(async () => (await counts()).shown).toBe(shown)
  await app.evaluate((_e) => (globalThis as unknown as Driven).__flowOverlay.press())
  await expect(picked()).toHaveText('Your screenshot')
  await take()
  await card.waitForTimeout(300)
  expect((await counts()).shown).toBe(shown)
  await take('T1-1-before.png')
  await expect.poll(async () => (await counts()).shown).toBe(shown + 1)
  await card.getByTestId('shot-card-dismiss').click()
  await over.getByTestId('overlay-shot-remove').click()
})

test('the card shows the newest screenshot, goes by itself, and stays under the pointer', async () => {
  const image = card.getByTestId('shot-card').locator('img')
  await take('T1-1-before.png')
  const first = await image.getAttribute('src')
  await take('T1-2-after.png')
  await expect(image).not.toHaveAttribute('src', first!)
  await pointer(true)
  const before = (await counts()).hidden
  // A newer one under the pointer stays as well.
  await take('T1-1-before.png')
  await card.waitForTimeout(2500)
  expect((await counts()).hidden).toBe(before)
  await pointer(false)
  await expect.poll(async () => (await counts()).hidden, { timeout: 8000 }).toBe(before + 1)
  // The shortcut still has it.
  await press()
  await expect(picked()).toHaveText('Your screenshot')
  await over.getByTestId('overlay-shot-remove').click()
  await take()
  await card.getByTestId('shot-card-dismiss').click()
  await expect.poll(async () => (await counts()).hidden).toBeGreaterThan(before + 1)
})

test('Settings has it beside the shortcut, and off it offers nothing', async () => {
  await expect(page.getByTestId('nav-settings')).toBeVisible()
  await page.getByTestId('nav-settings').click()
  const offer = page.getByTestId('ask-anywhere-screenshots')
  await expect(offer).toBeChecked()
  await offer.scrollIntoViewIfNeeded()
  await offer.uncheck()
  await expect.poll(() => JSON.parse(readFileSync(join(userData, 'settings.json'), 'utf8')).overlay.screenshots).toBe(false)
  await offer.check()
  await page.getByTestId('ask-anywhere-on').uncheck()
  await expect(offer).toHaveCount(0)
  await page.getByTestId('ask-anywhere-on').check()
  await expect(offer).toBeChecked()
})
