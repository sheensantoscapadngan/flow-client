// Setting up with one AI tool, Antigravity, on the bare stand-in Mac (setup.spec.mts has the rest of setup): choosing
// only it, its install, and both of its sign-ins: a Google account in the browser, whose page shows
// a code to paste into the app, and an API key.
import { _electron as electron, expect, test, type Locator } from '@playwright/test'
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeApp } from '../helpers/close-app.mts'
import { OS } from '../helpers/os.mts'
import { screenshot } from '../helpers/screenshot.mts'

const root = join(import.meta.dirname, '..', '..')
const standins = join(import.meta.dirname, 'setup-standins')
const shots = join(process.env.FLOW_APP_SHOTS || join(root, 'test-results', 'shots'), 'setup')

test('setting up with Antigravity alone: installed, a refused code said plainly, a key instead, and a Google account', async () => {
  test.skip(OS !== 'mac', "a Mac's own setup")
  const S = mkdtempSync(join(tmpdir(), 'flow-app-setup-'))
  for (const d of ['home', 'state', 'Applications/OrbStack.app', 'user-data']) mkdirSync(join(S, d), { recursive: true })
  cpSync(join(standins, 'bin'), join(S, 'bin'), { recursive: true })
  cpSync(join(standins, 'flow'), join(S, 'bundle'), { recursive: true })
  cpSync(join(root, '..', 'lib', 'flowrunners.py'), join(S, 'bundle', 'lib', 'flowrunners.py'))
  // Everything but the AI tool is there already: only its three steps are left.
  for (const t of ['brew', 'gh', 'npx', 'docker']) {
    cpSync(join(standins, 'later', t), join(S, 'bin', t))
    chmodSync(join(S, 'bin', t), 0o755)
  }
  for (const f of ['clt', 'signin.gh', 'docker.running']) writeFileSync(join(S, 'state', f), '')
  writeFileSync(join(S, 'home', '.gitconfig'), '[user]\n\tname = Tess Tester\n\temail = tess@example.com\n')
  const signedIn = join(S, 'state', 'signin.antigravity')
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
    await expect(page.locator('[data-testid^=agent-tool-] .font-medium')).toHaveText(['Claude Code', 'Codex', 'Antigravity'])
    await tool('antigravity').check()
    await tool('claude').uncheck()
    await tool('codex').uncheck()
    await go('agents').click()
    await expect(step('agents')).toHaveAttribute('data-status', 'done', { timeout: 20_000 })
    expect(JSON.parse(readFileSync(join(S, 'state', 'agent-tools'), 'utf8'))).toEqual(['antigravity'])

    // Only the tool chosen is installed, and only it asks for a sign-in.
    await expect(step('tools').locator('.setup-items li')).toHaveText([/^Antigravity$/])
    await go('tools').click()
    await expect(step('tools')).toHaveAttribute('data-status', 'done', { timeout: 20_000 })
    for (const other of ['claude', 'codex', 'gemini']) await expect(step(other)).toHaveCount(0)

    // With Google first: its page opens once it asks for the code, and one it refuses says so, with both ways on.
    const mine = step('antigravity')
    await expect(mine).toHaveClass(/expanded/)
    await expect(go('antigravity')).toHaveText('Sign in with Google')
    await screenshot(page, join(shots, 'antigravity.png'))
    const paste = async (at: Locator, code: string) => {
      await at.getByTestId('login-paste').fill(code, { timeout: 20_000 })
      await at.getByRole('button', { name: 'Send' }).click()
    }
    await go('antigravity').click()
    await expect(mine.getByTestId('login-line')).toContainText('Sign in in your browser, then paste the code it shows here.', { timeout: 20_000 })
    await screenshot(page, join(shots, 'antigravity-code.png'))
    await paste(mine, 'mistyped')
    await expect(mine.getByTestId('setup-error')).toContainText("Google didn't accept that code. Start the sign-in again, and paste the whole code it shows.", { timeout: 20_000 })
    await expect(go('antigravity')).toHaveText('Try again')
    expect((await opened()).filter((u) => u.startsWith('https://accounts.google.com/o/oauth2/auth?'))).toHaveLength(1)
    expect(existsSync(signedIn)).toBe(false)

    // A key instead, from there: refused, it is typed again, never left on the page, and in none of what the step printed.
    await mine.getByTestId('antigravity-use-key').click()
    await mine.getByTestId('antigravity-get-key').click()
    await expect.poll(opened).toContain('https://aistudio.google.com/apikey')
    const field = mine.getByTestId('antigravity-key-field')
    await field.fill('a-wrong-key')
    await field.press('Enter')
    await expect(mine.getByTestId('setup-error')).toContainText("Google didn't accept this key. Check that you copied all of it, and that it can use the Gemini API.", { timeout: 20_000 })
    await expect(mine).not.toContainText('a-wrong-key')
    await expect(field).toBeVisible()
    await screenshot(page, join(shots, 'antigravity-refused.png'))
    expect(existsSync(signedIn)).toBe(false)

    // Back to Google, begun at once; left for the key while its page waits, and the sign-in left behind is not a failure.
    await mine.getByTestId('antigravity-google').click()
    await expect(mine.getByTestId('login-paste')).toBeVisible({ timeout: 20_000 })
    await mine.getByTestId('antigravity-use-key').click()
    await expect(field).toBeVisible()
    await expect(mine.getByTestId('setup-error')).toHaveCount(0)
    await field.fill('an-invented-key')
    await mine.getByTestId('antigravity-key-save').click()
    await expect(page.getByTestId('setup-ready')).toBeVisible({ timeout: 20_000 })
    expect(readFileSync(signedIn, 'utf8')).toBe('key an-invented-key')

    // Signed out later: its row on This Mac signs in again, right there, this time with Google. The code pasted is not
    // shown again.
    rmSync(signedIn)
    writeFileSync(join(S, 'state', 'optional-antigravity'), '')
    await page.getByTestId('setup-finish').click()
    await expect(page.getByRole('heading', { name: 'Build' })).toBeVisible()
    await page.getByTestId('nav-machine').click()
    await page.locator('[data-testid=machine-row][data-machine=local]').getByTestId('machine-name').click()
    await page.getByTestId('page-header').getByTestId('more').click()
    await page.getByTestId('machine-retry').click()
    const row = page.locator('[data-testid=problem][data-id="signin.antigravity"]')
    await expect(row).toContainText('Antigravity account')
    await row.getByTestId('sign-in').click({ timeout: 20_000 })
    await paste(row, 'mistyped')
    await expect(row.getByTestId('sign-in-error')).toContainText("Google didn't accept that code.", { timeout: 20_000 })
    await row.getByTestId('antigravity-use-key').click()
    await expect(row.getByTestId('antigravity-key-field')).toBeVisible()
    await row.getByTestId('antigravity-google').click()
    await paste(row, '4/an-invented-code')
    await expect(row).toHaveCount(0, { timeout: 20_000 })
    expect(readFileSync(signedIn, 'utf8')).toBe('google 4/an-invented-code')
  } finally {
    await closeApp(app)
    rmSync(S, { recursive: true, force: true })
  }
})
