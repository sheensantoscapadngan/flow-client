// A terminal on another machine, outside any card (design.md, "Terminals"): the panel's "+▾" offers the person's other
// machines after this computer's folders, and another machine's page makes the top bar's terminal button a terminal on
// that machine. The shell is the person's own login shell in their home folder there, over the machine's connection.
// Its tab names the machine, a picture pasted into it goes to that machine's Flow and its path there is typed, and a
// machine that can't be reached says so with Try again.
//
// Three machines beside this one, as the demo lists them (FLOW_APP_DEMO_MACHINES): mini is reached the way a real one
// is, through the stand-in ssh (tests/helpers/fake-ssh), with its own HOME and a small flow home here on a port only
// the "machine" has; inference-2 and build-box are the demo's own, which are no real hosts, so theirs is a throwaway
// folder. No real host, nothing in ~/.ssh, and every shell is /bin/sh with a throwaway HOME.
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeApp } from '../helpers/close-app.mts'
import { expectWhole } from '../helpers/whole.mts'

const root = join(import.meta.dirname, '..', '..')
const fakeSsh = join(root, 'tests', 'helpers', 'fake-ssh')
const shots = join(root, 'docs', 'ux')
const HOST = 'mini'
const TOKEN = 'tok-term'
// Only the machine has this port: nothing listens on it on this computer.
const REMOTE_PORT = 8391
const TMP = '/tmp/flow-e2e'

let dir: string
let there: string
let server: Server
let app: ElectronApplication
let page: Page
const uploads: { anyKind: boolean; name: string; path: string }[] = []

test.beforeAll(async () => {
  mkdirSync(TMP, { recursive: true })
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'flow-app-term-machines-')))
  for (const d of ['ssh', 'cm', 'engine/bin', 'user-data', 'home', 'mini-home/work/.app-uploads/attachments']) mkdirSync(join(dir, d), { recursive: true })
  there = join(dir, 'mini-home')
  writeFileSync(join(dir, 'home', '.profile'), "PS1='$ '; export PS1\n")
  // The machine's own environment, as sshd would give it: its HOME, its shell, and a prompt that says where it is.
  writeFileSync(join(there, '.profile'), "PS1='mini$ '; export PS1\n")
  writeFileSync(join(dir, 'ssh', `env-${HOST}`), [`HOME=${there}`, 'PATH=/usr/bin:/bin:/usr/sbin:/sbin', 'SHELL=/bin/sh', 'ENV=', 'LANG=C'].join('\n'))
  writeFileSync(join(dir, 'user-data', 'settings.json'), JSON.stringify({ repos: ['/fixture/repo'] }))

  // The machine's flow home: no cards, and the upload a pasted file goes to (lib/flowapi.py attach, with no card).
  server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://x')
    const send = (code: number, body: unknown) => {
      res.writeHead(code, { 'Content-Type': 'application/json', Connection: 'close' })
      res.end(JSON.stringify(body))
    }
    if (req.headers.authorization !== `Bearer ${TOKEN}`) return send(401, { error: 'unauthorized' })
    if (url.pathname === '/api/machine') return send(200, { flow: { commit: 'term' } })
    if (url.pathname === '/api/tasks') return send(200, [])
    if (url.pathname === '/api/queue') return send(200, { cards: [] })
    if (req.method === 'POST' && url.pathname === '/api/attachments') {
      const chunks: Buffer[] = []
      req.on('data', (d: Buffer) => chunks.push(d))
      req.on('end', () => {
        const name = decodeURIComponent(String(req.headers['x-filename'] ?? 'file')).replace(/[^\w.-]+/g, '_')
        const path = join(there, 'work', '.app-uploads', 'attachments', `20261230-101500-ab12-${name}`)
        const bytes = Buffer.concat(chunks)
        writeFileSync(path, bytes)
        uploads.push({ anyKind: req.headers['x-flow-any-kind'] === '1', name, path })
        send(200, { id: 'a1', name, kind: 'image', size: bytes.length, path })
      })
      return
    }
    send(404, { error: 'not found' })
  })
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  const port = (server.address() as { port: number }).port

  // `flow machine home <host> --json`, as the engine answers it.
  const flow = join(dir, 'engine', 'bin', 'flow')
  writeFileSync(flow, `#!/bin/sh\n[ "$1 $2 $4" = "machine home --json" ] || exit 2\n` +
    `echo '{"host": "'$3'", "remote_port": ${REMOTE_PORT}, "token": "${TOKEN}", "version": "term"}'\n`)
  chmodSync(flow, 0o755)
  chmodSync(join(fakeSsh, 'ssh'), 0o755)

  app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root],
    cwd: root,
    env: {
      ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: join(dir, 'user-data'), FLOW_APP_SPEED: '20', FLOW_APP_DEMO_SPEED: '3',
      FLOW_APP_INHERIT_ENV: '1', SHELL: '/bin/sh', HOME: join(dir, 'home'), ENV: '', BASH_ENV: '', TMPDIR: TMP,
      FLOW_APP_DEMO_MACHINES: '1', FLOW_APP_MACHINES: HOST, FLOW_APP_ENGINE: join(dir, 'engine'), FLOW_APP_SSH_CONTROL: join(dir, 'cm', '%h'),
      PATH: `${fakeSsh}:${process.env.PATH}`, FAKE_SSH_DIR: join(dir, 'ssh'), FAKE_SSH_PORTMAP: `${REMOTE_PORT}=${port}`
    } as Record<string, string>
  })
  await app.evaluate(({ shell }) => {
    shell.openExternal = async () => {}
  })
  page = await app.firstWindow()
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1440, 900))
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.evaluate(() => localStorage.clear())
})

test.afterAll(async () => {
  await closeApp(app)
  server?.close()
  rmSync(dir, { recursive: true, force: true })
})

test.describe.configure({ mode: 'serial' })

const button = () => page.getByTestId('terminal-button')
const panel = () => page.getByTestId('terminal-panel')
const tabs = () => panel().getByTestId('pane-tab')
const up = () => panel().locator('[data-testid=terminal][data-visible]')
const place = () => panel().getByTestId('terminal-place-line')
const menu = () => page.getByTestId('terminal-place-menu')
const machines = () => menu().getByTestId('terminal-place-machine')
/** What the shown terminal has on its screen, its rows joined (a long path wraps). */
const screenText = async () => (await up().locator('.xterm-rows').innerText()).replace(/\n/g, '')
const calls = () => (existsSync(join(dir, 'ssh', 'calls.log')) ? readFileSync(join(dir, 'ssh', 'calls.log'), 'utf8') : '')
const machinePage = async (id: string) => {
  await page.getByTestId('nav-machine').click()
  await page.locator(`[data-testid=machine-row][data-machine="${id}"]`).getByTestId('machine-name').click()
  if (id !== 'local') await expect(page.getByTestId('machine-detail')).toHaveAttribute('data-machine', id)
}

/** Types into the shown terminal once its shell runs; the keyboard is already its. */
async function type(line: string) {
  await expect(up()).toHaveAttribute('data-state', 'running', { timeout: 20_000 })
  await expect(up().locator('.xterm-helper-textarea')).toBeFocused()
  await page.keyboard.type(line)
  await page.keyboard.press('Enter')
}

/** Pastes a picture into the shown terminal as the system's paste does: a paste event on xterm's textarea. */
async function pastePicture() {
  const id = await up().getAttribute('data-id')
  await page.evaluate(async (id) => {
    const canvas = new OffscreenCanvas(40, 24)
    const ctx = canvas.getContext('2d')!
    ctx.fillStyle = '#2563eb'
    ctx.fillRect(0, 0, 40, 24)
    const dt = new DataTransfer()
    dt.items.add(new File([await canvas.convertToBlob({ type: 'image/png' })], 'image.png', { type: 'image/png' }))
    document.querySelector(`[data-testid=terminal][data-id="${id}"] textarea`)!
      .dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }))
  }, id)
}

test('the panel’s “+▾” offers the other machines after this computer’s folders, and says which didn’t answer', async () => {
  await page.getByTestId('nav-build').click()
  await button().click()
  await expect(tabs()).toHaveText(['Terminal'])
  await type('echo he""re')
  await expect.poll(screenText).toContain('here')
  await panel().getByTestId('terminal-place').click()
  await expect(menu().getByTestId('terminal-place-machines')).toHaveText('Another machine')
  await expect(machines()).toHaveText(['inference-2', 'mini', 'build-boxnot reachable'])
  // This computer's come first, as they always did.
  await expect(menu().getByRole('menuitem').first()).toHaveText('Home folder')
  await expectWhole(menu())
  await page.waitForTimeout(300)
  const png = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].capturePage()).toPNG().toString('base64'))
  writeFileSync(join(shots, 'terminal-machines-menu.png'), Buffer.from(png, 'base64'))
})

test('picked, it is a login shell in the home folder there, over the machine’s connection; its tab names the machine', async () => {
  const start = Date.now()
  await machines().filter({ hasText: 'mini' }).click()
  // The tab is there at once, named, before the connection is made.
  await expect(tabs()).toHaveText(['Terminal', 'Terminal 2 · mini'])
  console.log(`pick → the machine's tab shown: ${Date.now() - start} ms`)
  await expect(place()).toContainText('mini')
  await expect(place()).toContainText('~')
  await type('echo "home is $HOME"')
  await expect.poll(screenText, { timeout: 15_000 }).toContain(`home is ${there}`)
  // Its own profile ran (a login shell), and it went through ssh with a terminal of its own.
  expect(await screenText()).toContain('mini$ ')
  expect(calls()).toMatch(/-tt mini exec "\$SHELL" -l/)
  expect(calls()).not.toMatch(/\.ssh\//)
  // The one on this computer is untouched beside it.
  await tabs().first().click()
  expect(await screenText()).toContain('here')
  expect(await screenText()).not.toContain('mini$ ')
  await tabs().nth(1).click()
})

test('a picture pasted into it goes to that machine’s Flow, and its path there is typed', async () => {
  await up().getByTestId('terminal-screen').click()
  await page.keyboard.type("printf '<%s>' ")
  await pastePicture()
  await expect.poll(() => uploads.length, { timeout: 15_000 }).toBe(1)
  expect(uploads[0].anyKind).toBe(true)
  expect([...readFileSync(uploads[0].path).subarray(0, 8)]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  await expect(panel().getByTestId('terminal-sending')).toHaveCount(0, { timeout: 10_000 })
  await page.keyboard.type('end')
  await page.keyboard.press('Enter')
  // The shell there got the file's path on that machine as one argument, and the file is there.
  await expect.poll(screenText, { timeout: 10_000 }).toContain(`<${uploads[0].path}><end>`)
  expect(readdirSync(join(there, 'work', '.app-uploads', 'attachments'))).toHaveLength(1)
})

test('another machine’s page: the top bar’s button is a terminal on that machine', async () => {
  // Left on the board with this computer's shell up.
  await tabs().first().click()
  await button().click()
  await expect(panel()).toHaveCount(0)
  await machinePage('inference-2')
  await expect(button()).toHaveAttribute('title', /^Terminal on inference-2 \(/)
  await button().click()
  await expect(tabs()).toHaveText(['Terminal', 'Terminal 2 · mini', 'Terminal 3 · inference-2'])
  await expect(place()).toContainText('inference-2')
  await expect(panel().getByTestId('pane-new-tab')).toHaveAttribute('title', 'New terminal on inference-2')
  // One of the demo's own machines is no real host: a throwaway folder, and ssh was never run for it.
  await type('pwd')
  await expect.poll(screenText).toContain('flow-demo-terminals/inference-2')
  expect(calls()).not.toContain('inference-2')
  await button().click()
  // On mini's page, the one already on mini comes up, not another and not the one that was up.
  await machinePage('mini')
  await expect(button()).toHaveAttribute('title', /^Show the terminals \(/)
  await button().click()
  await expect(tabs()).toHaveText(['Terminal', 'Terminal 2 · mini', 'Terminal 3 · inference-2'])
  await expect(tabs().nth(1)).toHaveAttribute('aria-selected', 'true')
  // The panel was closed: what the shell printed is drawn again as it opens.
  await expect.poll(screenText, { timeout: 10_000 }).toContain(`home is ${there}`)
  // "+" there is another on mini.
  await expect(panel().getByTestId('pane-new-tab')).toHaveAttribute('title', 'New terminal on mini')
  await panel().getByTestId('pane-new-tab').click()
  await expect(tabs()).toHaveText(['Terminal', 'Terminal 2 · mini', 'Terminal 3 · inference-2', 'Terminal 4 · mini'])
  await type('echo "again at $HOME"')
  await expect.poll(screenText, { timeout: 15_000 }).toContain(`again at ${there}`)
  // This computer's page is like any other: the terminals as they were left.
  await button().click()
  await machinePage('local')
  await expect(button()).toHaveAttribute('title', /^Show the terminals \(/)
  await button().click()
  await expect(tabs().nth(3)).toHaveAttribute('aria-selected', 'true')
})

test('a machine that can’t be reached says so in the terminal, and Try again opens it once it can', async () => {
  // The stand-in machine's shell runs on this computer, in front of its ssh, so closing asks as for any program in
  // front; the demo machine's is a plain shell at its prompt and closes at once.
  for (const [left, asks] of [[3, true], [2, false], [1, true]] as const) {
    await tabs().last().click()
    await tabs().last().getByTestId('close-tab').click()
    if (asks) await page.getByTestId('terminal-close-ask-ok').click()
    await expect(tabs()).toHaveCount(left)
  }
  await expect(tabs()).toHaveText(['Terminal'])
  writeFileSync(join(dir, 'ssh', `down-${HOST}`), '')
  await panel().getByTestId('terminal-place').click()
  await machines().filter({ hasText: 'mini' }).click()
  await expect(tabs()).toHaveText(['Terminal', 'Terminal 2 · mini'])
  const ended = up().getByTestId('terminal-ended')
  await expect(ended).toBeVisible({ timeout: 30_000 })
  // Flow's own words for a connection that could not be made, naming the machine; ssh's line stays beside them.
  await expect(ended).toContainText(/Can.t reach mini|mini dropped the connection\. Try again in a moment\.|The connection to mini ended\./)
  await expect(ended.getByTestId('terminal-again')).toHaveText('Try again')
  rmSync(join(dir, 'ssh', `down-${HOST}`))
  await ended.getByTestId('terminal-again').click()
  await expect(up()).toHaveAttribute('data-state', 'running', { timeout: 30_000 })
  await up().getByTestId('terminal-screen').click()
  await page.keyboard.type('echo "back at $HOME"')
  await page.keyboard.press('Enter')
  await expect.poll(screenText, { timeout: 15_000 }).toContain(`back at ${there}`)
})
