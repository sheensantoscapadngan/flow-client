// A chat about a pull request (design.md section 37, "A pull request") on the demo data's stand-in engine
// (src/main/fixtures-chats.ts): its link pasted in New chat and in the message box, a pull request from a fork, one
// the person cannot see, a message sent before the code is here, the author's new commits, where Build this starts,
// and a branch's link. Views go to docs/ux/chats-pr-*.png in light and dark. Every name is invented.
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeApp } from '../helpers/close-app.mts'

const root = join(import.meta.dirname, '..', '..')
const shots = join(root, 'docs', 'ux')
const PR = (repo: string, n: number, more = '') => `https://github.com/${repo}/pull/${n}${more}`
let app: ElectronApplication
let page: Page
let userData: string

// Slow enough that what shows before GitHub answers, and before the code is here, can be seen.
async function launch(env: Record<string, string> = {}) {
  userData = mkdtempSync(join(tmpdir(), 'flow-app-chat-pr-'))
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ repos: ['/fixture/repo'] }))
  app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root],
    cwd: root,
    env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '1.5', ...env } as Record<string, string>
  })
  await app.evaluate(({ shell }) => {
    shell.openExternal = async (url: string) => void ((globalThis as { __opened?: string[] }).__opened ??= []).push(url)
  })
  page = await app.firstWindow()
  page.on('pageerror', (e) => console.log('pageerror:', (e.stack ?? e.message).slice(0, 1500)))
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1280, 820))
  await page.setViewportSize({ width: 1280, height: 820 })
  await page.getByTestId('nav-chat').click()
  await expect(page.getByTestId('chats-page')).toBeVisible()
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
    writeFileSync(join(shots, `chats-pr-${name}-${theme}.png`), Buffer.from(png, 'base64'))
  }
  await app.evaluate(({ nativeTheme }) => (nativeTheme.themeSource = 'light'))
  await page.emulateMedia({ colorScheme: 'light' })
}

/** ⌘V with `text`: where the cursor is, or in `testid`. */
async function paste(text: string, testid?: string) {
  if (testid) await page.getByTestId(testid).focus()
  return page.evaluate((t) => {
    const el = document.activeElement ?? document.body
    const dt = new DataTransfer()
    dt.setData('text/plain', t)
    const free = el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }))
    // What the browser does with a paste nobody took.
    if (free && (el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement)) document.execCommand('insertText', false, t)
  }, text)
}

async function newChat() {
  await page.getByTestId('repo-chat-new').click()
  await expect(page.getByTestId('new-chat')).toBeVisible()
}

async function startEmpty() {
  await newChat()
  await page.getByTestId('chat-start').click()
  await expect(page.getByTestId('new-chat')).toHaveCount(0)
  await expect(page.getByTestId('repo-chat-add-repo')).toHaveText('Add a repository')
}

const field = () => page.getByTestId('chat-pull')
const chip = () => page.getByTestId('repo-chat-repo')
const lastTurn = () => page.getByTestId('turn').last()
const ask = async (text: string) => {
  await page.getByTestId('composer-input').fill(text)
  await page.getByTestId('composer-input').press('Enter')
}
const answered = () => expect(lastTurn()).toHaveAttribute('data-state', 'done', { timeout: 30_000 })

test('a link pasted in the repository picker is the pull request at once; a message sent early waits and says so', async () => {
  await newChat()
  // The branch is picked beside the repository, seen before one is.
  await expect(page.getByTestId('chat-branch')).toBeVisible()
  await page.getByTestId('chat-repo-button').click()
  await paste(PR('acme/shop', 42, '/files?w=1#diff-0a1b'), 'chat-repo-search')
  // From the link alone, before GitHub has said anything.
  await expect(field()).toHaveAttribute('data-state', 'looking')
  await expect(page.getByTestId('chat-pull-name')).toHaveText('acme/shop #42')
  await expect(page.getByTestId('chat-pull-title')).toHaveText('Refund an order from its page')
  await expect(page.getByTestId('chat-pull-line')).toHaveText('feature/refunds into main')
  await expect(page.getByTestId('chat-clones')).toHaveText('Flow clones acme/shop first.')
  await shot('new')
  await page.getByTestId('chat-start').click()
  await expect(page.getByTestId('new-chat')).toHaveCount(0)

  // Sent at once: it shows as sent, and says what it waits for.
  await ask('What does this change do?')
  await expect(lastTurn()).toContainText('What does this change do?')
  await expect(lastTurn()).toContainText('Getting acme/shop onto this computer first…')
  await shot('waiting')
  await expect(lastTurn()).toContainText('Getting acme/shop #42 first…', { timeout: 10_000 })
  await answered()
  await expect(page.getByTestId('answer').last()).toContainText('Reading acme/shop #42 at its newest commit')
  await expect(page.getByTestId('turn')).toHaveCount(1)

  // The header and the list say which; ↗ opens it on GitHub.
  await expect(chip()).toHaveAttribute('data-pr', '42')
  await expect(chip()).toContainText('acme/shop #42')
  await expect(page.getByTestId('repo-chat-pr-title')).toHaveText('Refund an order from its page')
  await expect(page.getByTestId('repo-chat-row').first()).toContainText('acme/shop #42')
  await page.getByTestId('repo-chat-pr-github').click()
  await expect.poll(() => app.evaluate(() => (globalThis as { __opened?: string[] }).__opened)).toContain(PR('acme/shop', 42))
  await shot('chat')

  // Build this goes into the pull request, and says so.
  await page.getByTestId('chat-build').click()
  await expect(page.getByTestId('build-base-value')).toHaveText('feature/refunds')
  await expect(page.getByTestId('build-base-note')).toContainText('starts from its branch and its pull request goes into it')
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('build-sheet')).toHaveCount(0)
})

test('a link pasted in the message box joins the chat with the message', async () => {
  await startEmpty()
  await paste(PR('acme/app', 29), 'composer-input')
  // On its own it is a chip, not text; the message is typed meanwhile.
  await expect(page.getByTestId('composer-input')).toHaveValue('')
  await expect(page.getByTestId('chat-link-name')).toHaveText('acme/app #29')
  await expect(page.getByTestId('chat-link-title')).toHaveText('Keep a cart for 30 days')
  await expect(page.getByTestId('chat-link-line')).toContainText('Merged')
  await page.getByTestId('composer-input').fill('Why 30 days?')
  await shot('message')
  await page.getByTestId('composer-input').press('Enter')
  await expect(page.getByTestId('chat-links')).toHaveCount(0)
  await expect(lastTurn()).toContainText('Why 30 days?')
  await answered()
  await expect(page.getByTestId('answer').last()).toContainText('Reading acme/app #29')
  await expect(chip()).toHaveAttribute('data-pr', '29')

  // Inside a sentence the words stay, and × takes the chip back; pasted again it is only text.
  const words = `Compare it with ${PR('acme/api', 36)} please`
  await paste(words, 'composer-input')
  await expect(page.getByTestId('composer-input')).toHaveValue(words)
  await expect(page.getByTestId('chat-link-name')).toHaveText('acme/api #36')
  await page.getByTestId('chat-link-remove').click()
  await expect(page.getByTestId('chat-links')).toHaveCount(0)
  await page.getByTestId('composer-input').fill('')
  await paste(PR('acme/api', 36), 'composer-input')
  await expect(page.getByTestId('composer-input')).toHaveValue(PR('acme/api', 36))
  await page.getByTestId('composer-input').fill('')

  // Merged: a change starts from the branch that has it.
  await page.getByTestId('chat-build').click()
  await expect(page.getByTestId('build-base-value')).toHaveText('main')
  await expect(page.getByTestId('build-base-note')).toContainText('#29 is merged, so the change starts from main, which has it.')
  await page.keyboard.press('Escape')
})

test('a pull request from a fork, beside a repository at a branch', async () => {
  await newChat()
  // Nothing has the cursor: a paste is still taken.
  await paste('acme/app#57')
  await expect(page.getByTestId('chat-pull-line')).toHaveText('currency-totals into main · from sam’s fork')
  // A second link, a branch's, takes a row of its own.
  await paste('https://github.com/acme/api/tree/feature/refunds')
  await expect(page.getByTestId('extra-repo-value')).toHaveText('acme/api')
  await expect(page.getByTestId('chat-branch-2-value')).toHaveText('feature/refunds')
  // Only what is not on this computer is cloned.
  await expect(page.getByTestId('chat-clones')).toHaveText('Flow clones acme/api first.')
  await shot('fork')
  await page.getByTestId('chat-start').click()
  await expect(page.getByTestId('new-chat')).toHaveCount(0)
  await expect(chip()).toHaveCount(2)
  await expect(chip().nth(1)).toHaveAttribute('data-branch', 'feature/refunds')
  await ask('Do these two agree on the currency?')
  await answered()
  await expect(page.getByTestId('answer').last()).toContainText('Reading acme/app #57 at its newest commit and feature/refunds of acme/api')
  await page.getByTestId('chat-build').click()
  await expect(page.getByTestId('build-base-value')).toHaveText('main')
  await expect(page.getByTestId('build-base-note')).toContainText('#57 comes from a fork')
  await expect(page.getByTestId('build-base-note')).toContainText('acme/api starts from feature/refunds')
  await shot('build-fork')
  await page.keyboard.press('Escape')
})

test('no access is said where it was pasted and in the chat, with what to do', async () => {
  await newChat()
  await paste(PR('acme/secret', 7))
  await expect(page.getByTestId('chat-pull-name')).toHaveText('acme/secret #7')
  await expect(page.getByTestId('chat-pull-error')).toContainText('GitHub shows your account no repository acme/secret. Check the link, or ask for access to it, then try again.')
  await expect(page.getByTestId('chat-clones')).toHaveCount(0)
  await shot('no-access')
  await page.getByTestId('chat-pull-retry').click()
  await expect(field()).toHaveAttribute('data-state', 'looking')
  await expect(field()).toHaveAttribute('data-state', 'failed')
  // Another link takes its place: the one that was wrong is not left behind.
  await page.getByTestId('chat-pull-remove').click()
  await paste(PR('acme/shop', 404))
  await expect(page.getByTestId('chat-pull-error')).toContainText('acme/shop has no pull request #404. Check the link.')
  // Nothing is refused: started all the same, the answer says why.
  await page.getByTestId('chat-start').click()
  await expect(page.getByTestId('new-chat')).toHaveCount(0)
  await expect(chip()).toHaveAttribute('data-pr', '404')
  await ask('What is this?')
  await expect(lastTurn()).toHaveAttribute('data-state', 'failed', { timeout: 30_000 })
  await expect(lastTurn()).toContainText('acme/shop has no pull request #404. Check the link.')
})

test('the author pushes: the chat says so and reads the new commits when asked; the chip reads something else', async () => {
  await newChat()
  await page.getByTestId('chat-repo-button').click()
  await page.getByTestId('chat-repo-search').fill('acme/app')
  await page.getByTestId('chat-repo-option').filter({ hasText: 'acme/app' }).first().click()
  // Its number in the branch picker is the pull request too.
  await page.getByTestId('chat-branch-button').click()
  await page.getByTestId('chat-branch-search').fill('#58')
  await page.keyboard.press('Enter')
  await expect(page.getByTestId('chat-pull-title')).toHaveText('Retry a payment that timed out')
  await page.getByTestId('chat-start').click()
  await expect(page.getByTestId('chat-suggestions')).toContainText('What could it break?')
  await page.getByTestId('chat-suggestions').getByText('What could it break?').click()
  await answered()
  await expect(page.getByTestId('chat-newer')).toContainText('acme/app #58 has new commits. Flow reads them with your next message.', { timeout: 10_000 })
  await shot('newer')
  await page.getByTestId('chat-read-newer').click()
  await expect(page.getByTestId('chat-newer')).toHaveCount(0)
  await expect(page.getByTestId('turn')).toHaveCount(2)
  await answered()
  await expect(page.getByTestId('chat-newer')).toHaveCount(0)

  // Add takes a link too, in place of the repository picked there.
  await page.getByTestId('repo-chat-add-repo').click()
  await page.getByTestId('chat-add-repo-pick-button').click()
  await page.getByTestId('chat-add-repo-pick-search').fill('acme/web')
  await page.getByTestId('chat-add-repo-pick-option').filter({ hasText: 'acme/web' }).first().click()
  await expect(page.getByTestId('chat-add-repo-pick-value')).toHaveText('acme/web')
  await page.getByTestId('chat-add-repo').click({ position: { x: 10, y: 10 } })
  await paste(PR('acme/api', 42, '/commits'))
  await expect(page.getByTestId('chat-pull-name')).toHaveText('acme/api #42')
  await page.getByTestId('chat-add-repo-save').click()
  await expect(page.getByTestId('chat-add-repo')).toHaveCount(0)
  await expect(chip()).toHaveCount(2)
  await expect(chip().nth(1)).toHaveAttribute('data-pr', '42')

  await page.getByTestId('repo-chat-pr').first().click()
  await expect(page.getByTestId('chat-pull-pick-name')).toHaveText('acme/app #58')
  await shot('sheet')
  await page.getByTestId('chat-pull-pick-remove').click()
  await expect(page.getByTestId('chat-branch-pick-value')).toHaveText('main')
  await paste('https://github.com/acme/app/tree/release/2.4')
  await expect(page.getByTestId('chat-branch-pick-value')).toHaveText('release/2.4')
  await page.getByTestId('chat-branch-save').click()
  await expect(chip().first()).toHaveAttribute('data-branch', 'release/2.4')
})

test('an older engine that cannot read a pull request says so', async () => {
  await close()
  await launch({ FLOW_APP_DEMO_OLD_CHATS: '1' })
  await newChat()
  await paste(PR('acme/app', 42))
  await expect(page.getByTestId('chat-pull-error')).toHaveText("This Flow can't read a pull request in a chat yet. Update Flow.")
})
