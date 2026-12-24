// Setting up with one AI tool, Gemini CLI, on a stand-in Mac that has it already (it is offered nowhere else;
// setup.spec.mts has the rest of setup): choosing only it, and both of its sign-ins: an API key pasted into the app, and a
// company account in the browser.
import { _electron as electron, expect, test } from '@playwright/test'
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeApp } from '../helpers/close-app.mts'
import { OS } from '../helpers/os.mts'
import { screenshot } from '../helpers/screenshot.mts'

const root = join(import.meta.dirname, '..', '..')
const standins = join(import.meta.dirname, 'setup-standins')
const shots = join(process.env.FLOW_APP_SHOTS || join(root, 'test-results', 'shots'), 'setup')

test('setting up with Gemini CLI alone where it is installed: a refused key said plainly, a company account, and a key kept', async () => {
  test.skip(OS !== 'mac', "a Mac's own setup")
  const S = mkdtempSync(join(tmpdir(), 'flow-app-setup-'))
  for (const d of ['home', 'state', 'Applications/OrbStack.app', 'user-data']) mkdirSync(join(S, d), { recursive: true })
  cpSync(join(standins, 'bin'), join(S, 'bin'), { recursive: true })
  cpSync(join(standins, 'flow'), join(S, 'bundle'), { recursive: true })
  cpSync(join(root, '..', 'lib', 'flowrunners.py'), join(S, 'bundle', 'lib', 'flowrunners.py'))
  // Everything is there already: only choosing it and its sign-in are left.
  for (const t of ['brew', 'gh', 'npx', 'docker', 'gemini']) {
    cpSync(join(standins, 'later', t), join(S, 'bin', t))
    chmodSync(join(S, 'bin', t), 0o755)
  }
  for (const f of ['clt', 'signin.gh', 'docker.running']) writeFileSync(join(S, 'state', f), '')
  writeFileSync(join(S, 'home', '.gitconfig'), '[user]\n\tname = Tess Tester\n\temail = tess@example.com\n')
  const signedIn = join(S, 'state', 'signin.gemini')
  const app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root], cwd: root,
    env: {
      HOME: join(S, 'home'), PATH: `${join(S, 'bin')}:/usr/bin:/bin:/usr/sbin:/sbin`, GIT_CONFIG_NOSYSTEM: '1', TMPDIR: tmpdir(),
      FLOW_SETUP_STATE: join(S, 'state'), FLOW_SETUP_BIN: join(S, 'bin'), FLOW_SETUP_LATER: join(standins, 'later'),
      FLOW_APP_APPLICATIONS: join(S, 'Applications'), FLOW_APP_INHERIT_ENV: '1', FLOW_APP_BUNDLE: join(S, 'bundle'),
      FLOW_APP_SETUP_POLL_MS: '300', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: join(S, 'user-data')
    }
  })
  try {
    await app.evaluate(({ shell }) => {
      const g = globalThis as unknown as { __opened: string[] }
      g.__opened = []
      shell.openExternal = async (url: string) => void g.__opened.push(url)
    })
    const opened = () => app.evaluate(() => (globalThis as unknown as { __opened: string[] }).__opened)
    const page = await app.firstWindow()
    await page.setViewportSize({ width: 1100, height: 860 })
    const step = (id: string) => page.getByTestId(`step-${id}`)
    const go = (id: string) => step(id).getByTestId('setup-go')
    const tool = (id: string) => page.getByTestId(`agent-tool-${id}`).locator('input')

    await expect(step('agents')).toHaveClass(/expanded/, { timeout: 20_000 })
    await expect(page.getByTestId('agent-tool-gemini')).toContainText('Installed, not signed in')
    await tool('gemini').check()
    await tool('claude').uncheck()
    await tool('codex').uncheck()
    await expect(go('agents')).toHaveText(/^Use/)
    await go('agents').click()
    await expect(step('agents')).toHaveAttribute('data-status', 'done', { timeout: 20_000 })
    expect(JSON.parse(readFileSync(join(S, 'state', 'agent-tools'), 'utf8'))).toEqual(['gemini'])

    // Only the tool chosen asks for a sign-in.
    await expect(step('tools')).toHaveAttribute('data-status', 'done', { timeout: 20_000 })
    await expect(step('claude')).toHaveCount(0)
    await expect(step('codex')).toHaveCount(0)

    await expect(step('gemini')).toHaveClass(/expanded/)
    const field = step('gemini').getByTestId('gemini-key-field')
    await step('gemini').getByTestId('gemini-get-key').click()
    await expect.poll(opened).toContain('https://aistudio.google.com/apikey')
    await screenshot(page, join(shots, 'gemini-key.png'))
    await field.fill('a-wrong-key')
    await field.press('Enter')
    await expect(step('gemini').getByTestId('setup-error')).toContainText("Google didn't accept this key. Check that you copied all of it, and that it can use the Gemini API.", { timeout: 20_000 })
    expect(existsSync(signedIn)).toBe(false)
    // The key is typed again, never left on the page, and is in none of what the step printed.
    await expect(step('gemini')).not.toContainText('a-wrong-key')

    // A company account: the browser opens once its code is asked for; one Google doesn't take says so.
    const company = async (code: string, project = '') => {
      await step('gemini').getByTestId('gemini-project-field').fill(project)
      await step('gemini').getByTestId('gemini-sign-in').click()
      await expect(step('gemini').getByTestId('login-paste')).toBeVisible({ timeout: 20_000 })
      await step('gemini').getByTestId('login-paste').fill(code)
      await step('gemini').getByRole('button', { name: 'Send' }).click()
    }
    await step('gemini').getByTestId('gemini-company').click()
    await company('work-code')
    await expect(step('gemini').getByTestId('setup-error')).toContainText("This account needs your company's Google Cloud project.", { timeout: 20_000 })
    // It comes back to the project; after a personal account, to the key.
    await expect(step('gemini').getByTestId('gemini-project-field')).toBeVisible()
    await screenshot(page, join(shots, 'gemini-project.png'))
    await company('personal', 'acme-tools-123')
    await expect(step('gemini').getByTestId('setup-error')).toContainText("Google no longer lets personal accounts use Gemini CLI. Use a Gemini API key, or a company account with Gemini Code Assist.", { timeout: 20_000 })
    expect((await opened()).filter((u) => u.startsWith('https://accounts.google.com/'))).toHaveLength(2)
    await screenshot(page, join(shots, 'gemini-refused.png'))

    await field.fill('an-invented-key')
    await step('gemini').getByTestId('gemini-key-save').click()
    await expect(page.getByTestId('setup-ready')).toBeVisible({ timeout: 20_000 })
    expect(readFileSync(signedIn, 'utf8')).toBe('key an-invented-key')

    // Signed out later: its row on This Mac signs in again, right there, this time with the company account.
    rmSync(signedIn)
    writeFileSync(join(S, 'state', 'optional-gemini'), '')
    await page.getByTestId('setup-finish').click()
    await expect(page.getByRole('heading', { name: 'Build' })).toBeVisible()
    await page.getByTestId('nav-machine').click()
    await page.locator('[data-testid=machine-row][data-machine=local]').getByTestId('machine-name').click()
    await page.getByTestId('page-header').getByTestId('more').click()
    await page.getByTestId('machine-retry').click()
    const row = page.locator('[data-testid=problem][data-id="signin.gemini"]')
    await row.getByTestId('sign-in').click({ timeout: 20_000 })
    await row.getByTestId('gemini-company').click()
    await row.getByTestId('gemini-project-field').fill('acme-tools-123')
    await row.getByTestId('gemini-sign-in').click()
    await row.getByTestId('login-paste').fill('mistyped', { timeout: 20_000 })
    await row.getByRole('button', { name: 'Send' }).click()
    // A code that didn't work: its new page opens, and the line says so.
    await expect(row.getByTestId('login-line')).toContainText("That code didn't work. Sign in again, then paste the new one.", { timeout: 20_000 })
    expect((await opened()).pop()).toBe('https://accounts.google.com/o/oauth2/v2/auth?client_id=stand-in&state=2')
    await row.getByTestId('login-paste').fill('work-code')
    await row.getByRole('button', { name: 'Send' }).click()
    await expect(row).toHaveCount(0, { timeout: 20_000 })
    expect(readFileSync(signedIn, 'utf8')).toBe('google work-code in acme-tools-123')
  } finally {
    await closeApp(app)
    rmSync(S, { recursive: true, force: true })
  }
})
