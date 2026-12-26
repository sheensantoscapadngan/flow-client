// Machines (design.md section 13): the sidebar's Machines with a badge for the machines that need a look; the Machines
// page, a row per machine with its status, what it runs (each card a link), its load and where its Flow stands (flow
// home keeps it on this Mac's), each opening the machine's own page (its problems, its Flow with Update now or Try now,
// Set up or Repair, Forget in ⋯, what runs there); Add a machine as This Mac's setup
// checklist for that machine, sign-ins there from the app; New card's "Runs on: Auto · …" with a menu of machines; the
// placed line; the machine chip on tiles and card heads (which opens the machine) and the boards' machine filter; and a
// card queued when nothing has room, with Cancel, that starts by itself when a slot frees up. Demo data:
// FLOW_APP_DEMO_MACHINES=1 (this Mac and three more, inference-2 running a change and a review), and "full" (every slot
// in use).
// The machines Set up reaches are stand-ins (tests/helpers/fake-remote.mts) behind the stand-in ssh: no real host, and
// HOME is a throwaway folder. Views go to docs/ux/machines-*.png in light and dark.
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeApp } from '../helpers/close-app.mts'
import { fakeRemote, standins, SUDO_PASSWORD } from '../helpers/fake-remote.mts'
import { THIS_MACHINE, thisMachine } from '../helpers/os.mts'
import { expectWhole } from '../helpers/whole.mts'

const root = join(import.meta.dirname, '..', '..')
const shots = join(root, 'docs', 'ux')
const fakeSsh = join(root, 'tests', 'helpers', 'fake-ssh')

async function launch(env: Record<string, string>) {
  const userData = mkdtempSync(join(tmpdir(), 'flow-app-machines-'))
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ repos: ['/fixture/repo'] }))
  // This Mac's HOME (its git identity, which a machine's commits get too), the machines, and the stand-in ssh's state.
  const home = join(userData, 'home')
  mkdirSync(join(home, '.config', 'flow'), { recursive: true })
  mkdirSync(join(userData, 'ssh'), { recursive: true })
  writeFileSync(join(home, '.gitconfig'), '[user]\n\tname = Tess Tester\n\temail = tess@example.com\n')
  writeFileSync(join(home, '.config', 'flow', 'config.json'), '{}\n')
  chmodSync(join(fakeSsh, 'ssh'), 0o755)
  const app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root],
    cwd: root,
    env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '20',
      HOME: home, GIT_CONFIG_NOSYSTEM: '1', PATH: `${fakeSsh}:${process.env.PATH}`, FAKE_SSH_DIR: join(userData, 'ssh'),
      FLOW_APP_SSH_CONTROL: join(userData, 'cm', '%h'), FLOW_APP_BUNDLE: join(standins, 'engine'), FLOW_APP_INHERIT_ENV: '1',
      FLOW_APP_SETUP_POLL_MS: '300', ...env } as Record<string, string>
  })
  const page = await app.firstWindow()
  // The window itself at the size the page is laid out for, so the screenshots have no margin around the page.
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1280, 820))
  await page.setViewportSize({ width: 1280, height: 820 })
  await page.evaluate(() => localStorage.clear())
  // Pages a sign-in opens are noted, not opened.
  await app.evaluate(({ shell }) => {
    const g = globalThis as unknown as { __opened: string[] }
    g.__opened = []
    shell.openExternal = async (url: string) => void g.__opened.push(url)
  })
  mkdirSync(shots, { recursive: true })
  return { app, page, userData }
}

/** The window in light and dark, as the person sees it. */
async function shot(app: ElectronApplication, page: Page, name: string) {
  for (const theme of ['light', 'dark'] as const) {
    await app.evaluate(({ nativeTheme }, t) => (nativeTheme.themeSource = t), theme)
    await page.emulateMedia({ colorScheme: theme })
    await page.waitForTimeout(250)
    const png = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].capturePage()).toPNG().toString('base64'))
    writeFileSync(join(shots, `machines-${name}-${theme}.png`), Buffer.from(png, 'base64'))
  }
  await app.evaluate(({ nativeTheme }) => (nativeTheme.themeSource = 'light'))
  await page.emulateMedia({ colorScheme: 'light' })
}

/** Nothing in these boxes sticks out of them. */
async function overflowing(page: Page, selector: string) {
  return page.evaluate((sel) => {
    const bad: string[] = []
    for (const box of document.querySelectorAll(sel)) {
      const b = box.getBoundingClientRect()
      for (const el of box.querySelectorAll('*')) {
        const r = el.getBoundingClientRect()
        if (r.width && (r.right > b.right + 1 || r.left < b.left - 1)) bad.push(`${el.tagName} "${(el.textContent ?? '').slice(0, 30)}"`)
      }
    }
    return bad
  }, selector)
}

test.describe('machines', () => {
  let app: ElectronApplication
  let page: Page
  let userData: string
  test.beforeAll(async () => {
    // Slower turns, so the new card's progress (and its placed line) stays up long enough to read.
    ({ app, page, userData } = await launch({ FLOW_APP_DEMO_MACHINES: '1', FLOW_APP_SPEED: '6' }))
  })
  test.afterAll(async () => {
    await closeApp(app)
    rmSync(userData, { recursive: true, force: true })
  })

  test('the Machines page: every machine, this Mac first, with its status, what it runs and how loaded it is', async () => {
    await expect(page.getByTestId('nav-machine')).toHaveText(/^Machines/)
    // Two machines need a look (mini has something to fix, build-box can't be reached): the sidebar's badge says so.
    await expect(page.getByTestId('machine-attention')).toHaveText('2')
    await expect(page.getByTestId('machine-dot')).toHaveClass(/bg-failed/)
    await page.getByTestId('nav-machine').click()
    await expect(page.getByTestId('page-header')).toContainText('Machines')
    // Add a machine in the top bar, Check again in its ⋯; no second "Machines" heading over the list.
    await expect(page.getByTestId('page-header').getByTestId('machine-add')).toBeVisible()
    await expect(page.getByTestId('machines').locator('h2')).toHaveCount(0)
    const rows = page.getByTestId('machine-row')
    await expect(rows).toHaveCount(4)
    await expect(rows.first()).toContainText(THIS_MACHINE)
    const row = (id: string) => page.locator(`[data-testid="machine-row"][data-machine="${id}"]`)
    await expect(row('local').getByTestId('machine-status')).toHaveText('Ready')
    await expect(row('inference-2').getByTestId('machine-status')).toHaveText('Ready')
    await expect(row('mini').getByTestId('machine-status')).toHaveText('2 to fix')
    await expect(row('build-box').getByTestId('machine-status')).toHaveText('Not reachable')
    // What each runs now, its cards by name (a review by its PR), and its load in one line: CPU, memory free of
    // total, and how many of its cards Flow runs now with the room left, each reading with a small bar that turns amber
    // once nearly full.
    await expect(row('inference-2').getByTestId('machine-work')).toHaveText('Building: Rate limit the login endpoint · Reviewing: PR #12')
    await expect(row('inference-2').getByTestId('machine-load')).toHaveText('CPU 88% · Memory 36 of 64 GB free · 2 running · room for 4 more')
    const meter = (id: string, kind: string) => row(id).locator(`[data-testid=machine-meter][data-kind=${kind}]`)
    await expect(meter('inference-2', 'cpu')).toHaveAttribute('data-high', 'true')
    await expect(meter('inference-2', 'cpu').getByTestId('meter-bar').locator('span')).toHaveClass(/bg-needs/)
    await expect(meter('inference-2', 'memory')).toHaveAttribute('data-high', 'false')
    await expect(meter('inference-2', 'memory').getByTestId('meter-bar').locator('span')).toHaveClass(/bg-muted/)
    // This Mac's cards wait for the person, though a copy of the app is still up there: nothing runs, room for 2 more.
    await expect(row('local').getByTestId('machine-load')).toHaveText(/^CPU 35% · Memory 9\.2 of 32 GB free · 0 running · room for 2 more$/)
    await expect(row('mini').getByTestId('machine-load')).toHaveText('CPU 6% · Memory 1.4 of 16 GB free · 0 running · room for 2 more')
    await expect(meter('mini', 'memory')).toHaveAttribute('data-high', 'true')
    // Where each one's Flow stands, as flow home keeps it: up to date, waiting for the cards running there (never
    // updated under them, Update now is still the person's), or not reached and tried again by itself (Try now).
    const flowOf = (id: string) => row(id).getByTestId('machine-flow-line')
    await expect(flowOf('mini')).toHaveText('Flow · Up to date')
    await expect(flowOf('inference-2')).toContainText('Flow · Will update when 2 cards finish')
    await expect(flowOf('inference-2').getByTestId('machine-flow-action')).toHaveText('Update now')
    await expect(flowOf('build-box')).toContainText('Flow · Couldn’t reach it; will try again')
    await expect(flowOf('build-box').getByTestId('machine-flow-action')).toHaveText('Try now')
    await expect(row('local').getByTestId('machine-flow-line')).toHaveCount(0)
    // The row's load stays one line inside its row, even in the narrowest window.
    const oneLine = async () => {
      for (const id of ['local', 'inference-2', 'mini']) {
        const [line, box] = [(await row(id).getByTestId('machine-load').boundingBox())!, (await row(id).boundingBox())!]
        expect(line.height).toBeLessThan(20)
        expect(line.x + line.width).toBeLessThanOrEqual(box.x + box.width)
      }
    }
    await oneLine()
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(980, 640))
    await page.setViewportSize({ width: 980, height: 640 })
    await oneLine()
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1280, 820))
    await page.setViewportSize({ width: 1280, height: 820 })
    await expect(row('local').getByTestId('machine-work-builds')).toContainText(/^Building: .+ and \d+ more$/)
    await expect(row('local').getByTestId('machine-work-reviews')).toContainText('Reviewing: PR #')
    await expect(row('mini').getByTestId('machine-work')).toHaveText('Nothing running')
    await expect(row('build-box').getByTestId('machine-load')).toHaveCount(0)
    expect(await page.getByTestId('machines').innerText()).not.toMatch(/docker\.running|signin\.|127\.0\.0\.1|ssh:|port 22|slot/)
    expect(await overflowing(page, '[data-testid="machine-row"]')).toEqual([])
    await shot(app, page, 'page')
    // A card on the row opens it; its head names the machine, and opens that machine's page.
    await row('inference-2').getByTestId('machine-card').filter({ hasText: 'Rate limit the login endpoint' }).click()
    const label = page.getByTestId('head-row').getByTestId('machine-label')
    await expect(label).toHaveText('inference-2')
    await label.click()
    const detail = page.getByTestId('machine-detail')
    await expect(detail).toHaveAttribute('data-machine', 'inference-2')
    await expect(page.getByTestId('page-header')).toContainText('inference-2')
    await expect(detail.getByTestId('running-card')).toHaveCount(2)
    await expect(detail.getByTestId('running-card').first()).toContainText('Rate limit the login endpoint')
    // Both run now: each is marked, and the words beside them and its Flow line count the same two.
    await expect(detail.getByTestId('running-mark')).toHaveCount(2)
    await expect(detail.getByTestId('machine-slots')).toHaveText('2 running · room for 4 more')
    // inference-2 runs an older Flow than this app: it is updated once its cards finish, with Update now meanwhile;
    // ready, so nothing to set up.
    await expect(detail.getByTestId('machine-flow-update')).toHaveText('Flow · Will update when 2 cards finish')
    await expect(detail.getByTestId('machine-update')).toHaveText('Update now')
    await expect(page.getByTestId('machine-setup-open')).toHaveCount(0)
    // Flow runs as root there: a warning to look at, in plain words, never to fix; the machine stays ready for work.
    const root = detail.locator('[data-testid=problem][data-id="security.root"]')
    await expect(root).toHaveAttribute('data-tone', 'needs')
    await expect(root).toContainText('User · Flow runs as root here, so its agents can change anything on this machine. A regular user is safer.')
    await expect(root.getByTestId('check-detail')).toHaveText('Flow still works here. To limit what its agents can reach, set Flow up again under a regular user.')
    await expect(detail.getByTestId('machine-status')).toHaveText('Ready')
    await expect(page.getByTestId('page-header').getByTestId('repair')).toHaveCount(0)
    await shot(app, page, 'detail')
    await page.getByTestId('back').click()
    // mini: what is wrong there, and its one thing to do.
    await row('mini').getByTestId('machine-name').click()
    await expect(page.getByTestId('machine-detail').getByTestId('problem')).toHaveText(['Codex account · Not signed in yet.Sign in', 'Containers · Installed, but not running.'])
    await expect(page.getByTestId('running-none')).toHaveText('No cards here right now.')
    await page.getByTestId('back').click()
    // build-box: why it can't be reached, said once in a sentence; what ssh said only under Details. It offers Set up.
    await row('build-box').getByTestId('machine-name').click()
    const away = page.getByTestId('machine-detail')
    await expect(away).toHaveAttribute('data-state', 'away')
    await expect(away.getByTestId('machine-reach')).toHaveText("Can't reach build-box. Is it on and on this network?")
    await expect(away.getByTestId('machine-details-text')).toHaveCount(0)
    await expect(page.getByTestId('machine-setup-open')).toBeVisible()
    await away.getByTestId('machine-details').click()
    await expect(away.getByTestId('machine-details-text')).toHaveText('connect to host build-box port 22: Operation timed out')
    // Its Flow is tried again by itself; Try now tries at once, and says plainly that it still can't be reached.
    await expect(away.getByTestId('machine-flow-update')).toHaveText('Flow · Couldn’t reach it; will try again')
    await away.getByTestId('machine-update').click()
    await expect(away.getByTestId('machine-update-error')).toHaveText("Can't reach build-box. Is it on and on this network?")
    await expect(away.getByTestId('machine-flow-update')).toContainText('Flow · Couldn’t reach it; will try again')
    await shot(app, page, 'detail-away')
    await page.getByTestId('back').click()
    // This Mac opens on its own checks, and what it runs.
    await row('local').getByTestId('machine-name').click()
    await expect(page.getByTestId('page-header')).toContainText(THIS_MACHINE)
    await expect(page.getByTestId('machine-summary')).toHaveText('Demo data. Nothing here is checked.')
    await expect(page.getByTestId('running-here').getByTestId('running-card').first()).toBeVisible()
    await shot(app, page, 'this-mac')
    await page.getByTestId('back').click()
    await expect(rows).toHaveCount(4)
  })

  test('the page ends with Connections: each sign-in on every machine, the command to run, and what Flow doesn’t report', async () => {
    const group = page.getByTestId('connections-group')
    await group.scrollIntoViewIfNeeded()
    // It is the page's last group, after the machines.
    expect(await page.evaluate(() => {
      const list = document.querySelector('[data-testid="machines"]')
      const g = document.querySelector('[data-testid="connections-group"]')
      return Boolean(list && g && list.compareDocumentPosition(g) & Node.DOCUMENT_POSITION_FOLLOWING)
    })).toBe(true)
    await expect(group.getByTestId('connection-row')).toHaveCount(4)
    await expect(group.getByTestId('connection-row').locator('> span')).toHaveText(['GitHub', 'Claude', 'Codex', 'Linear'])
    const row = (id: string) => group.locator(`[data-testid="connection-row"][data-source="${id}"]`)
    await expect(row('gh').getByTestId('connection-line')).toHaveText([
      `Signed in on ${THIS_MACHINE}, inference-2 and mini`,
      'Can’t tell on build-box: not reachable'
    ])
    // mini's doctor fails signin.codex: Sign in, which opens mini's Set up at that sign-in; no command to copy.
    const codex = row('codex').getByTestId('connection-line')
    await expect(codex.nth(1)).toHaveAttribute('data-state', 'out')
    await expect(codex.nth(1).locator('> span:not([aria-hidden])')).toHaveText(['Not signed in on mini'])
    await expect(codex.nth(1).getByTestId('connection-sign-in')).toHaveText('Sign in')
    await expect(group.locator('code')).toHaveCount(0)
    // Linear: connected or not on this Mac; Flow doesn't report it for the other machines, and says so.
    const linear = row('linear').getByTestId('connection-line')
    await expect(linear).toHaveText([`Not connected on ${THIS_MACHINE}Connect`, 'Can’t tell on inference-2, mini and build-box: update Flow there to see Linear'])
    expect(await overflowing(page, '[data-testid="connections-group"]')).toEqual([])
    await shot(app, page, 'connections')
    await row('linear').getByTestId('connection-connect').click()
    await row('linear').getByTestId('connection-key').fill('stand-in-key-0123456789')
    await row('linear').getByTestId('connection-save').click()
    await expect(linear.first()).toHaveText(`Connected on ${THIS_MACHINE} as Demo Person`)
    await page.getByTestId('machines').scrollIntoViewIfNeeded()
  })

  test("Try again is in an unreachable machine's ⋯, and Check again in the top bar's", async () => {
    await page.locator('[data-testid="machine-row"][data-machine="build-box"]').getByTestId('machine-name').click()
    const away = page.getByTestId('machine-detail')
    await page.getByTestId('page-header').getByTestId('more').click()
    await page.getByTestId('machine-retry').click()
    await expect(away).toHaveAttribute('data-state', 'away')
    await expect(away.getByTestId('machine-reach')).toContainText("Can't reach build-box.")
    await page.getByTestId('back').click()
    await page.getByTestId('page-header').getByTestId('more').click()
    await page.getByTestId('machines-check').click()
    await expect(page.getByTestId('machine-row')).toHaveCount(4)
  })

  test('Add a machine says what to type, what the machine needs and what comes next, in a column as wide as that', async () => {
    const sshDir = join(userData, 'ssh')
    const at = () => page.getByTestId('machine-setup').evaluate((el) => {
      const b = el.getBoundingClientRect()
      return { width: Math.round(b.width), top: Math.round(b.top), scrolls: el.scrollHeight > el.clientHeight }
    })
    const size = async (w: number, h: number) => {
      await app.evaluate(({ BrowserWindow }, [cw, ch]) => BrowserWindow.getAllWindows()[0].setContentSize(cw, ch), [w, h])
      await page.setViewportSize({ width: w, height: h })
    }
    await size(1280, 800)
    await page.getByTestId('nav-machine').click()
    await page.getByTestId('machine-add').click()
    const dialog = page.getByTestId('machine-setup')
    const host = dialog.getByTestId('machine-host')
    await expect(host).toBeFocused()
    await expect(dialog.getByTestId('machine-about')).toHaveText(`Flow can run your changes on it, and they keep going while ${thisMachine} sleeps.`)
    await expect(dialog.getByTestId('machine-host-help')).toContainText('put it in front, like ubuntu@10.0.0.5.')
    await expect(dialog.getByTestId('machine-needs').locator('dt')).toHaveText(['SSH', 'System', 'Memory'])
    await expect(dialog.getByTestId('machine-needs').locator('dd')).toHaveText([/^Turned on, and reachable from .* Remote Login/, /^macOS, or Linux: Debian, Ubuntu, /, /^16 GB, /])
    await expect(dialog.getByTestId('machine-next').locator('li')).toHaveText([/Flow signs in\./, /installs what's missing/, /You sign in to GitHub and your AI tools/])
    // Whole, with nothing to scroll, at a small laptop's window; at the smallest Flow can be, nothing sticks out.
    await expect.poll(at).toMatchObject({ width: 460, scrolls: false })
    const { top } = await at()
    await size(980, 640)
    expect(await overflowing(page, '[data-testid="machine-setup"]')).toEqual([])
    await dialog.getByTestId('machine-connect').scrollIntoViewIfNeeded()
    await expect(dialog.getByTestId('machine-connect')).toBeInViewport({ ratio: 1 })
    await size(1280, 800)

    // Connecting: the clock, and none of what was to read before. Then why it didn't work, still without it.
    writeFileSync(join(sshDir, 'hold-nowhere'), '')
    writeFileSync(join(sshDir, 'down-nowhere'), '')
    await host.fill('nowhere')
    await page.keyboard.press('Enter')
    await expect(dialog.getByTestId('machine-connecting')).toContainText('Connecting to nowhere and checking what it has…')
    await expect(dialog.getByTestId('machine-guide')).toHaveCount(0)
    await expect(dialog.getByTestId('machine-host-help')).toHaveCount(0)
    rmSync(join(sshDir, 'hold-nowhere'))
    await expect(dialog.getByTestId('machine-setup-error-line')).toContainText("nowhere is on but isn't letting Flow in.")
    await expect(dialog.getByTestId('machine-guide')).toHaveCount(0)
    await expect(host).toBeFocused()
    expect(await at()).toMatchObject({ width: 460, top })

    // The password, in the same column, its buttons in one row; one that doesn't work says what else it may be, and
    // Change address goes back to it.
    fakeRemote(userData, sshDir, 'ci-1', 'ready', [], true)
    await host.fill('ci-1')
    await page.keyboard.press('Enter')
    await expect(dialog.getByTestId('machine-password')).toBeFocused()
    expect(await at()).toMatchObject({ width: 460, top })
    await dialog.getByTestId('machine-password').fill('wrong')
    await page.keyboard.press('Enter')
    await expect(dialog.getByTestId('machine-other-user')).toHaveText('If you sign in there as another user, put that user in the address, like ubuntu@ci-1.')
    const [cancel, go] = await Promise.all(['machine-setup-close', 'machine-login-go'].map(async (id) => (await dialog.getByTestId(id).boundingBox())!))
    expect(Math.abs(cancel.y + cancel.height / 2 - (go.y + go.height / 2))).toBeLessThanOrEqual(1)
    await dialog.getByTestId('machine-change-address').click()
    await expect(host).toHaveValue('ci-1')
    await expect(host).toBeFocused()
    await expect(dialog.getByTestId('machine-setup-error')).toHaveCount(0)
    await expect(dialog.getByTestId('machine-guide')).toBeVisible()

    // A machine that takes only keys: Flow's, to add there, and checking again says so while it isn't.
    const keys = fakeRemote(userData, sshDir, 'tester@ci-2', 'ready')
    writeFileSync(join(sshDir, 'keyonly-tester@ci-2'), '')
    await host.fill('tester@ci-2')
    await page.keyboard.press('Enter')
    const key = dialog.getByTestId('machine-key-text')
    await expect(key).toHaveText(/^ssh-ed25519 /)
    // Its user is in the address already: nothing says to put one there.
    await expect(dialog.getByTestId('machine-other-user')).toHaveCount(0)
    expect(await at()).toMatchObject({ width: 460, top })
    expect(await overflowing(page, '[data-testid="machine-setup"]')).toEqual([])
    // No picture of it: the key ends with this computer's own name.
    await dialog.getByTestId('machine-key-check').click()
    await expect(dialog.getByTestId('machine-setup-error-line')).toHaveText("tester@ci-2 doesn't take Flow's key yet.")
    mkdirSync(join(keys.home, '.ssh'), { recursive: true })
    writeFileSync(join(keys.home, '.ssh', 'authorized_keys'), `${await key.textContent()}\n`)
    await dialog.getByTestId('machine-key-check').click()
    // The checklist takes the full width, its title where it was.
    await expect(dialog.getByRole('heading').first()).toHaveText('Set up tester@ci-2', { timeout: 30_000 })
    await expect.poll(at).toMatchObject({ width: 640, top })
    await expect(dialog.getByTestId('setup-ready')).toContainText('tester@ci-2 is ready', { timeout: 30_000 })
    await size(1280, 820)
    await dialog.getByTestId('setup-finish').click()
    await expect(dialog).toHaveCount(0)
    // Forgotten again: the list the next tests read is as it was.
    await page.locator('[data-testid="machine-row"][data-machine="tester@ci-2"]').getByTestId('machine-name').click()
    await page.getByTestId('page-header').getByTestId('more').click()
    await page.getByTestId('machine-forget').click()
    await page.getByTestId('forget-confirm-ok').click()
    await expect(page.locator('[data-testid="machine-row"][data-machine="tester@ci-2"]')).toHaveCount(0)
  })

  test('Add a machine: only its address and its password once, then This Mac’s checklist for it, sign-ins from here', async () => {
    test.setTimeout(180_000)
    const gpu = fakeRemote(userData, join(userData, 'ssh'), 'gpu-1', 'bare', [], true)
    await page.getByTestId('nav-machine').click()
    await page.getByTestId('machine-add').click()
    const dialog = page.getByTestId('machine-setup')
    await expect(dialog.getByRole('heading', { level: 1 })).toHaveText('Add a machine')
    await expect(dialog.getByTestId('machine-connect')).toBeDisabled()
    await dialog.getByTestId('machine-host').fill('gpu-1')
    await shot(app, page, 'add-host')
    await dialog.getByTestId('machine-connect').click()
    // A new server doesn't know this Mac: its password, once. Flow signs in with it and puts its own key there.
    const login = dialog.getByTestId('machine-login')
    await expect(login).toContainText('Password for gpu-1')
    await expect(login).toContainText("Flow signs in with it once and adds its own key there, so it won't ask again. It isn't saved.")
    await expect(dialog.getByTestId('machine-password')).toBeFocused()
    await dialog.getByTestId('machine-password').fill('wrong')
    await dialog.getByTestId('machine-login-go').click()
    await expect(dialog.getByTestId('machine-setup-error-line')).toHaveText("That password didn't work on gpu-1.")
    await dialog.getByTestId('machine-password').fill(SUDO_PASSWORD)
    await shot(app, page, 'add-password')
    await dialog.getByTestId('machine-login-go').click()
    // The same checklist as This Mac's, for that machine: its system first, then Flow, then what its doctor names.
    await expect(dialog.getByRole('heading')).toHaveText('Set up gpu-1')
    await expect(dialog.getByTestId('machine-system')).toHaveText('Ubuntu 24.04.1 LTS · x86_64')
    const step = (id: string) => dialog.getByTestId(`step-${id}`)
    const done = (id: string) => expect(step(id)).toHaveAttribute('data-status', 'done', { timeout: 30_000 })
    await expect(dialog.locator('.setup-step .setup-title')).toHaveText(['System packages', 'Flow', 'AI tools', 'Developer tools', 'Containers', 'GitHub', 'Codex', 'Claude', 'Git identity'])
    await expect(step('clt')).toHaveClass(/expanded/)
    await expect(step('flow')).toHaveAttribute('data-status', 'blocked')
    await expect(page.getByTestId('setup-progress')).toHaveText('0 of 9')
    // Flow's key is on gpu-1 now; installing as root takes the same password, so no step asks for it again.
    expect(readFileSync(join(gpu.home, '.ssh', 'authorized_keys'), 'utf8')).toContain('ssh-ed25519 ')
    await expect(step('clt').getByTestId('setup-password')).toHaveCount(0)
    await expect(step('clt').getByTestId('setup-go')).toHaveText('Install the system packages')
    expect(await overflowing(page, '[data-testid="machine-setup"]')).toEqual([])
    await shot(app, page, 'setup-packages')
    await step('clt').getByTestId('setup-go').click()
    await done('clt')
    // Flow: this app's own, sent there, with This Mac's settings; the machine joins the list.
    await expect(step('flow')).toHaveClass(/expanded/)
    // What goes there is said once, plainly: the settings, with their keys and the apps' env files.
    await expect(step('flow').getByTestId('step-note')).toHaveText(`Puts this app's version of Flow there, and copies your settings from ${THIS_MACHINE}, keys and each app's env file included.`)
    await expect(step('flow').locator('.setup-why')).toHaveText('What runs your changes there.')
    await shot(app, page, 'setup-flow')
    await step('flow').getByTestId('setup-go').click()
    await done('flow')
    expect(existsSync(join(gpu.home, 'flow', 'bin', 'flow'))).toBe(true)
    // Which AI tools it uses (design.md section 33): a machine that already has Claude Code and Codex counts as answered.
    await done('agents')
    // The tools and containers as root, without asking again.
    await expect(step('tools')).toHaveClass(/expanded/)
    await expect(step('tools').getByTestId('setup-password')).toHaveCount(0)
    await expect(step('tools').locator('.setup-items li')).toHaveText([/Claude Code/, /Codex/, /GitHub command-line tool/, /Node\.js/])
    await shot(app, page, 'setup-tools')
    await step('tools').getByTestId('setup-go').click()
    await done('tools')
    await expect(step('containers').getByTestId('setup-go')).toHaveText('Install Docker')
    await step('containers').getByTestId('setup-go').click()
    await done('containers')
    // GitHub: the code from gpu-1's own gh, with Copy and the time left; the page opens here.
    await step('github').getByTestId('setup-go').click()
    await expect(step('github').getByTestId('login-code')).toHaveText('AB12-CD34', { timeout: 15_000 })
    await expect(step('github').getByTestId('login-expiry')).toHaveText('· Expires in 15 min')
    await shot(app, page, 'setup-github')
    // The dialog at a small window and a large one: whole, nothing sticking out.
    for (const [w, h] of [[1100, 800], [1440, 900]]) {
      await app.evaluate(({ BrowserWindow }, [cw, ch]) => BrowserWindow.getAllWindows()[0].setContentSize(cw, ch), [w, h])
      await page.setViewportSize({ width: w, height: h })
      expect(await overflowing(page, '[data-testid="machine-setup"]')).toEqual([])
      await shot(app, page, `setup-github-${w}`)
    }
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1280, 820))
    await page.setViewportSize({ width: 1280, height: 820 })
    await done('github')
    expect(await app.evaluate(() => (globalThis as unknown as { __opened: string[] }).__opened)).toContain('https://github.com/login/device')
    // Codex: its device sign-in, a code for any browser.
    await step('codex').getByTestId('setup-go').click()
    await expect(step('codex').getByTestId('login-code')).toHaveText('WXYZ-12345', { timeout: 15_000 })
    await done('codex')
    // Claude: the page's code, pasted back into gpu-1's sign-in.
    await step('claude').getByTestId('setup-go').click()
    await step('claude').getByTestId('login-paste').fill('stand-in-code', { timeout: 15_000 })
    await step('claude').getByRole('button', { name: 'Send' }).click()
    await done('claude')
    // Git identity: This Mac's, offered for gpu-1's commits.
    await expect(dialog.getByTestId('git-name')).toHaveValue('Tess Tester')
    await expect(dialog.getByTestId('git-email')).toHaveValue('tess@example.com')
    await step('identity').getByTestId('setup-go').click()
    await expect(dialog.getByTestId('setup-ready')).toContainText('gpu-1 is ready', { timeout: 30_000 })
    expect(readFileSync(join(gpu.home, '.gitconfig'), 'utf8')).toContain('tess@example.com')
    await shot(app, page, 'add')
    // The password went nowhere: not on gpu-1, not in what ssh ran.
    expect(readFileSync(join(userData, 'ssh', 'calls.log'), 'utf8')).not.toContain(SUDO_PASSWORD)
    await dialog.getByTestId('setup-finish').click()
    await expect(dialog).toHaveCount(0)
    await expect(page.locator('[data-testid="machine-row"][data-machine="gpu-1"]')).toBeVisible()
  })

  test("Set up on a linked machine checks it again and opens at what's left: a sign-in", async () => {
    fakeRemote(userData, join(userData, 'ssh'), 'mini', 'ready', ['codex'])
    await page.getByTestId('nav-machine').click()
    await page.locator('[data-testid="machine-row"][data-machine="mini"]').getByTestId('machine-name').click()
    // Docker isn't running there either, so its page's one button is Repair with Claude (QA fresh P11); the sign-in's
    // own Sign in, on the Machines page, opens Set up at it.
    await expect(page.getByTestId('machine-setup-open')).toHaveCount(0)
    await expect(page.getByTestId('page-header').getByTestId('repair')).toBeVisible()
    await page.getByTestId('back').click()
    await page.getByTestId('connections-group').locator('[data-source="codex"]').getByTestId('connection-line').filter({ hasText: 'on mini' })
      .getByTestId('connection-sign-in').click()
    const dialog = page.getByTestId('machine-setup')
    await expect(dialog.getByRole('heading')).toHaveText('Set up mini')
    await expect(dialog.getByTestId('step-codex')).toHaveClass(/expanded/, { timeout: 15_000 })
    await expect(page.getByTestId('setup-progress')).toHaveText('8 of 9')
    await shot(app, page, 'setup-linked')
    await dialog.getByTestId('step-codex').getByTestId('setup-go').click()
    await expect(dialog.getByTestId('setup-ready')).toContainText('mini is ready', { timeout: 30_000 })
    await dialog.getByTestId('setup-finish').click()
  })

  test("a machine that can't be reached, or runs a system Flow doesn't set up, says why in one line", async () => {
    writeFileSync(join(userData, 'ssh', 'down-nowhere'), '')
    await page.getByTestId('nav-machine').click()
    await page.getByTestId('machine-add').click()
    const dialog = page.getByTestId('machine-setup')
    await dialog.getByTestId('machine-host').fill('nowhere')
    await dialog.getByTestId('machine-connect').click()
    // One plain line; what ssh said only under Details.
    await expect(dialog.getByTestId('machine-setup-error-line')).toHaveText("nowhere is on but isn't letting Flow in. Check that remote login is turned on there.")
    await expect(dialog.getByTestId('machine-setup-details-text')).toHaveCount(0)
    await dialog.getByTestId('machine-setup-details').click()
    await expect(dialog.getByTestId('machine-setup-details-text')).toHaveText('connect to host nowhere port 22: Connection refused')
    await expect(dialog.getByTestId('machine-host')).toHaveValue('nowhere')
    await expect(dialog.getByTestId('machine-connect')).toHaveText(/Try again/)
    await shot(app, page, 'add-failed')
    const arch = fakeRemote(userData, join(userData, 'ssh'), 'arch-box', 'bare')
    writeFileSync(join(arch.state, 'unsupported'), 'This is Arch Linux. Flow sets up Debian, Ubuntu, Fedora, RHEL (or Rocky, AlmaLinux, CentOS Stream) and Amazon Linux 2023, on x86_64 or arm64.')
    await dialog.getByTestId('machine-host').fill('arch-box')
    await dialog.getByTestId('machine-connect').click()
    await expect(dialog.getByTestId('setup-problem')).toContainText('This is Arch Linux. Flow sets up Debian, Ubuntu, Fedora, RHEL')
    await expect(dialog.getByTestId('setup-go')).toHaveCount(0)
    await shot(app, page, 'setup-unsupported')
    await dialog.getByTestId('machine-setup-close').click()
    await expect(dialog).toHaveCount(0)
  })

  test('Forget machine sits in the machine’s ⋯ menu, behind a confirm', async () => {
    const row = page.locator('[data-testid="machine-row"][data-machine="gpu-1"]')
    await row.getByTestId('machine-name').click()
    await page.getByTestId('page-header').getByTestId('more').click()
    await page.getByTestId('machine-forget').click()
    await expect(page.getByTestId('forget-confirm')).toContainText('Forget gpu-1?')
    await page.getByTestId('forget-confirm-ok').click()
    // Back on the list, without it.
    await expect(page.getByTestId('machines')).toBeVisible()
    await expect(row).toHaveCount(0)
    await expect(page.getByTestId('machine-row')).toHaveCount(4)
  })

  test('New card: Runs on Auto, where it would run and why; a menu with each machine and why not', async () => {
    await page.getByTestId('nav-build').click()
    await page.getByTestId('new').click()
    const dialog = page.getByTestId('new-card')
    await dialog.locator('textarea').fill('Export invoices as PDF')
    await expect(dialog.getByTestId('runs-on-value')).toHaveText('Runs on inference-2')
    await dialog.getByTestId('runs-on-button').click()
    const menu = dialog.getByTestId('runs-on-menu')
    await expect(menu.getByTestId('runs-on-auto')).toHaveAttribute('aria-checked', 'true')
    await expect(menu.getByTestId('runs-on-auto')).toContainText('The one with the most room')
    // The menu opens in the footer: below every field, and inside the dialog.
    const field = (await dialog.locator('textarea').boundingBox())!
    const box = (await menu.boundingBox())!
    const card = (await dialog.boundingBox())!
    expect(box.y).toBeGreaterThanOrEqual(field.y + field.height)
    expect(box.y + box.height).toBeLessThanOrEqual(card.y + card.height)
    await expect(menu.locator('[data-machine="mini"]')).toBeDisabled()
    await expect(menu.locator('[data-machine="mini"]')).toContainText('Needs fixing: Docker isn’t running, Codex isn’t signed in')
    await expect(menu.locator('[data-machine="build-box"]')).toContainText("Can't reach it")
    await expect(menu.locator('[data-machine="local"]')).toContainText(`${THIS_MACHINE}Has room`)
    expect(await menu.innerText()).not.toMatch(/flow doctor|docker\.running|not reachable|slot|card/)
    await shot(app, page, 'runs-on')
    await menu.locator('[data-machine="local"]').click()
    await expect(dialog.getByTestId('runs-on-value')).toHaveText(`Runs on ${THIS_MACHINE}`)
    await dialog.getByTestId('runs-on-button').click()
    await dialog.getByTestId('runs-on-menu').locator('[data-machine="inference-2"]').click()
    await expect(dialog.getByTestId('runs-on-value')).toHaveText('Runs on inference-2')
    await dialog.getByTestId('start').click()
    // Where it runs: the placed line while the card is made, or its head once it opens (the line can be gone by then).
    await expect(page.getByTestId('placed').or(page.getByTestId('head-row').getByTestId('machine-label')).first())
      .toContainText('inference-2', { timeout: 40_000 })
    // The card opens when its first turn ends; its head says where it runs.
    await expect(page.getByTestId('head-row').getByTestId('machine-label')).toHaveText('inference-2', { timeout: 40_000 })
  })

  test('the boards: each tile says where its card runs, and a board narrows to one machine', async () => {
    await page.getByTestId('nav-build').click()
    const tile = page.getByTestId('tile').filter({ hasText: 'Export invoices as PDF' })
    // The card the test before made: on the board once it is made, which takes as long there as its head does.
    await expect(tile).toHaveCount(1, { timeout: 40_000 })
    await expect(tile.getByTestId('tile-machine')).toHaveText('inference-2', { timeout: 10_000 })
    await expect(page.getByTestId('tile').filter({ hasText: 'Show an empty state on the invoices page' }).getByTestId('tile-machine')).toHaveText(THIS_MACHINE)
    expect(await overflowing(page, '[data-testid="tile"]')).toEqual([])
    await shot(app, page, 'board')
    // Narrowed to inference-2: its change and the one just made there, and nothing waiting for room.
    await page.getByTestId('machine-filter-button').click()
    const option = (id: string) => page.locator(`[data-testid="machine-filter-option"][data-machine="${id}"]`)
    await expect(page.getByTestId('machine-filter-option')).toHaveCount(5)
    await expect(option('inference-2')).toContainText('inference-2')
    await expectWhole(page.getByTestId('machine-filter').getByRole('menu'))
    await shot(app, page, 'board-filter')
    await option('inference-2').click()
    await expect(page.getByTestId('machine-filter-button')).toHaveText('inference-2')
    await expect(page.getByTestId('tile')).toHaveText([/Rate limit the login endpoint|Export invoices as PDF/, /Rate limit the login endpoint|Export invoices as PDF/])
    await shot(app, page, 'board-filtered')
    // Kept while the app runs: the board comes back narrowed, and All machines shows everything again.
    await page.getByTestId('nav-review').click()
    await expect(page.getByTestId('tile').filter({ hasText: 'Add filters to search' }).getByTestId('tile-machine')).toHaveText('inference-2')
    await page.getByTestId('machine-filter-button').click()
    await option('inference-2').click()
    await expect(page.getByTestId('board').getByTestId('tile')).toHaveCount(1)
    await page.getByTestId('machine-filter-button').click()
    await option('all').click()
    await page.getByTestId('nav-build').click()
    await expect(page.getByTestId('tile')).toHaveCount(2)
    await page.getByTestId('machine-filter-button').click()
    await option('all').click()
    await expect(page.getByTestId('machine-filter-button')).toHaveText('All machines')
    expect(await page.getByTestId('tile').count()).toBeGreaterThan(2)
  })

  test('New review: placed like a new change, with the same quiet Runs on line', async () => {
    await page.getByTestId('nav-review').click()
    await page.getByTestId('new').click()
    const dialog = page.getByTestId('new-review')
    await dialog.getByTestId('pr-button').click()
    await dialog.getByTestId('pr-option').first().click()
    // Auto by default: the machine with the most room, never a question.
    await expect(dialog.getByTestId('runs-on-value')).toHaveText('Runs on inference-2')
    await expect(dialog.getByTestId('where')).toHaveCount(0)
    await shot(app, page, 'new-review')
    await dialog.getByTestId('start-review').click()
    await expect(dialog).toHaveCount(0, { timeout: 40_000 })
    await expect(page.getByRole('alert')).toHaveCount(0)
  })
})

test.describe('update', () => {
  let app: ElectronApplication
  let page: Page
  let userData: string
  test.beforeAll(async () => {
    ({ app, page, userData } = await launch({ FLOW_APP_DEMO_MACHINES: '1' }))
  })
  test.afterAll(async () => {
    await closeApp(app)
    rmSync(userData, { recursive: true, force: true })
  })

  test('a machine on an older Flow waits for its cards; Update now asks first while they run, then puts it on this app’s', async () => {
    // A card placed on inference-2 that waits for the person (planning, a decision open): nothing runs for it, so
    // neither the update nor Update now waits for it, only for the cards Flow runs there.
    await page.getByTestId('nav-build').click()
    await page.getByTestId('new').click()
    const dialog = page.getByTestId('new-card')
    await dialog.locator('textarea').fill('Export invoices as PDF')
    await dialog.getByTestId('runs-on-button').click()
    await dialog.getByTestId('runs-on-menu').locator('[data-machine="inference-2"]').click()
    await dialog.getByTestId('start').click()
    await expect(page.getByTestId('head-row').getByTestId('machine-label')).toHaveText('inference-2', { timeout: 40_000 })
    await page.getByTestId('nav-machine').click()
    await page.locator('[data-testid="machine-row"][data-machine="inference-2"]').getByTestId('machine-name').click()
    const row = page.getByTestId('machine-detail')
    await expect(row.getByTestId('machine-flow-update')).toHaveText('Flow · Will update when 2 cards finish')
    await expect(row.getByTestId('running-card')).toHaveCount(3)
    await expect(row.getByTestId('machine-slots')).toHaveText('2 running · room for 4 more')
    await row.getByTestId('machine-update').click()
    const confirm = page.getByTestId('update-confirm')
    await expect(confirm).toContainText('Update Flow on inference-2 now?')
    // The demo's own change and review there, which Flow runs now.
    await expect(confirm).toContainText('login-rate-limit, review-search-filters are running there.')
    await shot(app, page, 'update-confirm')
    await confirm.getByRole('button', { name: 'Cancel' }).click()
    await expect(confirm).toHaveCount(0)
    await expect(row.getByTestId('machine-flow-update')).toHaveText('Flow · Will update when 2 cards finish')
    await row.getByTestId('machine-update').click()
    await page.getByTestId('update-confirm-ok').click()
    await expect(row.getByTestId('machine-flow-update')).toHaveText('Flow · Up to date', { timeout: 15_000 })
    await expect(row.getByTestId('machine-update-error')).toHaveCount(0)
    await expect(row.getByTestId('machine-update')).toHaveCount(0)
    await shot(app, page, 'updated')
  })
})

test.describe('a review started while its machine’s Flow is updated', () => {
  let app: ElectronApplication
  let page: Page
  let userData: string
  test.beforeAll(async () => {
    // Each update step takes 8 s, so the start waits long enough to be seen and cancelled.
    ({ app, page, userData } = await launch({ FLOW_APP_DEMO_MACHINES: '1', FLOW_APP_DEMO_INBOX: '1', FLOW_APP_DEMO_STEP_MS: '8000' }))
  })
  test.afterAll(async () => {
    await closeApp(app)
    rmSync(userData, { recursive: true, force: true })
  })

  test('says it waits for the update, with Cancel, and Cancel takes it back at once', async () => {
    await page.getByTestId('nav-machine').click()
    await page.locator('[data-testid="machine-row"][data-machine="inference-2"]').getByTestId('machine-name').click()
    await page.getByTestId('machine-detail').getByTestId('machine-update').click()
    await page.getByTestId('update-confirm-ok').click()

    await page.getByTestId('nav-review').click()
    const tile = page.getByTestId('column-waiting').getByTestId('inbox-tile').first()
    const key = await tile.getAttribute('data-key')
    const same = page.locator(`[data-testid=inbox-tile][data-key="${key}"]`)
    await tile.click()
    await page.getByTestId('runs-on-button').click()
    await page.getByTestId('runs-on-menu').locator('[data-machine="inference-2"]').click()
    await page.getByTestId('start-review').click()
    await expect(same.getByTestId('inbox-start-waits')).toHaveText(/^Waiting for inference-2 to finish updating Flow\.\s*Cancel$/)
    // The preview says it too, with its own Cancel.
    await same.click()
    await expect(page.getByTestId('preview-start-waits')).toContainText('Waiting for inference-2 to finish updating Flow.')
    await page.getByTestId('preview-start-cancel').click()
    await expect(page.getByTestId('preview-start-waits')).toHaveCount(0, { timeout: 200 })
    await expect(page.getByTestId('start-review')).toBeEnabled()
    await page.getByTestId('back').click()
    await expect(same).not.toHaveAttribute('data-starting', 'true')
    await expect(same.getByTestId('inbox-start-waits')).toHaveCount(0)
    await expect(page.getByTestId('inbox-failed')).toHaveCount(0)
    // Nothing was made there: once the update ends, the PR still waits for you.
    await page.getByTestId('nav-machine').click()
    await page.locator('[data-testid="machine-row"][data-machine="inference-2"]').getByTestId('machine-name').click()
    await expect(page.getByTestId('machine-detail').getByTestId('machine-flow-update')).toHaveText('Flow · Up to date', { timeout: 20_000 })
    await page.getByTestId('nav-review').click()
    await expect(same).toBeVisible()
    await expect(same).not.toHaveAttribute('data-starting', 'true')
  })
})

test.describe('a review started from New review while its machine’s Flow is updated', () => {
  let app: ElectronApplication
  let page: Page
  let userData: string
  test.beforeAll(async () => {
    ({ app, page, userData } = await launch({ FLOW_APP_DEMO_MACHINES: '1', FLOW_APP_DEMO_INBOX: '1', FLOW_APP_DEMO_STEP_MS: '8000' }))
  })
  test.afterAll(async () => {
    await closeApp(app)
    rmSync(userData, { recursive: true, force: true })
  })

  test('the dialog says what its start waits for, and Cancel takes it back', async () => {
    await page.getByTestId('nav-machine').click()
    await page.locator('[data-testid="machine-row"][data-machine="inference-2"]').getByTestId('machine-name').click()
    await page.getByTestId('machine-detail').getByTestId('machine-update').click()
    await page.getByTestId('update-confirm-ok').click()

    await page.getByTestId('nav-review').click()
    const tile = page.getByTestId('column-waiting').getByTestId('inbox-tile').first()
    const key = await tile.getAttribute('data-key')
    const title = (await tile.locator('.line-clamp-2').textContent())!.trim()
    const same = page.locator(`[data-testid=inbox-tile][data-key="${key}"]`)
    await page.getByTestId('new').click()
    const dialog = page.getByTestId('new-review')
    await dialog.getByTestId('pr-button').click()
    await dialog.getByTestId('pr-option').filter({ hasText: title }).click()
    await dialog.getByTestId('runs-on-button').click()
    await dialog.getByTestId('runs-on-menu').locator('[data-machine="inference-2"]').click()
    await dialog.getByTestId('start-review').click()
    // Never "Starting…" for as long as the update takes: what it waits for, in the words its inbox tile uses.
    await expect(dialog.getByTestId('review-busy')).toHaveText('Waiting for inference-2 to finish updating Flow. It starts there by itself then.')
    await dialog.getByTestId('new-review-cancel').click()
    await expect(dialog).toHaveCount(0)
    await expect(same).not.toHaveAttribute('data-starting', 'true', { timeout: 200 })
    await expect(same.getByTestId('inbox-start-waits')).toHaveCount(0)
    await expect(page.getByTestId('inbox-failed')).toHaveCount(0)
    // Nothing was made there: once the update ends, the PR still waits for you.
    await page.getByTestId('nav-machine').click()
    await page.locator('[data-testid="machine-row"][data-machine="inference-2"]').getByTestId('machine-name').click()
    await expect(page.getByTestId('machine-detail').getByTestId('machine-flow-update')).toHaveText('Flow · Up to date', { timeout: 20_000 })
    await page.getByTestId('nav-review').click()
    await expect(same).toBeVisible()
    await expect(same).not.toHaveAttribute('data-starting', 'true')
  })
})

test.describe('Runs on changed while a review’s start waits for its machine’s Flow update', () => {
  let app: ElectronApplication
  let page: Page
  let userData: string
  test.beforeAll(async () => {
    // The update takes 30 s: both starts below are moved, and made, while it still runs.
    ({ app, page, userData } = await launch({ FLOW_APP_DEMO_MACHINES: '1', FLOW_APP_DEMO_INBOX: '1', FLOW_APP_DEMO_STEP_MS: '30000' }))
  })
  test.afterAll(async () => {
    await closeApp(app)
    rmSync(userData, { recursive: true, force: true })
  })

  const stillUpdating = async () => {
    await page.getByTestId('nav-machine').click()
    await page.locator('[data-testid="machine-row"][data-machine="inference-2"]').getByTestId('machine-name').click()
    await expect(page.getByTestId('machine-detail').getByTestId('machine-flow-update')).toHaveAttribute('data-state', 'updating')
  }

  test('the start goes where Runs on says now: at once on a machine with room, from New review and from the preview', async () => {
    await page.getByTestId('nav-machine').click()
    await page.locator('[data-testid="machine-row"][data-machine="inference-2"]').getByTestId('machine-name').click()
    await page.getByTestId('machine-detail').getByTestId('machine-update').click()
    await page.getByTestId('update-confirm-ok').click()

    await page.getByTestId('nav-review').click()
    const tiles = page.getByTestId('column-waiting').getByTestId('inbox-tile')
    const title = (await tiles.nth(0).locator('.line-clamp-2').textContent())!.trim()
    const other = page.locator(`[data-testid=inbox-tile][data-key="${await tiles.nth(1).getAttribute('data-key')}"]`)

    // New review: started on inference-2, it waits; Runs on still works, and moves the start to this Mac.
    await page.getByTestId('new').click()
    const dialog = page.getByTestId('new-review')
    await dialog.getByTestId('pr-button').click()
    await dialog.getByTestId('pr-option').filter({ hasText: title }).click()
    await dialog.getByTestId('runs-on-button').click()
    await dialog.getByTestId('runs-on-menu').locator('[data-machine="inference-2"]').click()
    await dialog.getByTestId('start-review').click()
    await expect(dialog.getByTestId('review-busy')).toHaveText('Waiting for inference-2 to finish updating Flow. It starts there by itself then.')
    await dialog.getByTestId('runs-on-button').click()
    await dialog.getByTestId('runs-on-menu').locator('[data-machine="local"]').click()
    // It no longer waits for inference-2: the review is made here and opens.
    await expect(dialog).toHaveCount(0, { timeout: 10_000 })
    await expect(page.getByTestId('change-title')).toHaveText(title)
    await stillUpdating()

    // The preview: its start waits on inference-2, and Runs on is there to move it.
    await page.getByTestId('nav-review').click()
    await other.click()
    await page.getByTestId('runs-on-button').click()
    await page.getByTestId('runs-on-menu').locator('[data-machine="inference-2"]').click()
    await page.getByTestId('start-review').click()
    await expect(other.getByTestId('inbox-start-waits')).toContainText('Waiting for inference-2 to finish updating Flow.')
    await other.click()
    await expect(page.getByTestId('preview-start-waits')).toContainText('Waiting for inference-2 to finish updating Flow.')
    await expect(page.getByTestId('runs-on-value')).toHaveText('Runs on inference-2')
    await page.getByTestId('runs-on-button').click()
    await page.getByTestId('runs-on-menu').locator('[data-machine="local"]').click()
    await expect(page.getByTestId('preview-start-waits')).toHaveCount(0, { timeout: 5_000 })
    await expect(page.getByTestId('start-review')).toContainText('Open review', { timeout: 10_000 })
    await stillUpdating()
  })
})

test.describe('the queue', () => {
  let app: ElectronApplication
  let page: Page
  let userData: string
  test.beforeAll(async () => {
    ({ app, page, userData } = await launch({ FLOW_APP_DEMO_MACHINES: 'full', FLOW_APP_DEMO_FREE_MS: '12000' }))
  })
  test.afterAll(async () => {
    await closeApp(app)
    rmSync(userData, { recursive: true, force: true })
  })

  const newCard = async (text: string) => {
    await page.getByTestId('nav-build').click()
    await page.getByTestId('new').click()
    const dialog = page.getByTestId('new-card')
    await dialog.locator('textarea').fill(text)
    await expect(dialog.getByTestId('runs-on-value')).toHaveText('Waits for room on your machines')
    await dialog.getByTestId('start').click()
    await expect(page.getByTestId('queued')).toBeVisible()
  }

  test('nothing has room: the card waits, says why, and Cancel takes it out', async () => {
    await newCard('Archive old projects')
    await expect(page.getByTestId('queued')).toContainText(`Waiting for room. It starts by itself when a change on inference-2 or ${thisMachine} finishes.`)
    // It reads like the change it becomes: Planning, and the Next panel saying it waits (design.md section 24).
    await expect(page.getByTestId('stepper').locator('[data-step=planning]')).toHaveAttribute('data-status', 'now')
    await expect(page.getByTestId('queued').getByTestId('next')).toHaveAttribute('data-state', 'running')
    await shot(app, page, 'queued-new')
    await page.getByRole('button', { name: 'Back to Build' }).click()
    const first = page.getByTestId('queued-tile').filter({ hasText: 'Archive old projects' })
    await expect(first).toBeVisible()
    await expect(first.getByTestId('queued-reason')).toHaveText(`Next in line · starts when a change on inference-2 or ${thisMachine} finishes`)
    await expect(first.getByTestId('queued-reason')).toHaveAttribute('title', `inference-2: all 6 app slots in use; ${thisMachine}: all 3 app slots in use`)
    await newCard('Rename teams')
    await page.getByRole('button', { name: 'Back to Build' }).click()
    const second = page.getByTestId('queued-tile').filter({ hasText: 'Rename teams' })
    await expect(second.getByTestId('queued-reason')).toContainText('2nd in line')
    expect(await overflowing(page, '[data-testid="queued-tile"]')).toEqual([])
    await shot(app, page, 'queued')
    await second.getByTestId('queued-cancel').click()
    await expect(second).toHaveCount(0)
    // Its page has Cancel beside the line too: it leaves the queue, and the page goes back to Build.
    await newCard('Merge accounts')
    await page.getByTestId('queued').getByRole('button', { name: 'Cancel' }).click()
    await expect(page.getByTestId('board')).toBeVisible()
    await expect(page.getByTestId('queued-tile').filter({ hasText: 'Merge accounts' })).toHaveCount(0)
  })

  test('a slot frees up: the waiting card starts by itself, on the machine with room', async () => {
    await page.getByTestId('nav-build').click()
    await expect(page.getByTestId('queued-tile')).toHaveCount(0, { timeout: 40_000 })
    const tile = page.getByTestId('tile').filter({ hasText: 'Archive old projects' })
    await expect(tile).toBeVisible({ timeout: 20_000 })
    await expect(tile.getByTestId('tile-meta')).toContainText('inference-2', { timeout: 10_000 })
  })
})
