// Deleting a card (design.md section 23, `flow delete`) on demo data: Delete card… is in the ⋯ of a change at any
// stage (one still planning included) and of a review. Its confirm says what goes, that nothing on GitHub changes and
// what is stopped first; work not pushed needs a second confirm, Delete anyway. Once deleted, the page goes back to the
// board, which no longer has the card. Views go to docs/ux/delete-card-*.png in light and dark.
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
  userData = mkdtempSync(join(tmpdir(), 'flow-app-delete-'))
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ repos: ['/fixture/repo'] }))
  app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root],
    cwd: root,
    env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '1' } as Record<string, string>
  })
  await app.evaluate(({ shell }) => {
    shell.openExternal = async () => {}
  })
  page = await app.firstWindow()
  page.on('pageerror', (e) => console.log('pageerror:', (e.stack ?? e.message).slice(0, 1500)))
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1280, 860))
  await page.setViewportSize({ width: 1280, height: 860 })
})

test.afterAll(async () => {
  await closeApp(app)
  rmSync(userData, { recursive: true, force: true })
})

async function shot(name: string) {
  for (const theme of ['light', 'dark'] as const) {
    await app.evaluate(({ nativeTheme }, t) => (nativeTheme.themeSource = t), theme)
    await page.emulateMedia({ colorScheme: theme })
    await page.waitForTimeout(250)
    const png = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].capturePage()).toPNG().toString('base64'))
    writeFileSync(join(shots, `delete-card-${name}-${theme}.png`), Buffer.from(png, 'base64'))
  }
  await app.evaluate(({ nativeTheme }) => (nativeTheme.themeSource = 'light'))
  await page.emulateMedia({ colorScheme: 'light' })
}

const dialog = () => page.getByTestId('delete-dialog')
const tile = (title: string) => page.getByTestId('tile').filter({ hasText: title })

async function open(board: 'build' | 'review', title: string) {
  await page.getByTestId(`nav-${board}`).click()
  await tile(title).locator('.tile-title').click()
  await expect(page.getByTestId('head-row')).toBeVisible()
}

async function askToDelete() {
  await page.getByTestId('more').click()
  await page.getByTestId('menu-delete').click()
  await expect(dialog()).toBeVisible()
}

test('a change still planning: Delete card… in ⋯, a confirm saying what goes, and the board without it', async () => {
  const title = 'Show an empty state on the invoices page'
  await open('build', title)
  await page.getByTestId('more').click()
  await expect(page.getByTestId('menu-delete')).toHaveText('Delete card…')
  await shot('menu')
  await page.getByTestId('menu-delete').click()
  await expect(dialog()).toHaveAttribute('data-step', 'confirm')
  await expect(dialog().getByTestId('delete-goes')).toHaveText(
    'Deletes the card, its chats and its record on this machine, its worktree and the local branch invoices-empty-state, and its app’s stack and data.')
  await expect(dialog().getByTestId('delete-stays')).toContainText('Nothing changes on GitHub')
  await expect(dialog().getByTestId('delete-pending')).toHaveCount(0)
  // It can't be undone: Enter is on Cancel, never on Delete.
  await expect(dialog().getByTestId('delete-cancel')).toBeFocused()
  await expect(dialog().getByTestId('delete-ok')).toHaveText('Delete card')
  await shot('confirm')
  // Cancel leaves it as it was.
  await dialog().getByTestId('delete-cancel').click()
  await expect(dialog()).toHaveCount(0)
  // Delete is never refused while Flow checks what deleting removes (design.md section 43): the check is said in
  // words, and a click waits for it, with Cancel. The demo holds the check a moment (`__flowNet`).
  type Net = { __flowNet?: Record<string, { delay?: number } | undefined> }
  const holdCheck = (ms: number) => app.evaluate((_e, d) => {
    const g = globalThis as Net
    g.__flowNet = { ...g.__flowNet, deleteCheck: { delay: d } }
  }, ms)
  const freeCheck = () => app.evaluate(() => {
    delete (globalThis as Net).__flowNet!.deleteCheck
  })
  await holdCheck(2500)
  await askToDelete()
  await expect(dialog().getByTestId('delete-checking')).toHaveText('Checking what deleting removes: work not committed or not pushed, and what Flow runs on it…')
  await expect(dialog().getByTestId('delete-ok')).toBeEnabled()
  await dialog().getByTestId('delete-ok').click()
  await expect(dialog().getByTestId('delete-waiting')).toContainText('Deleting as soon as Flow has checked what it would lose.')
  await dialog().getByTestId('delete-waiting').getByTestId('delete-waiting-cancel').click()
  await expect(dialog().getByTestId('delete-waiting')).toHaveCount(0)
  await freeCheck()
  // The check answers; the click was taken back, so nothing is deleted until Delete is clicked again.
  await expect(dialog().getByTestId('delete-goes')).toBeVisible({ timeout: 10_000 })
  await expect(dialog().getByTestId('delete-progress')).toHaveCount(0)
  await dialog().getByTestId('delete-cancel').click()
  await expect(dialog()).toHaveCount(0)
  // Clicked during the check and left, it deletes once the check says nothing would be lost.
  await holdCheck(1500)
  await askToDelete()
  await dialog().getByTestId('delete-ok').click()
  await expect(dialog().getByTestId('delete-waiting')).toBeVisible()
  await freeCheck()
  await expect(dialog().getByTestId('delete-progress')).toBeVisible({ timeout: 10_000 })
  // Gone: back on the board, which no longer has it.
  await expect(dialog()).toHaveCount(0, { timeout: 15_000 })
  await expect(page.getByTestId('toast')).toContainText('Card deleted.')
  await expect(page.getByTestId('head-row')).toHaveCount(0)
  await expect(page.getByTestId('board')).toBeVisible()
  await expect(tile(title)).toHaveCount(0)
})

test('work not pushed asks again, saying what is lost; Delete anyway deletes it', async () => {
  const title = 'Rate limit the login endpoint'
  await open('build', title)
  await expect(page.getByTestId('toast')).toHaveCount(0, { timeout: 15_000 })
  // Clicked during the check, with work that would be lost: the click waits, then asks first, never deleting it.
  type Net = { __flowNet?: Record<string, { delay?: number } | undefined> }
  await app.evaluate(() => {
    const g = globalThis as Net
    g.__flowNet = { ...g.__flowNet, deleteCheck: { delay: 1500 } }
  })
  await askToDelete()
  await dialog().getByTestId('delete-ok').click()
  await expect(dialog().getByTestId('delete-waiting')).toBeVisible()
  await app.evaluate(() => {
    delete (globalThis as Net).__flowNet!.deleteCheck
  })
  await expect(dialog()).toHaveAttribute('data-step', 'lost', { timeout: 10_000 })
  await dialog().getByTestId('delete-cancel').click()
  await expect(dialog()).toHaveCount(0)
  await askToDelete()
  // It is being built: deleting stops the run first.
  await expect(dialog().getByTestId('delete-running')).toHaveText('Flow is working on it (flow run); deleting stops that first.')
  await expect(dialog().getByTestId('delete-pending')).toHaveText('Its worktree has 2 commits not pushed. Deleting loses that work for good.')
  await expect(dialog().getByTestId('delete-ok')).toHaveText('Delete…')
  await dialog().getByTestId('delete-ok').click()
  await expect(dialog()).toHaveAttribute('data-step', 'lost')
  await expect(dialog()).toContainText('Delete work not pushed?')
  await expect(dialog().getByTestId('delete-ok')).toHaveText('Delete anyway')
  await shot('unpushed')
  await dialog().getByTestId('delete-ok').click()
  await expect(dialog()).toHaveCount(0, { timeout: 15_000 })
  await expect(page.getByTestId('board')).toBeVisible()
  await expect(tile(title)).toHaveCount(0)
})

test('a review: Delete card… in ⋯, its PR stays open on GitHub, and the Review board without it', async () => {
  const title = 'Add filters to search'
  await open('review', title)
  await askToDelete()
  await expect(dialog()).toContainText('Delete this review?')
  await expect(dialog().getByTestId('delete-running')).toHaveText('Flow is working on it (flow review); deleting stops that first.')
  await expect(dialog().getByTestId('delete-goes')).toContainText('Deletes the review, its chats and its record on this machine')
  await expect(dialog().getByTestId('delete-stays')).toContainText('Nothing changes on GitHub')
  await shot('review')
  await dialog().getByTestId('delete-ok').click()
  await expect(dialog()).toHaveCount(0, { timeout: 15_000 })
  await expect(page.getByTestId('toast')).toContainText('Review deleted.')
  await expect(page.getByTestId('board')).toBeVisible()
  await expect(tile(title)).toHaveCount(0)
})
