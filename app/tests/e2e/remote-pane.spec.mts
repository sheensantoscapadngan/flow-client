// The browser pane for a card on another machine, in real Electron and Chromium (design.md sections 13 and 16): the
// card's app exists only on the "machine" (the fake ssh's port map), and its page loads under its own hostname
// (slot1.localhost) through the SSH forward and the card session's proxy. Its API call goes the same way, and the
// same URL in a session without the proxy does not load. Another session pointed at the same proxy is given no
// credential (tests/unit/ssh.test.ts checks the proxy's refusals). No real host; control sockets in a throwaway folder.
import { expect, test } from '@playwright/test'
import { spawn } from 'node:child_process'
import { chmodSync, mkdtempSync, rmSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { build } from 'rolldown'

const root = join(import.meta.dirname, '..', '..')
const fakeBin = join(root, 'tests', 'helpers', 'fake-ssh')
let dir: string
const servers: Server[] = []

async function serve(page: (path: string, host: string) => string): Promise<number> {
  const s = createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html', 'Access-Control-Allow-Origin': '*' })
    res.end(page(req.url ?? '/', req.headers.host ?? ''))
  })
  servers.push(s)
  await new Promise<void>((ok) => s.listen(0, '127.0.0.1', ok))
  return (s.address() as { port: number }).port
}

test.beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'rpane-'))
  chmodSync(join(fakeBin, 'ssh'), 0o755)
})

test.afterAll(() => {
  for (const s of servers) s.close()
  rmSync(dir, { recursive: true, force: true })
})

test('a remote card’s app loads under its own hostname, through the forward and the session’s proxy', async () => {
  // It ends when the Electron run prints its result (seconds on an idle Mac). The run is stopped well before the
  // test's own limit, so a run that hangs still shows its last STEP instead of a bare test timeout.
  test.setTimeout(240_000)
  const main = join(dir, 'main.cjs')
  await build({ input: join(root, 'tests', 'helpers', 'remote-pane-main.ts'), platform: 'node', external: ['electron'],
    output: { file: main, format: 'cjs' }, logLevel: 'silent' })
  // Ports that exist only on the machine, and where they really are.
  const web = await serve((path, host) => `<title>On the machine</title><p>${host} ${path}</p>`)
  const api = await serve(() => 'me: ada')
  const remoteWeb = 47201
  const remoteApi = 47301
  const electron = join(root, 'node_modules', '.bin', 'electron')
  const out = await new Promise<string>((ok, fail) => {
    // Linux: a development Electron has no setuid sandbox helper; Playwright's own launches pass the same flag.
    const p = spawn(electron, process.platform === 'linux' ? [main, '--no-sandbox'] : [main], {
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '', FAKE_SSH_BIN: fakeBin, FAKE_SSH_DIR: dir,
        FAKE_SSH_PORTMAP: `${remoteWeb}=${web},${remoteApi}=${api}`, REMOTE_CONTROL_PATH: join(dir, '%h'),
        REMOTE_WEB: String(remoteWeb), REMOTE_API: String(remoteApi) }
    })
    let text = ''
    p.stdout.on('data', (d) => (text += d))
    p.stderr.on('data', (d) => (text += d))
    const timer = setTimeout(() => p.kill('SIGKILL'), 180_000)
    p.on('close', () => {
      clearTimeout(timer)
      ok(text)
    })
    p.on('error', fail)
  })
  const line = out.split('\n').find((l) => l.startsWith('RESULT '))
  expect(line, out).toBeTruthy()
  const result = JSON.parse(line!.slice('RESULT '.length))
  expect(result.error, JSON.stringify(result)).toBeUndefined()
  expect(result.partition).toBe('persist:slot-box-acme-1')
  expect(result.page).toEqual({ title: 'On the machine', text: `slot1.localhost:${remoteWeb} /settings/members` })
  expect(result.api).toBe('me: ada')
  expect(result.direct.error).toMatch(/ERR_CONNECTION_REFUSED/)
  // The proxy wants its credential, which only the card's session is given.
  expect(result.proxy).toMatch(/^PROXY 127\.0\.0\.1:\d+$/)
  expect(result.stranger.text ?? '').not.toContain('slot1.localhost')
})
