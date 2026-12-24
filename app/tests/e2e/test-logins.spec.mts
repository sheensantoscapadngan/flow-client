// The browser pane's Test logins (design.md section 16) on demo data: the throwaway accounts and values Flow's tests
// used, from the card's test-report.md (fixtures/behaviour/<card>/test-report.md), so a person can sign in and go
// through the change themselves. The button is there only when the report has some; the password is masked until
// shown; each copy button copies and says so; Esc closes. On build and review cards. Views go to docs/ux/test-logins-*.png.
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeApp } from '../helpers/close-app.mts'
import { expectWhole } from '../helpers/whole.mts'

const root = join(import.meta.dirname, '..', '..')
const shots = join(root, 'docs', 'ux')
let app: ElectronApplication
let page: Page
let userData: string

test.beforeAll(async () => {
  userData = mkdtempSync(join(tmpdir(), 'flow-app-test-logins-'))
  mkdirSync(shots, { recursive: true })
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ repos: ['/fixture/repo'] }))
  app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root],
    cwd: root,
    env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '20', FLOW_APP_DEMO_SPEED: '3' } as Record<string, string>
  })
  // What the app copies is recorded, so the person's own clipboard is left alone.
  await app.evaluate(({ clipboard }) => {
    const g = globalThis as { __copied?: string[] }
    g.__copied = []
    clipboard.writeText = async (text: string) => void g.__copied!.push(text)
  })
  page = await app.firstWindow()
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.evaluate(() => localStorage.clear())
})

test.afterAll(async () => {
  await closeApp(app)
  rmSync(userData, { recursive: true, force: true })
})

const copied = () => app.evaluate(() => (globalThis as { __copied?: string[] }).__copied ?? [])
const pane = () => page.getByTestId('browser-pane')
const panel = () => page.getByTestId('test-logins-panel')

const openCard = async (title: string, board: 'build' | 'review' = 'build') => {
  await page.getByTestId(`nav-${board}`).click()
  await page.getByText(title, { exact: true }).first().click()
}

async function openPane() {
  await expect(page.getByTestId('try-it-header')).toBeVisible()
  if ((await page.getByTestId('try-it-header').getAttribute('aria-pressed')) !== 'true') await page.getByTestId('try-it-header').click()
  await expect(pane()).toBeVisible()
}

/** The window in light and dark, natively captured (the pane's webview is its own surface). */
async function shot(name: string) {
  for (const theme of ['light', 'dark'] as const) {
    await app.evaluate(({ nativeTheme }, t) => (nativeTheme.themeSource = t), theme)
    await page.emulateMedia({ colorScheme: theme })
    await page.waitForTimeout(250)
    const png = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].capturePage()).toPNG().toString('base64'))
    writeFileSync(join(shots, `test-logins-${name}-${theme}.png`), Buffer.from(png, 'base64'))
  }
  await app.evaluate(({ nativeTheme }) => (nativeTheme.themeSource = 'light'))
  await page.emulateMedia({ colorScheme: 'light' })
}

test('a build card: the accounts and values its tests used, the password masked until shown, each one copied', async () => {
  await openCard('Export members as CSV')
  await openPane()
  const button = pane().getByTestId('test-logins')
  // There before the app runs (Try it starts it): the person may want the account first.
  await expect(button).toBeVisible()
  await expect(pane()).toHaveAttribute('data-state', 'running', { timeout: 10_000 })
  // Named in words beside the pane's other buttons.
  await expect(button).toHaveText('Test logins')
  await expect(pane().getByTestId('comment-screen')).toBeVisible()
  await expect(button).toHaveAttribute('aria-expanded', 'false')
  await button.click()
  await expect(panel()).toBeVisible()
  await expect(button).toHaveAttribute('aria-expanded', 'true')
  await expectWhole(panel())
  await expect(panel()).toContainText('What Flow’s tests signed in with')
  // Nothing saved for the repository yet: it says what saving one does.
  await expect(panel().getByTestId('saved-login')).toHaveCount(0)
  await expect(panel()).toContainText('Save a test account once')

  const logins = panel().getByTestId('test-login')
  await expect(logins).toHaveCount(2)
  const admin = logins.nth(0)
  await expect(admin.getByTestId('test-login-where')).toHaveText('The app')
  await expect(admin.getByTestId('test-login-role')).toHaveText('Admin')
  await expect(admin.getByTestId('test-login-user')).toHaveText('admin@acme.test')
  await expect(admin.getByTestId('test-login-made')).toHaveText("Comes with the app's seed data · Owns the Acme test organisation")
  // Masked: the password is nowhere on screen until asked for.
  await expect(admin.getByTestId('test-login-password')).toHaveText('••••••••')
  await expect(admin.getByTestId('test-login-password')).toHaveAttribute('data-masked', 'true')
  expect(await panel().innerText()).not.toContain('Flow-admin-7c4e')
  // The test that made an account, by its name.
  await expect(logins.nth(1).getByTestId('test-login-made')).toHaveText('Made by the test “A member cannot export”')
  // A role that is a sentence and a long email read in full: nothing in the row is cut to fit.
  const member = logins.nth(1)
  await expect(member.getByTestId('test-login-role')).toHaveText('Viewer in the Acme test workspace and the Shop staging workspace, without export rights')
  await expect(member.getByTestId('test-login-user')).toHaveText('read-only-reviewer.shop@example.com')
  for (const id of ['test-login-role', 'test-login-user'])
    expect(await member.getByTestId(id).evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true)
  // The other values, each with what it is for and where it was used.
  const values = panel().getByTestId('test-value')
  await expect(values).toHaveCount(2)
  await expect(values.nth(0)).toContainText('Organisation')
  await expect(values.nth(0).getByTestId('test-value-value')).toHaveText('Acme test')
  await expect(values.nth(0)).toContainText('Pick it after signing in · Used in “An admin exports 2,400 members and gets the link” and “A member cannot export”')
  await expect(panel().getByText('Other values Flow’s tests used', { exact: true })).toBeVisible()
  await shot('panel')

  // A copy while masked copies the real password, and says so for a moment.
  await admin.getByTestId('test-login-password-copy').click()
  await expect.poll(copied).toEqual(['Flow-admin-7c4e'])
  await expect(admin.getByTestId('test-login-password-copy')).toHaveAttribute('aria-label', 'Copied')
  await expect(admin.getByTestId('test-login-password-copy')).toHaveAttribute('aria-label', 'Copy the password', { timeout: 4000 })
  await admin.getByTestId('test-login-user-copy').click()
  await expect.poll(copied).toEqual(['Flow-admin-7c4e', 'admin@acme.test'])
  await values.nth(0).getByTestId('test-value-value-copy').click()
  await expect.poll(copied).toEqual(['Flow-admin-7c4e', 'admin@acme.test', 'Acme test'])

  // Shown, and hidden again.
  const reveal = admin.getByTestId('test-login-reveal')
  await expect(reveal).toHaveAccessibleName('Show the password')
  await reveal.click()
  await expect(admin.getByTestId('test-login-password')).toHaveText('Flow-admin-7c4e')
  await expect(reveal).toHaveAttribute('aria-pressed', 'true')
  await shot('revealed')
  await reveal.click()
  await expect(admin.getByTestId('test-login-password')).toHaveText('••••••••')

  // Esc closes it, and only it: the pane stays, and focus is back on the button.
  await page.keyboard.press('Escape')
  await expect(panel()).toHaveCount(0)
  await expect(pane()).toBeVisible()
  await expect(button).toBeFocused()
  // A click elsewhere closes it too.
  await button.click()
  await expect(panel()).toBeVisible()
  await pane().getByTestId('address').click()
  await expect(panel()).toHaveCount(0)
})

test('in a narrow pane the button is its icon, still named', async () => {
  await page.setViewportSize({ width: 800, height: 700 })
  const button = pane().getByTestId('test-logins')
  await expect(button).toBeVisible()
  await expect(button).toHaveText('')
  await expect(button).toHaveAccessibleName('Test logins')
  await button.click()
  const box = await panel().boundingBox()
  expect(box!.x).toBeGreaterThanOrEqual(0)
  await page.keyboard.press('Escape')
  await expect(panel()).toHaveCount(0)
  await page.setViewportSize({ width: 1440, height: 900 })
})

test('a review card shows the account its tests made', async () => {
  await page.getByTestId('back').click()
  await openCard('Rewrite the onboarding emails', 'review')
  await openPane()
  await pane().getByTestId('test-logins').click()
  const login = panel().getByTestId('test-login')
  await expect(login).toHaveCount(1)
  await expect(login.getByTestId('test-login-user')).toHaveText('owner@acme.test')
  await expect(login.getByTestId('test-login-made')).toHaveText('Made by the test “An owner sees the new series in settings”')
  await expect(panel().getByTestId('test-value')).toHaveCount(0)
  // One kind of thing: no section headings.
  await expect(panel().getByText('Logins', { exact: true })).toHaveCount(0)
  await page.keyboard.press('Escape')
  await expect(panel()).toHaveCount(0)
})

test('a login saved for the repository is kept, filled into the sign-in page in one click, and changed (flow#6)', async () => {
  await page.getByTestId('back').click()
  await openCard('Make average handle empty lists')
  await openPane()
  // No test used a login here, and the button is still there: a person can save one before any test runs.
  const button = pane().getByTestId('test-logins')
  await expect(button).toBeVisible()
  await expect(pane()).toHaveAttribute('data-state', 'running', { timeout: 10_000 })
  await pane().getByTestId('address').fill('/login')
  await pane().getByTestId('address').press('Enter')
  const webview = (js: string) => app.evaluate(({ webContents }, code) =>
    webContents.getAllWebContents().find((w) => w.getType() === 'webview' && w.getURL().includes('/login'))?.executeJavaScript(code), js)
  await expect.poll(() => webview('document.title')).toBe('Sign in')

  await button.click()
  await expect(panel().getByTestId('test-login')).toHaveCount(0)
  await panel().getByTestId('saved-login-add').click()
  await expect(panel().getByTestId('saved-login-save')).toBeDisabled()
  await panel().getByTestId('saved-login-input-user').fill('tester@acme.test')
  await panel().getByTestId('saved-login-input-password').fill('Test-pass-1')
  await panel().getByTestId('saved-login-input-note').fill('Admin of Acme')
  await panel().getByTestId('saved-login-save').click()
  const saved = panel().getByTestId('saved-login')
  await expect(saved).toHaveCount(1)
  await expect(saved.getByTestId('saved-login-user')).toHaveText('tester@acme.test')
  await expect(saved.getByTestId('saved-login-password')).toHaveText('••••••••')
  await expect(panel()).toContainText('Flow’s tests sign in with these first.')
  await shot('saved')

  // Fill: the page's email and password, as typed; the panel closes and says so.
  await saved.getByTestId('saved-login-fill').click()
  await expect(panel()).toHaveCount(0)
  await expect(pane().getByTestId('test-logins-said')).toHaveText('Filled in.')
  await expect.poll(() => webview('[...document.querySelectorAll("input")].map((i) => i.value).join("|")')).toBe('|tester@acme.test|Test-pass-1')

  // Kept for the repository: another card of it has it too, and it can be changed and removed.
  await button.click()
  await panel().getByTestId('saved-login-edit').click()
  await panel().getByTestId('saved-login-input-user').fill('owner@acme.test')
  await panel().getByTestId('saved-login-save').click()
  await expect(panel().getByTestId('saved-login-user')).toHaveText('owner@acme.test')
  await panel().getByTestId('saved-login-remove').click()
  await expect(panel().getByTestId('saved-login')).toHaveCount(0)
  await page.keyboard.press('Escape')
})
