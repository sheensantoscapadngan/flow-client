// Milestone 2 as a person goes through it (design.md sections 13 and 16), one app from start to end: the Machines
// page, Add a machine (This Mac's setup checklist for it, opened at the sign-in left to do; a host that can't be
// reached and Try again with the name fixed), New card on Auto and then on a named machine, the board with each card's machine, a card on
// another machine with its app and its mocks in the browser pane, and Forget machine. Views go to
// docs/ux/m2-*.png in light and dark.
//
// The machines are the demo ones (FLOW_APP_DEMO_MACHINES=1); a new card on one is made here, labelled with it.
// inference-2 is also reached for real through the stand-in ssh (tests/helpers/fake-ssh): its flow home, the card's
// app and its Mailpit are servers here on ports that only the "machine" has (FAKE_SSH_PORTMAP), so a page that loads
// came through the forward and the card's proxy. The machines Add sets up are stand-ins (tests/helpers/fake-remote.mts).
// No real host, nothing in ~/.ssh: the connections' ControlPath is in a temporary folder, and HOME is a throwaway one.
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { chmodSync, cpSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeApp } from '../helpers/close-app.mts'
import { fakeRemote, standins } from '../helpers/fake-remote.mts'

const root = join(import.meta.dirname, '..', '..')
const shots = join(root, 'docs', 'ux')
const fakeSsh = join(root, 'tests', 'helpers', 'fake-ssh')
const HOST = 'inference-2'
const TOKEN = 'tok-m2'
// Ports only the machine has: nothing listens on them on this Mac.
const HOME_PORT = 8297
const APP_PORT = 8203
const MAIL_PORT = 8326
const CARD = 'gpu-search'

let dir: string
const servers: Server[] = []
let app: ElectronApplication
let page: Page
const calls: string[] = []

// Built, so it has something to try: Try it opens its pane.
const status = JSON.parse(readFileSync(join(root, 'fixtures', 'status', '6-ready-to-test.json'), 'utf8'))
status.task = { ...status.task, name: CARD, title: 'Search the GPU logs', branch: CARD, created: '2026-12-12T09:30:00' }

const EMAILS = [{ id: 'm1', at: new Date(Date.now() - 40 * 60_000).toISOString(), from: 'alerts@acme.test', to: ['tess@acme.test'],
  subject: 'Your log search is ready', snippet: '3 matches for "CUDA out of memory" in the last hour.' }]

async function serve(handler: (path: string, host: string) => { type?: string; body: string; code?: number }) {
  const s = createServer((req, res) => {
    const r = handler(req.url ?? '/', req.headers.host ?? '')
    res.writeHead(r.code ?? 200, { 'Content-Type': r.type ?? 'text/html; charset=utf-8' })
    res.end(r.body)
  })
  servers.push(s)
  await new Promise<void>((ok) => s.listen(0, '127.0.0.1', ok))
  return (s.address() as { port: number }).port
}

const html = (title: string, head: string, body: string) => `<!doctype html><meta charset="utf-8"><title>${title}</title>
<style>body{font:14px -apple-system,system-ui,sans-serif;margin:0;background:#f7f7f8;color:#1d1d1f}header{background:${head};color:#fff;
padding:10px 18px;font-weight:600}main{padding:16px 18px}.row{background:#fff;border:1px solid #e3e3e6;border-radius:8px;padding:10px 14px;
margin-bottom:8px}.meta{color:#6b6b70;font-size:12px;margin-top:2px}</style><header>${title}</header><main>${body}</main>`

async function shot(name: string) {
  for (const theme of ['light', 'dark'] as const) {
    await app.evaluate(({ nativeTheme }, t) => (nativeTheme.themeSource = t), theme)
    await page.emulateMedia({ colorScheme: theme })
    await page.waitForTimeout(300)
    const png = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].capturePage()).toPNG().toString('base64'))
    writeFileSync(join(shots, `m2-${name}-${theme}.png`), Buffer.from(png, 'base64'))
  }
  await app.evaluate(({ nativeTheme }) => (nativeTheme.themeSource = 'light'))
  await page.emulateMedia({ colorScheme: 'light' })
}

test.describe.configure({ mode: 'serial' })

test.beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'flow-app-m2-'))
  for (const d of ['ssh', 'cm', 'user-data', 'home/.config/flow']) mkdirSync(join(dir, d), { recursive: true })
  writeFileSync(join(dir, 'home', '.gitconfig'), '[user]\n\tname = Tess Tester\n\temail = tess@example.com\n')
  writeFileSync(join(dir, 'home', '.config', 'flow', 'config.json'), '{}\n')
  writeFileSync(join(dir, 'user-data', 'settings.json'), JSON.stringify({ repos: ['/fixture/repo'] }))
  chmodSync(join(fakeSsh, 'ssh'), 0o755)
  mkdirSync(shots, { recursive: true })

  // On the machine: the card's app, its Mailpit, and its flow home.
  const appPort = await serve((path) => ({ body: html('Acme logs', '#1f2430',
    `<div class="row">Search: <b>CUDA out of memory</b></div><div class="row">3 matches in the last hour<div class="meta">${path}</div></div>`) }))
  const mailPort = await serve((path) => {
    const e = EMAILS[0]
    return path.startsWith('/view/')
      ? { body: html(e.subject, '#2c3e50', `<div class="row"><div class="meta">From ${e.from} · To ${e.to.join(', ')}</div><h2>${e.subject}</h2><p>${e.snippet}</p></div>`) }
      : { body: html('Mailpit', '#2c3e50', `<a class="row" style="display:block;color:inherit;text-decoration:none" href="/view/m1.html"><b>${e.subject}</b><div class="meta">To ${e.to.join(', ')} · ${e.snippet}</div></a>`) }
  })
  const mail = `http://mailpit.localhost:${MAIL_PORT}`
  const slot = { state: 'running', url: `http://slot1.localhost:${APP_PORT}`, api: null, slot: 1, stack: 'acme', error: null, log: null, holders: [], step: null, reloads: true, changed: false }
  const homePort = await serve((raw) => {
    const url = new URL(raw, 'http://x')
    calls.push(url.pathname)
    const json = (body: unknown, code = 200) => ({ type: 'application/json', body: JSON.stringify(body), code })
    if (url.pathname === '/api/machine') return json({ flow: { commit: 'm2' } })
    if (url.pathname === '/api/tasks') return json([{ ...status, slot }])
    if (url.pathname === `/api/tasks/${CARD}`) return json(status)
    if (url.pathname === `/api/tasks/${CARD}/app`) return json(slot)
    if (url.pathname === `/api/tasks/${CARD}/app/mocks`) return json({ errors: [], mocks: [
      { repo: 'app', slot: 1, stack: 'acme', name: 'mailpit', recipe: 'mailpit', url: mail, running: true, inbox: mail, count: 1,
        received: EMAILS.map((e) => ({ ...e, view: `${mail}/view/${e.id}.html` })) }] })
    if (url.pathname === '/api/queue') return json({ cards: [] })
    if (url.pathname === '/api/browser') return json({ running: false, endpoint: null })
    if (url.pathname.startsWith(`/api/tasks/${CARD}/`)) return json([])
    return json({ error: 'not found' }, 404)
  })

  // `flow machine home <host> --json`, as the engine answers it; the rest (setting up a machine) from the stand-in engine.
  cpSync(join(standins, 'engine'), join(dir, 'engine'), { recursive: true })
  const flow = join(dir, 'engine', 'bin', 'flow')
  renameSync(flow, join(dir, 'engine', 'bin', 'flow-standin'))
  writeFileSync(flow, `#!/bin/sh\n[ "$1 $2 $4" = "machine home --json" ] || exec python3 "$(dirname "$0")/flow-standin" "$@"\n` +
    `echo '{"host": "'$3'", "remote_port": ${HOME_PORT}, "token": "${TOKEN}", "version": "m2"}'\n`)
  chmodSync(flow, 0o755)
  // gpu-1 has everything but Claude's sign-in; gpu-3 everything; nowhere can't be reached.
  fakeRemote(dir, join(dir, 'ssh'), 'gpu-1', 'ready', ['claude'])
  fakeRemote(dir, join(dir, 'ssh'), 'gpu-3', 'ready')
  writeFileSync(join(dir, 'ssh', 'down-nowhere'), '')

  app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root],
    cwd: root,
    env: {
      ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: join(dir, 'user-data'), FLOW_APP_SPEED: '6',
      FLOW_APP_DEMO_MACHINES: '1', FLOW_APP_DEMO_STEP_MS: '900', FLOW_APP_MACHINES: HOST, FLOW_APP_ENGINE: join(dir, 'engine'), FLOW_APP_INHERIT_ENV: '1',
      HOME: join(dir, 'home'), GIT_CONFIG_NOSYSTEM: '1', FLOW_APP_SETUP_POLL_MS: '300',
      FLOW_APP_SSH_CONTROL: join(dir, 'cm', '%h'), PATH: `${fakeSsh}:${process.env.PATH}`, FAKE_SSH_DIR: join(dir, 'ssh'),
      FAKE_SSH_PORTMAP: `${HOME_PORT}=${homePort},${APP_PORT}=${appPort},${MAIL_PORT}=${mailPort}`
    } as Record<string, string>
  })
  page = await app.firstWindow()
  await page.setViewportSize({ width: 1360, height: 860 })
  await page.evaluate(() => localStorage.clear())
  // Pages a sign-in opens are noted, not opened.
  await app.evaluate(({ shell }) => {
    shell.openExternal = async () => {}
  })
})

test.afterAll(async () => {
  await closeApp(app)
  for (const s of servers) s.close()
  rmSync(dir, { recursive: true, force: true })
})

test('1. Machines: this Mac first, then each machine with how busy it is and what is wrong', async () => {
  await page.getByTestId('nav-machine').click()
  await expect(page.getByTestId('machine-row')).toHaveCount(4)
  await shot('machines')
})

test('2. Add a machine: This Mac’s checklist for it, opened at the sign-in left to do', async () => {
  await page.getByTestId('machine-add').click()
  const dialog = page.getByTestId('machine-setup')
  await dialog.getByTestId('machine-host').fill('gpu-1')
  await shot('add-host')
  await dialog.getByTestId('machine-connect').click()
  const claude = dialog.getByTestId('step-claude')
  await expect(claude).toHaveClass(/expanded/, { timeout: 15_000 })
  await expect(page.getByTestId('setup-progress')).toHaveText('8 of 9')
  await shot('add-steps')
  await claude.getByTestId('setup-go').click()
  await claude.getByTestId('login-paste').fill('stand-in-code', { timeout: 15_000 })
  await shot('add-sign-in')
  await claude.getByRole('button', { name: 'Send' }).click()
  await expect(dialog.getByTestId('setup-ready')).toContainText('gpu-1 is ready', { timeout: 30_000 })
  await dialog.getByTestId('setup-finish').click()
  await expect(page.locator('[data-testid="machine-row"][data-machine="gpu-1"]')).toBeVisible()
})

test('3. A host that can’t be reached says why; the name can be fixed and tried again', async () => {
  await page.getByTestId('machine-add').click()
  const dialog = page.getByTestId('machine-setup')
  await dialog.getByTestId('machine-host').fill('nowhere')
  await dialog.getByTestId('machine-connect').click()
  await expect(dialog.getByTestId('machine-setup-error')).toContainText("nowhere is on but isn't letting Flow in", { timeout: 20_000 })
  await expect(dialog.getByTestId('machine-host')).toBeFocused()
  await shot('add-failed')
  await dialog.getByTestId('machine-host').fill('gpu-3')
  await dialog.getByTestId('machine-connect').click()
  await expect(dialog.getByTestId('machine-setup-error')).toHaveCount(0)
  await expect(dialog.getByTestId('setup-ready')).toContainText('gpu-3 is ready', { timeout: 15_000 })
  await dialog.getByTestId('setup-finish').click()
  await expect(page.locator('[data-testid="machine-row"][data-machine="gpu-3"]')).toBeVisible()
})

test('4. New change: a quiet line says where it runs, and a named machine can be picked', async () => {
  await page.getByTestId('nav-build').click()
  await page.getByTestId('new').click()
  const dialog = page.getByTestId('new-card')
  const description = dialog.locator('textarea')
  // Empty, it says what to write and what Flow does with it, all of it in view.
  await expect(description).toHaveAttribute('placeholder', /What should change, and why\?[^]* asks about anything unclear/)
  expect(await description.evaluate((el) => el.scrollHeight - el.clientHeight)).toBeLessThanOrEqual(0)
  await shot('new-empty')
  // A field, not a chat: Enter is a new line, and starts nothing.
  await description.press('a')
  await description.press('Enter')
  await description.press('b')
  await expect(description).toHaveValue('a\nb')
  await description.fill('Export invoices as PDF')
  // Flow picks the machine: the line only says where, and asks for nothing.
  await expect(dialog.getByTestId('runs-on-button')).toHaveAttribute('data-auto', 'true')
  await expect(dialog.getByTestId('runs-on-value')).toHaveText(/^Runs on /)
  await shot('new-auto')
  await dialog.getByTestId('runs-on-button').click()
  await shot('new-runs-on')
  // The machine just added (a demo one: the card is made here and labelled with it).
  await dialog.getByTestId('runs-on-menu').locator('[data-machine="gpu-1"]').click()
  await expect(dialog.getByTestId('runs-on-value')).toContainText('gpu-1')
  await dialog.getByTestId('start').click()
  // Where it runs: the placed line while the change is made, or its head once it opens. Under load the line can come
  // late or be gone already, so either one counts.
  await expect(page.getByTestId('placed').or(page.getByTestId('head-row').getByTestId('machine-label')).first())
    .toContainText('gpu-1', { timeout: 40_000 })
  await expect(page.getByTestId('head-row').getByTestId('machine-label')).toHaveText('gpu-1', { timeout: 40_000 })
  await shot('new-card')
})

test('5. The board: each card says where it runs', async () => {
  await page.getByTestId('nav-build').click()
  await expect(page.getByTestId('tile').filter({ hasText: 'Export invoices as PDF' }).getByTestId('tile-meta')).toContainText('gpu-1', { timeout: 10_000 })
  await expect(page.getByTestId('tile').filter({ hasText: 'Search the GPU logs' }).getByTestId('tile-meta')).toContainText(HOST, { timeout: 20_000 })
  await shot('board')
})

test('6. A card on the machine: its app in the pane, through that machine', async () => {
  await page.getByTestId('tile').filter({ hasText: 'Search the GPU logs' }).click()
  await expect(page.getByTestId('head-row').getByTestId('machine-label')).toHaveText(HOST, { timeout: 20_000 })
  if ((await page.getByTestId('try-it-header').getAttribute('aria-pressed')) !== 'true') await page.getByTestId('try-it-header').click()
  await expect.poll(() => app.evaluate(({ webContents }) => webContents.getAllWebContents()
    .filter((w) => w.getType() === 'webview' && w.getURL().includes('slot1.localhost')).map((w) => w.getTitle())), { timeout: 20_000 })
    .toContain('Acme logs')
  await shot('pane')
  // Everything went through the stand-in ssh's forwards, and none of it through ~/.ssh.
  const log = readFileSync(join(dir, 'ssh', 'calls.log'), 'utf8')
  for (const port of [HOME_PORT, APP_PORT]) expect(log).toMatch(new RegExp(`-L 127\\.0\\.0\\.1:\\d+:127\\.0\\.0\\.1:${port}`))
  expect(log).not.toMatch(/\.ssh\//)
})

test('8. Forget machine: in the machine’s ⋯, behind a confirm', async () => {
  await page.getByTestId('nav-machine').click()
  const row = page.locator('[data-testid="machine-row"][data-machine="gpu-3"]')
  await row.getByTestId('machine-name').click()
  await page.getByTestId('page-header').getByTestId('more').click()
  await page.getByTestId('machine-forget').click()
  await expect(page.getByTestId('forget-confirm')).toContainText('Forget gpu-3?')
  await expect(page.getByTestId('forget-confirm')).toContainText('Its changes and reviews keep running there but leave your boards')
  await shot('forget')
  await page.getByTestId('forget-confirm-ok').click()
  await expect(row).toHaveCount(0)
  await shot('forgotten')
})
