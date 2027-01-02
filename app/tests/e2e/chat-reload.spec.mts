// Flow's window loaded again (⌘R, Ctrl+R) while a chat answers: the page finds the turn it sent before, follows it to
// its end, and the next message goes out (main/turnshare.ts, components/Chat.tsx joinRunning).
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeApp } from '../helpers/close-app.mts'

const root = join(import.meta.dirname, '..', '..')
let app: ElectronApplication
let page: Page
let userData: string

test.beforeAll(async () => {
  userData = mkdtempSync(join(tmpdir(), 'flow-app-chat-reload-'))
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ repos: ['/fixture/repo'] }))
  app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root],
    cwd: root,
    env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '0.25' } as Record<string, string>
  })
  page = await app.firstWindow()
})

test.afterAll(async () => {
  await closeApp(app)
  rmSync(userData, { recursive: true, force: true })
})

const chat = () => page.getByTestId('chat')
const said = () => page.getByTestId('user-message')

test('a chat that was answering is not left answering for good', async () => {
  await page.getByTestId('nav-chat').click()
  await page.getByTestId('composer-input').fill('Does it round?')
  await page.getByTestId('composer-input').press('Enter')
  await expect(chat()).toHaveAttribute('data-busy', 'true')
  await page.reload()
  await page.getByTestId('nav-chat').click()
  await expect(said().last()).toContainText('Does it round?')
  // Still answering: the page came back in the middle of it.
  await expect(chat()).toHaveAttribute('data-busy', 'true')
  await expect(chat()).toHaveAttribute('data-busy', 'false', { timeout: 20_000 })
  await page.getByTestId('composer-input').fill('And for refunds?')
  await page.getByTestId('composer-input').press('Enter')
  await expect(said().last()).toContainText('And for refunds?')
  await expect(chat()).toHaveAttribute('data-busy', 'true')
  await expect(chat()).toHaveAttribute('data-busy', 'false', { timeout: 20_000 })
  await expect(page.getByTestId('chat').getByText('the API stays as it is').last()).toBeVisible()
})
