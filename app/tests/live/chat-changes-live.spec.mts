// Several changes from one chat (design.md section 37) in the app on the real engine: this checkout's engine bundled
// as the app ships it, `flow home` run from that copy in a throwaway HOME, with the stand-in agents
// (tests/fake_agent.py). The demo specs (tests/e2e/chat-changes.spec.mts) play the screens against a stand-in of the
// engine, and the engine's own tests (tests/chat_changes_test.py) ask the service directly; here the two halves meet:
// what the app sends is what the service takes, and what the service keeps is what the rows show.
//
// The chats are about two invented repositories, app and api, each with an origin to fetch from. What the pass after
// an answer drafts is scripted through the stand-in's counter folder (draft-build-answer.json), the making of a card
// is held back by a hook of the repository (post-checkout, which git runs when the card's worktree is made), and
// planning by the stand-in's plan-turn-hold. Run it with `npm run test:live -- chat-changes-live.spec`; it never touches
// this machine's own flow, gh or agents. Screenshots go to FLOW_APP_SHOTS (default test-results/shots).
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeApp } from '../helpers/close-app.mts'
import { screenshot } from '../helpers/screenshot.mts'

const root = join(import.meta.dirname, '..', '..')
const checkout = join(root, '..')
const shots = join(process.env.FLOW_APP_SHOTS || join(root, 'test-results', 'shots'), 'chat-changes-live')

const freePort = () =>
  new Promise<number>((ok) => {
    const srv = createServer().listen(0, '127.0.0.1', () => {
      const port = (srv.address() as { port: number }).port
      srv.close(() => ok(port))
    })
  })

interface Change {
  id: string
  title: string
  notes: string
  state: string
  row: boolean
  repos: string[]
  card: { task: string; title: string } | null
  failed: { message: string; reason: string | null } | null
}
interface ChatNow {
  id: string
  running: boolean
  turns: number
  cards: { task: string; title: string; change: string | null }[]
  changes?: Change[]
  proposal: { title: string; notes: string } | null
  asked: { turn: number; ids: string[] } | null
}

/** A throwaway home with the engine at `engine` (a checkout: its bin, lib and skills are bundled) and its stand-in
 * agents, the two repositories, and the app on it. */
class Live {
  S = mkdtempSync(join(tmpdir(), 'flow-app-chat-live-'))
  env: Record<string, string> = {}
  apps: ElectronApplication[] = []
  flow = ''
  private ep: { port: number; token: string } | null = null

  constructor(private engine = checkout) {}

  count = (name: string) => join(this.S, 'count', name)
  repo = (name: string) => join(this.S, 'src', name)
  sh = (cmd: string, args: string[], cwd = this.S) => execFileSync(cmd, args, { cwd, env: this.env, encoding: 'utf8' }).trim()

  async setup() {
    const { S, engine } = this
    for (const d of ['bin', 'home/.config/flow', 'count', 'src', 'origins']) mkdirSync(join(S, d), { recursive: true })
    copyFileSync(join(engine, 'tests', 'fixtures', 'config.json'), join(S, 'home/.config/flow/config.json'))
    writeFileSync(join(S, 'home/.config/flow/machine.json'), JSON.stringify({ home_port: await freePort() }))
    writeFileSync(join(S, 'home/.gitconfig'), '[user]\n\temail = t@t\n\tname = t\n[init]\n\tdefaultBranch = main\n')
    for (const n of ['claude', 'codex', 'gh', 'flow-stack', 'curl', 'pbcopy', 'chrome']) {
      writeFileSync(join(S, 'bin', n), `#!/bin/sh\nexec /usr/bin/python3 ${join(engine, 'tests', 'fake_agent.py')} ${n} "$@"\n`)
      chmodSync(join(S, 'bin', n), 0o755)
    }
    this.env = {
      ...(process.env as Record<string, string>),
      HOME: join(S, 'home'), GIT_CONFIG_NOSYSTEM: '1', FLOW_NO_MERGE_HOOK: '1', FLOW_CLAUDE_BIN: join(S, 'bin/claude'),
      FLOW_CODEX_BIN: join(S, 'bin/codex'), FLOW_WORK_DIR: join(S, 'work'), FLOW_STACK_BIN: join(S, 'bin/flow-stack'),
      FAKE_COUNTER_DIR: join(S, 'count'), FLOW_SETUP: '0', PATH: `${join(S, 'bin')}:${process.env.PATH}`
    }
    for (const k of ['FLOW_CONFIG_DIR', 'FLOW_APP_TASK', 'GIT_DIR', 'GIT_WORK_TREE', 'XDG_CONFIG_HOME', 'XDG_STATE_HOME', 'XDG_CACHE_HOME']) delete this.env[k]
    for (const name of ['app', 'api']) {
      const at = this.repo(name)
      mkdirSync(at)
      this.sh('git', ['init', '-q', '-b', 'main'], at)
      writeFileSync(join(at, 'orders.js'), 'export const orders = []\n')
      this.sh('git', ['add', '.'], at)
      this.sh('git', ['commit', '-qm', 'init'], at)
      // release-2 has a commit of its own, so a card's branch says which base it started from (startedFrom).
      this.sh('git', ['checkout', '-qb', 'release-2'], at)
      writeFileSync(join(at, 'release.txt'), '2\n')
      this.sh('git', ['add', '.'], at)
      this.sh('git', ['commit', '-qm', 'release 2'], at)
      this.sh('git', ['checkout', '-q', 'main'], at)
      this.sh('git', ['init', '-q', '--bare', join(S, 'origins', `${name}.git`)])
      this.sh('git', ['remote', 'add', 'origin', join(S, 'origins', `${name}.git`)], at)
      this.sh('git', ['push', '-q', 'origin', 'main', 'release-2'], at)
      // The making of a card waits here for as long as hold-card is there: git runs it when the worktree is made.
      writeFileSync(join(at, '.git', 'hooks', 'post-checkout'), `#!/bin/sh\nwhile [ -f "${join(S, 'hold-card')}" ]; do sleep 0.1; done\n`)
      chmodSync(join(at, '.git', 'hooks', 'post-checkout'), 0o755)
    }
    execFileSync('node', [join(root, 'scripts', 'bundle-engine.mjs'), join(S, 'bundle')])
    if (engine !== checkout) {
      // Another engine than this checkout's: its own files in the bundle's place.
      for (const p of ['bin', 'lib', 'skills', 'scripts', 'shared', 'hooks', 'browser', 'install.sh', 'config.defaults.json', 'config.example.json']) {
        rmSync(join(S, 'bundle', p), { recursive: true, force: true })
        if (existsSync(join(engine, p))) execFileSync('cp', ['-R', join(engine, p), join(S, 'bundle', p)])
      }
    }
  }

  /** The app, in a window of its own with its own user data, on the same home: a second one is a second window. */
  async launch(size = { width: 1360, height: 880 }): Promise<{ app: ElectronApplication; page: Page }> {
    const userData = mkdtempSync(join(this.S, 'user-data-'))
    writeFileSync(join(userData, 'settings.json'), JSON.stringify({ repos: [this.repo('app'), this.repo('api')] }))
    const app = await electron.launch({
      args: [root],
      cwd: root,
      env: { ...this.env, FLOW_APP_BUNDLE: join(this.S, 'bundle'), FLOW_APP_USER_DATA: userData, FLOW_APP_INHERIT_ENV: '1', FLOW_APP_SETUP: '0', FLOW_APP_HIDDEN: '1' }
    })
    this.apps.push(app)
    await app.evaluate(({ shell }) => {
      shell.openExternal = async () => {}
    })
    const page = await app.firstWindow()
    page.on('pageerror', (e) => console.log('pageerror:', (e.stack ?? e.message).slice(0, 1500)))
    await resize(app, page, size)
    await expect(page.getByTestId('board')).toBeVisible({ timeout: 60_000 })
    if (!this.flow) {
      const copies = readdirSync(join(userData, 'engine')).filter((n) => !n.startsWith('.'))
      this.flow = join(userData, 'engine', copies[0], 'bin', 'flow')
    }
    return { app, page }
  }

  /** Where the service is now (it is asked again after a restart). */
  endpoint(fresh = false) {
    if (!this.ep || fresh) this.ep = JSON.parse(this.sh('python3', [this.flow, 'home', 'start', '--json']).split('\n').pop() || '{}') as { port: number; token: string }
    return this.ep!
  }

  async api<T>(method: string, path: string, body?: unknown): Promise<T> {
    const { port, token } = this.endpoint()
    const r = await fetch(`http://127.0.0.1:${port}${path}`, { method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
    const text = await r.text()
    if (!r.ok) throw new Error(`${method} ${path}: ${r.status} ${text}`)
    return JSON.parse(text) as T
  }

  /** A new chat, made as the app makes one. */
  async chat(title: string, repos: { repo: string; branch?: string }[]): Promise<string> {
    return (await this.api<{ id: string }>('POST', '/api/chats', { repos, title })).id
  }

  now = async (id: string) => (await this.api<{ chat: ChatNow }>('GET', `/api/chats/${id}`)).chat

  /** What the pass after the next answers drafts; nothing: the stand-in's own reading (the offered changes stay). */
  script(answer?: unknown) {
    if (answer === undefined) rmSync(this.count('draft-build-answer.json'), { force: true })
    else writeFileSync(this.count('draft-build-answer.json'), JSON.stringify(answer))
  }

  hold(what: 'card' | 'plan', on: boolean) {
    const path = what === 'card' ? join(this.S, 'hold-card') : this.count('plan-turn-hold')
    if (on) writeFileSync(path, '1')
    else rmSync(path, { force: true })
  }

  /** The base a card's branch started from in a repository, by the commit under it: 'init' is main's, 'release 2'
   * release-2's. */
  startedFrom = (name: string, branch: string) => this.sh('git', ['log', '-1', '--format=%s', branch], this.repo(name))

  /** Ends Flow's service as a crash does, with everything it was running: the processes this home's service started,
   * each by its own id. */
  async endService() {
    const { port } = this.endpoint()
    const { pid } = (await (await fetch(`http://127.0.0.1:${port}/health`)).json()) as { pid: number }
    const table = execFileSync('ps', ['-axo', 'pid=,ppid='], { encoding: 'utf8' }).split('\n').map((l) => l.trim().split(/\s+/).map(Number))
    const under = (of: number): number[] => table.filter(([, parent]) => parent === of).flatMap(([child]) => [child, ...under(child)])
    for (const p of [pid, ...under(pid)]) {
      try {
        process.kill(p, 'SIGKILL')
      } catch {
        // already gone
      }
    }
    this.ep = null
    await expect.poll(() => fetch(`http://127.0.0.1:${port}/health`).then(() => true, () => false), { timeout: 15_000 }).toBe(false)
  }

  /** A branch gone from a repository, here and on its origin; returns the commit it was at. */
  dropBranch(name: string, branch: string): string {
    const was = this.sh('git', ['rev-parse', branch], this.repo(name))
    this.sh('git', ['push', '-q', 'origin', '--delete', branch], this.repo(name))
    this.sh('git', ['branch', '-qD', branch], this.repo(name))
    return was
  }

  /** The branch back as it was. */
  restoreBranch(name: string, branch: string, was: string) {
    this.sh('git', ['branch', branch, was], this.repo(name))
    this.sh('git', ['push', '-q', 'origin', branch], this.repo(name))
  }

  branches = (name: string) => this.sh('git', ['branch', '--format=%(refname:short)'], this.repo(name)).split('\n').filter((b) => b && b !== 'main' && b !== 'release-2').sort()

  async close() {
    this.hold('card', false)
    this.hold('plan', false)
    for (const app of this.apps) await closeApp(app)
    try {
      if (this.flow) this.sh('python3', [this.flow, 'home', 'stop'])
    } catch {
      // not running
    }
    if (!process.env.FLOW_APP_LIVE_KEEP) rmSync(this.S, { recursive: true, force: true })
    else console.log(`kept ${this.S}`)
  }
}

async function resize(app: ElectronApplication, page: Page, size: { width: number; height: number }) {
  await app.evaluate(({ BrowserWindow }, s) => BrowserWindow.getAllWindows()[0].setContentSize(s.width, s.height), size)
  await page.setViewportSize(size)
}

/** The window at the two sizes the rows and the sheet must fit, in light and dark. */
async function shot(app: ElectronApplication, page: Page, name: string) {
  mkdirSync(shots, { recursive: true })
  for (const size of [{ width: 1134, height: 720 }, { width: 1470, height: 900 }]) {
    await resize(app, page, size)
    for (const theme of ['light', 'dark'] as const) {
      await app.evaluate(({ nativeTheme }, t) => (nativeTheme.themeSource = t), theme)
      await page.emulateMedia({ colorScheme: theme })
      await page.waitForTimeout(250)
      await screenshot(page, join(shots, `${name}-${size.width}-${theme}.png`))
    }
  }
  await app.evaluate(({ nativeTheme }) => (nativeTheme.themeSource = 'light'))
  await page.emulateMedia({ colorScheme: 'light' })
  await resize(app, page, { width: 1360, height: 880 })
}

const note = (what: string, decided: string) => `${what}\n\nDecided:\n- ${decided}`
/** Three changes for the app, the third after the second. */
const THREE = {
  changes: [
    { id: 'new-1', title: 'Invoice PDFs', line: 'Each invoice can be downloaded as a PDF.', repos: ['app'], notes: note('Let people download each invoice as a PDF.', 'One PDF per invoice.') },
    { id: 'new-2', title: 'Export orders as CSV', line: 'People download their orders as a CSV file.', repos: ['app'], notes: note('Add a CSV export of the orders.', 'One row per order.') },
    { id: 'new-3', title: 'Weekly summary email', line: 'A weekly email sums up the exports.', repos: ['app'], notes: note('Send a weekly email that sums up the exports.', 'On Mondays.'), after: 'new-2', waits: 'After the export' }
  ],
  dropped: []
}

/** One window's view of the chat page. */
function at(page: Page) {
  const rows = () => page.getByTestId('chat-change')
  const v = {
    page,
    box: () => page.getByTestId('composer-input'),
    rows,
    row: (title: string) => rows().filter({ hasText: title }),
    sheet: () => page.getByTestId('build-sheet'),
    inSheet: () => page.getByTestId('build-change'),
    links: () => page.getByTestId('chat-change-card'),
    async open(title: string) {
      await page.getByTestId('nav-chat').click()
      await page.getByTestId('repo-chat-row').filter({ hasText: title }).click()
      await expect(page.getByTestId('repo-chat-heading')).toHaveText(title)
    },
    async say(text: string) {
      await v.box().fill(text)
      await v.box().press('Enter')
    },
    answered: () => expect(page.getByTestId('turn').last()).toHaveAttribute('data-state', 'done', { timeout: 60_000 }),
    /** A card opened in Build, on its conversation. */
    opened: (title: string) => expect(page.getByTestId('crumb')).toHaveText(title, { timeout: 60_000 })
  }
  return v
}

test.describe('on this engine', () => {
  const live = new Live()
  let app: ElectronApplication
  let page: Page
  let ui: ReturnType<typeof at>

  test.beforeAll(async () => {
    await live.setup()
    ;({ app, page } = await live.launch())
    ui = at(page)
  })
  test.afterAll(() => live.close())
  test.afterEach(async ({}, info) => {
    // A failure leaves a picture of every window beside its trace.
    if (info.status !== info.expectedStatus) {
      for (const [n, a] of live.apps.entries()) await screenshot(await a.firstWindow(), info.outputPath(`window-${n + 1}.png`)).catch(() => {})
    }
    live.hold('card', false)
    live.hold('plan', false)
    live.script()
  })

  /** A chat about the app that settled on the three changes, open in the window. */
  async function three(title: string, repos: { repo: string; branch?: string }[] = [{ repo: live.repo('app') }], answer: unknown = THREE) {
    const id = await live.chat(title, repos)
    await ui.open(title)
    live.script(answer)
    await ui.say('What should we build?')
    await ui.answered()
    await expect(ui.rows()).toHaveCount((answer as typeof THREE).changes.length, { timeout: 30_000 })
    live.script()
    return id
  }

  test('(a), (h): two changes started from the sheet say Starting at once, link before planning answers, and the list of chats counts them', async () => {
    const id = await three('Invoices and exports')
    await expect(page.getByTestId('chat-change-title')).toHaveText(['Invoice PDFs', 'Export orders as CSV', 'Weekly summary email'])
    await expect(ui.row('Weekly summary email').getByTestId('chat-change-waits')).toHaveText('After the export')
    await shot(app, page, 'rows')

    // Build all that can start now: the two ready ones, never the one that waits.
    await page.getByTestId('chat-build-all').click()
    await expect(page.getByTestId('build-heading')).toHaveText('Build 2 changes')
    await expect(ui.inSheet().nth(0).getByTestId('build-title')).toHaveValue('Invoice PDFs')
    await expect(ui.inSheet().nth(1).getByTestId('build-title')).toHaveValue('Export orders as CSV')
    await ui.inSheet().nth(0).getByTestId('build-title').fill('Invoice PDFs for every order')
    await shot(app, page, 'sheet-several')

    // The cards are held back before they exist, and planning after: each row says Starting in the same moment.
    live.hold('card', true)
    live.hold('plan', true)
    await page.getByTestId('build-start').click()
    await expect(ui.row('Invoice PDFs for every order')).toHaveAttribute('data-state', 'starting')
    await expect(ui.row('Export orders as CSV')).toHaveAttribute('data-state', 'starting')
    await expect(ui.sheet()).toHaveCount(0)
    // The person stays in the chat, its box ready.
    await expect(ui.box()).toBeEnabled()
    // The chat itself says so, with the words the sheet held: a reload shows Starting too.
    await expect.poll(async () => (await live.now(id)).changes!.map((c) => [c.title, c.state]), { timeout: 30_000 }).toEqual([
      ['Invoice PDFs for every order', 'starting'], ['Export orders as CSV', 'starting'], ['Weekly summary email', 'offered']])
    await shot(app, page, 'starting')
    await page.reload()
    await ui.open('Invoices and exports')
    await expect(ui.row('Invoice PDFs for every order')).toHaveAttribute('data-state', 'starting')
    await expect(ui.row('Export orders as CSV')).toHaveAttribute('data-state', 'starting')

    // The cards exist: each row links to its card, while planning has not answered.
    live.hold('card', false)
    await expect(ui.links()).toHaveCount(2, { timeout: 60_000 })
    await expect(ui.links()).toHaveText(['Building: Invoice PDFs for every order', 'Building: Export orders as CSV'])
    expect(existsSync(live.count('plan-turn-hold'))).toBe(true)
    const chat = await live.now(id)
    expect(chat.cards.map((c) => [c.title, c.change])).toEqual([['Invoice PDFs for every order', 'ch1'], ['Export orders as CSV', 'ch2']])
    for (const c of chat.cards) expect(existsSync(join(live.S, 'work', c.task, 'plan.md'))).toBe(false)
    await shot(app, page, 'links')
    // The links are the chat's own: they are there after a reload.
    await page.reload()
    await ui.open('Invoices and exports')
    await expect(ui.links()).toHaveText(['Building: Invoice PDFs for every order', 'Building: Export orders as CSV'])
    await expect(ui.row('Weekly summary email')).toHaveAttribute('data-state', 'offered')
    // One branch each, in the app's repository.
    expect(live.branches('app')).toHaveLength(2)

    // A row's link opens its card, which is still planning.
    await ui.links().nth(1).click()
    await ui.opened('Export orders as CSV')
    live.hold('plan', false)

    // The change that waits can be started all the same; started alone, its card opens in Build.
    await ui.open('Invoices and exports')
    await ui.row('Weekly summary email').getByTestId('chat-ready-build').click()
    await expect(page.getByTestId('build-waits')).toContainText('After the export')
    await page.getByTestId('build-start').click()
    await ui.opened('Weekly summary email')
    await expect.poll(async () => (await live.now(id)).cards.length, { timeout: 60_000 }).toBe(3)
    // (h) The list of chats names the newest card and how many more.
    await page.getByTestId('nav-chat').click()
    await expect(page.getByTestId('repo-chat-row').filter({ hasText: 'Invoices and exports' }).getByTestId('repo-chat-row-building')).toHaveText('Building: Weekly summary email and 2 more')
    await shot(app, page, 'list-of-chats')
  })

  test('(b): one start fails on a base branch that is gone while the other starts; the reason is the chat’s, and Try again and another base both work', async () => {
    test.setTimeout(300_000)
    const TITLE = 'Refunds in the app and the API'
    // The chat reads release-2 of the API.
    const id = await three(TITLE, [{ repo: live.repo('app') }, { repo: live.repo('api'), branch: 'release-2' }], {
      changes: [
        { id: 'new-1', title: 'Email a receipt for each refund', line: 'The customer gets an email for each refund.', repos: ['api'], notes: note('Send an email for each refund.', 'One email per refund.') },
        { id: 'new-2', title: 'Refund button on the order page', line: 'An order can be refunded from its page.', repos: ['app'], notes: note('Add a refund button to the order page.', 'Only for paid orders.') },
        { id: 'new-3', title: 'Log each refund', line: 'Each refund is written to the audit log.', repos: ['api'], notes: note('Write each refund to the audit log.', 'With who refunded it.') }
      ],
      dropped: []
    })
    // The branch goes, here and on its origin.
    const was = live.dropBranch('api', 'release-2')

    await page.getByTestId('chat-build-all').click()
    await expect(page.getByTestId('build-heading')).toHaveText('Build 3 changes')
    // One base branch for each repository the changes cover, the API's the branch the chat read.
    await expect(page.getByTestId('build-base-row')).toHaveCount(2)
    await expect(page.getByTestId('build-base-2-value')).toHaveText('release-2')
    await page.getByTestId('build-start').click()
    // The app's change starts; the two for the API say why they did not, each on its own row.
    await expect(ui.row('Refund button on the order page').getByTestId('chat-change-card')).toBeVisible({ timeout: 60_000 })
    const gone = /api has no branch called release-2/
    for (const title of ['Email a receipt for each refund', 'Log each refund']) {
      await expect(ui.row(title)).toHaveAttribute('data-state', 'failed', { timeout: 60_000 })
      await expect(ui.row(title).getByTestId('chat-change-failed')).toHaveText(gone)
      await expect(ui.row(title).getByTestId('chat-change-retry')).toBeVisible()
    }
    // The reason is kept on the chat, not in the window.
    expect((await live.now(id)).changes!.map((c) => [c.state, c.failed?.reason ?? null])).toEqual([['offered', 'no_base'], ['started', null], ['offered', 'no_base']])
    await shot(app, page, 'failed')
    await page.getByTestId('nav-build').click()
    await ui.open(TITLE)
    await expect(ui.row('Log each refund').getByTestId('chat-change-failed')).toHaveText(gone)
    await page.reload()
    await ui.open(TITLE)
    await expect(ui.row('Log each refund').getByTestId('chat-change-failed')).toHaveText(gone)
    await expect(ui.row('Email a receipt for each refund').getByTestId('chat-change-failed')).toHaveText(gone)

    // Another base branch: the card is made, and the reason goes.
    await ui.row('Log each refund').getByTestId('chat-ready-build').click()
    await page.getByTestId('build-base-button').click()
    await page.getByTestId('build-base-option').filter({ hasText: 'main' }).click()
    await page.getByTestId('build-start').click()
    await ui.opened('Log each refund')
    await ui.open(TITLE)
    await expect(ui.row('Log each refund').getByTestId('chat-change-card')).toBeVisible({ timeout: 60_000 })

    // The branch is back: Try again makes the card from it, with the words the change had.
    live.restoreBranch('api', 'release-2', was)
    await ui.row('Email a receipt for each refund').getByTestId('chat-change-retry').click()
    await expect(ui.row('Email a receipt for each refund').getByTestId('chat-change-card')).toBeVisible({ timeout: 60_000 })
    const chat = await live.now(id)
    expect(chat.changes!.map((c) => [c.state, c.failed])).toEqual([['started', null], ['started', null], ['started', null]])
    expect(chat.cards).toHaveLength(3)
    // Each card covers only its change's repository.
    const task = (title: string) => chat.changes!.find((c) => c.title === title)!.card!.task
    expect(live.branches('app')).toEqual(expect.arrayContaining([task('Refund button on the order page')]))
    expect(live.branches('api')).toEqual([task('Email a receipt for each refund'), task('Log each refund')].sort())
    expect(live.branches('app')).not.toContain(task('Log each refund'))
    // Each from the base it was started with: the other base picked in the sheet, and on Try again the one the
    // failed start named.
    expect([live.startedFrom('api', task('Log each refund')), live.startedFrom('api', task('Email a receipt for each refund'))]).toEqual(['init', 'release 2'])
  })

  test('a lone start that makes no card brings the person back to the chat, and Try again starts from the base they picked, after a reload too', async () => {
    test.setTimeout(300_000)
    const TITLE = 'Coupons at checkout'
    const id = await three(TITLE, undefined, {
      changes: [
        { id: 'new-1', title: 'Take a coupon at checkout', line: 'A coupon lowers the total.', repos: ['app'], notes: note('Coupons at checkout.', 'One per order.') },
        { id: 'new-2', title: 'List the coupons used', line: 'A page lists the coupons used.', repos: ['app'], notes: note('List used coupons.', 'By month.') }
      ],
      dropped: []
    })
    // The chat read no branch of the app: the person picks release-2 in the sheet, which is gone by the time Flow
    // starts from it.
    await ui.row('Take a coupon at checkout').getByTestId('chat-ready-build').click()
    await expect(page.getByTestId('build-base-value')).toHaveText('main')
    await page.getByTestId('build-base-button').click()
    await page.getByTestId('build-base-option').filter({ hasText: 'release-2' }).click()
    await expect(page.getByTestId('build-base-value')).toHaveText('release-2')
    const was = live.dropBranch('app', 'release-2')
    await page.getByTestId('build-start').click()
    // No card: the person is back in the chat, whose row says why and offers Try again; never a page that can only
    // say it failed.
    const row = ui.row('Take a coupon at checkout')
    await expect(row.getByTestId('chat-change-failed')).toHaveText(/app has no branch called release-2/, { timeout: 60_000 })
    await expect(page.getByTestId('repo-chat-heading')).toHaveText(TITLE)
    await expect(row.getByTestId('chat-change-retry')).toBeVisible()
    await expect(page.getByTestId('next')).toHaveCount(0)
    await expect(ui.box()).toBeEnabled()
    await shot(app, page, 'failed-alone')
    // The branch is back, and the app is started anew: it knows nothing of the pick. Flow kept it with the change.
    live.restoreBranch('app', 'release-2', was)
    await page.reload()
    await ui.open(TITLE)
    await expect(row.getByTestId('chat-change-failed')).toHaveText(/app has no branch called release-2/)
    await row.getByTestId('chat-change-retry').click()
    await expect(row.getByTestId('chat-change-card')).toBeVisible({ timeout: 60_000 })
    const made = (await live.now(id)).changes![0].card!.task
    expect(live.startedFrom('app', made)).toBe('release 2')
  })

  test('Build this at the top takes the click while Flow answers, and fills the sheet in when the answer ends', async () => {
    const TITLE = 'Tags on products'
    await three(TITLE, undefined, {
      changes: [
        { id: 'new-1', title: 'Add tags to products', line: 'A product can carry tags.', repos: ['app'], notes: note('Tags on products.', 'Free text.') },
        { id: 'new-2', title: 'Filter products by tag', line: 'The products page filters by tag.', repos: ['app'], notes: note('Filter by tag.', 'One tag at a time.') }
      ],
      dropped: []
    })
    writeFileSync(live.count('repochat-turn-hold'), '1')
    try {
      await ui.say('Should a tag have a colour?')
      await expect(page.getByTestId('turn').last()).toHaveAttribute('data-state', 'running', { timeout: 30_000 })
      // Never off because Flow is busy: the sheet opens at once and says what it waits for, with Cancel.
      await expect(page.getByTestId('chat-build')).toBeEnabled()
      await page.getByTestId('chat-build').click()
      await expect(page.getByTestId('build-waiting')).toHaveText('Flow is still answering. It writes what to build when its answer ends.')
      await page.getByTestId('build-cancel').click()
      await expect(ui.sheet()).toHaveCount(0)
      await page.getByTestId('chat-build').click()
      await expect(page.getByTestId('build-waiting')).toBeVisible()
      await shot(app, page, 'waiting-for-the-answer')
    } finally {
      rmSync(live.count('repochat-turn-hold'), { force: true })
    }
    // The answer ends: what the button offers then, asked of Flow, with nothing more to click.
    await expect(page.getByTestId('build-heading')).toHaveText('Build 2 changes', { timeout: 60_000 })
    await expect(ui.inSheet().nth(0).getByTestId('build-title')).toHaveValue('Add tags to products')
    await expect(page.getByTestId('build-start')).toBeEnabled()
    await page.keyboard.press('Escape')
  })

  test('(c): “start 1 and 2” opens the sheet for the answer that just arrived, never on return or after a reload', async () => {
    const TITLE = 'Search on the orders page'
    const id = await three(TITLE, undefined, {
      changes: [
        { id: 'new-1', title: 'Search orders by customer', line: 'The orders page finds orders by customer name.', repos: ['app'], notes: note('Search orders by customer name.', 'Any part of the name.') },
        { id: 'new-2', title: 'Filter orders by state', line: 'The orders page filters by paid, sent and refunded.', repos: ['app'], notes: note('Filter orders by state.', 'Three states.') },
        { id: 'new-3', title: 'Remember the last search', line: 'The orders page opens on the last search.', repos: ['app'], notes: note('Remember the last search.', 'Per person.') }
      ],
      dropped: []
    })
    await ui.say('start 1 and 2')
    await expect(ui.sheet()).toBeVisible({ timeout: 60_000 })
    await expect(page.getByTestId('build-heading')).toHaveText('Build 2 changes')
    await expect(ui.inSheet().nth(0).getByTestId('build-title')).toHaveValue('Search orders by customer')
    await expect(ui.inSheet().nth(1).getByTestId('build-title')).toHaveValue('Filter orders by state')
    // Nothing starts until the click: Escape leaves every row offered, with no card and no branch.
    const before = live.branches('app')
    await page.keyboard.press('Escape')
    await expect(ui.sheet()).toHaveCount(0)
    await expect(ui.rows()).toHaveCount(3)
    const chat = await live.now(id)
    expect([chat.cards, chat.changes!.map((c) => c.state)]).toEqual([[], ['offered', 'offered', 'offered']])
    expect(live.branches('app')).toEqual(before)

    // The same, with the person on another page when the answer ends: no sheet there, none on return, none after a
    // reload. The rows are there to start from.
    writeFileSync(live.count('repochat-turn-hold'), '1')
    await ui.say('start 1 and 2')
    await page.getByTestId('nav-build').click()
    await expect(page.getByTestId('board')).toBeVisible()
    rmSync(live.count('repochat-turn-hold'))
    await expect.poll(async () => {
      const c = await live.now(id)
      return !c.running && c.asked?.ids.join()
    }, { timeout: 60_000 }).toBe('ch1,ch2')
    await page.waitForTimeout(1500)
    await expect(ui.sheet()).toHaveCount(0)
    await ui.open(TITLE)
    await expect(ui.rows()).toHaveCount(3)
    await page.waitForTimeout(1500)
    await expect(ui.sheet()).toHaveCount(0)
    await page.reload()
    await ui.open(TITLE)
    await expect(ui.rows()).toHaveCount(3)
    await page.waitForTimeout(1500)
    await expect(ui.sheet()).toHaveCount(0)
    expect((await live.now(id)).cards).toEqual([])
  })

  test('(d): a double click, two requests at once and two windows give each change one card, and the second is told it has already started', async () => {
    test.setTimeout(300_000)
    const TITLE = 'Tidy the settings page'
    const id = await three(TITLE, undefined, {
      changes: [
        { id: 'new-1', title: 'Group the settings by area', line: 'Settings are grouped under headings.', repos: ['app'], notes: note('Group the settings.', 'Four areas.') },
        { id: 'new-2', title: 'Search the settings', line: 'A box finds a setting by name.', repos: ['app'], notes: note('Search the settings.', 'By name only.') },
        { id: 'new-3', title: 'Show what a setting changed', line: 'Each setting says when it was last changed.', repos: ['app'], notes: note('Show the last change.', 'Date and person.') },
        { id: 'new-4', title: 'Reset a setting to its default', line: 'Each setting can go back to its default.', repos: ['app'], notes: note('Reset to default.', 'One setting at a time.') }
      ],
      dropped: []
    })
    const started = async () => (await live.now(id)).changes!.map((c) => c.state)
    const one = (c: Change) => ({ changes: [{ id: c.id, title: c.title, notes: c.notes }], bases: {} })
    const list = (await live.now(id)).changes!

    // A double click on Start: one request reaches Flow, one card.
    await ui.row('Group the settings by area').getByTestId('chat-ready-build').click()
    await page.getByTestId('build-start').dblclick()
    await ui.opened('Group the settings by area')
    await expect.poll(async () => (await started())[0], { timeout: 60_000 }).toBe('started')

    // Two requests for one change at the same moment, as the window sends them: one makes the card, the other is told.
    const both = await page.evaluate(async ([chat, start]) => {
      const f = (window as unknown as { flow: { repoChats: { build: (id: string, s: unknown, on: () => void) => Promise<{ ok: boolean; error?: string; task?: string }> } } }).flow
      return Promise.all([f.repoChats.build(chat as string, start, () => {}), f.repoChats.build(chat as string, start, () => {})])
    }, [id, one(list[1])] as const)
    expect(both.filter((r) => r.ok)).toHaveLength(1)
    expect(both.find((r) => !r.ok)?.error).toMatch(/already start/)

    // A second window, on the same Flow, with the sheet open for a change the first window then starts.
    const second = await live.launch()
    const other = at(second.page)
    await other.open(TITLE)
    await other.row('Show what a setting changed').getByTestId('chat-ready-build').click()
    await expect(other.sheet()).toBeVisible()
    // While the first window's start still holds it: the second is told it is already starting, and makes nothing.
    live.hold('card', true)
    await ui.open(TITLE)
    await ui.row('Show what a setting changed').getByTestId('chat-ready-build').click()
    await page.getByTestId('build-start').click()
    await expect.poll(async () => (await started())[2], { timeout: 60_000 }).toBe('starting')
    await second.page.getByTestId('build-start').click()
    await expect(second.page.getByTestId('toast')).toHaveText(/“Show what a setting changed” is already starting\./, { timeout: 30_000 })
    // It is back in its chat, where the row says Starting: no page that says it could not create the change, and
    // no Build this for a change that is on its way.
    await expect(second.page.getByTestId('repo-chat-heading')).toHaveText(TITLE)
    await expect(other.row('Show what a setting changed')).toHaveAttribute('data-state', 'starting')
    await expect(second.page.getByText(/Couldn.t create the change/)).toHaveCount(0)
    await screenshot(second.page, join(shots, 'already-starting.png')).catch(() => {})
    live.hold('card', false)
    // The first window ends on the one card, and the second window's row links to it.
    await ui.opened('Show what a setting changed')
    await expect(other.row('Show what a setting changed').getByTestId('chat-change-card')).toBeVisible({ timeout: 60_000 })
    await other.row('Show what a setting changed').getByTestId('chat-change-card').click()
    await other.opened('Show what a setting changed')

    // The card already exists when the second window clicks: it is told the change has already started, and opens
    // that card.
    await other.open(TITLE)
    await other.row('Reset a setting to its default').getByTestId('chat-ready-build').click()
    await expect(other.sheet()).toBeVisible()
    await ui.open(TITLE)
    await ui.row('Reset a setting to its default').getByTestId('chat-ready-build').click()
    await page.getByTestId('build-start').click()
    await expect.poll(async () => (await started())[3], { timeout: 60_000 }).toBe('started')
    await second.page.getByTestId('build-start').click()
    await expect(second.page.getByTestId('toast')).toHaveText(/“Reset a setting to its default” has already started\./, { timeout: 30_000 })
    await screenshot(second.page, join(shots, 'already-started.png')).catch(() => {})
    await other.opened('Reset a setting to its default')
    await expect(second.page.getByTestId('tab-conversation')).toBeVisible({ timeout: 60_000 })
    // In the second window's chat, every row links to its card.
    await other.open(TITLE)
    await expect(other.links()).toHaveCount(4, { timeout: 30_000 })

    // One card and one branch for each change.
    const chat = await live.now(id)
    expect(chat.changes!.map((c) => c.state)).toEqual(['started', 'started', 'started', 'started'])
    expect(chat.cards).toHaveLength(4)
    expect(new Set(chat.cards.map((c) => c.task)).size).toBe(4)
    for (const c of chat.cards) expect(live.branches('app')).toContain(c.task)
    expect(live.branches('app').filter((b) => /settings|setting/.test(b))).toHaveLength(4)
    await closeApp(second.app)
    live.apps = live.apps.filter((a) => a !== second.app)
  })

  test('two windows get the same kept draft from Build this at the top, and starting it from both makes one card', async () => {
    test.setTimeout(300_000)
    const TITLE = 'The average of an empty basket'
    const id = await live.chat(TITLE, [{ repo: live.repo('app') }])
    await ui.open(TITLE)
    live.script({ changes: [], dropped: [] })
    await ui.say('What does average do with an empty list?')
    await ui.answered()
    live.script()
    const second = await live.launch()
    const other = at(second.page)
    await other.open(TITLE)
    // Both ask at the same moment: one draft is written, and both sheets hold it.
    await Promise.all([page.getByTestId('chat-build').click(), second.page.getByTestId('chat-build').click()])
    await expect(page.getByTestId('build-title')).toHaveValue('Average of an empty list is 0', { timeout: 60_000 })
    await expect(second.page.getByTestId('build-title')).toHaveValue('Average of an empty list is 0', { timeout: 60_000 })
    const drafts = (await live.now(id)).changes!
    expect(drafts.map((c) => [c.title, c.state])).toEqual([['Average of an empty list is 0', 'offered']])
    // The first window starts it, held before its card exists; the second window's sheet, left open, starts the
    // same change and never a second one.
    live.hold('card', true)
    await page.getByTestId('build-start').click()
    await expect.poll(async () => (await live.now(id)).changes![0].state, { timeout: 60_000 }).toBe('starting')
    await second.page.getByTestId('build-start').click()
    await expect(second.page.getByTestId('toast')).toHaveText(/is already starting\./, { timeout: 30_000 })
    await expect(second.page.getByTestId('repo-chat-heading')).toHaveText(TITLE)
    await expect(second.page.getByTestId('chat-starting')).toContainText('Average of an empty list is 0')
    // Build this at the top, asked while the draft's card is still being made.
    await second.page.getByTestId('chat-build').click()
    // Nothing is left to offer, and the one change has no card yet: the sheet names it as starting, never as
    // started with nothing to show for it.
    await expect(second.page.getByTestId('build-all-started')).toContainText('Everything this chat settled is starting or has started.', { timeout: 60_000 })
    await expect(second.page.getByTestId('build-starting-change')).toHaveText('Starting: Average of an empty list is 0')
    await expect(second.page.getByTestId('build-start')).toHaveCount(0)
    await screenshot(second.page, join(shots, 'top-while-draft-starting.png')).catch(() => {})
    await second.page.keyboard.press('Escape')
    live.hold('card', false)
    await ui.opened('Average of an empty list is 0')
    await expect(second.page.getByTestId('chat-built')).toHaveText('Building: Average of an empty list is 0', { timeout: 60_000 })
    const chat = await live.now(id)
    expect([chat.changes!.map((c) => c.state), chat.cards.length]).toEqual([['started'], 1])
    expect(live.branches('app').filter((b) => /average/.test(b) && b === chat.cards[0].task)).toHaveLength(1)
    await closeApp(second.app)
    live.apps = live.apps.filter((a) => a !== second.app)
  })

  test('(e): Build this at the top offers the ready changes, else the waiting ones, else the ones set aside, else Flow’s draft, and says when everything has started', async () => {
    test.setTimeout(300_000)
    const top = () => page.getByTestId('chat-build')
    // Ready ones: the two that wait for nothing.
    await three('Labels on the orders page', undefined, {
      changes: [
        { id: 'new-1', title: 'Add labels to orders', line: 'An order can carry labels.', repos: ['app'], notes: note('Labels on orders.', 'Free text.') },
        { id: 'new-2', title: 'Colour the labels', line: 'Each label has a colour.', repos: ['app'], notes: note('Colours for labels.', 'Eight colours.') },
        { id: 'new-3', title: 'Filter orders by label', line: 'The orders page filters by label.', repos: ['app'], notes: note('Filter by label.', 'One label at a time.'), after: 'new-1', waits: 'After the labels' }
      ],
      dropped: []
    })
    await top().click()
    await expect(page.getByTestId('build-heading')).toHaveText('Build 2 changes')
    await expect(ui.inSheet().nth(1).getByTestId('build-title')).toHaveValue('Colour the labels')
    await page.keyboard.press('Escape')

    // Every row waits: the waiting ones.
    await three('A digest and its settings', undefined, {
      changes: [
        { id: 'new-1', title: 'Send a daily digest', line: 'A daily email lists new orders.', repos: ['app'], notes: note('A daily digest.', 'At 8 in the morning.'), waits: 'After the mail move' },
        { id: 'new-2', title: 'Let people turn the digest off', line: 'A setting turns the digest off.', repos: ['app'], notes: note('A setting for the digest.', 'Per person.'), after: 'new-1', waits: 'After the digest' }
      ],
      dropped: []
    })
    await top().click()
    await expect(page.getByTestId('build-heading')).toHaveText('Build 2 changes')
    await expect(ui.inSheet().nth(0).getByTestId('build-waits')).toContainText('After the mail move')
    await page.keyboard.press('Escape')

    // Its only change set aside with Not yet: that one.
    const aside = await live.chat('Archive old projects', [{ repo: live.repo('app') }])
    await ui.open('Archive old projects')
    live.script({ changes: [{ id: 'new-1', title: 'Archive projects from the sidebar', line: 'A project can be archived.', repos: ['app'], notes: note('Archive a project.', 'From the sidebar.') }], dropped: [] })
    await ui.say('What should we build?')
    await ui.answered()
    await expect(page.getByTestId('chat-ready-title')).toHaveText('Archive projects from the sidebar', { timeout: 30_000 })
    live.script()
    await page.getByTestId('chat-not-yet').click()
    await expect(page.getByTestId('chat-ready')).toHaveCount(0)
    await expect.poll(async () => (await live.now(aside)).changes![0].state).toBe('aside')
    await top().click()
    await expect(page.getByTestId('build-title')).toHaveValue('Archive projects from the sidebar')
    await page.keyboard.press('Escape')

    // Nothing proposed: Flow drafts from the conversation, keeps the draft, and gives the same one again.
    const none = await live.chat('The average of nothing', [{ repo: live.repo('app') }])
    await ui.open('The average of nothing')
    live.script({ changes: [], dropped: [] })
    await ui.say('What does average do with an empty list?')
    await ui.answered()
    live.script()
    await expect(ui.rows()).toHaveCount(0)
    await top().click()
    await expect(page.getByTestId('build-title')).toHaveValue('Average of an empty list is 0', { timeout: 60_000 })
    await page.keyboard.press('Escape')
    const draft = (await live.now(none)).changes!
    expect(draft.map((c) => [c.title, c.state, c.row])).toEqual([['Average of an empty list is 0', 'offered', false]])
    // No prompt of its own for a draft the person closed.
    await expect(page.getByTestId('chat-ready')).toHaveCount(0)
    await top().click()
    await expect(page.getByTestId('build-title')).toHaveValue('Average of an empty list is 0')
    expect((await live.now(none)).changes!.map((c) => c.id)).toEqual(draft.map((c) => c.id))
    await page.getByTestId('build-start').click()
    await ui.opened('Average of an empty list is 0')
    await expect.poll(async () => (await live.now(none)).cards.length, { timeout: 60_000 }).toBe(1)

    // Everything settled has started: the sheet says so and links to the card; nothing is made.
    await ui.open('The average of nothing')
    await top().click()
    await expect(page.getByTestId('build-all-started')).toContainText('Everything this chat settled has started', { timeout: 60_000 })
    await expect(page.getByTestId('build-started-card')).toHaveText('Building: Average of an empty list is 0')
    await expect(page.getByTestId('build-start')).toHaveCount(0)
    await shot(app, page, 'all-started')
    await page.getByTestId('build-started-card').click()
    await ui.opened('Average of an empty list is 0')
    expect((await live.now(none)).cards).toHaveLength(1)
  })

  test('(f): in a chat about two repositories each card covers only its repositories, and each repository starts from its own base', async () => {
    test.setTimeout(300_000)
    const TITLE = 'Gift cards'
    const id = await three(TITLE, [{ repo: live.repo('app') }, { repo: live.repo('api'), branch: 'release-2' }], {
      changes: [
        { id: 'new-1', title: 'Sell gift cards in the shop', line: 'A gift card can be bought like a product.', repos: ['app'], notes: note('Sell gift cards.', 'Three amounts.') },
        { id: 'new-2', title: 'Pay with a gift card', line: 'A gift card pays for an order.', repos: ['app', 'api'], notes: note('Pay with a gift card.', 'One card per order.') },
        { id: 'new-3', title: 'Report on gift cards sold', line: 'A report lists the gift cards sold.', repos: ['api'], notes: note('Report gift cards.', 'By month.') }
      ],
      dropped: []
    })
    // The one for the API only: one base branch, the one the chat read there.
    await ui.row('Report on gift cards sold').getByTestId('chat-ready-build').click()
    await expect(page.locator('[data-testid=build-repo-toggle][aria-pressed=true]')).toHaveText(['api'])
    await expect(page.getByTestId('build-bases')).toHaveCount(0)
    await expect(page.getByTestId('build-base-value')).toHaveText('release-2')
    await page.getByTestId('build-start').click()
    await ui.opened('Report on gift cards sold')

    // The other two together: one picker for each repository, and the pick for the app holds for both.
    await ui.open(TITLE)
    await page.getByTestId('chat-build-all').click()
    await expect(page.getByTestId('build-heading')).toHaveText('Build 2 changes')
    await expect(page.getByTestId('build-base-row')).toHaveCount(2)
    await expect(page.getByTestId('build-base-value')).toHaveText('main')
    await expect(page.getByTestId('build-base-2-value')).toHaveText('release-2')
    await page.getByTestId('build-base-button').click()
    await page.getByTestId('build-base-option').filter({ hasText: 'release-2' }).click()
    await expect(page.getByTestId('build-base-value')).toHaveText('release-2')
    await shot(app, page, 'sheet-bases')
    await page.getByTestId('build-start').click()
    await expect(ui.links()).toHaveCount(3, { timeout: 90_000 })

    const chat = await live.now(id)
    const task = (title: string) => chat.changes!.find((c) => c.title === title)!.card!.task
    const [sell, pay, report] = ['Sell gift cards in the shop', 'Pay with a gift card', 'Report on gift cards sold'].map(task)
    // The app has the two changes that cover it, the API the two that cover it.
    expect(live.branches('app')).toEqual(expect.arrayContaining([sell, pay]))
    expect(live.branches('app')).not.toContain(report)
    expect(live.branches('api')).toEqual(expect.arrayContaining([pay, report]))
    expect(live.branches('api')).not.toContain(sell)
    // The app's start from the base picked for it; the API's from the branch the chat read there.
    expect([live.startedFrom('app', sell), live.startedFrom('app', pay)]).toEqual(['release 2', 'release 2'])
    expect([live.startedFrom('api', pay), live.startedFrom('api', report)]).toEqual(['release 2', 'release 2'])
  })

  test('(g): Flow’s service ends during planning, and before the card exists: the links stay, and a start that made no card can be tried again', async () => {
    test.setTimeout(300_000)
    const TITLE = 'Notes on an order'
    const id = await three(TITLE, undefined, {
      changes: [
        { id: 'new-1', title: 'Write a note on an order', line: 'Staff can write a note on an order.', repos: ['app'], notes: note('Notes on orders.', 'Plain text.') },
        { id: 'new-2', title: 'Show notes in the order list', line: 'The list marks orders that have notes.', repos: ['app'], notes: note('Mark orders with notes.', 'A small icon.') },
        { id: 'new-3', title: 'Pin a note to the top', line: 'One note can be pinned.', repos: ['app'], notes: note('Pin a note.', 'One per order.') }
      ],
      dropped: []
    })
    // The cards exist and planning has not answered when the service ends.
    live.hold('plan', true)
    await page.getByTestId('chat-build-all').click()
    await ui.inSheet().nth(2).getByTestId('build-remove').click()
    await page.getByTestId('build-start').click()
    await expect(ui.links()).toHaveCount(2, { timeout: 60_000 })
    await live.endService()
    live.hold('plan', false)
    // The app finds Flow again by itself; the chat still links to both cards, and their rows have no Build this.
    await page.reload()
    await ui.open(TITLE)
    await expect(ui.links()).toHaveText(['Building: Write a note on an order', 'Building: Show notes in the order list'], { timeout: 60_000 })
    let chat = await live.now(id)
    expect(chat.changes!.map((c) => c.state)).toEqual(['started', 'started', 'offered'])
    expect(chat.cards).toHaveLength(2)
    // A new start of the same changes is refused, and no second card appears.
    const again = await page.evaluate(async ([c, start]) => {
      const f = (window as unknown as { flow: { repoChats: { build: (id: string, s: unknown, on: () => void) => Promise<{ ok: boolean; error?: string }> } } }).flow
      return f.repoChats.build(c as string, start, () => {})
    }, [id, { changes: chat.changes!.slice(0, 2).map((c) => ({ id: c.id, title: c.title, notes: c.notes })), bases: {} }] as const)
    expect([again.ok, again.error]).toEqual([false, expect.stringMatching(/already started/)])
    expect((await live.now(id)).cards).toHaveLength(2)

    // The service ends before the third change's card exists: the row is back and says so, after the app finds Flow
    // again; Try again makes exactly one card.
    live.hold('card', true)
    await ui.row('Pin a note to the top').getByTestId('chat-ready-build').click()
    await page.getByTestId('build-start').click()
    await expect.poll(async () => (await live.now(id)).changes![2].state, { timeout: 60_000 }).toBe('starting')
    await live.endService()
    live.hold('card', false)
    await page.reload()
    await ui.open(TITLE)
    const row = ui.row('Pin a note to the top')
    await expect(row.getByTestId('chat-change-failed')).toHaveText('Flow stopped before it made the card.', { timeout: 60_000 })
    await shot(app, page, 'stopped')
    await row.getByTestId('chat-change-retry').click()
    await expect(row.getByTestId('chat-change-card')).toBeVisible({ timeout: 60_000 })
    chat = await live.now(id)
    expect(chat.changes!.map((c) => [c.state, c.failed])).toEqual([['started', null], ['started', null], ['started', null]])
    expect(chat.cards).toHaveLength(3)
    expect(new Set(chat.cards.map((c) => c.task)).size).toBe(3)
  })
})

test.describe('on an engine that keeps one draft', () => {
  // The engine as it was before chats kept a list (release 0.7.6), from this repository's history, with its own
  // stand-in agents.
  const OLD = '0f5c8fb'
  let old: string
  let live: Live

  test.beforeAll(async () => {
    old = mkdtempSync(join(tmpdir(), 'flow-app-chat-old-'))
    execFileSync('sh', ['-c', 'git archive --format=tar "$1" -- bin lib skills scripts shared hooks browser install.sh config.defaults.json config.example.json tests/fake_agent.py tests/fake_agent_png.py tests/fixtures | tar -x -C "$0"', old, OLD], { cwd: checkout })
    live = new Live(old)
    await live.setup()
  })
  test.afterAll(async () => {
    await live.close()
    rmSync(old, { recursive: true, force: true })
  })

  test('(i): it still offers its one draft, and Build this makes the card', async () => {
    const { page } = await live.launch()
    const ui = at(page)
    const id = await live.chat('The average of nothing', [{ repo: live.repo('app') }])
    // It answers a chat with no list of changes.
    expect('changes' in (await live.now(id))).toBe(false)
    await ui.open('The average of nothing')
    await ui.say('Average of an empty list should be 0. Build it.')
    await ui.answered()
    // The one prompt, as ever.
    await expect(page.getByTestId('chat-ready-title')).toHaveText('Average of an empty list is 0', { timeout: 60_000 })
    await expect(ui.rows()).toHaveCount(0)
    await page.getByTestId('chat-ready-build').click()
    await expect(page.getByTestId('build-heading')).toHaveText('Build this')
    await expect(page.getByTestId('build-title')).toHaveValue('Average of an empty list is 0')
    await page.getByTestId('build-title').fill('Average of an empty list')
    await page.getByTestId('build-start').click()
    await ui.opened('Average of an empty list')
    await expect.poll(async () => (await live.now(id)).cards.map((c) => c.title), { timeout: 60_000 }).toEqual(['Average of an empty list'])
    expect(live.branches('app')).toHaveLength(1)
    // Back in the chat it links to the card and offers nothing more; no error shows.
    await ui.open('The average of nothing')
    await expect(page.getByTestId('chat-building')).toHaveText('Building: Average of an empty list')
    await expect(page.getByTestId('chat-ready')).toHaveCount(0)
    await expect(page.getByTestId('toast')).toHaveCount(0)
  })
})
