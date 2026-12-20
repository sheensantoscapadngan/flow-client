// The sidebar can be hidden (design.md section 5), on demo data: its toggle, ⌘\ and ⌘K hide it and bring it back; hidden,
// the button that brings it back carries an amber dot while a card needs the person; and it stays hidden after a
// restart; and the sidebar's Search (its icon in the top bar while hidden) opens ⌘K's palette. Views go to
// docs/ux/sidebar-hidden-{light,dark}.png.
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeApp } from '../helpers/close-app.mts'
import { K } from '../helpers/os.mts'

const root = join(import.meta.dirname, '..', '..')
const shots = join(root, 'docs', 'ux')
let app: ElectronApplication
let page: Page
let userData: string

async function launch() {
  app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root], cwd: root,
    env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '20' } as Record<string, string>
  })
  page = await app.firstWindow()
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1440, 900))
  await page.setViewportSize({ width: 1440, height: 900 })
}

test.beforeAll(async () => {
  userData = mkdtempSync(join(tmpdir(), 'flow-app-sidebar-'))
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ repos: ['/fixture/repo'] }))
  await launch()
})

test.afterAll(async () => {
  await closeApp(app)
  rmSync(userData, { recursive: true, force: true })
})

async function shot(name: string) {
  for (const theme of ['light', 'dark'] as const) {
    await app.evaluate(({ nativeTheme }, t) => (nativeTheme.themeSource = t), theme)
    await page.emulateMedia({ colorScheme: theme })
    await page.waitForTimeout(300)
    const png = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].capturePage()).toPNG().toString('base64'))
    writeFileSync(join(shots, `${name}-${theme}.png`), Buffer.from(png, 'base64'))
  }
  await app.evaluate(({ nativeTheme }) => (nativeTheme.themeSource = 'light'))
  await page.emulateMedia({ colorScheme: 'light' })
}

const sidebar = () => page.getByTestId('sidebar')
const palette = () => page.getByTestId('palette')

test('the toggle, ⌘\\ and ⌘K hide the sidebar and bring it back', async () => {
  await expect(sidebar()).toBeVisible()
  await expect(page.getByTestId('sidebar-show')).toHaveCount(0)

  // The toggle in the sidebar's top strip hides it; the one at the top bar's start brings it back.
  await page.getByTestId('sidebar-hide').click()
  await expect(sidebar()).toHaveCount(0)
  await page.getByTestId('sidebar-show').click()
  await expect(sidebar()).toBeVisible()

  // ⌘\ both ways.
  await page.keyboard.press('ControlOrMeta+Backslash')
  await expect(sidebar()).toHaveCount(0)
  await page.keyboard.press('ControlOrMeta+Backslash')
  await expect(sidebar()).toBeVisible()

  // ⌘K: Hide the sidebar, then Show the sidebar, with the key beside it.
  await page.keyboard.press('ControlOrMeta+k')
  await page.keyboard.type('sidebar')
  await expect(palette().getByTestId('palette-item').first()).toContainText('Hide the sidebar')
  await expect(palette().getByTestId('palette-item').first()).toContainText(K('⌘\\'))
  await page.keyboard.press('Enter')
  await expect(palette()).toHaveCount(0)
  await expect(sidebar()).toHaveCount(0)
  await page.keyboard.press('ControlOrMeta+k')
  await page.keyboard.type('sidebar')
  await expect(palette().getByTestId('palette-item').first()).toContainText('Show the sidebar')
  await page.keyboard.press('Enter')
  await expect(sidebar()).toBeVisible()
})

test('Search at the top of the sidebar opens the palette, and its icon does while the sidebar is hidden', async () => {
  const search = page.getByTestId('palette-open')
  await expect(sidebar().getByTestId('palette-open')).toBeVisible()
  await expect(search).toHaveAccessibleName(`Search (${K('⌘K')})`)
  await expect(search).toContainText('Search')
  await expect(search).toContainText(K('⌘K'))
  // Above Build.
  const [s, b] = [await search.boundingBox(), await page.getByTestId('nav-build').boundingBox()]
  expect(s!.y + s!.height).toBeLessThanOrEqual(b!.y)

  // A click opens the palette, ready to type; Esc closes it.
  await search.click()
  await expect(palette()).toBeVisible()
  await expect(page.getByTestId('palette-input')).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(palette()).toHaveCount(0)
  // Enter on it, from the keyboard, too.
  await search.focus()
  await page.keyboard.press('Enter')
  await expect(palette()).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(palette()).toHaveCount(0)

  // Hidden: just its icon in the top bar, beside the button that shows the sidebar, its tooltip naming the key.
  await page.getByTestId('sidebar-hide').click()
  await expect(sidebar()).toHaveCount(0)
  await expect(search).toBeVisible()
  await expect(search).toHaveText('')
  await expect(search).toHaveAttribute('title', new RegExp(K('⌘K').replace('+', '\\+')))
  await search.click()
  await expect(palette()).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(palette()).toHaveCount(0)
  await page.getByTestId('sidebar-show').click()
  await expect(sidebar()).toBeVisible()
})

test('hidden, a card that needs the person shows as an amber dot on the button that brings the sidebar back', async () => {
  // The demo's Build board has cards that need the person (the sidebar counts them).
  await expect(page.getByTestId('nav-build').locator('.count')).toBeVisible()
  await page.keyboard.press('ControlOrMeta+Backslash')
  await expect(page.getByTestId('sidebar-needs')).toBeVisible()
  await expect(page.getByTestId('sidebar-show')).toHaveAttribute('title', /needs? you/)
  // The page's own title starts after the button, in the same bar.
  await expect(page.getByTestId('top-bar').getByTestId('page-header')).toBeVisible()
  await page.mouse.move(720, 600)
  await shot('sidebar-hidden')
})

test('hidden stays hidden after a restart, and shown stays shown', async () => {
  await expect(sidebar()).toHaveCount(0)
  // What the page keeps is written to disk before the app quits, as a real quit does.
  await app.evaluate(({ session }) => session.defaultSession.flushStorageData())
  await closeApp(app)
  await launch()
  await expect(page.getByTestId('sidebar-show')).toBeVisible()
  await expect(sidebar()).toHaveCount(0)

  await page.getByTestId('sidebar-show').click()
  await expect(sidebar()).toBeVisible()
  await app.evaluate(({ session }) => session.defaultSession.flushStorageData())
  await closeApp(app)
  await launch()
  await expect(sidebar()).toBeVisible()
  await expect(page.getByTestId('sidebar-show')).toHaveCount(0)
})
