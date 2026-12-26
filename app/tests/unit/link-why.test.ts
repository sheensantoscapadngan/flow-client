// Asking remote access why (src/main/ssh.ts linkWhy, sshSaidTo). The real ssh hides the pipe's own line on a shared
// connection that persists (ControlPath with ControlPersist): it sends the pipe's stderr to /dev/null, so a failed
// call says only "Connection closed by UNKNOWN port 65535". Flow then runs the machine's pipe by itself, with nothing
// to carry, and reads the line from it. The pipes here are small scripts; every process started is written down, so
// a machine that is not on remote access is seen to start none.
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PIPE_PATH } from '../../src/shared/link'
import { LINK_WHY_TIMEOUT, linkWhy, sshSaid, sshSaidTo } from '../../src/main/ssh'
import { until } from '../helpers/fake-machine'

const started = vi.hoisted(() => [] as { cmd: string; args: readonly string[]; stdio?: unknown }[])
vi.mock('node:child_process', async (original) => {
  const real = await original<typeof import('node:child_process')>()
  const spawn = (cmd: string, args: readonly string[], opts: object) => {
    started.push({ cmd, args, stdio: (opts as { stdio?: unknown }).stdio })
    return real.spawn(cmd, args, opts)
  }
  return { ...real, spawn, default: { ...real, spawn } }
})

const HOST = 'tester@build-box'
const OTHER = 'tester@plain-box'
const ID = 'ab'.repeat(32)
// What the real ssh writes when the pipe could not connect on a shared connection that persists: its own line only.
const HIDDEN = 'Connection closed by UNKNOWN port 65535\r\n'
const LINE = 'flow-link: relay-unreachable: the relay is not answering'
const before = process.env.FLOW_APP_LINK_DIR

let root: string
let dir: string

/** A stand-in pipe: it notes its run (how many arguments it got), then does what `body` says. */
function pipe(name: string, body: string, mode = 0o755): string {
  const path = join(root, name)
  writeFileSync(path, `#!/bin/sh\necho "$#" >> '${join(root, 'ran')}'\n${body}\n`)
  chmodSync(path, mode)
  return path
}

function list(hosts: Record<string, unknown>) {
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'hosts.json'), JSON.stringify({ v: 1, hosts }))
}

const linked = (path: string) => list({ [HOST]: { id: ID, kind: 'machine', pipe: path } })
const ran = () => (existsSync(join(root, 'ran')) ? readFileSync(join(root, 'ran'), 'utf8').split('\n').filter(Boolean) : [])

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'flw-'))
  dir = join(root, 'link')
  process.env.FLOW_APP_LINK_DIR = dir
  started.length = 0
  // The pipes are in this test's own folder: its path must be one a pipe may have.
  expect(PIPE_PATH.test(join(root, 'pipe'))).toBe(true)
})
afterEach(() => {
  if (before === undefined) delete process.env.FLOW_APP_LINK_DIR
  else process.env.FLOW_APP_LINK_DIR = before
  rmSync(root, { recursive: true, force: true })
})

describe('asking remote access why, when ssh hid its line', () => {
  it("gives the pipe's line, from the pipe run by itself with nothing to carry", async () => {
    // It reads its input to the end first: one whose input was left open would never get to its line.
    const failing = pipe('unreachable', `cat > /dev/null\necho '${LINE}' >&2\nexit 1`)
    linked(failing)
    expect(sshSaid(HIDDEN)).toBe('Connection closed by UNKNOWN port 65535')
    expect(await linkWhy(HOST)).toBe(LINE)
    // What the machine sends through the pipe (its stdout) is not read at all: a machine decides how much it sends.
    expect(started).toEqual([{ cmd: failing, args: [], stdio: ['ignore', 'ignore', 'pipe'] }])
    expect(ran()).toEqual(['0'])
    // The words for a failed call: the line ssh hid, in place of its own.
    expect(await sshSaidTo(HOST, HIDDEN)).toBe(LINE)
    expect(started).toHaveLength(2)
  })

  it('keeps no more than a little of what the pipe says, and still finds its line', async () => {
    // 4 MB of its own words after the line: the line is found, and the wait is not held up by the rest.
    linked(pipe('loud', `echo '${LINE}' >&2\nhead -c 4000000 /dev/zero | tr '\\0' 'x' >&2\nhead -c 4000000 /dev/zero\nexit 1`))
    expect(await linkWhy(HOST)).toBe(LINE)
  })

  it("shows a line's worth of what ssh said last, with no control character in it", () => {
    expect(sshSaid(`first\n\u001b[31m${'x'.repeat(400)}\u0007\n`)).toBe(`[31m${'x'.repeat(296)}`)
    expect(sshSaid('ssh: connect to host build-box port 22: Connection refused\r\n')).toBe('ssh: connect to host build-box port 22: Connection refused')
  })

  it('does not ask when ssh did show the line', async () => {
    linked(pipe('unreachable', `echo '${LINE}' >&2\nexit 1`))
    const shown = `flow-link: machine-unreachable: no answer from the machine\n${HIDDEN}`
    expect(await sshSaidTo(HOST, shown)).toBe('flow-link: machine-unreachable: no answer from the machine')
    expect(started).toEqual([])
    expect(ran()).toEqual([])
  })

  it("leaves ssh's own line when the pipe connects", async () => {
    linked(pipe('connects', "printf 'SSH-2.0-x\\r\\n'\ncat > /dev/null\nexit 0"))
    const from = Date.now()
    expect(await linkWhy(HOST)).toBeNull()
    expect(await sshSaidTo(HOST, 'tester@build-box: Permission denied (publickey).\r\n')).toBe('tester@build-box: Permission denied (publickey).')
    // It saw the end of its input at once: neither run was waited on.
    expect(Date.now() - from).toBeLessThan(10_000)
    expect(ran()).toEqual(['0', '0'])
  })

  it.each([
    ['fails without a line', 'exit 1', 0o755],
    ['fails with other words', "echo 'sh: something else' >&2\nexit 1", 0o755],
    ['ends well, whatever it wrote', `echo '${LINE}' >&2\nexit 0`, 0o755],
    ['may not be run', `echo '${LINE}' >&2\nexit 1`, 0o644]
  ])("leaves ssh's own line when the pipe %s", async (_what, body, mode) => {
    linked(pipe('pipe', body, mode))
    expect(await linkWhy(HOST)).toBeNull()
    expect(await sshSaidTo(HOST, HIDDEN)).toBe('Connection closed by UNKNOWN port 65535')
  })

  it("leaves ssh's own line when the pipe is not there", async () => {
    linked(join(root, 'gone'))
    expect(await linkWhy(HOST)).toBeNull()
    expect(await sshSaidTo(HOST, HIDDEN)).toBe('Connection closed by UNKNOWN port 65535')
  })

  it('gives up on a pipe that never ends, and ends it', async () => {
    const pid = join(root, 'pid')
    linked(pipe('hangs', `echo $$ > '${pid}'\nexec sleep 60`))
    const from = Date.now()
    expect(await linkWhy(HOST, process.env, 2000)).toBeNull()
    expect(Date.now() - from).toBeGreaterThanOrEqual(1900)
    expect(Date.now() - from).toBeLessThan(8000)
    const child = Number(readFileSync(pid, 'utf8'))
    await until(() => {
      try {
        process.kill(child, 0)
        return false
      } catch {
        return true
      }
    })
    expect(await sshSaidTo(HOST, HIDDEN, process.env, 300)).toBe('Connection closed by UNKNOWN port 65535')
  })

  it('does not wait for something the pipe started and left running', async () => {
    // The pipe ends when told to; what it started keeps its output open for some seconds more.
    linked(pipe('leaves', 'sleep 8 &\nwait'))
    const from = Date.now()
    expect(await linkWhy(HOST, process.env, 1500)).toBeNull()
    expect(Date.now() - from).toBeLessThan(6000)
  })

  it('is given 25 s by itself: remote access answers a pipe within 20', () => {
    expect(LINK_WHY_TIMEOUT).toBe(25_000)
  })
})

describe('a machine that is not on remote access', () => {
  it('starts no process, and keeps the words ssh gave', async () => {
    linked(pipe('unreachable', `echo '${LINE}' >&2\nexit 1`))
    expect(await linkWhy(OTHER)).toBeNull()
    expect(await linkWhy('')).toBeNull()
    expect(await sshSaidTo(OTHER, HIDDEN)).toBe('Connection closed by UNKNOWN port 65535')
    expect(await sshSaidTo(OTHER, '')).toBeNull()
    expect(started).toEqual([])
    expect(ran()).toEqual([])
  })

  it('is every machine when there is no list at all, and nothing is made', async () => {
    expect(await linkWhy(HOST)).toBeNull()
    expect(await sshSaidTo(HOST, HIDDEN)).toBe('Connection closed by UNKNOWN port 65535')
    expect(started).toEqual([])
    expect(existsSync(dir)).toBe(false)
  })
})

describe('a list that can not be read', () => {
  it('gives its own line, for any machine, and runs no pipe', async () => {
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'hosts.json'), '{"v":1,"hosts":{')
    const line = 'flow-link: list-unreadable: hosts.json is not JSON'
    expect(await linkWhy(HOST)).toBe(line)
    expect(await linkWhy(OTHER)).toBe(line)
    expect(await sshSaidTo(HOST, HIDDEN)).toBe(line)
    expect(started).toEqual([])
  })

  it("gives one machine's own line when only its entry can't be used, and asks for the one beside it as ever", async () => {
    const failing = pipe('unreachable', `echo '${LINE}' >&2\nexit 1`)
    list({ [HOST]: { id: ID, kind: 'machine', pipe: 'relative/pipe' }, [OTHER]: { id: 'cd'.repeat(32), kind: 'machine', pipe: failing } })
    expect(await linkWhy(HOST)).toBe('flow-link: list-unreadable: its entry in hosts.json is not as it should be')
    expect(started).toEqual([])
    expect(await linkWhy(OTHER)).toBe(LINE)
    expect(started).toMatchObject([{ cmd: failing, args: [] }])
  })
})
