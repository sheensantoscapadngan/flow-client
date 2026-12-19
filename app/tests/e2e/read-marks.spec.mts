// Read marks (design.md section 28), on demo data, where a change has its evidence page: Behaviour has nothing to mark
// read (what changes there says so on its row), Decisions has no reading to do, and opening the pull request never
// waits on reading.
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeApp } from '../helpers/close-app.mts'

const root = join(import.meta.dirname, '..', '..')
let app: ElectronApplication
let page: Page
let userData: string

async function launch() {
  app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root],
    cwd: root,
    // The Fix average review's test pass also ran its code checks (fixtures-checks.ts): lint passes, the type check
    // fails. Neither shows, nor counts as unread.
    env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '20',
      FLOW_APP_DEMO_CHECKS: 'review-fix-average' } as Record<string, string>
  })
  await app.evaluate(({ shell }) => {
    shell.openExternal = async () => {}
  })
  page = await app.firstWindow()
  page.on('pageerror', (e) => console.log('pageerror:', (e.stack ?? e.message).slice(0, 1500)))
  await size(1100, 900)
}

test.beforeAll(async () => {
  userData = mkdtempSync(join(tmpdir(), 'flow-app-read-'))
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ repos: ['/fixture/repo'] }))
  await launch()
})

test.afterAll(async () => {
  await closeApp(app)
  rmSync(userData, { recursive: true, force: true })
})

async function size(width: number, height: number) {
  await app.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setContentSize(w, h), [width, height])
  await page.setViewportSize({ width, height })
}

async function openCard(board: 'build' | 'review', title: string) {
  await page.getByTestId(`nav-${board}`).click()
  await page.getByTestId('tile').filter({ hasText: title }).locator('.tile-title').click()
  await expect(page.getByTestId('change-title')).toBeVisible()
}

const unreadOn = (tab: string) => page.getByTestId(`tab-${tab}`).getByTestId('unread-count')

test('Behaviour, the evidence page, has nothing to mark read: no marks, no progress, no unread line in the Next panel', async () => {
  await openCard('build', 'Export members as CSV')
  await page.getByTestId('tab-behaviour').click()
  await expect(page.getByTestId('evidence-page')).toBeVisible()
  await expect(page.getByTestId('behaviour').getByTestId('read-mark')).toHaveCount(0)
  await expect(page.locator('[data-testid=read-bar][data-tab=behaviour]')).toHaveCount(0)
  await expect(unreadOn('behaviour')).toHaveCount(0)
  await expect(page.getByTestId('next-note').filter({ hasText: 'not read yet' })).toHaveCount(0)
})

test('Decisions has no reading to do: no marks, no progress, and the tab counts only what needs an answer', async () => {
  await page.getByTestId('tab-decisions').click()
  // Made choices are looked up, not read through (0.5.1): the view lists what needs attention, the rest on one line.
  await expect(page.getByTestId('decisions-view')).toBeVisible()
  await expect(page.getByTestId('decisions-view').getByTestId('read-mark')).toHaveCount(0)
  await expect(page.locator('[data-testid=read-bar][data-tab=decisions]')).toHaveCount(0)
  await expect(page.getByTestId('tab-decisions').locator('.badge')).toBeVisible()
  await expect(unreadOn('decisions')).toHaveCount(0)
})

// Last: it moves the demo card on to its pull request.
test('Open the pull request opens it at once: no question', async () => {
  await openCard('build', 'Export members as CSV')
  const says = page.getByTestId('next').getByTestId('next-says')
  await expect(says).toHaveText(/^Built and tested by Flow\./)
  await expect(page.getByTestId('primary')).toHaveText('Open the pull request')
  await page.getByTestId('primary').click()
  // The final checks start and the card moves on; nothing asked first.
  await expect(says).not.toHaveText(/^Built and tested by Flow\./, { timeout: 10_000 })
  await expect(page.getByTestId('confirm-unread')).toHaveCount(0)
  await expect(page.getByRole('dialog')).toHaveCount(0)
})
