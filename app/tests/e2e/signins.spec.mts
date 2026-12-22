// Sign-ins that end (design.md section 13, "Sign-ins that end"), on a stand-in Mac that is already set up (the setup
// stand-ins, tests/e2e/setup-standins): Claude's sign-in ending in two days puts one banner over the boards, whose Sign
// in again is setup's own sign-in, and the banner goes once it is done; a Codex sign-in that ended keeps the boards (it
// does not send the app back to setup) with the banner saying so; This Mac's account rows say when each ends, or that it
// expired, with Sign in again. Light and dark. Nothing real signs in.
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { cpSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeApp } from '../helpers/close-app.mts'
import { A_TERMINAL, DISPLAY_ENV, THIS_MACHINE } from '../helpers/os.mts'
import { screenshot } from '../helpers/screenshot.mts'

const root = join(import.meta.dirname, '..', '..')
const standins = join(import.meta.dirname, 'setup-standins')
const shots = join(process.env.FLOW_APP_SHOTS || join(root, 'test-results', 'shots'), 'signins')
const ENGINE = '5ca1ab1e0000000000000000000000000000f10e'

/** A stand-in Mac with everything set up: every tool on PATH, signed in, Docker running, Flow linked. */
function setUpMac() {
  const S = mkdtempSync(join(tmpdir(), 'flow-app-signins-'))
  for (const d of ['home', 'state', 'Applications/OrbStack.app', 'user-data', 'home/bin', 'home/.claude/skills', 'home/.codex/skills', 'home/.config/flow'])
    mkdirSync(join(S, d), { recursive: true })
  cpSync(join(standins, 'bin'), join(S, 'bin'), { recursive: true })
  for (const f of readdirSync(join(standins, 'later'))) cpSync(join(standins, 'later', f), join(S, 'bin', f))
  cpSync(join(standins, 'flow'), join(S, 'bundle'), { recursive: true })
  for (const f of ['clt', 'signin.gh', 'signin.claude', 'signin.codex', 'docker.running']) writeFileSync(join(S, 'state', f), '')
  writeFileSync(join(S, 'home', '.gitconfig'), '[user]\n\tname = Tess Tester\n\temail = tess@example.com\n')
  writeFileSync(join(S, 'home', '.config', 'flow', 'config.json'), '{}\n')
  // ~/bin/flow is the engine the app copies from its bundle on launch, as install.sh links it.
  symlinkSync(join(S, 'user-data', 'engine', ENGINE, 'bin', 'flow'), join(S, 'home', 'bin', 'flow'))
  const env: Record<string, string> = {
    HOME: join(S, 'home'), PATH: `${join(S, 'bin')}:/usr/bin:/bin:/usr/sbin:/sbin`, GIT_CONFIG_NOSYSTEM: '1', TMPDIR: tmpdir(),
    FLOW_SETUP_STATE: join(S, 'state'), FLOW_SETUP_BIN: join(S, 'bin'), FLOW_SETUP_LATER: join(standins, 'later'),
    FLOW_APP_APPLICATIONS: join(S, 'Applications'), FLOW_APP_INHERIT_ENV: '1', FLOW_APP_BUNDLE: join(S, 'bundle'),
    FLOW_APP_SETUP_POLL_MS: '300', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: join(S, 'user-data'), ...DISPLAY_ENV
  }
  return { S, env }
}

/** A UTC date `days` from now, as Claude Code says it ("2026-12-17"), and as the banner says it ("Dec 17"). */
function day(days: number) {
  const d = new Date(Date.now() + days * 86_400_000)
  return { iso: d.toISOString().slice(0, 10), words: d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' }) }
}

for (const theme of ['light', 'dark'] as const) {
  test(`${theme}: a sign-in that ends soon or ended is one banner over the boards, signed in again in place, and said on This Mac`, async () => {
    test.setTimeout(120_000)
    const { S, env } = setUpMac()
    const soon = day(2)
    writeFileSync(join(S, 'state', 'signin-ends.claude'), soon.iso)
    const app: ElectronApplication = await electron.launch({ args: [process.env.FLOW_APP_E2E_APP || root], cwd: root, env })
    try {
      await app.evaluate(({ shell, nativeTheme }, t) => {
        shell.openExternal = async () => {}
        nativeTheme.themeSource = t
      }, theme)
      const page: Page = await app.firstWindow()
      await page.emulateMedia({ colorScheme: theme })
      await page.setViewportSize({ width: 1100, height: 760 })
      const shot = async (name: string) => {
        await page.waitForTimeout(150)
        expect(await page.evaluate(() => { const c = document.querySelector('.content')!; return c.scrollWidth > c.clientWidth + 1 }), name).toBe(false)
        await screenshot(page, join(shots, `${theme}-${name}.png`))
      }
      const banner = page.getByTestId('signin-banner')

      // Set up already: the app opens on the Build board, with one line over it for Claude's sign-in.
      await expect(page.getByRole('heading', { name: 'Build' })).toBeVisible({ timeout: 30_000 })
      await expect(page.getByTestId('board-not-set-up')).toHaveCount(0)
      await expect(page.getByTestId('signin-banner-text')).toHaveText(`Claude's sign-in on ${THIS_MACHINE} ends by ${soon.words}.`, { timeout: 20_000 })
      await expect(banner.getByTestId('sign-in')).toHaveText('Sign in again')
      // The same line on the Review board, once (not per card).
      await page.getByTestId('nav-review').click()
      await expect(page.getByTestId('signin-banner')).toHaveCount(1)
      await page.getByTestId('nav-build').click()
      await shot('01-banner-ends-soon')

      // Sign in again is setup's own sign-in: Claude's page, and the code pasted back here; then the line goes.
      await banner.getByTestId('sign-in').click()
      await expect(banner.getByLabel('If the page shows a code, paste it here')).toBeVisible({ timeout: 10_000 })
      await shot('02-banner-signing-in')
      await banner.getByTestId('login-paste').fill('stand-in-code')
      await banner.getByRole('button', { name: 'Send' }).click()
      await expect(page.getByTestId('signin-banner')).toHaveCount(0, { timeout: 20_000 })

      // Codex's sign-in ended: still set up, so the board stays, and the banner says it ended.
      writeFileSync(join(S, 'state', 'signin-ended.codex'), '')
      writeFileSync(join(S, 'state', 'signin-ends.claude'), soon.iso)
      // Asked again on each visit to a board.
      await page.getByTestId('nav-machine').click()
      await page.getByTestId('nav-build').click()
      await expect(page.getByTestId('signin-banner-text')).toHaveText(`Codex's sign-in on ${THIS_MACHINE} has ended. One more sign-in ends soon too.`, { timeout: 20_000 })
      await expect(page.getByTestId('signin-banner')).toHaveAttribute('data-state', 'expired')
      await expect(page.getByTestId('board-not-set-up')).toHaveCount(0)
      await shot('03-banner-ended')

      // This Mac: the account rows say when each ends, or that it expired, each with Sign in again, and Claude's says
      // quietly what lasts longer on a machine that runs on its own.
      await page.getByTestId('nav-machine').click()
      await page.locator('[data-testid="machine-row"][data-machine="local"]').click()
      await expect(page.getByTestId('machine-head')).toBeVisible()
      await page.getByTestId('page-header').getByTestId('more').click()
      await page.getByTestId('machine-retry').click()
      // Each is a row of its own, the one that ended (to fix) first, before the one that ends soon (to look at).
      const claude = page.locator('[data-testid=problem][data-id="signin.claude"]')
      const codex = page.locator('[data-testid=problem][data-id="signin.codex"]')
      await expect(codex).toBeVisible({ timeout: 20_000 })
      await expect(page.getByTestId('problem').first()).toHaveAttribute('data-id', 'signin.codex')
      await expect(page.getByTestId('machine-summary')).toHaveText(/^1 to fix before Flow can work here$/)
      await expect(claude).toContainText(`Claude account · Signed in. Ends by ${soon.words}.`)
      await expect(claude.getByTestId('check-detail')).toHaveText('On a machine that runs on its own, run claude setup-token there for a sign-in that lasts much longer.')
      await expect(claude.getByTestId('sign-in')).toHaveText('Sign in again')
      await expect(codex).toContainText('Codex account · Sign-in expired.')
      await expect(codex.getByTestId('sign-in')).toHaveText('Sign in again')
      await expect(page.getByTestId('setup')).toHaveCount(0)
      await shot('04-this-mac-rows')
      await codex.getByTestId('sign-in').click()
      await expect(codex).toHaveCount(0, { timeout: 20_000 })
      await page.getByTestId('health-rest').click()
      await page.locator('[data-testid=check-group][data-group="Accounts"]').getByRole('button').first().click()
      await expect(page.locator('[data-testid=check][data-id="signin.codex"]')).toContainText('Codex account · Signed in.')
    } finally {
      await closeApp(app)
      rmSync(S, { recursive: true, force: true })
    }
  })
}

test("a run refused because Claude's sign-in ended stops the card with Sign in again and Carry on", async () => {
  const userData = mkdtempSync(join(tmpdir(), 'flow-app-signins-demo-'))
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ repos: ['/fixture/repo'] }))
  const app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root], cwd: root,
    env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '1' } as Record<string, string>
  })
  try {
    const page = await app.firstWindow()
    await page.setViewportSize({ width: 1100, height: 760 })
    await expect(page.getByTestId('tile').filter({ hasText: 'Export members as CSV' })).toBeVisible({ timeout: 20_000 })
    // The engine's stop (bin/flow stopped_view) over a demo change's status.
    await app.evaluate((_e, stopped) => {
      type F = { task: (n: string) => Promise<Record<string, unknown>>; __task?: F['task'] }
      const f = (globalThis as unknown as { __flowFixtures: F }).__flowFixtures
      f.__task ??= f.task.bind(f)
      const task = f.__task
      f.task = async (n: string) => {
        const s = await task(n)
        return n === 'members-csv' ? { ...s, next: { action: 'run', why: '', state: 'stopped', stopped } } : s
      }
    }, { command: 'run', why: 'signin_expired', tool: 'claude', error: 'Failed to authenticate: this login reached its time limit and cannot be renewed.', action: 'run' })
    await page.getByTestId('nav-build').click()
    await page.getByTestId('tile').filter({ hasText: 'Export members as CSV' }).locator('.tile-title').click()
    const next = page.getByTestId('next')
    await expect(next).toHaveAttribute('data-state', 'stopped')
    await expect(next.getByTestId('next-says')).toHaveText("Claude's sign-in expired. Sign in again, then Flow carries on.")
    await expect(next.getByTestId('primary')).toHaveText('Sign in again')
    await expect(next.getByTestId('next-secondary')).toHaveText('Carry on')
    for (const theme of ['light', 'dark'] as const) {
      await app.evaluate(({ nativeTheme }, t) => (nativeTheme.themeSource = t), theme)
      await page.emulateMedia({ colorScheme: theme })
      await page.waitForTimeout(200)
      await screenshot(page, join(shots, `${theme}-05-card-stop.png`))
    }
    // Demo data is not this Mac: the card says where to sign in rather than starting a sign-in.
    await next.getByTestId('primary').click()
    await expect(next.getByTestId('signin-again')).toHaveText(`Sign in to Claude in ${A_TERMINAL} (claude auth login), then carry on.`)
  } finally {
    await closeApp(app)
    rmSync(userData, { recursive: true, force: true })
  }
})
