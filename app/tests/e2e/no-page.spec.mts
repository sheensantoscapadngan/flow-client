// A change with a walkthrough but no evidence page (design.md section 47), on demo data: the Behaviour tab shows one
// quiet line saying Flow couldn't build the page and pointing to the other tabs, with no ids and no paths, on a build
// card and on a review card; the other tabs still read the walkthrough. A page a newer Flow wrote says to update the
// app instead. FLOW_APP_DEMO_NO_PAGE leaves the pages out.
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeApp } from '../helpers/close-app.mts'

const root = join(import.meta.dirname, '..', '..')
let app: ElectronApplication
let page: Page
let userData: string

async function launch(noPage: string) {
  userData = mkdtempSync(join(tmpdir(), 'flow-app-no-page-'))
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ repos: ['/fixture/repo'] }))
  app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root],
    cwd: root,
    env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '20',
      FLOW_APP_DEMO_NO_PAGE: noPage } as Record<string, string>
  })
  page = await app.firstWindow()
  page.on('pageerror', (e) => console.log('pageerror:', (e.stack ?? e.message).slice(0, 1500)))
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1100, 900))
  await page.setViewportSize({ width: 1100, height: 900 })
}

test.afterEach(async () => {
  await closeApp(app)
  rmSync(userData, { recursive: true, force: true })
})

async function openCard(board: 'build' | 'review', title: string) {
  await page.getByTestId(`nav-${board}`).click()
  await page.getByTestId('tile').filter({ hasText: title }).locator('.tile-title').click()
  await expect(page.getByTestId('change-title')).toBeVisible()
  await page.getByTestId(board === 'review' ? 'tab-read' : 'tab-behaviour').click()
}

// Nothing raw: no ids like T2 or SH1, no file paths.
async function plain(text: string) {
  expect(text).not.toMatch(/\b[A-Z]{1,3}\d+\b/)
  expect(text).not.toMatch(/[\w-]+\/[\w./-]+|\.(json|html|py|ts)\b/)
}

test('a change with a walkthrough but no page says so in one line and points to the other tabs', async () => {
  await launch('members-csv,review-csv-import')
  for (const [board, title] of [['build', 'Export members as CSV'], ['review', 'Import members from CSV']] as const) {
    await openCard(board, title)
    const none = page.getByTestId('no-page')
    await expect(none).toBeVisible()
    await expect(none).toHaveAttribute('role', 'status')
    await expect(none).not.toHaveAttribute('data-newer', /.*/)
    await expect(none).toContainText('Flow couldn’t build this page')
    await expect(none).toContainText('What Flow found, the decisions and how the change is built are on the other tabs.')
    await plain((await none.textContent()) ?? '')
    await expect(page.getByTestId('evidence-page')).toHaveCount(0)
    // The walkthrough is still read where it is shown: How it's built has its parts.
    await page.getByTestId('tab-built').click()
    await expect(page.getByTestId('how-built-lead')).toBeVisible()
  }
})

test('a page a newer Flow wrote says to update the app', async () => {
  await launch('newer')
  await openCard('build', 'Export members as CSV')
  const none = page.getByTestId('no-page')
  await expect(none).toHaveAttribute('data-newer', 'true')
  await expect(none).toContainText('A newer Flow wrote this page')
  await expect(none).toContainText('Update the Flow app to see it.')
  await plain((await none.textContent()) ?? '')
})
