// Set up this Mac (design.md section 9) on a bare stand-in Mac: a throwaway HOME, PATH holding only the stand-ins
// (tests/e2e/setup-standins) and the system's own tools, and a stand-in engine as the Flow the app came with. Every
// step, in light and dark, from the Command Line Tools to "ready". Nothing real installs, signs in or opens: `open` and the browser are
// stand-ins too, and git writes only the throwaway HOME's .gitconfig.
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeApp } from '../helpers/close-app.mts'
import { OS, thisMachine } from '../helpers/os.mts'
import { screenshot } from '../helpers/screenshot.mts'

const root = join(import.meta.dirname, '..', '..')
const standins = join(import.meta.dirname, 'setup-standins')
const shots = join(process.env.FLOW_APP_SHOTS || join(root, 'test-results', 'shots'), 'setup')

async function bareMac() {
  const S = mkdtempSync(join(tmpdir(), 'flow-app-setup-'))
  for (const d of ['home', 'state', 'Applications', 'user-data']) mkdirSync(join(S, d))
  cpSync(join(standins, 'bin'), join(S, 'bin'), { recursive: true })
  // The Flow this app "came with": a stand-in engine with its .bundled marker, as in Contents/Resources/flow.
  cpSync(join(standins, 'flow'), join(S, 'bundle'), { recursive: true })
  // With the engine's own rule for what each AI tool runs, so the sign-ins say it as a real Flow would.
  cpSync(join(root, '..', 'lib', 'flowrunners.py'), join(S, 'bundle', 'lib', 'flowrunners.py'))
  const env: Record<string, string> = {
    HOME: join(S, 'home'), PATH: `${join(S, 'bin')}:/usr/bin:/bin:/usr/sbin:/sbin`, GIT_CONFIG_NOSYSTEM: '1', TMPDIR: tmpdir(),
    FLOW_SETUP_STATE: join(S, 'state'), FLOW_SETUP_BIN: join(S, 'bin'), FLOW_SETUP_LATER: join(standins, 'later'),
    FLOW_APP_APPLICATIONS: join(S, 'Applications'), FLOW_APP_INHERIT_ENV: '1', FLOW_APP_BUNDLE: join(S, 'bundle'),
    FLOW_APP_SETUP_POLL_MS: '300', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: join(S, 'user-data')
  }
  return { S, env }
}

test('someone who opens Settings while the first check still runs stays there', async () => {
  test.skip(OS !== 'mac', 'a Mac\'s own setup')
  const { S, env } = await bareMac()
  // The check's first question, answered only once the test says so.
  const asked = join(S, 'bin', 'xcode-select')
  writeFileSync(asked, readFileSync(asked, 'utf8').replace('case "$1" in', 'while [ ! -f "$FLOW_SETUP_STATE/answer" ]; do sleep 0.1; done\ncase "$1" in'))
  const app: ElectronApplication = await electron.launch({ args: [process.env.FLOW_APP_E2E_APP || root], cwd: root, env })
  try {
    const page: Page = await app.firstWindow()
    await page.getByTestId('nav-settings').click()
    await expect(page.getByTestId('nav-settings')).toHaveClass(/active/)
    writeFileSync(join(S, 'state', 'answer'), '')
    // The check is in once the sidebar says what is missing on this machine.
    await expect(page.getByTestId('nav-machine')).not.toHaveText(/^\s*Machines\s*$/, { timeout: 20_000 })
    await page.waitForTimeout(300)
    await expect(page.getByTestId('nav-settings')).toHaveClass(/active/)
  } finally {
    await closeApp(app)
    rmSync(S, { recursive: true, force: true })
  }
})

for (const theme of ['light', 'dark'] as const) {
  test(`${theme}: a bare Mac set up step by step, from the Command Line Tools to ready`, async () => {
    // The Mac's own checklist (Command Line Tools, Homebrew); this computer's on Linux is linux.test.ts's.
    test.skip(OS !== 'mac', 'a Mac\'s own setup')
    test.setTimeout(120_000)
    const { S, env } = await bareMac()
    const app: ElectronApplication = await electron.launch({ args: [process.env.FLOW_APP_E2E_APP || root], cwd: root, env })
    try {
      await app.evaluate(({ shell, nativeTheme }, t) => {
        const g = globalThis as unknown as { __opened: string[] }
        g.__opened = []
        shell.openExternal = async (url: string) => {
          g.__opened.push(url)
        }
        nativeTheme.themeSource = t
      }, theme)
      const page: Page = await app.firstWindow()
      await page.emulateMedia({ colorScheme: theme })
      await page.setViewportSize({ width: 1100, height: 860 })
      const step = (id: string) => page.getByTestId(`step-${id}`)
      const go = (id: string) => step(id).getByTestId('setup-go')
      const shot = async (name: string) => {
        await page.waitForTimeout(120)
        // Nothing sticks out sideways, whatever the step shows.
        expect(await page.evaluate(() => {
          const c = document.querySelector('.content')!
          const steps = [...document.querySelectorAll('.setup-step')].filter((el) => el.scrollWidth > el.clientWidth + 1)
          return [c.scrollWidth > c.clientWidth + 1 ? 'page' : '', ...steps.map((el) => el.getAttribute('data-testid'))].filter(Boolean)
        }), name).toEqual([])
        await screenshot(page, join(shots, `${theme}-${name}.png`))
      }
      const done = (id: string) => expect(step(id)).toHaveAttribute('data-status', 'done', { timeout: 20_000 })

      // A bare Mac, no demo flag: the app opens on This Mac, whose body is the setup checklist, and nothing anywhere
      // looks like work. There is no separate setup page.
      await expect(page.getByTestId('setup')).toBeVisible()
      await expect(page.getByTestId('nav-machine')).toHaveClass(/active/)
      await expect(page.getByTestId('nav-setup')).toHaveCount(0)
      await expect(page.getByTestId('source-note')).toHaveCount(0)
      await expect(page.locator('.sidebar .count')).toHaveCount(0)
      await expect(page.getByRole('heading', { name: `Set up ${thisMachine}` })).toBeVisible()
      await expect(page.getByTestId('setup-progress')).toHaveText('0 of 9')
      await expect(page.locator('.summary-strip')).toHaveCount(0)
      await shot('00-this-mac')
      for (const nav of ['nav-build', 'nav-review']) {
        await page.getByTestId(nav).click()
        await expect(page.getByTestId('board-not-set-up')).toBeVisible()
        await expect(page.getByTestId('tile')).toHaveCount(0)
      }
      await page.getByTestId('board-not-set-up').getByRole('button', { name: `Set up ${thisMachine}` }).click()
      await expect(page.getByTestId('setup')).toBeVisible()
      await expect(step('clt')).toHaveClass(/expanded/)
      await expect(page.getByTestId('setup-advanced')).toHaveCount(0)
      await expect(step('agents')).toHaveAttribute('data-status', 'blocked')
      // What the waiting steps wait on is said once, on the first of them.
      await expect(step('agents').locator('.setup-state')).toHaveText('Needs the Command Line Tools first.')
      await expect(page.locator('.setup-state', { hasText: 'Command Line Tools first' })).toHaveCount(1)
      await shot('01-command-line-tools')
      await go('clt').click()
      await expect(step('clt').getByTestId('setup-status')).toContainText("Apple's installer")
      await shot('01b-command-line-tools-installing')
      await done('clt')

      // No step for Flow: it came with the app, copied to Application Support/Flow/engine/<commit> on launch.
      await expect(step('flow')).toHaveCount(0)
      expect(existsSync(join(S, 'user-data', 'engine', '5ca1ab1e0000000000000000000000000000f10e', 'bin', 'flow'))).toBe(true)

      // Which AI tools: nothing is installed yet, so Flow's usual pair comes checked; only what is chosen is set up.
      await expect(step('agents')).toHaveClass(/expanded/)
      await expect(step('agents').locator('input[type=checkbox]')).toHaveCount(3)
      await expect(page.getByTestId('agent-tool-claude').locator('input')).toBeChecked()
      await expect(page.getByTestId('agent-tool-codex').locator('input')).toBeChecked()
      // Google's is Antigravity; Gemini CLI, which isn't here, is not offered.
      await expect(page.getByTestId('agent-tool-antigravity').locator('input')).not.toBeChecked()
      await expect(page.getByTestId('agent-tool-antigravity')).toContainText('Antigravity· Google account · Not installed yet')
      await expect(page.getByTestId('agent-tool-gemini')).toHaveCount(0)
      await expect(go('agents')).toHaveText('Use these 2')
      await shot('01c-ai-tools')
      await go('agents').click()
      await done('agents')
      expect(JSON.parse(readFileSync(join(S, 'state', 'agent-tools'), 'utf8'))).toEqual(['claude', 'codex'])

      // Developer tools: Homebrew first (macOS asks for the password), then what doctor names.
      await expect(step('tools')).toHaveClass(/expanded/)
      await expect(step('tools').locator('.setup-items li')).toHaveText([/Claude Code/, /Codex/, /GitHub command-line tool/, /Node\.js/])
      await expect(go('tools')).toHaveText('Install Homebrew and these tools')
      await shot('02-tools')
      // A failed install shows only the failure: a red mark, "Failed", the one line why, Try again, Details folded.
      writeFileSync(join(S, 'state', 'fail-homebrew'), 'no network connection')
      await go('tools').click()
      await expect(step('tools')).toHaveClass(/failed/)
      await expect(step('tools').locator('.setup-state')).toHaveText('Failed')
      await expect(step('tools').getByTestId('setup-error')).toHaveText("Couldn't install Homebrew: no network connection.Try again")
      await expect(step('tools').getByTestId('setup-status')).toHaveCount(0)
      await expect(go('tools')).toHaveCount(0)
      await expect(page.getByTestId('setup-progress')).toHaveText('1 step failed')
      await shot('02a-tools-failed')
      await step('tools').getByTestId('setup-retry').click()
      await done('tools')
      await step('tools').locator('.setup-step-head').click()
      await step('tools').locator('summary').click()
      await expect(step('tools').locator('pre')).toContainText('done   codex: installed codex')
      await shot('02b-tools-installed')
      await step('tools').locator('.setup-step-head').click()

      // Flow's skills: the app ran the copied engine's install.sh itself when it started (nothing linked ~/bin/flow
      // yet), so ~/bin/flow and the skills already point at it and the step is done without a click.
      await expect(step('link')).toContainText('Flow skills for Claude and Codex')
      await done('link')
      expect(realpathSync(join(S, 'home', 'bin', 'flow'))).toBe(realpathSync(join(S, 'user-data', 'engine', '5ca1ab1e0000000000000000000000000000f10e', 'bin', 'flow')))

      // Containers: no runtime yet, so OrbStack is installed and started.
      await expect(step('containers')).toHaveClass(/expanded/)
      await expect(go('containers')).toHaveText('Install OrbStack')
      await shot('04-containers')
      await go('containers').click()
      await done('containers')
      expect(readFileSync(join(S, 'state', 'opened'), 'utf8')).toContain('-a OrbStack')
      await step('containers').locator('.setup-step-head').click()
      await expect(step('containers').getByTestId('step-done-note')).toHaveText('Using OrbStack.')
      await expect(step('containers')).not.toContainText('with OrbStack')
      await shot('04b-containers-done')
      await step('containers').locator('.setup-step-head').click()

      // GitHub: the one-time code, large, with the page opened in the browser.
      await expect(step('github')).toHaveClass(/expanded/)
      await shot('05-github')
      await go('github').click()
      await expect(step('github').getByTestId('login-code')).toHaveText('AB12-CD34', { timeout: 10_000 })
      // One spinner, in the step's head, which says what it waits for; how long the code lasts.
      await expect(step('github').locator('.setup-state')).toHaveText('Waiting for GitHub…')
      await expect(step('github').getByTestId('login-expiry')).toHaveText('· Expires in 15 min')
      await expect(step('github').getByTestId('setup-status')).toHaveCount(0)
      await shot('05b-github-code')
      await done('github')
      expect(await app.evaluate(() => (globalThis as unknown as { __opened: string[] }).__opened)).toContain('https://github.com/login/device')

      // Codex: a browser sign-in; the page can be opened again from here. Each sign-in says what that tool does, by
      // Flow's rule for the tools chosen (Code review on Codex, the second look on Claude Code), never a fixed mix.
      await expect(step('codex')).toHaveClass(/expanded/)
      await expect(step('codex').locator('.setup-why')).toHaveText('Codex checks every plan and change, with your OpenAI account.')
      await shot('06-codex')
      await go('codex').click()
      await done('codex')

      // Claude: the page shows a code to paste back, and the sign-in waits for it.
      await expect(step('claude')).toHaveClass(/expanded/)
      await expect(step('claude').locator('.setup-why')).toHaveText('Claude Code plans, builds and gives every change a second look at bugs, with your Anthropic account.')
      await shot('07-claude')
      await go('claude').click()
      await expect(step('claude').getByLabel('If the page shows a code, paste it here')).toBeVisible({ timeout: 10_000 })
      // Start over ends this sign-in and begins a new one.
      const run = await step('claude').getByTestId('login').getAttribute('data-run')
      await step('claude').getByTestId('login-restart').click()
      await expect(step('claude').getByTestId('login')).not.toHaveAttribute('data-run', run!, { timeout: 10_000 })
      await expect(step('claude').getByTestId('setup-error')).toHaveCount(0)
      await expect(step('claude').getByLabel('If the page shows a code, paste it here')).toBeVisible({ timeout: 10_000 })
      await step('claude').getByTestId('login-paste').fill('stand-in-code')
      await shot('07b-claude-paste')
      await step('claude').getByRole('button', { name: 'Send' }).click()
      await done('claude')

      // Git identity: prefilled from the GitHub account.
      await expect(step('identity')).toHaveClass(/expanded/)
      await expect(page.getByTestId('git-name')).toHaveValue('Tess Tester')
      await expect(page.getByTestId('git-email')).toHaveValue('tess@example.com')
      await shot('08-identity')
      await go('identity').click()
      // The last step done: the steps fold away under one card and one button.
      await expect(page.getByTestId('setup-ready')).toBeVisible({ timeout: 20_000 })
      await expect(step('identity')).toHaveCount(0)
      await expect(page.getByTestId('setup-steps-fold')).toHaveText('9 steps done')
      expect(readFileSync(join(S, 'home', '.gitconfig'), 'utf8')).toContain('tess@example.com')

      // Ready: every required check is green. Optional ones are left: the settings folder, which the app can make,
      // and the firewall, which only doctor can put into words (and the app cannot fix).
      await expect(page.getByTestId('setup-ready')).toBeVisible()
      await step('rest').locator('.setup-step-head').click()
      await expect(step('rest').getByTestId('rest-item')).toHaveText([/Settings folder.*Not created yet/, /Firewall · Off\s*Turn it on in System Settings/])
      await expect(step('rest').getByTestId('rest-fix')).toHaveText('Start with defaults')
      await shot('09-ready')
      await step('rest').getByTestId('rest-fix').click()
      await expect.poll(() => existsSync(join(S, 'home', '.config', 'flow', 'config.json')), { timeout: 10_000 }).toBe(true)
      // `{}`, nothing from config.example.json (whose placeholders flow would act on), for this user only.
      const cfg = join(S, 'home', '.config', 'flow')
      expect(readFileSync(join(cfg, 'config.json'), 'utf8').trim()).toBe('{}')
      expect(statSync(join(cfg, 'config.json')).mode & 0o777).toBe(0o600)
      expect(statSync(cfg).mode & 0o777).toBe(0o700)
      await expect(step('rest').getByTestId('rest-item')).toHaveText([/Firewall/], { timeout: 10_000 })
      await page.setViewportSize({ width: 1100, height: 1400 })
      await shot('10-all-done')
      await page.getByTestId('setup-finish').click()
      // The Build board, with Flow found. The stand-in flow has no flow home, so the board says so and stays empty.
      await expect(page.getByRole('heading', { name: 'Build' })).toBeVisible()
      await expect(page.getByTestId('board-not-set-up')).toHaveCount(0)
      await expect(page.getByTestId('tile')).toHaveCount(0)
      await expect(page.getByTestId('nav-setup')).toHaveCount(0)
      // This Mac: each check in the app's words, never doctor's terminal wording; an unknown check keeps doctor's.
      // Machines lists this Mac first; its row opens its checks.
      await page.getByTestId('nav-machine').click()
      await page.locator('[data-testid=machine-row][data-machine=local]').getByTestId('machine-name').click()
      // One line for the Mac; what needs a look is a row of its own, everything else one line that opens to the areas.
      await expect(page.getByTestId('machine-summary')).toHaveText('Ready · 1 to look at')
      const group = (name: string) => page.locator(`[data-testid=check-group][data-group="${name}"]`)
      const firewall = page.getByTestId('problem')
      await expect(firewall).toHaveCount(1)
      await expect(firewall).toHaveAttribute('data-id', 'security.firewall')
      await expect(firewall.getByRole('img', { name: 'To look at' })).toBeVisible()
      await expect(page.getByTestId('health-rest')).toContainText('Everything else is fine · Accounts and connections, Developer tools')
      await expect(page.getByTestId('check-group')).toHaveCount(0)
      await expect(page.locator('[data-testid=check][data-id="install.link"]')).toHaveCount(0)
      await shot('11-this-mac-ready')
      // Opened: the area with something to look at first, then Accounts and connections; healthy areas say "Fine"
      // without counting their checks, and fold like every area.
      await page.getByTestId('health-rest').click()
      await expect(page.getByTestId('check-group').first()).toHaveAttribute('data-group', 'Security')
      await expect(page.getByTestId('check-group').nth(1)).toHaveAttribute('data-group', 'Accounts')
      await expect(group('Developer tools')).toHaveAttribute('data-open', 'false')
      await expect(group('Developer tools').getByTestId('check-group-summary')).toHaveText('Fine')
      await expect(group('Accounts').getByTestId('check-group-summary')).toHaveText('Fine')
      // An app whose setup left something to do: counted on the folded row, one quiet line under the app's row.
      await expect(group('Apps').getByTestId('check-group-summary')).toHaveText('Fine · 1 note')
      for (const g of ['Flow', 'Gizmo', 'Apps', 'Accounts']) await group(g).getByRole('button').first().click()
      const shop = page.locator('[data-testid=check][data-id="stacks.shop"]')
      await expect(shop).toContainText('shop app · Ready.')
      await expect(shop.getByTestId('check-detail')).toHaveText('Left for you: Sign-in with Google needs real keys in the env file.')
      await expect(page.locator('[data-testid=check][data-id="install.link"]')).toHaveText(/^Flow in Terminal · Ready to run\.$/)
      await expect(page.locator('[data-testid=check][data-id="signin.gh"]')).toHaveText(/GitHub account · Signed in\./)
      await expect(page.locator('[data-testid=check][data-id="gizmo.check"]')).toContainText('the gizmo check passed')
      await shot('11b-this-mac-opened')
      await group('Flow').getByRole('button').first().click()
      await expect(group('Flow')).toHaveAttribute('data-open', 'false')
      await expect(page.getByTestId('machine')).not.toContainText(/PATH|checkout|`/)
      // The app's version, the engine's commit in the tooltip.
      await expect(page.getByTestId('engine')).toHaveText(`Flow ${JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version}`)
      await expect(page.getByTestId('engine')).toHaveAttribute('title', /^Engine 5ca1ab1/)
      // Once set up, This Mac is the checks: no checklist and no way back into setup is needed.
      await expect(page.getByTestId('setup')).toHaveCount(0)
      await expect(page.getByTestId('open-setup')).toHaveCount(0)
      await expect(page.getByTestId('nav-machine')).toHaveClass(/active/)

      // An account setup doesn't need, left signed out (QA L10): Sign in on its row, the same sign-in as setup's.
      rmSync(join(S, 'state', 'signin.codex'))
      writeFileSync(join(S, 'state', 'optional-codex'), '')
      await page.getByTestId('page-header').getByTestId('more').click()
      await page.getByTestId('machine-retry').click()
      const codex = page.locator('[data-testid=problem][data-id="signin.codex"]')
      await expect(codex.getByTestId('sign-in')).toHaveText('Sign in', { timeout: 20_000 })
      await expect(page.getByTestId('setup')).toHaveCount(0)
      await shot('12-sign-in-on-its-row')
      await codex.getByTestId('sign-in').click()
      await expect(codex).toHaveCount(0, { timeout: 20_000 })
      await expect(page.locator('[data-testid=check][data-id="signin.codex"]')).toContainText('Signed in')
      expect(await app.evaluate(() => (globalThis as unknown as { __opened: string[] }).__opened)).toContain('https://github.com/login/device')

      // Docker stopped later is not "not set up" (2026-12-14): the board shows, with a line that starts it, and
      // the line goes once it runs, without leaving the board.
      rmSync(join(S, 'state', 'docker.running'))
      await page.getByTestId('nav-build').click()
      await expect(page.getByTestId('containers-stopped')).toContainText("OrbStack isn't running", { timeout: 20_000 })
      await expect(page.getByTestId('board-not-set-up')).toHaveCount(0)
      await shot('13-containers-stopped')
      await page.getByTestId('start-containers').click()
      await expect(page.getByTestId('containers-stopped')).toHaveCount(0, { timeout: 20_000 })
    } finally {
      await closeApp(app)
      writeFileSync(join(S, 'done'), '')
      rmSync(S, { recursive: true, force: true })
    }
  })
}
