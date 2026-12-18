// How it works on a build card (issue #13): a build card has How it's built, as a review card does, from the start of
// the build. Until Flow has written how the change works from the code as built, the tab says when it will be (still
// building), that it is being written, or that it was not, with Write it now; once written, what the build did
// differently from the approved plan (implement-plan's deviations.md) sits beside it. Saved to
// docs/ux/how-built-build-*.png in light and dark.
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

test.beforeAll(async () => {
  userData = mkdtempSync(join(tmpdir(), 'flow-app-how-built-'))
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ repos: ['/fixture/repo'] }))
  app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root],
    cwd: root,
    env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '20' } as Record<string, string>
  })
  await app.evaluate(({ shell }) => {
    shell.openExternal = async () => {}
  })
  page = await app.firstWindow()
  page.on('pageerror', (e) => console.log('pageerror:', (e.stack ?? e.message).slice(0, 1500)))
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1100, 860))
  await page.setViewportSize({ width: 1100, height: 860 })
})

test.afterAll(async () => {
  await closeApp(app)
  rmSync(userData, { recursive: true, force: true })
})

async function setTheme(theme: 'light' | 'dark') {
  await app.evaluate(({ nativeTheme }, t) => (nativeTheme.themeSource = t), theme)
  await page.emulateMedia({ colorScheme: theme })
}

async function openCard(title: string) {
  await page.getByTestId('nav-build').click()
  await page.getByTestId('tile').filter({ hasText: title }).locator('.tile-title').click()
  await expect(page.getByTestId('change-title')).toBeVisible()
}

for (const theme of ['light', 'dark'] as const) {
  test(`${theme}: written, How it's built shows how it works with what the build did differently from the plan`, async () => {
    await setTheme(theme)
    await openCard('Export members as CSV')
    await page.getByTestId('tab-built').click()
    const view = page.getByTestId('how-built')
    // Written: no waiting state, What it touches first, then the changes from the plan, then the choices and diagrams.
    await expect(view.getByTestId('what-it-touches')).toBeVisible()
    await expect(view.getByTestId('how-built-pending')).toHaveCount(0)
    await expect(view.locator('section > h3').first()).toHaveText('What it touches')
    const from = view.getByTestId('deviations')
    await expect(from.locator('h3')).toHaveText('Built differently from the plan · 2 changes')
    // The build's own account, and it says so.
    await expect(from.getByTestId('not-checked')).toHaveText('As the build reported it, not checked against the code')
    const rows = from.getByTestId('deviation')
    await expect(rows).toHaveCount(2)
    await expect(rows.first().getByTestId('deviation-summary')).toHaveText('The export job reads members a page of 1,000 at a time, not the whole list in one query as the plan said.')
    await expect(rows.first().getByTestId('deviation-why')).toHaveText(/^Why: 2,400 members fit in memory/)
    await expect(rows.first().getByTestId('ask-this')).toBeAttached()
    const order = await view.locator('section > h3').allInnerTexts()
    expect(order.indexOf('Built differently from the plan · 2 changes')).toBe(order.indexOf('What it touches') + 1)
    await expect(view.getByTestId('build-choices')).toBeVisible()
    await expect(view.getByTestId('how-parts-fit')).toBeVisible()
    await from.screenshot({ path: join(shots, `how-built-build-deviations-${theme}.png`), animations: 'disabled' })
  })
}

test('while building, the tab is there and says how it works comes once the code settles', async () => {
  await setTheme('light')
  await openCard('Rate limit the login endpoint')
  await expect(page.getByTestId('tab-built')).toBeVisible()
  await page.getByTestId('tab-built').click()
  const pending = page.getByTestId('how-built').getByTestId('how-built-pending')
  await expect(pending).toHaveAttribute('data-state', 'building')
  await expect(pending).toContainText('How it works is written once the code settles')
  await expect(pending).toContainText('after the reviews and their fixes, while it tests the change')
  await expect(pending.getByTestId('write-how-built')).toHaveCount(0)
  await pending.screenshot({ path: join(shots, 'how-built-build-pending-light.png'), animations: 'disabled' })
})

test('built with none written: it says so, and Write it now shows it being written', async () => {
  await setTheme('light')
  await openCard('Make average handle empty lists')
  await page.getByTestId('tab-built').click()
  const pending = page.getByTestId('how-built').getByTestId('how-built-pending')
  await expect(pending).toHaveAttribute('data-state', 'unwritten')
  await expect(pending).toContainText('Flow didn’t write how this change works')
  await pending.getByTestId('write-how-built').click()
  await expect(pending).toHaveAttribute('data-state', 'writing')
  await expect(pending).toContainText('Flow is writing how it works')
})

test('while planning, a build card has no How it’s built yet', async () => {
  await setTheme('light')
  await openCard('Show an empty state on the invoices page')
  await expect(page.getByTestId('tab-conversation')).toBeVisible()
  await expect(page.getByTestId('tab-built')).toHaveCount(0)
})
