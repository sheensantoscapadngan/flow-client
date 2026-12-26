// Remote access (design.md section 53): reaching machines from anywhere through one small server of the person's
// own. The Machines page offers it in one quiet line until it is set up, and then says that it is on, with the relay
// server's address, Check again and Remove. Set up remote access asks for the server's address, shows one line to
// paste there, asks "Is this your relay server?" with the words both sides show, and says what it does until it is on. With it
// on, Add a machine starts with a line too and goes on into the same checklist as ever, "Use its address instead" is
// the address box as it was, a machine added by its address has Use remote access, and Forget machine works for one
// that can't be reached. A copy of the app without remote access shows none of it.
//
// The app itself runs, against stand-ins: tests/helpers/fake-link for the program (this computer's side and the
// machine's), tests/helpers/fake-ssh for ssh, tests/helpers/fake-remote.mts for the machines. No network is used, no
// real host is reached, HOME and the app's own folder are throwaway ones, and what the app copies is recorded and not
// put on the clipboard. Views go to docs/ux/remote-access-*.png in light and dark.
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { spawn, type ChildProcess } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRequire } from 'node:module'
import { closeApp } from '../helpers/close-app.mts'
import { fakeRemote, standins } from '../helpers/fake-remote.mts'
import { linkStandIn, standInMachineBin } from '../helpers/link-standin.mts'
import { thisMachine } from '../helpers/os.mts'
import { screenshot } from '../helpers/screenshot.mts'
import { settle } from '../helpers/settle.mts'

const root = join(import.meta.dirname, '..', '..')
const shots = join(root, 'docs', 'ux')
const fakeSsh = join(root, 'tests', 'helpers', 'fake-ssh')
// The app's own check for internal names, through require: Playwright compiles TypeScript it requires.
const { engineWords } = createRequire(import.meta.url)('../../src/shared/display.ts') as typeof import('../../src/shared/display')

const RELAY = { hostname: 'relay-box', os: 'Debian 12', arch: 'x86_64', user: 'root', phrase: 'apple brave candy delta eagle', name: 'relay-box' }
const LAB = { hostname: 'lab-box', os: 'Ubuntu 24.04', arch: 'x86_64', user: 'tester', phrase: 'maple river stone cloud ember', name: 'lab-box' }
const LAB_HOST = 'tester@lab-box'
const OFFER = 'Reach your machines from anywhere, through a small relay server of your own.'
// The setup's first lines: the server it asks for is the relay, and the machines come after it.
const ABOUT = 'Remote access goes through a relay: one small server of your own with a public IP address. It only passes connections along. You add your machines after this.'
const LIFE = 'Works once, for 10 minutes'

interface World {
  app: ElectronApplication
  page: Page
  userData: string
  linkDir: string
  sshDir: string
  /** What the app copied, oldest first. */
  copied: () => Promise<string[]>
  /** The stand-in's script, replaced whole; it reads it again for every request. */
  script: (s: Record<string, unknown>) => void
  /** What the stand-in was asked, oldest first. */
  asked: () => string[]
  /** What ran on the machines, oldest first: `join`, `leave`, `update-apply`, `update-confirm`. */
  ran: () => string[]
}

const pasted: ChildProcess[] = []

async function launch(o: { link?: boolean } = {}): Promise<World> {
  // A short name: the program's control socket is under it, and a socket's path may only be so long.
  const userData = mkdtempSync(join(tmpdir(), 'flow-ra-'))
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ repos: ['/fixture/repo'] }))
  const home = join(userData, 'home')
  const sshDir = join(userData, 'ssh')
  const linkDir = join(userData, 'link')
  mkdirSync(join(home, '.config', 'flow'), { recursive: true })
  mkdirSync(sshDir, { recursive: true })
  writeFileSync(join(home, '.gitconfig'), '[user]\n\tname = Tess Tester\n\temail = tess@example.com\n')
  writeFileSync(join(home, '.config', 'flow', 'config.json'), '{}\n')
  chmodSync(join(fakeSsh, 'ssh'), 0o755)
  const standIn = o.link === false ? null : linkStandIn(join(userData, 'standin'))
  const app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root],
    cwd: root,
    env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '20', FLOW_APP_DEMO_MACHINES: '1',
      HOME: home, GIT_CONFIG_NOSYSTEM: '1', PATH: `${fakeSsh}:${process.env.PATH}`, FAKE_SSH_DIR: sshDir,
      FLOW_APP_SSH_CONTROL: join(userData, 'cm', '%h'), FLOW_APP_BUNDLE: join(standins, 'engine'), FLOW_APP_INHERIT_ENV: '1',
      FLOW_APP_SETUP_POLL_MS: '300', FLOW_APP_LINK_DIR: linkDir, ...(standIn?.env ?? { FLOW_APP_LINK: '' }) } as Record<string, string>
  })
  // What the app copies is recorded, so the person's own clipboard is left alone.
  await app.evaluate(({ clipboard }) => {
    const g = globalThis as { __copied?: string[] }
    g.__copied = []
    clipboard.writeText = async (text: string) => void g.__copied!.push(text)
  })
  const page = await app.firstWindow()
  page.on('pageerror', (e) => console.log('pageerror:', (e.stack ?? e.message).slice(0, 1500)))
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1280, 820))
  await page.setViewportSize({ width: 1280, height: 820 })
  await page.evaluate(() => localStorage.clear())
  mkdirSync(shots, { recursive: true })
  /** The stand-in's own notes of what it was asked and what ran on a machine (never a line's secret). */
  const logged = (): { who: string; op?: string; cmd?: string }[] => {
    try {
      return readFileSync(join(linkDir, 'fake', 'log.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as { who: string; op?: string; cmd?: string })
    } catch {
      return []
    }
  }
  return {
    app, page, userData, linkDir, sshDir,
    copied: () => app.evaluate(() => (globalThis as { __copied?: string[] }).__copied ?? []),
    script(s) {
      mkdirSync(join(linkDir, 'fake'), { recursive: true })
      writeFileSync(join(linkDir, 'fake', 'script.json.new'), JSON.stringify(s))
      renameSync(join(linkDir, 'fake', 'script.json.new'), join(linkDir, 'fake', 'script.json'))
    },
    asked: () => logged().filter((l) => l.who === 'run' && l.op).map((l) => l.op!),
    ran: () => logged().filter((l) => l.who === 'machine' && l.cmd).map((l) => l.cmd!)
  }
}

async function quit(w: World | undefined) {
  if (!w) return
  await closeApp(w.app)
  // Only the shells these tests started, each by its own handle.
  for (const p of pasted.splice(0)) if (p.exitCode === null && p.signalCode === null) p.kill('SIGKILL')
  rmSync(w.userData, { recursive: true, force: true })
}

/** The window in light and dark, as the person sees it. */
async function shot(w: World, name: string) {
  await w.page.mouse.move(5, 5)
  for (const theme of ['light', 'dark'] as const) {
    await w.app.evaluate(({ nativeTheme }, t) => (nativeTheme.themeSource = t), theme)
    await w.page.emulateMedia({ colorScheme: theme })
    await w.page.waitForFunction((dark) => matchMedia('(prefers-color-scheme: dark)').matches === dark, theme === 'dark')
    await settle(w.page)
    await screenshot(w.page, join(shots, `remote-access-${name}-${theme}.png`))
  }
  await w.app.evaluate(({ nativeTheme }) => (nativeTheme.themeSource = 'light'))
  await w.page.emulateMedia({ colorScheme: 'light' })
}

/**
 * Nothing the person reads here is an internal name: the Machines page and whatever is open over it, without the
 * line to paste (code), which is the one technical text, and with tooltips and labels.
 */
async function plain(page: Page) {
  const text = await page.evaluate(() => {
    const parts: string[] = []
    for (const el of document.querySelectorAll('[data-testid=machine], .overlay')) {
      const copy = el.cloneNode(true) as HTMLElement
      copy.querySelectorAll('code, pre, kbd, script, style').forEach((n) => n.remove())
      parts.push(...[...copy.querySelectorAll('[title], [aria-label]')].map((n) => `${n.getAttribute('title') ?? ''}\n${n.getAttribute('aria-label') ?? ''}`))
      copy.querySelectorAll('div, p, li, span, button, td, th, h1, h2, h3, h4, label').forEach((n) => n.append(' '))
      parts.push(copy.textContent ?? '')
    }
    return parts.join('\n')
  })
  expect(text).not.toMatch(/connector|iroh|ticket|token|proxycommand|socket|flow-link|FLOW1-|device id|\.sock|\.json/i)
  expect(engineWords(text)).toEqual([])
  expect(text).not.toContain('!')
}

/** Someone pastes `line` into a terminal on a machine whose home folder is `home`. What it printed, as it comes. */
function paste(w: World, line: string, home: string) {
  mkdirSync(home, { recursive: true })
  const said = { text: '' }
  const p = spawn('/bin/sh', ['-c', line], { env: { HOME: home, PATH: `${standInMachineBin}:${process.env.PATH}`, FAKE_LINK_DIR: w.linkDir, TMPDIR: process.env.TMPDIR ?? '/tmp' } })
  p.stdout.on('data', (d) => (said.text += String(d)))
  p.stderr.on('data', (d) => (said.text += String(d)))
  pasted.push(p)
  return said
}

/**
 * A stand-in machine that also has what remote access needs there: sudo without a password, and Node last in its
 * PATH, which the stand-in for the program runs on (a link of its own, so nothing else of this computer's is there).
 */
function machine(w: World, host: string, kind: 'bare' | 'ready' = 'ready') {
  const m = fakeRemote(w.userData, w.sshDir, host, kind)
  const node = join(w.userData, 'node-bin')
  if (!existsSync(node)) {
    mkdirSync(node)
    symlinkSync(process.execPath, join(node, 'node'))
  }
  const file = join(w.sshDir, `env-${host}`)
  const lines = readFileSync(file, 'utf8').split('\n').map((l) => (l.startsWith('PATH=') ? `PATH=${standInMachineBin}:${l.slice(5)}:${node}` : l))
  writeFileSync(file, [...lines, `FAKE_LINK_DIR=${w.linkDir}`].join('\n'))
  return m
}

const machines = (page: Page) => page.getByTestId('nav-machine').click()
const row = (page: Page, id: string) => page.locator(`[data-testid="machine-row"][data-machine="${id}"]`)
const setup = (page: Page) => page.getByTestId('remote-access-dialog')
const part = (page: Page) => page.getByTestId('remote-access')
const adding = (page: Page) => page.getByTestId('machine-setup')
const menu = async (page: Page, item: string) => {
  await page.getByTestId('page-header').getByTestId('more').click()
  await page.getByTestId(item).click()
}

// ---------------------------------------------------------------------------------------------------------------

test.describe('a copy of the app without remote access', () => {
  let w: World
  test.beforeAll(async () => {
    w = await launch({ link: false })
  })
  test.afterAll(() => quit(w))

  test('shows nothing of it: no offer, no part, and Add a machine asks for an address as ever', async () => {
    const { page } = w
    await machines(page)
    await expect(page.getByTestId('machine-row')).toHaveCount(4)
    await expect(page.getByTestId('connections-group')).toBeVisible()
    await expect(page.getByTestId('remote-access-offer')).toHaveCount(0)
    await expect(page.getByTestId('remote-access')).toHaveCount(0)
    await expect(page.getByTestId('machine')).not.toContainText(/remote access/i)
    await expect(page.getByTestId('machine-link-line')).toHaveCount(0)
    await page.getByTestId('machine-add').click()
    await expect(adding(page).getByTestId('machine-host')).toBeFocused()
    await expect(adding(page).getByTestId('machine-line')).toHaveCount(0)
    await expect(adding(page).getByTestId('machine-by-address')).toHaveCount(0)
    await page.keyboard.press('Escape')
    // A machine's own page has no word of it either, and no Use remote access.
    await row(page, 'mini').getByTestId('machine-name').click()
    await page.getByTestId('page-header').getByTestId('more').click()
    await expect(page.getByTestId('machine-forget')).toBeVisible()
    await expect(page.getByTestId('machine-move')).toHaveCount(0)
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('machine-link')).toHaveCount(0)
  })
})

test.describe('the first approval, before there is a line', () => {
  let w: World
  test.beforeAll(async () => {
    w = await launch()
  })
  test.afterAll(() => quit(w))

  test('saying no to it is the person’s own choice; an approval that can’t be asked for is a failure with Details', async () => {
    const { page } = w
    await machines(page)
    const dialog = setup(page)
    const note = dialog.getByTestId('join-note')
    w.script({ init: { fail: 'sign-cancelled: the approval was cancelled' } })
    await page.getByTestId('remote-access-setup').click()
    await dialog.getByTestId('relay-address').fill('203.0.113.5')
    await dialog.getByTestId('remote-access-continue').click()
    await expect(note).toHaveAttribute('data-kind', 'own')
    await expect(note.getByTestId('join-note-words')).toHaveText("You didn't approve it, so nothing changed.")
    await expect(note.getByTestId('join-details')).toHaveCount(0)
    await expect(dialog.getByTestId('join-line')).toHaveCount(0)
    await expect(dialog.getByTestId('relay-address')).toHaveValue('203.0.113.5')
    await expect(dialog.getByTestId('remote-access-continue')).toHaveText('Try again')
    // Nothing was started: there is no remote access to run yet.
    expect(w.asked()).toEqual([])
    // Words that only sound like it are not it: that is a failure, with what the program said under Details.
    w.script({ init: { fail: 'the download was cancelled' } })
    await dialog.getByTestId('remote-access-continue').click()
    await expect(note).toHaveAttribute('data-kind', 'failed')
    await expect(note.getByTestId('join-note-words')).toHaveText(`Flow couldn't set up remote access on ${thisMachine}.`)
    await note.getByTestId('join-details').click()
    await expect(note.getByTestId('join-details-text')).toHaveText('flow-link: the download was cancelled')
    // Then it works: the same click makes the line.
    w.script({})
    await dialog.getByTestId('remote-access-continue').click()
    await expect(dialog.getByTestId('join-line')).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)
  })
})

test.describe('setting up remote access', () => {
  let w: World
  let page: Page
  test.beforeAll(async () => {
    w = await launch()
    page = w.page
    await machines(page)
  })
  test.afterAll(() => quit(w))

  const dialog = () => setup(page)
  const note = () => dialog().getByTestId('join-note')
  /** The dialog on its line, for the address typed. */
  async function toLine(address = '203.0.113.5') {
    await dialog().getByTestId('relay-address').fill(address)
    await dialog().getByTestId('remote-access-continue').click()
    await expect(dialog().getByTestId('join-line')).toBeVisible()
  }

  test('not set up: the Machines page is as it was, with one quiet line that offers it', async () => {
    await expect(page.getByTestId('machine-row')).toHaveCount(4)
    const offer = page.getByTestId('remote-access-offer')
    await expect(offer).toHaveText(`${OFFER}Set up remote access`)
    await expect(offer.getByTestId('remote-access-setup')).toHaveText('Set up remote access')
    // An offer, not a banner: plain small text after the list, with no box, mark or colour of its own.
    expect(await offer.evaluate((el) => {
      const s = getComputedStyle(el)
      return [s.borderTopWidth, s.backgroundColor, el.querySelectorAll('svg, img').length]
    })).toEqual(['0px', 'rgba(0, 0, 0, 0)', 0])
    await expect(page.getByTestId('remote-access')).toHaveCount(0)
    await expect(page.getByTestId('machine-link-line')).toHaveCount(0)
    // Nothing was started or asked for it, and nothing was written.
    expect(w.asked()).toEqual([])
    // Add a machine is exactly as it was: its address.
    await page.getByTestId('machine-add').click()
    await expect(adding(page).locator('h1')).toHaveText('Add a machine')
    await expect(adding(page).getByTestId('machine-host')).toBeFocused()
    await expect(adding(page).getByTestId('machine-line')).toHaveCount(0)
    await expect(adding(page).getByTestId('machine-by-address')).toHaveCount(0)
    await page.keyboard.press('Escape')
    await expect(adding(page)).toHaveCount(0)
    await plain(page)
    await shot(w, 'offer')
  })

  test('the dialog asks for the server’s address, and says what an address is when it gets something else', async () => {
    await page.getByTestId('remote-access-setup').click()
    await expect(dialog().getByRole('heading')).toHaveText('Set up remote access')
    await expect(dialog().getByTestId('remote-access-about')).toHaveText(ABOUT)
    await expect(dialog().getByTestId('join-step-label')).toHaveText(["The relay server's IP address", 'Paste this on the relay server'])
    await expect(dialog().getByTestId('relay-address')).toBeFocused()
    await shot(w, 'setup-address')
    // A name is not an address: said at once, what was typed stays, selected to fix.
    await dialog().getByTestId('relay-address').fill('relay.example.com')
    await page.keyboard.press('Enter')
    await expect(note().getByTestId('join-note-words')).toHaveText("Enter the relay server's public IPv4 address, like 203.0.113.5.")
    await expect(dialog().getByTestId('relay-address')).toHaveValue('relay.example.com')
    await expect(dialog().getByTestId('remote-access-continue')).toHaveText('Try again')
    // An address only its own network reaches can't be a relay's.
    await dialog().getByTestId('relay-address').fill('10.0.0.5')
    await dialog().getByTestId('remote-access-continue').click()
    await expect(note().getByTestId('join-note-words')).toHaveText("10.0.0.5 is a private address, which works only on its own network. Enter the relay server's public address.")
    await expect(dialog().getByTestId('relay-address')).toHaveValue('10.0.0.5')
    await expect(dialog().getByTestId('join-line')).toHaveCount(0)
    await plain(page)
    await shot(w, 'setup-wrong-address')
    // Nothing was asked of the program for either.
    expect(w.asked().filter((op) => op === 'join-open')).toEqual([])
    await page.keyboard.press('Escape')
    await expect(dialog()).toHaveCount(0)
  })

  test('the line: one line with Copy, how long it works, and a new one when it ran out', async () => {
    w.script({ join: { ttl: 4 }, delayMs: { 'join-open': 1500 } })
    await page.getByTestId('remote-access-setup').click()
    // The address typed before is there again.
    await expect(dialog().getByTestId('relay-address')).toHaveValue('10.0.0.5')
    await dialog().getByTestId('relay-address').fill('203.0.113.5')
    await dialog().getByTestId('remote-access-continue').click()
    // At once: the dialog is on its line, which is being made.
    await expect(dialog().getByTestId('join-line-wait')).toContainText('Making the line…', { timeout: 1000 })
    await expect(dialog().getByTestId('relay-address')).toHaveCount(0)
    await expect(dialog().getByTestId('join-line')).toBeVisible()
    const line = dialog().getByTestId('join-line')
    // One line, cut short where its box ends, never wrapped and never a field; all of it is copied.
    expect(await line.evaluate((el) => [el.tagName, getComputedStyle(el).whiteSpace, el.scrollWidth > el.clientWidth, el.getBoundingClientRect().height < 40]))
      .toEqual(['CODE', 'nowrap', true, true])
    await expect(dialog().locator('input, textarea')).toHaveCount(0)
    const text = (await line.textContent())!
    await dialog().getByTestId('join-copy').click()
    await expect(dialog().getByTestId('join-copy')).toHaveText('Copied')
    expect(await w.copied()).toEqual([text])
    await expect(dialog().getByTestId('join-life')).toHaveText(`${LIFE} · under a minute left`)
    await expect(dialog().getByTestId('join-wait')).toContainText('Waiting for the server to run the line…')
    // It ran out: said in plain words, with the way to a new one.
    await expect(note()).toHaveAttribute('data-kind', 'expired', { timeout: 20_000 })
    await expect(note().getByTestId('join-note-words')).toHaveText('The line is no longer valid. Start again to get a new one.')
    await expect(dialog().getByTestId('join-line')).toHaveCount(0)
    await expect(dialog().getByTestId('relay-address')).toHaveValue('203.0.113.5')
    await plain(page)
    await shot(w, 'setup-expired')
    w.script({})
    await dialog().getByTestId('remote-access-continue').click()
    await expect(dialog().getByTestId('join-line')).toBeVisible()
    expect(await dialog().getByTestId('join-line').textContent()).not.toBe(text)
    await expect(dialog().getByTestId('join-life')).toHaveText(`${LIFE} · 10 min left`)
    await expect(dialog().getByTestId('join-copy')).toHaveText('Copy')
    await plain(page)
    await shot(w, 'setup-line')
    // Cancel: the line stops working.
    await dialog().getByTestId('remote-access-cancel').click()
    await expect(dialog()).toHaveCount(0)
    await expect(page.getByTestId('remote-access-offer-words')).toHaveText(OFFER)
    await expect.poll(() => w.asked().filter((op) => op === 'join-cancel').length).toBeGreaterThan(0)
  })

  test('“Not mine”: the server is not added, the line stops working, and Try again makes a new one', async () => {
    w.script({ join: { candidateAfterMs: 0, candidate: RELAY } })
    await page.getByTestId('remote-access-setup').click()
    await toLine()
    const first = (await dialog().getByTestId('join-line').textContent())!
    const yours = dialog().getByTestId('join-candidate')
    await expect(yours.getByTestId('join-question')).toHaveText('Is this your relay server?')
    await expect(yours.getByTestId('join-system')).toHaveText('relay-box · Debian 12 · x86_64')
    await expect(yours.getByTestId('join-phrase')).toHaveText('apple brave candy delta eagle')
    await expect(yours.getByTestId('join-phrase-check')).toHaveText('The server shows these words in its terminal. Check that they are the same.')
    await expect(yours.getByTestId('join-yes')).toHaveText('Use it')
    await yours.getByTestId('join-no').click()
    await expect(note()).toHaveAttribute('data-kind', 'own')
    await expect(note().getByTestId('join-note-words')).toHaveText('That server was not added. The line no longer works.')
    await expect(dialog().getByTestId('join-candidate')).toHaveCount(0)
    await expect(dialog().getByTestId('remote-access-continue')).toHaveText('Try again')
    await plain(page)
    await shot(w, 'setup-not-mine')
    w.script({})
    await dialog().getByTestId('remote-access-continue').click()
    await expect(dialog().getByTestId('join-line')).toBeVisible()
    expect(await dialog().getByTestId('join-line').textContent()).not.toBe(first)
    await page.keyboard.press('Escape')
    await expect(dialog()).toHaveCount(0)
  })

  test('saying no to the approval is the person’s own choice, said plainly and not as an error', async () => {
    w.script({ join: { candidateAfterMs: 0, candidate: RELAY, sign: 'sign-cancelled', signMs: 4000 } })
    await page.getByTestId('remote-access-setup').click()
    await toLine()
    await dialog().getByTestId('join-yes').click()
    // At once: it waits for the person's approval, with a clock, and can be closed but no longer cancelled.
    await expect(dialog().getByTestId('join-progress')).toContainText(`Waiting for you to approve it on ${thisMachine}…`, { timeout: 1000 })
    await expect(dialog().getByTestId('join-candidate')).toHaveCount(0)
    await expect(dialog().getByTestId('remote-access-cancel')).toHaveText('Close')
    await plain(page)
    await shot(w, 'setup-approval')
    await expect(note()).toHaveAttribute('data-kind', 'own', { timeout: 20_000 })
    await expect(note().getByTestId('join-note-words')).toHaveText("You didn't approve it, so nothing changed.")
    await expect(note().getByTestId('join-details')).toHaveCount(0)
    await expect(dialog().getByTestId('remote-access-continue')).toHaveText('Try again')
    await plain(page)
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('remote-access-offer-words')).toHaveText(OFFER)
  })

  test('a relay that does not start says so, with what the server said only under Details', async () => {
    w.script({ join: { candidateAfterMs: 0, candidate: RELAY, installMs: 4000, fail: 'the relay did not start: port 443 is in use' } })
    await page.getByTestId('remote-access-setup').click()
    await toLine()
    await dialog().getByTestId('join-yes').click()
    // Starting the relay is shown as progress, with a clock: never a hang.
    await expect(dialog().getByTestId('join-progress')).toContainText('Starting the relay on the server. This can take a few minutes…', { timeout: 10_000 })
    await expect(dialog().locator('[data-testid=join-step][data-done=true]')).toHaveCount(2)
    await plain(page)
    await shot(w, 'setup-starting')
    await expect(note()).toHaveAttribute('data-kind', 'failed', { timeout: 20_000 })
    await expect(note().getByTestId('join-note-words')).toHaveText("Remote access couldn't be set up on the server. Try again with a new line.")
    await expect(dialog()).not.toContainText('port 443')
    await plain(page)
    await note().getByTestId('join-details').click()
    await expect(note().getByTestId('join-details-text')).toHaveText('the relay did not start: port 443 is in use')
    await shot(w, 'setup-failed')
    await expect(dialog().getByTestId('remote-access-continue')).toHaveText('Try again')
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('remote-access-offer-words')).toHaveText(OFFER)
    await expect(page.getByTestId('remote-access')).toHaveCount(0)
  })

  test('closed midway and opened again: the setup goes on by itself, and the dialog shows where it stands', async () => {
    test.setTimeout(120_000)
    w.script({ join: { candidateAfterMs: 0, candidate: RELAY, signMs: 1500, installMs: 6000 } })
    await page.getByTestId('remote-access-setup').click()
    await toLine()
    await dialog().getByTestId('join-yes').click()
    await expect(dialog().getByTestId('join-progress')).toBeVisible()
    // Closing no longer cancels it: the Machines page says what it does, in the same words.
    await dialog().getByTestId('remote-access-cancel').click()
    await expect(dialog()).toHaveCount(0)
    await expect(page.getByTestId('remote-access-offer-words')).toHaveText(/Waiting for you to approve it|Starting the relay on the server/)
    await expect(page.getByTestId('remote-access-offer-words')).toHaveText('Starting the relay on the server. This can take a few minutes…', { timeout: 10_000 })
    await page.getByTestId('remote-access-setup').click()
    await expect(dialog().getByTestId('join-progress')).toContainText('Starting the relay on the server. This can take a few minutes…')
    await expect(dialog().getByTestId('relay-address')).toHaveCount(0)
    await expect(dialog().getByTestId('remote-access-on')).toHaveText('Remote access is on. It starts again by itself.', { timeout: 30_000 })
    await expect(dialog().getByTestId('remote-access-done')).toHaveText('Done')
    await page.keyboard.press('Enter')
    await expect(dialog()).toHaveCount(0)
    await expect(page.getByTestId('remote-access-offer')).toHaveCount(0)
    await expect(part(page).getByTestId('remote-access-words')).toHaveText('Connected', { timeout: 20_000 })
  })
})

test.describe('with remote access', () => {
  let w: World
  let page: Page
  test.beforeAll(async () => {
    w = await launch()
    page = w.page
    await machines(page)
  })
  test.afterAll(() => quit(w))

  const state = () => part(page).getByTestId('remote-access-state')
  const link = (id: string) => row(page, id).getByTestId('machine-link-line')
  const open = (id: string) => row(page, id).getByTestId('machine-name').click()
  const back = () => page.getByTestId('back').click()

  test('setting it up: the address, the line pasted on the server, “Is this your relay server?”, and it is on', async () => {
    test.setTimeout(120_000)
    w.script({ join: { candidate: RELAY, signMs: 600, installMs: 1500 } })
    await page.getByTestId('remote-access-setup').click()
    const dialog = setup(page)
    await dialog.getByTestId('relay-address').fill('203.0.113.5')
    await page.keyboard.press('Enter')
    await expect(dialog.getByTestId('join-line')).toBeVisible()
    await expect(dialog.getByTestId('relay-address-shown')).toHaveText('203.0.113.5')
    await expect(dialog.getByTestId('join-life')).toHaveText(`${LIFE} · 10 min left`)
    await expect(dialog.getByTestId('join-wait')).toContainText('Waiting for the server to run the line…')
    // The person copies the line and pastes it into a terminal on the server.
    await dialog.getByTestId('join-copy').click()
    const [line] = await w.copied()
    expect(line).toBe(await dialog.getByTestId('join-line').textContent())
    const server = paste(w, line, join(w.userData, 'relay-box'))
    const yours = dialog.getByTestId('join-candidate')
    await expect(yours.getByTestId('join-question')).toHaveText('Is this your relay server?', { timeout: 20_000 })
    await expect(yours.getByTestId('join-system')).toHaveText('relay-box · Debian 12 · x86_64')
    await expect(yours.getByTestId('join-phrase')).toHaveText(RELAY.phrase)
    // The server's terminal shows the same words.
    await expect.poll(() => server.text).toContain(RELAY.phrase)
    await expect(dialog.getByTestId('join-line')).toBeVisible()
    await plain(page)
    await shot(w, 'setup-yours')
    // Enter is "Use it"; what follows is progress in the state's own words, then that it is on.
    await page.keyboard.press('Enter')
    await expect(dialog.getByTestId('join-progress')).toBeVisible()
    await expect(dialog.getByTestId('remote-access-on')).toHaveText('Remote access is on. It starts again by itself.', { timeout: 30_000 })
    await expect(dialog.locator('[data-testid=join-step][data-done=true]')).toHaveCount(2)
    await expect(dialog.getByTestId('remote-access-done')).toHaveText('Done')
    await plain(page)
    await shot(w, 'setup-on')
    await page.keyboard.press('Enter')
    await expect(dialog).toHaveCount(0)
    // The Machines page: on, the relay server's address, how it stands, Check again and Remove. No offer any more.
    await expect(page.getByTestId('remote-access-offer')).toHaveCount(0)
    await expect(part(page).locator('h2')).toHaveText('Remote access')
    await expect(state()).toHaveText('On · Relay server 203.0.113.5 · ConnectedCheck againRemove', { timeout: 20_000 })
    await expect(state()).toHaveAttribute('data-tone', 'ready')
    // The machines that were there are as they were: none of them is on remote access.
    await expect(page.getByTestId('machine-row')).toHaveCount(4)
    await expect(page.getByTestId('machine-link-line')).toHaveCount(0)
    await part(page).getByTestId('remote-access-check').click()
    await expect(part(page).getByTestId('remote-access-words')).toHaveText('Connected')
    expect(w.asked()).toContain('sync')
    await plain(page)
  })

  test('Add a machine starts with a line, shows the machine that ran it, and goes on into the same checklist', async () => {
    test.setTimeout(120_000)
    const lab = machine(w, LAB_HOST)
    w.script({ join: { candidate: LAB, signMs: 600, installMs: 1500 } })
    await page.getByTestId('machine-add').click()
    const dialog = adding(page)
    await expect(dialog.locator('h1')).toHaveText('Add a machine')
    await expect(dialog.getByTestId('join-step-label')).toHaveText(['Paste this on it', "Check that it's yours"])
    await expect(dialog.getByTestId('machine-host')).toHaveCount(0)
    await expect(dialog.getByTestId('join-line')).toBeVisible()
    // As wide as Set up remote access, and none of the address's own guide.
    await expect.poll(() => dialog.evaluate((el) => Math.round(el.getBoundingClientRect().width))).toBe(560)
    await expect(dialog.getByTestId('machine-guide')).toHaveCount(0)
    await expect(dialog.getByTestId('join-life')).toHaveText(`${LIFE} · 10 min left`)
    await expect(dialog.getByTestId('join-wait')).toContainText('Waiting for the machine to run the line…')
    await expect(dialog.getByTestId('machine-line-next')).toHaveText("Then Flow installs what's missing and takes you through each sign-in.")
    await expect(dialog.getByTestId('machine-by-address')).toHaveText('Use its address instead')
    await plain(page)
    await shot(w, 'add-line')
    await dialog.getByTestId('join-copy').click()
    const line = (await w.copied()).at(-1)!
    expect(line).toBe(await dialog.getByTestId('join-line').textContent())
    const there = paste(w, line, lab.home)
    const yours = dialog.getByTestId('join-candidate')
    await expect(yours.getByTestId('join-question')).toHaveText('lab-box wants to join', { timeout: 20_000 })
    await expect(yours.getByTestId('join-system')).toHaveText('Ubuntu 24.04 · x86_64')
    await expect(yours.getByTestId('join-phrase')).toHaveText(LAB.phrase)
    await expect(yours.getByTestId('join-phrase-check')).toHaveText('The machine shows these words in its terminal. Check that they are the same.')
    await expect(yours.getByTestId('join-yes')).toHaveText('Add it')
    await expect(yours.getByTestId('join-no')).toHaveText('Not mine')
    await expect.poll(() => there.text).toContain(LAB.phrase)
    await plain(page)
    await shot(w, 'add-yours')
    await page.keyboard.press('Enter')
    await expect(dialog.getByTestId('join-progress')).toBeVisible()
    await expect(dialog.getByTestId('machine-by-address')).toHaveCount(0)
    // Added: straight on into the checklist every machine has, for the name it joined under.
    await expect(dialog.locator('h1')).toHaveText(`Set up ${LAB_HOST}`, { timeout: 30_000 })
    await expect(dialog.getByTestId('machine-line')).toHaveCount(0)
    await expect(dialog.getByTestId('machine-host')).toHaveCount(0)
    await expect(dialog.getByTestId('machine-setup-steps')).toBeVisible({ timeout: 30_000 })
    await expect(dialog.getByTestId('setup-ready')).toContainText(`${LAB_HOST} is ready`, { timeout: 30_000 })
    await plain(page)
    await shot(w, 'add-checklist')
    await dialog.getByTestId('setup-finish').click()
    await expect(dialog).toHaveCount(0)
    // It is one of the machines now, and its row says quietly how it is reached.
    await expect(row(page, LAB_HOST)).toBeVisible()
    await expect(link(LAB_HOST)).toHaveText('Reached through remote access')
    await expect(link(LAB_HOST)).toHaveAttribute('data-tone', 'quiet')
    await expect(page.getByTestId('machine-link-line')).toHaveCount(1)
    await expect(part(page).getByTestId('remote-access-machine')).toHaveCount(0)
    // Its ssh went through remote access, never straight to it.
    const calls = readFileSync(join(w.sshDir, 'calls.log'), 'utf8').split('\n').filter((l) => l.includes(LAB_HOST))
    expect(calls.length).toBeGreaterThan(0)
    expect(calls.filter((l) => !l.includes('ProxyCommand=') && !l.includes(' -O '))).toEqual([])
    await plain(page)
    await shot(w, 'machines-on')
    // Its own page says the same, in its checks, and has no Use remote access.
    await open(LAB_HOST)
    await expect(page.getByTestId('machine-link-words')).toHaveText('Reached through remote access')
    await page.getByTestId('page-header').getByTestId('more').click()
    await expect(page.getByTestId('machine-forget')).toBeVisible()
    await expect(page.getByTestId('machine-move')).toHaveCount(0)
    await page.keyboard.press('Escape')
    await back()
  })

  test('a machine added and never set up is named on the Machines page, with Set up and Forget', async () => {
    test.setTimeout(120_000)
    w.script({ join: { candidateAfterMs: 0, candidate: { ...LAB, hostname: 'lab-3', name: 'lab-3' }, installMs: 3000 } })
    await page.getByTestId('machine-add').click()
    await adding(page).getByTestId('join-yes').click()
    await expect(adding(page).getByTestId('join-progress')).toBeVisible()
    // Closed while it is being added: that goes on, and the page says so.
    await expect(adding(page).getByTestId('machine-setup-close')).toHaveText('Close')
    await adding(page).getByTestId('machine-setup-close').click()
    await expect(adding(page)).toHaveCount(0)
    await expect(part(page).getByTestId('remote-access-joining')).toContainText('Setting up remote access on the machine…')
    const waiting = part(page).getByTestId('remote-access-machine')
    await expect(waiting.getByTestId('remote-access-machine-words')).toHaveText("tester@lab-3 was added to remote access, but isn't set up yet.", { timeout: 20_000 })
    await expect(part(page).getByTestId('remote-access-joining')).toHaveCount(0)
    await expect(waiting.getByTestId('remote-access-machine-setup')).toHaveText('Set up')
    await plain(page)
    await shot(w, 'not-set-up')
    // Forget asks first, then takes it off remote access.
    await waiting.getByTestId('remote-access-machine-forget').click()
    const confirm = page.getByTestId('remote-access-forget-confirm')
    await expect(confirm).toContainText('Forget tester@lab-3?')
    await expect(confirm).toContainText('It leaves remote access. To add it again, paste a new line on it.')
    await page.getByTestId('remote-access-forget-confirm-ok').click()
    await expect(part(page).getByTestId('remote-access-machine')).toHaveCount(0, { timeout: 20_000 })
    await expect(state()).toContainText('Connected')
    // Set up opens the checklist every machine has, and the machine joins the list.
    machine(w, 'tester@lab-4')
    w.script({ join: { candidateAfterMs: 0, candidate: { ...LAB, hostname: 'lab-4', name: 'lab-4' }, installMs: 3000 } })
    await page.getByTestId('machine-add').click()
    await adding(page).getByTestId('join-yes').click()
    await expect(adding(page).getByTestId('join-progress')).toBeVisible()
    await adding(page).getByTestId('machine-setup-close').click()
    await expect(waiting.getByTestId('remote-access-machine-words')).toHaveText("tester@lab-4 was added to remote access, but isn't set up yet.", { timeout: 20_000 })
    await waiting.getByTestId('remote-access-machine-setup').click()
    await expect(adding(page).locator('h1')).toHaveText('Set up tester@lab-4')
    await expect(adding(page).getByTestId('machine-line')).toHaveCount(0)
    await expect(adding(page).getByTestId('setup-ready')).toContainText('tester@lab-4 is ready', { timeout: 30_000 })
    await adding(page).getByTestId('setup-finish').click()
    await expect(row(page, 'tester@lab-4')).toBeVisible()
    await expect(link('tester@lab-4')).toHaveText('Reached through remote access')
    await expect(part(page).getByTestId('remote-access-machine')).toHaveCount(0)
    // Forgotten again, from its own page: the list is as it was.
    await open('tester@lab-4')
    await menu(page, 'machine-forget')
    await page.getByTestId('forget-confirm-ok').click()
    await expect(row(page, 'tester@lab-4')).toHaveCount(0, { timeout: 30_000 })
    await expect(page.getByTestId('machine-row')).toHaveCount(5)
    w.script({})
  })

  test('“Use its address instead” is the address box as it was, and the line stops working', async () => {
    test.setTimeout(120_000)
    machine(w, 'lab-2')
    const cancels = w.asked().filter((op) => op === 'join-cancel').length
    await page.getByTestId('machine-add').click()
    const dialog = adding(page)
    await expect(dialog.getByTestId('join-line')).toBeVisible()
    await dialog.getByTestId('machine-by-address').click()
    await expect(dialog.getByTestId('machine-line')).toHaveCount(0)
    await expect(dialog.getByTestId('machine-by-address')).toHaveCount(0)
    await expect(dialog.locator('h1')).toHaveText('Add a machine')
    await expect(dialog.locator('label[for=machine-host]')).toHaveText('Address')
    await expect(dialog.getByTestId('machine-host')).toBeFocused()
    await expect(dialog.getByTestId('machine-host')).toHaveAttribute('placeholder', '10.0.0.5')
    await expect(dialog.getByTestId('machine-host-help')).toContainText('Its IP address, or the name you use with SSH.')
    await expect(dialog.getByTestId('machine-guide')).toBeVisible()
    await expect.poll(() => dialog.evaluate((el) => Math.round(el.getBoundingClientRect().width))).toBe(460)
    await expect(dialog.getByTestId('machine-connect')).toHaveText(/Connect/)
    await expect.poll(() => w.asked().filter((op) => op === 'join-cancel').length).toBeGreaterThan(cancels)
    await dialog.getByTestId('machine-host').fill('lab-2')
    await page.keyboard.press('Enter')
    await expect(dialog.locator('h1')).toHaveText('Set up lab-2', { timeout: 30_000 })
    await expect(dialog.getByTestId('setup-ready')).toContainText('lab-2 is ready', { timeout: 30_000 })
    await dialog.getByTestId('setup-finish').click()
    await expect(dialog).toHaveCount(0)
    // Reached by its address, as before: no word of remote access on its row.
    await expect(row(page, 'lab-2')).toBeVisible()
    await expect(link('lab-2')).toHaveCount(0)
    const calls = readFileSync(join(w.sshDir, 'calls.log'), 'utf8').split('\n').filter((l) => / lab-2( |$)/.test(l))
    expect(calls.length).toBeGreaterThan(0)
    expect(calls.filter((l) => l.includes('ProxyCommand='))).toEqual([])
  })

  test('Use remote access on a machine added by its address: a move that fails leaves it as it was', async () => {
    test.setTimeout(120_000)
    w.script({ join: { candidate: { ...LAB, hostname: 'lab-2', name: 'lab-2' }, fail: 'the machine did not answer in time', installMs: 2500 } })
    await open('lab-2')
    await expect(page.getByTestId('machine-link')).toHaveCount(0)
    await menu(page, 'machine-move')
    // One question first, with the one thing to know.
    const confirm = page.getByTestId('move-confirm')
    await expect(confirm).toContainText('Use remote access for lab-2?')
    await expect(confirm).toContainText('An open terminal on lab-2 will close.')
    await expect(page.getByTestId('move-confirm-ok')).toHaveText('Use remote access')
    await plain(page)
    await shot(w, 'move-confirm')
    await page.getByTestId('move-confirm-ok').click()
    // At once, on its page: what Flow does, in the state's words, with Cancel.
    const words = page.getByTestId('machine-link-words')
    await expect(words).toHaveText(/^(Checking lab-2…|Setting up remote access on lab-2…)$/, { timeout: 1000 })
    await expect(page.getByTestId('machine-link-cancel')).toHaveText('Cancel')
    await expect(words).toHaveText('Setting up remote access on lab-2…', { timeout: 20_000 })
    await plain(page)
    await shot(w, 'move-running')
    // It did not go through: why, what a program said under Details, and the machine is as it was.
    await expect(words).toHaveText("Remote access couldn't be set up on lab-2, so Flow changed nothing. Try again.", { timeout: 40_000 })
    await expect(page.getByTestId('machine-link')).toHaveAttribute('data-tone', 'problem')
    await expect(page.getByTestId('machine-detail')).not.toContainText('did not answer in time')
    await plain(page)
    await page.getByTestId('machine-link-details').click()
    await expect(page.getByTestId('machine-link-details-text')).toHaveText('the machine did not answer in time')
    await expect(page.getByTestId('machine-link-retry')).toHaveText('Try again')
    await expect(page.getByTestId('machine-link-dismiss')).toHaveText('Dismiss')
    await shot(w, 'move-failed')
    await back()
    await expect(link('lab-2')).toHaveText("Remote access couldn't be set up on lab-2, so Flow changed nothing. Try again.")
    await expect(row(page, 'lab-2').getByTestId('machine-status')).toHaveText('Ready')
    // Still reached by its address.
    expect(Object.keys((JSON.parse(readFileSync(join(w.linkDir, 'hosts.json'), 'utf8')) as { hosts: object }).hosts)).not.toContain('lab-2')
    // Dismiss clears it.
    await open('lab-2')
    await page.getByTestId('machine-link-dismiss').click()
    await expect(page.getByTestId('machine-link')).toHaveCount(0)
    await page.getByTestId('page-header').getByTestId('more').click()
    await expect(page.getByTestId('machine-move')).toBeVisible()
    await page.keyboard.press('Escape')
    await back()
    await expect(link('lab-2')).toHaveCount(0)
  })

  test('Use remote access on a machine added by its address: it moves, keeps its name, and says how it is reached', async () => {
    test.setTimeout(120_000)
    w.script({ join: { candidate: { ...LAB, hostname: 'lab-2', name: 'lab-2' }, installMs: 1500 } })
    await open('lab-2')
    await menu(page, 'machine-move')
    await page.getByTestId('move-confirm-ok').click()
    const words = page.getByTestId('machine-link-words')
    await expect(words).toHaveText(/^(Checking lab-2…|Setting up remote access on lab-2…)$/, { timeout: 1000 })
    await expect(words).toHaveText('lab-2 is now reached through remote access.', { timeout: 60_000 })
    await expect(page.getByTestId('machine-link-cancel')).toHaveCount(0)
    await expect(page.getByTestId('machine-detail')).toHaveAttribute('data-state', /ready|problem/)
    await plain(page)
    await shot(w, 'move-done')
    await page.getByTestId('page-header').getByTestId('more').click()
    await expect(page.getByTestId('machine-forget')).toBeVisible()
    await expect(page.getByTestId('machine-move')).toHaveCount(0)
    await page.keyboard.press('Escape')
    await back()
    await expect(row(page, 'lab-2')).toBeVisible()
    await expect(link('lab-2')).toHaveText('lab-2 is now reached through remote access.')
    expect(Object.keys((JSON.parse(readFileSync(join(w.linkDir, 'hosts.json'), 'utf8')) as { hosts: object }).hosts)).toContain('lab-2')
    w.script({})
  })

  test('a relay that can’t be reached, and a machine that can’t, say so where the machines are', async () => {
    w.script({ relay: { state: 'unreachable', detail: 'no answer from 203.0.113.5 in 10 s' }, hosts: { [LAB_HOST]: { state: 'unreachable', error: 'no route to the machine' } } })
    await part(page).getByTestId('remote-access-check').click()
    await expect(part(page).getByTestId('remote-access-words')).toHaveText("Flow can't reach the relay. Check that its server is on.", { timeout: 20_000 })
    await expect(state()).toHaveAttribute('data-tone', 'failed')
    await expect(state()).toContainText('On · Relay server 203.0.113.5')
    await expect(part(page)).not.toContainText('no answer from')
    await expect(link(LAB_HOST)).toHaveText(`Can't reach ${LAB_HOST} through the relay. Is it on and connected to the internet?`)
    await expect(link(LAB_HOST)).toHaveAttribute('data-tone', 'problem')
    await plain(page)
    await part(page).getByTestId('remote-access-details').click()
    await expect(part(page).getByTestId('remote-access-details-text')).toHaveText('no answer from 203.0.113.5 in 10 s')
    await shot(w, 'relay-unreachable')
    // Back again, with one machine that has not taken the newest list of who may reach it: its row says so, quietly.
    w.script({ hosts: { [LAB_HOST]: { serial: 'behind' } } })
    await part(page).getByTestId('remote-access-check').click()
    await expect(part(page).getByTestId('remote-access-words')).toHaveText('Connected', { timeout: 20_000 })
    await expect(state()).toHaveAttribute('data-tone', 'ready')
    await expect(link(LAB_HOST)).toHaveText(`${LAB_HOST} doesn't have the latest list of who may reach it yet. Flow sends it when the machine next answers.`)
    await expect(link(LAB_HOST)).toHaveAttribute('data-tone', 'quiet')
    await plain(page)
    w.script({})
    await part(page).getByTestId('remote-access-check').click()
    await expect(link(LAB_HOST)).toHaveText('Reached through remote access', { timeout: 20_000 })
  })

  test('an update of a machine’s own remote access is one quiet line on its row, and says so when it did not go through', async () => {
    test.setTimeout(150_000)
    // Flow updates it by itself: nothing to press, and its row says what became of it.
    w.script({ hosts: { [LAB_HOST]: { version: '0.0.9' } }, update: { host: LAB_HOST, version: '0.1.0' } })
    await expect(link(LAB_HOST)).toHaveText(`Remote access on ${LAB_HOST} is up to date.`, { timeout: 60_000 })
    await expect(link(LAB_HOST)).toHaveAttribute('data-tone', 'quiet')
    expect(w.ran()).toEqual(expect.arrayContaining(['update-apply', 'update-confirm']))
    // One that the machine refuses: said on its row and its page, with what the machine said only under Details.
    w.script({ hosts: { 'lab-2': { version: '0.0.9' } }, update: { host: 'lab-2', fail: 'the download does not match its checksum' } })
    const words = "Flow couldn't update remote access on lab-2. Nothing changed there."
    await expect(link('lab-2')).toHaveText(words, { timeout: 60_000 })
    await expect(link('lab-2')).toHaveAttribute('data-tone', 'problem')
    await expect(link(LAB_HOST)).toHaveText('Reached through remote access')
    await plain(page)
    await shot(w, 'update-failed')
    await open('lab-2')
    await expect(page.getByTestId('machine-link-words')).toHaveText(words)
    await expect(page.getByTestId('machine-detail')).not.toContainText('checksum')
    await page.getByTestId('machine-link-details').click()
    await expect(page.getByTestId('machine-link-details-text')).toContainText('the download does not match its checksum')
    await back()
    w.script({})
  })

  test('Remove with machines still on it: the click is taken, and the answer says what to do first', async () => {
    const remove = part(page).getByTestId('remote-access-remove')
    await expect(remove).toBeEnabled()
    await remove.click()
    const refused = part(page).getByTestId('remote-access-refused')
    await expect(refused.getByTestId('remote-access-refused-words')).toHaveText('Machines are still reached through remote access. Forget them first.', { timeout: 20_000 })
    await expect(page.getByTestId('remote-access-remove-confirm')).toHaveCount(0)
    await expect(state()).toContainText('On · Relay server 203.0.113.5 · Connected')
    await expect(link(LAB_HOST)).toHaveText('Reached through remote access')
    await plain(page)
    await shot(w, 'remove-refused')
    await refused.getByTestId('remote-access-dismiss').click()
    await expect(part(page).getByTestId('remote-access-refused')).toHaveCount(0)
  })

  test('Forget machine takes a machine off remote access, also one that can’t be reached', async () => {
    test.setTimeout(120_000)
    // One that answers: gone from the list, and nothing more to say.
    await open(LAB_HOST)
    await menu(page, 'machine-forget')
    await expect(page.getByTestId('forget-confirm')).toContainText(`Forget ${LAB_HOST}?`)
    w.script({ delayMs: { remove: 2000 } })
    await page.getByTestId('forget-confirm-ok').click()
    // While it runs, what Flow does, in the state's words.
    await expect(page.getByTestId('forget-progress')).toHaveText(`Removing ${LAB_HOST}…`)
    await expect(page.getByTestId('machine-row')).toHaveCount(5, { timeout: 30_000 })
    await expect(row(page, LAB_HOST)).toHaveCount(0)
    await expect(part(page).getByTestId('remote-access-unheard')).toHaveCount(0)
    await expect(part(page).getByTestId('remote-access-machine')).toHaveCount(0)
    expect(Object.keys((JSON.parse(readFileSync(join(w.linkDir, 'hosts.json'), 'utf8')) as { hosts: object }).hosts)).not.toContain(LAB_HOST)
    // One that can't be reached: removed all the same, and the page says what that means until it hears.
    // As a machine that went off is: the connection Flow had to it is gone, and no new one gets through.
    w.script({ hosts: { 'lab-2': { unreachable: true, state: 'unreachable', pipe: { code: 'machine-unreachable', error: 'no answer from the machine' } } } })
    writeFileSync(join(w.sshDir, 'down-lab-2'), '')
    await open('lab-2')
    await menu(page, 'machine-forget')
    await page.getByTestId('forget-confirm-ok').click()
    await expect(page.getByTestId('machine-row')).toHaveCount(4, { timeout: 30_000 })
    await expect(row(page, 'lab-2')).toHaveCount(0)
    await expect(part(page).getByTestId('remote-access-unheard'))
      .toHaveText(`lab-2 was removed while Flow couldn't reach it, so it hasn't heard yet. Until it does, it still lets ${thisMachine} in.`)
    await plain(page)
    await shot(w, 'forgot-unheard')
    // It answers again and is told: the line goes by itself.
    w.script({ heard: ['lab-2'] })
    await expect(part(page).getByTestId('remote-access-unheard')).toHaveCount(0, { timeout: 30_000 })
    rmSync(join(w.sshDir, 'down-lab-2'), { force: true })
    w.script({})
  })

  test('Remove, once no machine is on it: one question, then the Machines page is as before, with the offer', async () => {
    await part(page).getByTestId('remote-access-remove').click()
    const confirm = page.getByTestId('remote-access-remove-confirm')
    await expect(confirm).toContainText('Remove remote access?')
    await expect(confirm).toContainText('Flow takes its part off the relay server and stops using it. You can set remote access up again later.')
    await plain(page)
    await shot(w, 'remove-confirm')
    // Escape leaves it on.
    await page.keyboard.press('Escape')
    await expect(confirm).toHaveCount(0)
    await expect(state()).toContainText('Connected')
    await part(page).getByTestId('remote-access-remove').click()
    await page.getByTestId('remote-access-remove-confirm-ok').click()
    await expect(page.getByTestId('remote-access-offer-words')).toHaveText(OFFER, { timeout: 30_000 })
    await expect(page.getByTestId('remote-access')).toHaveCount(0)
    await expect(page.getByTestId('machine-row')).toHaveCount(4)
    await expect(page.getByTestId('machine-link-line')).toHaveCount(0)
    // Add a machine asks for an address again.
    await page.getByTestId('machine-add').click()
    await expect(adding(page).getByTestId('machine-host')).toBeFocused()
    await expect(adding(page).getByTestId('machine-line')).toHaveCount(0)
    await page.keyboard.press('Escape')
  })
})
