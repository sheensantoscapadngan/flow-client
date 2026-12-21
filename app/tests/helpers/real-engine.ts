// A real engine for a unit test: this checkout's `flow home`, started in a throwaway HOME with its own work folder and
// port, the stand-in agents and gh (tests/fake_agent.py) first on its PATH, and one review card written by hand. The
// app's own service client (src/main/service.ts) talks to it, so a read the test makes is the read the app makes. It
// never touches this machine's own flow, gh or agents.
import { execFileSync } from 'node:child_process'
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { ServiceSource } from '../../src/main/service'

const app = join(import.meta.dirname, '..', '..')
const checkout = join(app, '..')
const flow = join(checkout, 'bin', 'flow')

export interface RealEngine {
  svc: ServiceSource
  /** The review card's name, and its folder in the engine's work folder. */
  card: string
  folder: string
  stop(): void
}

const freePort = () =>
  new Promise<number>((ok) => {
    const srv = createServer().listen(0, '127.0.0.1', () => {
      const port = (srv.address() as { port: number }).port
      srv.close(() => ok(port))
    })
  })

/** Starts the engine with one review card (`review-orders-export`) holding `files` (path in the card's folder: its
 * bytes). */
export async function startEngine(files: Record<string, string | Buffer>): Promise<RealEngine> {
  const S = mkdtempSync(join(tmpdir(), 'flow-app-engine-'))
  for (const d of ['bin', 'home/.config/flow', 'count', 'repo', 'work']) mkdirSync(join(S, d), { recursive: true })
  copyFileSync(join(checkout, 'tests', 'fixtures', 'config.json'), join(S, 'home/.config/flow/config.json'))
  writeFileSync(join(S, 'home/.config/flow/machine.json'), JSON.stringify({ home_port: await freePort() }))
  writeFileSync(join(S, 'home/.gitconfig'), '[user]\n\temail = t@t\n\tname = t\n[init]\n\tdefaultBranch = main\n')
  for (const n of ['claude', 'codex', 'gh', 'flow-stack']) {
    writeFileSync(join(S, 'bin', n), `#!/bin/sh\nexec /usr/bin/python3 ${join(checkout, 'tests', 'fake_agent.py')} ${n} "$@"\n`)
    chmodSync(join(S, 'bin', n), 0o755)
  }
  const env: Record<string, string> = {
    ...(process.env as Record<string, string>),
    HOME: join(S, 'home'), XDG_CONFIG_HOME: join(S, 'home/.config'), XDG_STATE_HOME: join(S, 'home/.local/state'), XDG_CACHE_HOME: join(S, 'home/.cache'),
    GIT_CONFIG_NOSYSTEM: '1', FLOW_WORK_DIR: join(S, 'work'), FLOW_CLAUDE_BIN: join(S, 'bin/claude'), FLOW_CODEX_BIN: join(S, 'bin/codex'),
    FLOW_STACK_BIN: join(S, 'bin/flow-stack'), FAKE_COUNTER_DIR: join(S, 'count'), FLOW_SETUP: '0', PATH: `${join(S, 'bin')}:${process.env.PATH}`
  }
  for (const k of ['FLOW_CONFIG_DIR', 'FLOW_APP_TASK', 'GIT_DIR', 'GIT_WORK_TREE']) delete env[k]
  const sh = (cmd: string, args: string[], cwd = join(S, 'repo')) => execFileSync(cmd, args, { cwd, env, encoding: 'utf8' }).trim()
  sh('git', ['init', '-q', '-b', 'main'])
  writeFileSync(join(S, 'repo/orders.js'), 'export const orders = []\n')
  sh('git', ['add', '.'])
  sh('git', ['commit', '-qm', 'init'])
  sh('git', ['checkout', '-qb', 'orders-export'])
  writeFileSync(join(S, 'repo/orders.js'), 'export const orders = []\nexport const csv = () => ""\n')
  sh('git', ['commit', '-qam', 'export the orders'])

  const card = 'review-orders-export'
  const folder = join(S, 'work', card)
  mkdirSync(folder)
  writeFileSync(join(folder, 'state.json'), JSON.stringify({
    kind: 'review', ticket: 'orders-export', branch: 'orders-export', worktree: join(S, 'repo'),
    repo: sh('git', ['rev-parse', '--path-format=absolute', '--git-common-dir']), created: '2026-01-01T10:00:00', stages: {}, diff_hash_v: 2,
    review: { pr: { url: 'https://github.com/acme/shop/pull/42', number: 42, title: 'Export the orders' } }
  }))
  for (const [path, bytes] of Object.entries(files)) {
    mkdirSync(dirname(join(folder, path)), { recursive: true })
    writeFileSync(join(folder, path), bytes)
  }

  const started = JSON.parse(sh('python3', [flow, 'home', 'start', '--json'], S).split('\n').pop() || '{}') as { port?: number; token?: string; version?: string }
  if (!started.port || !started.token) throw new Error('flow home did not start')
  const svc = new ServiceSource(flow, async () => ({ port: started.port!, token: started.token!, version: started.version ?? '' }))
  return {
    svc, card, folder,
    stop() {
      try {
        sh('python3', [flow, 'home', 'stop'], S)
      } catch {
        // not running
      }
      rmSync(S, { recursive: true, force: true })
    }
  }
}
