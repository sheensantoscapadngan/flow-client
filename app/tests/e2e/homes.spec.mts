// Every machine's cards on one board (design.md section 13): the app merges this Mac's home (the demo data) with
// another machine's flow home, reached the way a real one is: `flow machine home <host> --json` (a stand-in engine's
// bin/flow), then an SSH forward (the stand-in ssh in tests/helpers/fake-ssh). The machine's home is a small HTTP
// server here, on a port the forward maps to, so a card that shows proves it came through the forward. Its card
// carries the machine's label on the tile and the card's head, its calls go to its own home, its queued card joins
// the board's queue (and cancels there), and its event cursor is kept in the user data folder.
// No real host, and nothing in ~/.ssh: the connections' ControlPath is in a temporary folder.
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeApp } from '../helpers/close-app.mts'
import { THIS_MACHINE } from '../helpers/os.mts'

const root = join(import.meta.dirname, '..', '..')
const fakeSsh = join(root, 'tests', 'helpers', 'fake-ssh')
const HOST = 'gpu-e2e'
const TOKEN = 'tok-e2e'
const REMOTE_PORT = 8299 // only on the "machine": nothing listens here on this Mac
let dir: string
let server: Server
let app: ElectronApplication
let page: Page
const calls: string[] = []
let queueCards = [{
  id: 'Q1', state: 'queued', reason: `${HOST}, 4 of 4 slots in use`, repos: ['app'], queued_at: '2026-12-12T09:00:00Z',
  machine: null, task: null, error: null, ticket: null, notes: 'Rebuild the search index'
}]

// A build card on the machine: a real status snapshot, renamed.
const status = JSON.parse(readFileSync(join(root, 'fixtures', 'status', '4-building.json'), 'utf8'))
status.task = { ...status.task, name: 'gpu-search', title: 'Search the GPU logs', branch: 'gpu-search', created: '2026-12-12T09:30:00' }
const events = readFileSync(join(root, 'fixtures', 'task', 'events.jsonl'), 'utf8').split('\n').filter(Boolean).slice(0, 3).map((l) => JSON.parse(l))

test.beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'flow-app-homes-'))
  for (const d of ['ssh', 'cm', 'engine/bin', 'user-data', 'home']) mkdirSync(join(dir, d), { recursive: true })
  writeFileSync(join(dir, 'user-data', 'settings.json'), JSON.stringify({ repos: ['/fixture/repo'] }))

  // The machine's flow home.
  server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://x')
    calls.push(`${req.method} ${url.pathname}`)
    const send = (code: number, body: unknown) => {
      // Flow home keeps no connection, so every call goes through the forward anew.
      res.writeHead(code, { 'Content-Type': 'application/json', Connection: 'close' })
      res.end(JSON.stringify(body))
    }
    if (req.headers.authorization !== `Bearer ${TOKEN}`) return send(401, { error: 'unauthorized' })
    if (url.pathname === '/api/machine') return send(200, { flow: { commit: 'e2e' } })
    if (url.pathname === '/api/tasks') return send(200, [status])
    if (url.pathname === '/api/tasks/gpu-search') return send(200, status)
    if (url.pathname === '/api/tasks/gpu-search/events') return send(200, events.filter((e) => e.seq > Number(url.searchParams.get('after') ?? 0)))
    if (url.pathname === '/api/queue') return send(200, { cards: queueCards })
    if (req.method === 'DELETE' && url.pathname === '/api/queue/Q1') {
      queueCards = []
      return send(200, { cancelled: 'Q1' })
    }
    if (url.pathname.startsWith('/api/tasks/gpu-search/')) return send(200, [])
    send(404, { error: 'not found' })
  })
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  const port = (server.address() as { port: number }).port

  // `flow machine home <host> --json`, as the engine answers it.
  const flow = join(dir, 'engine', 'bin', 'flow')
  writeFileSync(flow, `#!/bin/sh\n[ "$1 $2 $4" = "machine home --json" ] || exit 2\n` +
    `echo '{"host": "'$3'", "remote_port": ${REMOTE_PORT}, "token": "${TOKEN}", "version": "e2e"}'\n`)
  chmodSync(flow, 0o755)

  // A home of its own: on a computer that has Flow's key, ssh would otherwise be given the keys in its ~/.ssh.
  app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root],
    cwd: root,
    env: {
      ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: join(dir, 'user-data'), FLOW_APP_SPEED: '20',
      FLOW_APP_MACHINES: HOST, FLOW_APP_ENGINE: join(dir, 'engine'), FLOW_APP_INHERIT_ENV: '1', FLOW_APP_SSH_CONTROL: join(dir, 'cm', '%h'),
      HOME: join(dir, 'home'), PATH: `${fakeSsh}:${process.env.PATH}`, FAKE_SSH_DIR: join(dir, 'ssh'), FAKE_SSH_PORTMAP: `${REMOTE_PORT}=${port}`
    } as Record<string, string>
  })
  page = await app.firstWindow()
  await page.setViewportSize({ width: 1360, height: 860 })
  await page.evaluate(() => localStorage.clear())
})

test.afterAll(async () => {
  await closeApp(app)
  server?.close()
  rmSync(dir, { recursive: true, force: true })
})

test('the Build board holds this Mac’s cards and the machine’s, each tile saying where it runs', async () => {
  await page.getByTestId('nav-build').click()
  const remote = page.getByTestId('tile').filter({ hasText: 'Search the GPU logs' })
  await expect(remote.getByTestId('tile-meta')).toContainText(HOST, { timeout: 20_000 })
  await expect(page.getByTestId('tile').filter({ hasNotText: 'Search the GPU logs' }).first().getByTestId('tile-meta')).toContainText(THIS_MACHINE)
  // It came through the SSH connection: the stand-in ssh made the forward to the machine's home port.
  const log = readFileSync(join(dir, 'ssh', 'calls.log'), 'utf8')
  expect(log).toMatch(new RegExp(`-O forward -L 127\\.0\\.0\\.1:\\d+:127\\.0\\.0\\.1:${REMOTE_PORT}`))
  expect(log).not.toMatch(/\.ssh\//)
})

test('the machine’s queued card waits on the board, and Cancel cancels it there', async () => {
  const tile = page.getByTestId('queued-tile').filter({ hasText: 'Rebuild the search index' })
  await expect(tile).toBeVisible({ timeout: 10_000 })
  await expect(tile).toHaveAttribute('data-id', `${HOST}:Q1`)
  await tile.getByTestId('queued-cancel').click()
  await expect(tile).toHaveCount(0, { timeout: 10_000 })
  expect(calls).toContain('DELETE /api/queue/Q1')
})

test('the machine’s card opens from its own home, its head says where it runs, and its events move its cursor', async () => {
  await page.getByTestId('tile').filter({ hasText: 'Search the GPU logs' }).click()
  await expect(page.getByTestId('head-row').getByTestId('machine-label')).toHaveText(HOST)
  expect(calls).toContain('GET /api/tasks/gpu-search')
  // An open card no longer reads its events itself (its Activity tab went in 0.3.9): they are read when Flow catches up,
  // after the Mac wakes or the machine comes back (catchup.ts). A wake, as the system sends it, catches this card up.
  await app.evaluate(({ powerMonitor }) => void powerMonitor.emit('resume'))
  await expect.poll(() => calls.includes('GET /api/tasks/gpu-search/events'), { timeout: 10_000 }).toBe(true)
  // The cursor is saved (debounced) in the user data folder, per machine.
  const file = join(dir, 'user-data', 'machine-cursors.json')
  await expect.poll(() => existsSync(file) && JSON.parse(readFileSync(file, 'utf8'))[HOST]?.['gpu-search'], { timeout: 10_000 }).toBe(3)
})

test('a forward lost while the connection stays up is put back by itself: the open card reads on, with nothing left to say', async () => {
  const master = readFileSync(join(dir, 'ssh', `master-${HOST}`), 'utf8')
  // The stand-in ssh stops listening on the forward and keeps the connection.
  const deaf = join(dir, 'ssh', `deaf-${HOST}`)
  writeFileSync(deaf, '')
  await expect.poll(() => existsSync(deaf), { timeout: 5_000 }).toBe(false)
  calls.length = 0
  await expect.poll(() => calls.includes('GET /api/tasks/gpu-search'), { timeout: 20_000 }).toBe(true)
  await expect(page.getByTestId('card-offline')).toHaveCount(0)
  // On the same connection, and the app's log says what happened without naming the machine.
  expect(readFileSync(join(dir, 'ssh', `master-${HOST}`), 'utf8')).toBe(master)
  const lines = readFileSync(join(dir, 'user-data', 'logs', 'main.log'), 'utf8').split('\n').filter((l) => l.includes('[connection]'))
  expect(lines).toEqual([expect.stringMatching(/A forward was lost while its connection stayed up, \d+ s after it was placed \(ssh still listed it\): put back on the same port\.$/)])
})
