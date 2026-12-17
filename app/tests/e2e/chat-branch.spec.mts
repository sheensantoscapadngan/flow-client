// A new chat reads a chosen branch (design.md section 37, "Another branch") on the demo data's stand-in engine
// (src/main/fixtures-chats.ts): New chat's branch picker beside the repository (searchable, keyboard first, a typed
// name nobody listed offered too), the header chip that says `repo · branch` and changes it later, Build this
// offering that branch as the base, and an older engine that cannot read a branch showing no picker. Views go to
// docs/ux/chats-branch-*.png in light and dark. Every name is invented.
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

async function launch(env: Record<string, string> = {}) {
  userData = mkdtempSync(join(tmpdir(), 'flow-app-chat-branch-'))
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ repos: ['/fixture/repo'] }))
  app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root],
    cwd: root,
    env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '4', ...env } as Record<string, string>
  })
  await app.evaluate(({ shell }) => {
    shell.openExternal = async () => {}
  })
  page = await app.firstWindow()
  page.on('pageerror', (e) => console.log('pageerror:', (e.stack ?? e.message).slice(0, 1500)))
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1280, 820))
  await page.setViewportSize({ width: 1280, height: 820 })
}

async function close() {
  await closeApp(app)
  rmSync(userData, { recursive: true, force: true })
}

test.beforeAll(() => launch())
test.afterAll(() => close())

async function shot(name: string) {
  for (const theme of ['light', 'dark'] as const) {
    await app.evaluate(({ nativeTheme }, t) => (nativeTheme.themeSource = t), theme)
    await page.emulateMedia({ colorScheme: theme })
    await page.waitForTimeout(250)
    const png = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].capturePage()).toPNG().toString('base64'))
    writeFileSync(join(shots, `chats-branch-${name}-${theme}.png`), Buffer.from(png, 'base64'))
  }
  await app.evaluate(({ nativeTheme }) => (nativeTheme.themeSource = 'light'))
  await page.emulateMedia({ colorScheme: 'light' })
}

/** The window at its narrowest (main/index.ts minWidth), then back. */
async function narrow(check: () => Promise<void>) {
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(980, 820))
  await page.setViewportSize({ width: 980, height: 820 })
  try {
    await check()
  } finally {
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1280, 820))
    await page.setViewportSize({ width: 1280, height: 820 })
  }
}

/** The dialog fits the window: nothing in it runs past its right edge. */
async function fits(testid: string) {
  const over = await page.getByTestId(testid).evaluate((d) => {
    const box = d.getBoundingClientRect()
    return Math.max(0, ...[...d.querySelectorAll('*')].map((el) => el.getBoundingClientRect().right - box.right))
  })
  expect(over).toBeLessThanOrEqual(1)
  const box = await page.getByTestId(testid).boundingBox()
  expect(box!.x + box!.width).toBeLessThanOrEqual((page.viewportSize()?.width ?? 0) + 1)
}

async function pickRepo() {
  await page.getByTestId('repo-chat-new').click()
  await expect(page.getByTestId('new-chat')).toBeVisible()
  await page.getByTestId('chat-repo-button').click()
  await page.getByTestId('chat-repo-search').fill('acme/app')
  await page.getByTestId('chat-repo-option').filter({ hasText: 'acme/app' }).first().click()
  await expect(page.getByTestId('chat-repo-value')).toHaveText('acme/app')
}

test('New chat picks a branch beside the repository, from the keyboard; the chip shows it', async () => {
  await page.getByTestId('nav-chat').click()
  await expect(page.getByTestId('chats-page')).toBeVisible()
  await pickRepo()
  // The checkout as it is, by default: on its default branch, and said so.
  await expect(page.getByTestId('chat-branch-value')).toHaveText('main')
  await expect(page.getByTestId('chat-branch-tag')).toHaveText('default')
  // The list: the default first, then the newest, each saying where it is and when it last changed.
  await page.getByTestId('chat-branch-button').click()
  const options = page.getByTestId('chat-branch-option')
  await expect(options.first()).toContainText('main')
  await expect(options.nth(1)).toContainText('feature/refunds')
  await expect(options.filter({ hasText: 'spike/totals' })).toContainText('on this Mac only')
  await expect(options.filter({ hasText: 'feature/refunds' })).toContainText('on GitHub')
  await shot('new')
  // A name nobody listed can be typed and picked; the engine checks it is there.
  await page.getByTestId('chat-branch-search').fill('feature/gift-cards')
  await expect(page.getByTestId('chat-branch-section').filter({ hasText: 'Another branch' })).toContainText('Read feature/gift-cards')
  // Typing narrows it; arrows and Enter pick.
  await page.getByTestId('chat-branch-search').fill('refu')
  await expect(options.first()).toContainText('feature/refunds')
  await expect(options.filter({ hasText: 'release' })).toHaveCount(0)
  await page.keyboard.press('Enter')
  await expect(page.getByTestId('chat-branch-value')).toHaveText('feature/refunds')
  await expect(page.getByTestId('chat-branch-tag')).toHaveCount(0)
  await narrow(() => fits('new-chat'))
  await page.getByTestId('chat-start').click()
  await expect(page.getByTestId('new-chat')).toHaveCount(0)

  // The header chip: `repo · branch`; the next answer reads that branch.
  const chip = page.getByTestId('repo-chat-repo')
  await expect(chip).toHaveAttribute('data-branch', 'feature/refunds')
  await expect(chip.getByTestId('repo-chat-branch')).toHaveText('feature/refunds')
  await expect(chip).toContainText('acme/app')
  await page.getByTestId('composer-input').fill('How are refunds worked out on this branch?')
  await page.getByTestId('composer-input').press('Enter')
  await expect(page.getByTestId('turn').last()).toHaveAttribute('data-state', 'done', { timeout: 20_000 })
  await expect(page.getByTestId('answer').last()).toContainText('Reading feature/refunds of acme/app')
  await expect(page.getByTestId('repo-chat-row').first()).toContainText('acme/app · feature/refunds')
  await shot('chip')
})

test('the chip changes the branch later; Build this offers it as the base', async () => {
  const chip = page.getByTestId('repo-chat-repo')
  await chip.click()
  await expect(page.getByTestId('chat-branch-sheet')).toBeVisible()
  await expect(page.getByTestId('chat-branch-pick-value')).toHaveText('feature/refunds')
  await expect(page.getByTestId('chat-branch-pick-button')).toBeFocused()
  // Keyboard only: typing opens the list, Enter picks, ⌘↵ saves.
  await page.keyboard.press('r')
  await expect(page.getByTestId('chat-branch-pick-search')).toBeFocused()
  await page.keyboard.type('elease/2')
  await expect(page.getByTestId('chat-branch-pick-search')).toHaveValue('release/2')
  await expect(page.getByTestId('chat-branch-pick-option').first()).toContainText('release/2.4')
  await page.keyboard.press('Enter')
  await expect(page.getByTestId('chat-branch-pick-value')).toHaveText('release/2.4')
  await shot('sheet')
  await page.keyboard.press('ControlOrMeta+Enter')
  await expect(page.getByTestId('chat-branch-sheet')).toHaveCount(0)
  await expect(chip).toHaveAttribute('data-branch', 'release/2.4')
  await page.getByTestId('composer-input').fill('And on the release?')
  await page.getByTestId('composer-input').press('Enter')
  await expect(page.getByTestId('turn').last()).toHaveAttribute('data-state', 'done', { timeout: 20_000 })
  await expect(page.getByTestId('answer').last()).toContainText('Reading release/2.4 of acme/app')

  // Build this: the branch the chat read is the base, said so, and the default is one pick away.
  await page.getByTestId('chat-build').click()
  await expect(page.getByTestId('build-sheet')).toBeVisible()
  await expect(page.getByTestId('build-base-value')).toHaveText('release/2.4')
  await expect(page.getByTestId('build-base-note')).toContainText('This chat read release/2.4, so the change starts from it')
  await expect(page.getByTestId('build-notes')).toHaveValue(/Builds on release\/2.4, the branch this chat read/, { timeout: 10_000 })
  await shot('build')
  await page.getByTestId('build-base-button').click()
  await page.getByTestId('build-base-option').filter({ hasText: 'main' }).first().click()
  await expect(page.getByTestId('build-base-note')).toContainText('the change starts from main instead')
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('build-sheet')).toHaveCount(0)

  // Back to the checkout as it is: the chip says only the repository.
  await chip.click()
  await page.getByTestId('chat-branch-pick-button').click()
  await page.getByTestId('chat-branch-pick-option').filter({ hasText: 'main' }).first().click()
  await expect(page.getByTestId('chat-branch-pick-tag')).toHaveText('default')
  await page.getByTestId('chat-branch-save').click()
  await expect(chip).toHaveAttribute('data-branch', '')
  await expect(chip.getByTestId('repo-chat-branch')).toHaveCount(0)
})

test('a repository added later takes a branch too', async () => {
  await page.getByTestId('repo-chat-new').click()
  await page.getByTestId('chat-start').click()
  await page.getByTestId('repo-chat-add-repo').click()
  await expect(page.getByTestId('chat-add-repo-pick-value')).toHaveText('acme/app')
  await page.getByTestId('chat-add-branch-button').click()
  await page.getByTestId('chat-add-branch-option').filter({ hasText: 'feature/invoice-pdf' }).click()
  await page.getByTestId('chat-add-repo-save').click()
  await expect(page.getByTestId('repo-chat-repo')).toHaveAttribute('data-branch', 'feature/invoice-pdf')
})

test('an older engine that cannot read a branch shows no picker, and the chip only names the repository', async () => {
  await close()
  await launch({ FLOW_APP_DEMO_OLD_CHATS: '1' })
  await page.getByTestId('nav-chat').click()
  await expect(page.getByTestId('chats-page')).toBeVisible()
  await pickRepo()
  await expect(page.getByTestId('chat-repo-value')).toHaveText('acme/app')
  await page.waitForTimeout(400)
  await expect(page.getByTestId('chat-branch')).toHaveCount(0)
  await page.getByTestId('chat-start').click()
  const chip = page.getByTestId('repo-chat-repo')
  await expect(chip).toHaveText('acme/app')
  expect(await chip.evaluate((el) => el.tagName)).toBe('SPAN')
})
