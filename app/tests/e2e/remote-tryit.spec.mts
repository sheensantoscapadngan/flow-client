// Try it on a change that runs on another machine (design.md sections 13 and 26): the terminal and the run log work
// exactly as they do here. Each command goes to that machine's Flow through the app's forward of its flow home, runs
// there, and streams back; Stop reaches it the same way; a service's log is followed there. Nothing on the page says
// another machine is involved: no host, port, folder there or ssh word.
//
// The machine is a stand-in: its flow home is a server here on a port only the "machine" has (FAKE_SSH_PORTMAP in
// tests/helpers/fake-ssh), so an answer that arrives came through the forward. No real host, nothing in ~/.ssh: the
// connections' ControlPath is in a temporary folder, and HOME is a throwaway one.
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeApp } from '../helpers/close-app.mts'
import { screenshot } from '../helpers/screenshot.mts'

const root = join(import.meta.dirname, '..', '..')
const fakeSsh = join(root, 'tests', 'helpers', 'fake-ssh')
const shots = join(process.env.FLOW_APP_SHOTS || join(root, 'test-results', 'shots'), 'remote-tryit')
const HOST = 'inference-2'
const TOKEN = 'tok-rtry'
// Only the machine has this port: nothing listens on it on this Mac.
const HOME_PORT = 8397
const THERE = '/home/tess/work/gpu-cli'
const APP_URL = 'http://slot1.localhost:8303'

let dir: string
let server: Server
let app: ElectronApplication
let page: Page
const calls: { path: string; body: unknown }[] = []
let hold: ServerResponse | null = null

// Built and in Discussion: Try it shows once there is something to try (QA fresh P2).
const base = JSON.parse(readFileSync(join(root, 'fixtures', 'status', '6-ready-to-test.json'), 'utf8'))
const card = (name: string, title: string) => ({ ...base, task: { ...base.task, name, title, branch: name, created: '2026-12-12T09:30:00' } })
const CARDS = { 'gpu-cli': card('gpu-cli', 'Search the GPU logs from the CLI'), 'gpu-worker': card('gpu-worker', 'Retry failed GPU jobs') }
const slot = (kind: string) => ({ state: 'running', url: APP_URL, api: null, slot: 1, stack: 'gpu', error: null, log: null, holders: [], step: null,
  reloads: true, changed: false, kind })
const SLOTS: Record<string, ReturnType<typeof slot>> = { 'gpu-cli': slot('cli'), 'gpu-worker': slot('service') }

function body(req: IncomingMessage): Promise<unknown> {
  return new Promise((ok) => {
    let text = ''
    req.on('data', (d) => (text += d))
    req.on('end', () => {
      try {
        ok(JSON.parse(text || 'null'))
      } catch {
        ok(null)
      }
    })
  })
}

const line = (res: ServerResponse, l: Record<string, unknown>) => res.write(JSON.stringify({ type: 'flow', ...l }) + '\n')

test.beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'flow-app-rtry-'))
  for (const d of ['ssh', 'cm', 'user-data', 'home/.config/flow', 'engine/bin']) mkdirSync(join(dir, d), { recursive: true })
  writeFileSync(join(dir, 'home', '.config', 'flow', 'config.json'), '{}\n')
  chmodSync(join(fakeSsh, 'ssh'), 0o755)
  mkdirSync(shots, { recursive: true })

  // The machine's flow home, as the engine answers (lib/flowapi.py try_run streams started, output, exit).
  server = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://x')
    const p = url.pathname
    const b = req.method === 'POST' ? await body(req) : null
    calls.push({ path: p, body: b })
    const json = (v: unknown, code = 200) => res.writeHead(code, { 'Content-Type': 'application/json' }).end(JSON.stringify(v))
    const m = p.match(/^\/api\/tasks\/([\w-]+)(\/.*)?$/)
    const name = m?.[1] as keyof typeof CARDS | undefined
    if (p === '/api/machine') return json({ flow: { commit: 'rtry' } })
    if (p === '/api/tasks') return json(Object.entries(CARDS).map(([n, s]) => ({ ...s, slot: SLOTS[n] })))
    if (p === '/api/queue') return json({ cards: [] })
    if (p === '/api/browser') return json({ running: false, endpoint: null })
    if (!name || !CARDS[name]) return json({ error: 'not found' }, 404)
    const rest = m?.[2] ?? ''
    if (!rest) return json(CARDS[name])
    if (rest === '/app') return json(SLOTS[name])
    if (rest === '/app/mocks') return json({ errors: [], mocks: [] })
    // A Flow from before the card's requests (POST .../intents): the app sends each by its own call.
    if (rest === '/intents') return json({ error: 'no such endpoint' }, 404)
    if (rest === '/try/stop') {
      if (hold) {
        line(hold, { event: 'output', text: '^C' })
        line(hold, { event: 'exit', code: 130, stopped: true })
        hold.end()
        hold = null
      }
      return json({ result: 'stopped' })
    }
    if (rest === '/try') {
      const ask = b as { command?: string; log?: boolean }
      res.writeHead(200, { 'Content-Type': 'application/x-ndjson' })
      const command = ask.log ? 'flow stack logs --follow' : String(ask.command)
      line(res, { event: 'started', command, cwd: THERE, url: APP_URL })
      if (ask.log) {
        line(res, { event: 'output', text: 'gpu-worker  | worker started, 4 GPUs free' })
        line(res, { event: 'output', text: 'gpu-worker  | retried job 812: done' })
        line(res, { event: 'exit', code: 0, stopped: false })
        return res.end()
      }
      if (command === 'gpu-search --help') {
        line(res, { event: 'output', text: 'Usage: gpu-search <query> [--since 1h]' })
        line(res, { event: 'exit', code: 0, stopped: false })
        return res.end()
      }
      if (command === 'gpu-search --follow OOM') {
        // Runs until Stop, as a long command does.
        line(res, { event: 'output', text: 'following the GPU logs for "OOM"…' })
        hold = res
        return
      }
      line(res, { event: 'output', text: `sh: ${command}: command not found` })
      line(res, { event: 'exit', code: 127, stopped: false })
      return res.end()
    }
    return json([])
  })
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok))
  const homePort = (server.address() as { port: number }).port

  // `flow machine home <host> --json`, as the engine answers it.
  const flow = join(dir, 'engine', 'bin', 'flow')
  writeFileSync(flow, `#!/bin/sh\n[ "$1 $2 $4" = "machine home --json" ] || exit 1\n` +
    `echo '{"host": "'$3'", "remote_port": ${HOME_PORT}, "token": "${TOKEN}", "version": "rtry"}'\n`)
  chmodSync(flow, 0o755)

  app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root],
    cwd: root,
    env: {
      ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: join(dir, 'user-data'), FLOW_APP_SPEED: '6',
      FLOW_APP_MACHINES: HOST, FLOW_APP_ENGINE: join(dir, 'engine'), FLOW_APP_INHERIT_ENV: '1', HOME: join(dir, 'home'), GIT_CONFIG_NOSYSTEM: '1',
      FLOW_APP_SSH_CONTROL: join(dir, 'cm', '%h'), PATH: `${fakeSsh}:${process.env.PATH}`, FAKE_SSH_DIR: join(dir, 'ssh'),
      FAKE_SSH_PORTMAP: `${HOME_PORT}=${homePort}`
    } as Record<string, string>
  })
  page = await app.firstWindow()
  await page.setViewportSize({ width: 1100, height: 800 })
  await page.evaluate(() => localStorage.clear())
})

test.afterAll(async () => {
  await closeApp(app)
  hold?.end()
  server.close()
  rmSync(dir, { recursive: true, force: true })
})

async function shot(name: string) {
  for (const [width, height] of [[1100, 800], [1440, 900]]) {
    await page.setViewportSize({ width, height })
    for (const theme of ['dark', 'light'] as const) {
      await app.evaluate(({ nativeTheme }, t) => (nativeTheme.themeSource = t), theme)
      await page.emulateMedia({ colorScheme: theme })
      await page.waitForTimeout(150)
      await screenshot(page, join(shots, `${theme}-${width}-${name}.png`))
    }
  }
  await page.setViewportSize({ width: 1100, height: 800 })
}

const tries = () => calls.filter((c) => /\/try(\/stop)?$/.test(c.path))
// What would give away that the work runs elsewhere.
const ELSEWHERE = /\/home\/tess|slot1\.localhost|:8303|:8397|\bssh\b|inference-2:/

async function open(title: string) {
  await page.getByTestId('nav-build').click()
  await page.getByTestId('tile').filter({ hasText: title }).click({ timeout: 45_000 })
  await expect(page.getByTestId('head-row').getByTestId('machine-label')).toHaveText(HOST, { timeout: 20_000 })
}

test('a CLI on another machine: its terminal runs each command there, and streams it back as here', async () => {
  await open('Search the GPU logs from the CLI')
  await page.getByTestId('try-it-header').click()
  const pane = page.getByTestId('try-pane')
  await expect(pane).toHaveAttribute('data-kind', 'cli', { timeout: 20_000 })
  await pane.getByTestId('try-input').fill('gpu-search --help')
  await pane.getByTestId('try-input').press('Enter')
  await expect(pane.getByTestId('try-run').last()).toContainText('Usage: gpu-search <query>', { timeout: 20_000 })
  await expect(pane.getByTestId('try-run').last()).toHaveAttribute('data-code', '0')
  expect(tries().at(-1)).toEqual({ path: '/api/tasks/gpu-cli/try', body: { command: 'gpu-search --help' } })
  // A long command, stopped from here: the stop reaches the machine.
  await pane.getByTestId('try-input').fill('gpu-search --follow OOM')
  await pane.getByTestId('try-input').press('Enter')
  await expect(pane.getByTestId('try-run').last()).toContainText('following the GPU logs', { timeout: 20_000 })
  await shot('1-terminal')
  await pane.getByTestId('try-stop').click()
  await expect(pane.getByTestId('try-exit').last()).toHaveText('Stopped', { timeout: 20_000 })
  expect(tries().at(-1)?.path).toBe('/api/tasks/gpu-cli/try/stop')
  await pane.getByTestId('try-input').fill('nope')
  await pane.getByTestId('try-input').press('Enter')
  await expect(pane.getByTestId('try-exit').last()).toHaveText('Exited with code 127', { timeout: 20_000 })
  expect(await page.locator('body').innerText()).not.toMatch(ELSEWHERE)
  // It all went through the stand-in ssh's forward of the machine's flow home.
  expect(readFileSync(join(dir, 'ssh', 'calls.log'), 'utf8')).toMatch(new RegExp(`-L 127\\.0\\.0\\.1:\\d+:127\\.0\\.0\\.1:${HOME_PORT}`))
})

test('a service on another machine: its run log is followed there', async () => {
  if ((await page.getByTestId('try-pane').count()) > 0) await page.keyboard.press('ControlOrMeta+b')
  await open('Retry failed GPU jobs')
  await page.getByTestId('try-it-header').click()
  const pane = page.getByTestId('try-pane')
  await expect(pane).toHaveAttribute('data-kind', 'service', { timeout: 20_000 })
  await expect(pane.getByTestId('try-log')).toContainText('worker started, 4 GPUs free', { timeout: 20_000 })
  expect(tries().some((c) => c.path === '/api/tasks/gpu-worker/try' && (c.body as { log?: boolean })?.log === true)).toBe(true)
  await shot('2-service')
  expect(await page.locator('body').innerText()).not.toMatch(ELSEWHERE)
})
