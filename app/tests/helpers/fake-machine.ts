// Another machine for the unit tests: tests/helpers/fake-ssh stands in for ssh (this Mac plays the machine), as in
// ssh.test.ts, and local servers stand in for what runs there. No real host is reached.
import { execFileSync } from 'node:child_process'
import { chmodSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SshManager } from '../../src/main/ssh'

const fakeBin = join(import.meta.dirname, 'fake-ssh')

/** One test file's stand-in machine: its ssh connections and servers, cleaned up by `after` and `dispose`. */
export function fakeMachine(prefix: string) {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  const state = join(dir, 'state')
  execFileSync('mkdir', ['-p', state])
  chmodSync(join(fakeBin, 'ssh'), 0o755)
  const managers: SshManager[] = []
  const servers: Server[] = []

  return {
    /** An SshManager whose ssh is the stand-in. */
    manager() {
      const m = new SshManager({
        controlPath: join(dir, 'cm', '%h'),
        env: () => ({ ...process.env, PATH: `${fakeBin}:${process.env.PATH}`, FAKE_SSH_DIR: state }),
        backoff: { first: 100, max: 400 },
        connectTimeout: 5000
      })
      managers.push(m)
      return m
    },
    /** A server standing in for one on the machine (the app, Mailpit, a browser's debugging port): answers with its
     * Host and path. */
    async serve() {
      const s = createServer((req, res) => res.end(JSON.stringify({ host: req.headers.host, path: req.url })))
      servers.push(s)
      await new Promise<void>((ok) => s.listen(0, '127.0.0.1', ok))
      return (s.address() as { port: number }).port
    },
    /** After each test: connections closed, servers stopped. */
    async after() {
      for (const m of managers.splice(0)) m.dispose()
      for (const s of servers.splice(0)) s.close()
      await until(() => !readdirSync(state).some((f) => f.startsWith('master-')))
    },
    dispose: () => rmSync(dir, { recursive: true, force: true })
  }
}

export function until(check: () => boolean, ms = 8000): Promise<void> {
  const end = Date.now() + ms
  return new Promise((ok, fail) => {
    const tick = () => (check() ? ok() : Date.now() > end ? fail(new Error('timed out')) : setTimeout(tick, 50))
    tick()
  })
}
