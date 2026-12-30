// The main process stays up while the person moves fast. A machine's flow home answers the way the real one does
// (Python's http.server: HTTP/1.0, the connection closed after every answer), with large statuses and walkthroughs,
// screenshots, and event polls that wait before answering. Electron's own fetch crashed the main process on exactly
// that ("A JavaScript error occurred in the main process: AssertionError: assert(!this.paused) at Parser.finish"),
// when a close landed while a body was held back unread. The spec switches cards and tabs quickly while those
// requests are in flight, then checks that nothing reached the main process's error handler, that Electron never
// showed its own error dialog, and that the app still answers. It also checks the handler itself: an error nothing
// caught is logged, and no dialog shows.
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type Server, type Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join, normalize } from 'node:path'
import { closeApp } from '../helpers/close-app.mts'

const root = join(import.meta.dirname, '..', '..')
const fakeSsh = join(root, 'tests', 'helpers', 'fake-ssh')
const HOST = 'gpu-stable'
const TOKEN = 'tok-stable'
const REMOTE_PORT = 8298
let dir: string
let server: Server
let app: ElectronApplication
let page: Page
let served = 0

// Two built cards on the machine, each a real status with its walkthrough, made large (as a long-lived card's is).
const base = JSON.parse(readFileSync(join(root, 'fixtures', 'status', '6-ready-to-test.json'), 'utf8'))
const CARDS = [
  { name: 'gpu-proof', title: 'Name the organization when signing up', folder: 'proof' },
  { name: 'gpu-export', title: 'Export the members list', folder: 'members-csv' }
].map((c) => {
  const over = JSON.parse(readFileSync(join(root, 'fixtures', 'behaviour', c.folder, 'status.json'), 'utf8'))
  const status = { ...base, ...over, task: { ...base.task, name: c.name, title: c.title, branch: c.name, created: '2026-12-12T09:30:00' },
    notes: 'x'.repeat(300_000) }
  return { ...c, status }
})

/** As Python's http.server answers: HTTP/1.0, the whole answer, then the connection closes. */
function answer(sock: Socket, code: number, type: string, body: Buffer | string) {
  const bytes = Buffer.from(body)
  served++
  sock.end(Buffer.concat([Buffer.from(`HTTP/1.0 ${code} ${code === 200 ? 'OK' : 'Not Found'}\r\nContent-Type: ${type}\r\n` +
    `Content-Length: ${bytes.length}\r\n\r\n`), bytes]))
}

function home(sock: Socket, method: string, path: string, auth: string | undefined) {
  const url = new URL(path, 'http://x')
  const json = (o: unknown) => answer(sock, 200, 'application/json', JSON.stringify(o))
  if (auth !== `Bearer ${TOKEN}`) return answer(sock, 401, 'application/json', '{"error":"unauthorized"}')
  if (url.pathname === '/api/machine') return json({ flow: { commit: 'e2e' } })
  if (url.pathname === '/api/tasks') return json(CARDS.map((c) => c.status))
  if (url.pathname === '/api/queue') return json({ cards: [] })
  for (const c of CARDS) {
    const at = `/api/tasks/${c.name}`
    if (url.pathname === at) return json(c.status)
    // A wait before each events answer, as a poll that has nothing new yet.
    if (url.pathname === `${at}/events`) return void setTimeout(() => !sock.destroyed && json([]), 1500)
    // A file of the size asked for, as a screenshot or a recording is.
    const held = /\/files\/held\/(\d+)$/.exec(url.pathname)
    if (url.pathname.startsWith(`${at}/`) && held) return answer(sock, 200, 'application/octet-stream', Buffer.alloc(Number(held[1]), 7))
    if (url.pathname.startsWith(`${at}/files/`)) {
      const rel = normalize(decodeURIComponent(url.pathname.slice(`${at}/files/`.length)))
      const file = join(root, 'fixtures', 'behaviour', c.folder, rel)
      if (!rel.startsWith('..') && existsSync(file))
        return answer(sock, 200, rel.endsWith('.png') ? 'image/png' : 'application/json', readFileSync(file))
      return answer(sock, 404, 'application/json', '{"error":"no such file"}')
    }
    if (url.pathname.startsWith(`${at}/`)) return json(method === 'GET' ? [] : { ok: true })
  }
  answer(sock, 404, 'application/json', '{"error":"no such endpoint"}')
}

test.beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'flow-app-stable-'))
  for (const d of ['ssh', 'cm', 'engine/bin', 'user-data', 'home']) mkdirSync(join(dir, d), { recursive: true })
  writeFileSync(join(dir, 'user-data', 'settings.json'), JSON.stringify({ repos: ['/fixture/repo'] }))

  server = createServer((sock) => {
    sock.on('error', () => {})
    let raw = Buffer.alloc(0)
    sock.on('data', (c: Buffer) => {
      raw = Buffer.concat([raw, c])
      const end = raw.indexOf('\r\n\r\n')
      if (end < 0) return
      const head = raw.subarray(0, end).toString()
      if (raw.length < end + 4 + Number(/content-length: (\d+)/i.exec(head)?.[1] ?? 0)) return
      sock.removeAllListeners('data')
      const [method, path] = head.split(' ')
      home(sock, method, path, /authorization: (.+)/i.exec(head)?.[1]?.trim())
    })
  })
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  const port = (server.address() as { port: number }).port

  const flow = join(dir, 'engine', 'bin', 'flow')
  writeFileSync(flow, `#!/bin/sh\n[ "$1 $2 $4" = "machine home --json" ] || exit 2\n` +
    `echo '{"host": "'$3'", "remote_port": ${REMOTE_PORT}, "token": "${TOKEN}", "version": "e2e"}'\n`)
  chmodSync(flow, 0o755)

  app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root],
    cwd: root,
    env: {
      ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: join(dir, 'user-data'), FLOW_APP_SPEED: '20',
      FLOW_APP_DEMO_INBOX: '1', FLOW_APP_MACHINES: HOST, FLOW_APP_ENGINE: join(dir, 'engine'), FLOW_APP_INHERIT_ENV: '1',
      FLOW_APP_SSH_CONTROL: join(dir, 'cm', '%h'), HOME: join(dir, 'home'), PATH: `${fakeSsh}:${process.env.PATH}`, FAKE_SSH_DIR: join(dir, 'ssh'),
      FAKE_SSH_PORTMAP: `${REMOTE_PORT}=${port}`
    } as Record<string, string>
  })
  // Electron's own handler shows this dialog for an error the app did not catch: record it instead of showing it.
  await app.evaluate(({ dialog }) => {
    const g = globalThis as unknown as { __dialogs: string[] }
    g.__dialogs = []
    dialog.showErrorBox = (title: string, body: string) => void g.__dialogs.push(`${title}: ${body}`)
  })
  page = await app.firstWindow()
  await page.setViewportSize({ width: 1360, height: 860 })
})

test.afterAll(async () => {
  await closeApp(app)
  server?.close()
  rmSync(dir, { recursive: true, force: true })
})

const mainErrors = () =>
  app.evaluate(() => {
    const g = globalThis as unknown as { __flowLoggedErrors?: () => { kind: string; message: string }[]; __dialogs: string[] }
    return { logged: (g.__flowLoggedErrors?.() ?? []).filter((e) => e.kind !== 'renderer').map((e) => `${e.kind}: ${e.message}`), dialogs: g.__dialogs }
  })

const TABS = ['tab-behaviour', 'tab-decisions', 'tab-built', 'tab-conversation']

test('switching cards and tabs quickly while the machine’s answers are in flight leaves the main process up', async () => {
  await page.getByTestId('nav-build').click()
  for (const c of CARDS)
    await expect(page.getByTestId('tile').filter({ hasText: c.title })).toBeVisible({ timeout: 20_000 })
  // Media the page starts to read and then leaves, as a video does once it has buffered enough, at sizes around the
  // stream's buffer, so some answers are held back on their very last bytes when the machine's home hangs up.
  await page.evaluate(async (key) => {
    const held: unknown[] = []
    ;(globalThis as unknown as { __held: unknown[] }).__held = held
    for (let size = 1024; size < 640 * 1024; size += 4 * 1024) {
      const r = await fetch(`flow-file://task/${encodeURIComponent(key)}/held/${size}`)
      const reader = r.body!.getReader()
      if (size % 8192) await reader.read()
      held.push(reader)
    }
  }, `${HOST}:${CARDS[0].name}`)
  for (let round = 0; round < 6; round++) {
    for (const c of CARDS) {
      await page.getByTestId('nav-build').click()
      await page.getByTestId('tile').filter({ hasText: c.title }).first().click()
      await expect(page.getByTestId('head-row')).toBeVisible()
      for (const tab of TABS) {
        const t = page.getByTestId(tab)
        if (await t.count()) await t.click()
        await page.waitForTimeout(60 + ((round * 37) % 90))
      }
      // The Review board, whose inbox waits on its own long-poll, and back.
      await page.getByTestId('nav-review').click()
      await page.waitForTimeout(50)
    }
  }
  // Every connection the machine's home closed has been read or let go: the next answers arrive and nothing broke.
  await page.waitForTimeout(2500)
  const before = served
  await page.getByTestId('nav-build').click()
  await page.getByTestId('tile').filter({ hasText: CARDS[0].title }).first().click()
  await page.getByTestId('tab-behaviour').click()
  await expect.poll(() => served, { timeout: 10_000 }).toBeGreaterThan(before)
  expect(served).toBeGreaterThan(50)
  expect(await mainErrors()).toEqual({ logged: [], dialogs: [] })
})

test('an error nothing caught is logged, the app carries on, and Electron shows no dialog', async () => {
  await app.evaluate(() => {
    setTimeout(() => {
      throw new Error('stability e2e: thrown in the main process')
    })
    void Promise.reject(new Error('stability e2e: a promise nobody awaited'))
  })
  await expect.poll(async () => (await mainErrors()).logged.join('\n')).toContain('a promise nobody awaited')
  await expect.poll(async () => (await mainErrors()).logged.join('\n')).toContain('thrown in the main process')
  const { logged, dialogs } = await mainErrors()
  expect(dialogs).toEqual([])
  expect(logged.some((l) => l.startsWith('uncaughtException: Error: stability e2e: thrown'))).toBe(true)
  expect(logged.some((l) => l.startsWith('unhandledRejection: Error: stability e2e: a promise'))).toBe(true)
  const log = readFileSync(join(dir, 'user-data', 'logs', 'main.log'), 'utf8')
  expect(log).toContain('[uncaughtException] Error: stability e2e: thrown in the main process')
  // Still answering.
  await page.getByTestId('nav-build').click()
  await expect(page.getByTestId('tile').first()).toBeVisible()
})
