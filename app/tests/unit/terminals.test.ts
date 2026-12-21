// Terminals (design.md, "Terminals"): the frames between the main process and lib/flowpty.py, the output kept for a
// window that comes back, where a terminal opens (a card's folder, on its machine over ssh; the home folder; a known
// repository; a throwaway folder with demo data), and the manager's life cycle against a stand-in helper. Then the
// real thing: the Python helper started by the manager, and a card on another machine through the stand-in ssh
// (tests/helpers/fake-ssh), so typing, output, a resize and the end all go through real processes.
import { spawn, type ChildProcess } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  demoName, encodeFrame, FrameReader, helperScript, remoteCommand, resolveWhere, Scrollback, terminalEnv, Terminals, type Launch,
  type ResolveContext
} from '../../src/main/terminals'
import { MachineError, SshManager } from '../../src/main/ssh'
import {
  closeQuestion, endedLine, HOME_PANE, keepOpened, nextNumber, paneOfWhere, termTheme, termTitle, tildePath, toTermInfos, toWhere, type TermInfo
} from '../../src/shared/terminal'
import type { TaskStatus } from '../../src/shared/types'
import type { Repo } from '../../src/shared/repos'

const repoRoot = join(import.meta.dirname, '..', '..', '..')
const HELPER = join(repoRoot, 'lib', 'flowpty.py')

describe('frames', () => {
  it('a frame is its type, a 4-byte length and the payload, read back however the pipe cuts it', () => {
    const a = encodeFrame('o', new Uint8Array([0, 255, 27, 91]))
    expect([...a.subarray(0, 5)]).toEqual([0x6f, 0, 0, 0, 4])
    const both = Buffer.concat([a, encodeFrame('x', '{"code":3}')])
    const r = new FrameReader()
    const got = [...r.push(both.subarray(0, 3)), ...r.push(both.subarray(3, 11)), ...r.push(both.subarray(11))]
    expect(got.map((f) => f.kind)).toEqual(['o', 'x'])
    expect([...got[0].payload]).toEqual([0, 255, 27, 91])
    expect(JSON.parse(got[1].payload.toString())).toEqual({ code: 3 })
  })

  it('refuses a frame too big to be the helper’s', () => {
    const head = Buffer.from([0x6f, 0xff, 0xff, 0xff, 0xff])
    expect(() => new FrameReader().push(head)).toThrow(/frame/)
  })
})

describe('scrollback', () => {
  it('keeps the last bytes and counts every byte written', () => {
    const s = new Scrollback(10)
    s.push(Buffer.from('abc\n'))
    s.push(Buffer.from('defgh\n'))
    expect(s.snapshot()).toEqual({ data: Buffer.from('abc\ndefgh\n'), end: 10 })
    s.push(Buffer.from('ij\nkl'))
    const { data, end } = s.snapshot()
    expect(end).toBe(15)
    // Cut at the front: it starts after the first line break, never inside a line or a colour code.
    expect(data.toString()).toBe('ij\nkl')
  })

  it('stays within its size however much is written', () => {
    const s = new Scrollback(1000)
    for (let i = 0; i < 500; i++) s.push(Buffer.from(`line ${i}\n`))
    const { data, end } = s.snapshot()
    expect(data.length).toBeLessThanOrEqual(1000)
    expect(data.toString().endsWith('line 499\n')).toBe(true)
    expect(data.toString().startsWith('line ')).toBe(true)
    expect(end).toBeGreaterThan(1000)
  })
})

describe('what the window may ask for', () => {
  it('a card, the home folder or a repository, and nothing else', () => {
    expect(toWhere({ kind: 'card', card: 'members-csv' })).toEqual({ kind: 'card', card: 'members-csv' })
    expect(toWhere({ kind: 'home' })).toEqual({ kind: 'home' })
    expect(toWhere({ kind: 'repo', repo: '/src/acme' })).toEqual({ kind: 'repo', repo: '/src/acme' })
    expect(toWhere({ kind: 'command', command: 'rm -rf ~' })).toBeNull()
    expect(toWhere({ kind: 'card' })).toBeNull()
    expect(toWhere({ kind: 'card', card: '  ' })).toBeNull()
    expect(toWhere('home')).toBeNull()
    expect(paneOfWhere({ kind: 'card', card: 'build-box:acme-1' })).toBe('build-box:acme-1')
    expect(paneOfWhere({ kind: 'repo', repo: '/src/acme' })).toBe(HOME_PANE)
  })

  it('names, numbers and plain lines', () => {
    expect([termTitle(1), termTitle(2)]).toEqual(['Terminal', 'Terminal 2'])
    expect(nextNumber([])).toBe(1)
    expect(nextNumber([1, 3])).toBe(4)
    expect(tildePath('/home/tester/src/acme', '/home/tester')).toBe('~/src/acme')
    expect(tildePath('/home/tester', '/home/tester/')).toBe('~')
    expect(tildePath('/home/testerx', '/home/tester')).toBe('/home/testerx')
    const t = { state: 'ended' as const, code: 0, machine: null, error: null }
    expect(endedLine(t)).toBe('The shell ended.')
    expect(endedLine({ ...t, code: 2 })).toBe('The shell ended with exit code 2.')
    expect(endedLine({ ...t, code: 255, machine: 'build-box' })).toBe('The connection to build-box ended.')
    expect(endedLine({ ...t, state: 'failed', error: "Can't reach build-box." })).toBe("Can't reach build-box.")
    expect(closeQuestion('Terminal 2', 'vim')).toBe('vim is still running in Terminal 2. Close it anyway?')
    expect(closeQuestion('Terminal', null)).toBe('A program is still running in Terminal. Close it anyway?')
    expect(toTermInfos([{ id: 'a', pane: 'p' }, null, { id: 3 }])).toHaveLength(1)
    expect(demoName('build-box:acme/../x')).toBe('build-box-acme-..-x')
  })

  it("the theme takes the app's background and text, light and dark", () => {
    const light = termTheme({ bg: '#ffffff', text: '#0a0a0a', muted: '#ccc', selection: 'rgba(0,0,0,.2)', dark: false })
    const dark = termTheme({ bg: '#0a0a0a', text: '#f0f0f0', muted: '#333', selection: 'rgba(255,255,255,.2)', dark: true })
    expect(light).toMatchObject({ background: '#ffffff', foreground: '#0a0a0a', cursor: '#0a0a0a' })
    expect(dark).toMatchObject({ background: '#0a0a0a', foreground: '#f0f0f0' })
    expect(light.yellow).not.toBe(dark.yellow)
  })

  it("the helper's environment leaves the app's own variables out", () => {
    expect(terminalEnv({ PATH: '/bin', HOME: '/h', ELECTRON_RUN_AS_NODE: '1', FLOW_APP_USER_DATA: '/x', FLOW_HOME: '/f' }))
      .toEqual({ PATH: '/bin', HOME: '/h', FLOW_HOME: '/f' })
  })

  it('finds the helper in the engine, or above the app folder when run from source', () => {
    expect(helperScript(repoRoot, '/nowhere', true)).toBe(HELPER)
    expect(helperScript(null, join(repoRoot, 'app', '.e2e', 'run-1'), false)).toBe(HELPER)
    expect(helperScript(null, join(repoRoot, 'app'), true)).toBeNull()
  })
})

describe('where a terminal opens', () => {
  const status = (worktree: string): TaskStatus => ({ task: { name: 'acme-1', folder: '/f', kind: 'build', title: 'Acme', branch: 'acme-1', worktree } })
  const repos: Repo[] = [{ key: 'acme/shop', name: 'acme/shop', github: 'acme/shop', path: '/home/tester/src/shop', cloneTo: null, defaultBranch: 'main', private: false }]
  const ssh: string[][] = []
  const ctx: ResolveContext = {
    demo: false, home: '/home/tester',
    task: async (key) => {
      if (key.endsWith('none')) return { task: null }
      return status(key.includes(':') ? '/srv/work/acme-1' : '/home/tester/src/shop-worktrees/acme-1')
    },
    repos: async () => repos,
    sshCommand: async (host, command) => (ssh.push([host, command]), ['ssh', '-tt', host, command]),
    demoFolder: (name) => `/tmp/flow-demo-terminals/${demoName(name)}`
  }

  it("a card's terminal opens in its folder", async () => {
    expect(await resolveWhere({ kind: 'card', card: 'acme-1' }, ctx))
      .toEqual({ cwd: '/home/tester/src/shop-worktrees/acme-1', folder: '~/src/shop-worktrees/acme-1', machine: null })
  })

  it("a card on another machine runs ssh there, in the card's folder, the person's own login shell", async () => {
    const l = await resolveWhere({ kind: 'card', card: 'build-box:acme-1' }, ctx)
    expect(l).toEqual({ cwd: '/home/tester', folder: '/srv/work/acme-1', machine: 'build-box', argv: ['ssh', '-tt', 'build-box', remoteCommand('/srv/work/acme-1')] })
    expect(ssh.at(-1)).toEqual(['build-box', `cd '/srv/work/acme-1' && exec "$SHELL" -l`])
    expect(remoteCommand("/srv/it's here")).toBe(`cd '/srv/it'"'"'s here' && exec "$SHELL" -l`)
  })

  it('a machine that cannot be reached says so', async () => {
    const down = { ...ctx, sshCommand: async () => { throw new MachineError("Can't reach build-box. Is it on and on this network?", 'ssh: connect to host build-box port 22: Connection refused') } }
    await expect(resolveWhere({ kind: 'card', card: 'build-box:acme-1' }, down)).rejects.toThrow("Can't reach build-box")
  })

  it('the home folder, a known repository, and nothing it does not know', async () => {
    expect(await resolveWhere({ kind: 'home' }, ctx)).toEqual({ cwd: '/home/tester', folder: '~', machine: null })
    expect((await resolveWhere({ kind: 'repo', repo: 'acme/shop' }, ctx)).cwd).toBe('/home/tester/src/shop')
    expect((await resolveWhere({ kind: 'repo', repo: '/home/tester/src/shop' }, ctx)).folder).toBe('~/src/shop')
    await expect(resolveWhere({ kind: 'repo', repo: '/etc' }, ctx)).rejects.toThrow(/doesn’t know that repository/)
    await expect(resolveWhere({ kind: 'card', card: 'acme-none' }, ctx)).rejects.toThrow(/no folder/)
  })

  it('with demo data, a throwaway folder, never a real repository', async () => {
    const demo = { ...ctx, demo: true }
    expect((await resolveWhere({ kind: 'card', card: 'acme-1' }, demo)).cwd).toBe('/tmp/flow-demo-terminals/acme-1')
    expect((await resolveWhere({ kind: 'home' }, demo)).cwd).toBe('/tmp/flow-demo-terminals/home')
    expect((await resolveWhere({ kind: 'repo', repo: 'acme/shop' }, demo)).cwd).toBe('/tmp/flow-demo-terminals/acme-shop')
  })
})

// ------------------------------------------------------------------------------------------------ the manager

/** A stand-in helper: what the manager writes to it, and a way to answer as lib/flowpty.py does. */
class FakeHelper extends EventEmitter {
  stdin = new PassThrough()
  stdout = new PassThrough()
  stderr = new PassThrough()
  written: { kind: string; payload: Buffer }[] = []
  killed: string[] = []
  constructor() {
    super()
    const r = new FrameReader()
    this.stdin.on('data', (d: Buffer) => this.written.push(...r.push(d)))
  }
  say(kind: string, payload: string | Uint8Array = '') {
    this.stdout.write(encodeFrame(kind, payload))
  }
  kill(sig = 'SIGTERM') {
    this.killed.push(sig)
    return true
  }
  end(code = 0) {
    this.emit('close', code)
  }
}

const tick = () => new Promise((r) => setTimeout(r, 10))

function manager(resolve: (w: unknown) => Promise<Launch> = async () => ({ cwd: '/w', folder: '~/w', machine: null })) {
  const helpers: FakeHelper[] = []
  const args: string[][] = []
  const events: { channel: string; payload: any }[] = []
  const terms = new Terminals({
    resolve,
    spawn: async (a) => {
      args.push(a)
      const h = new FakeHelper()
      helpers.push(h)
      return h as unknown as ChildProcess
    },
    emit: (channel, payload) => events.push({ channel, payload }),
    scrollback: 64,
    killAfter: 50
  })
  return { terms, helpers, args, events }
}

describe('the terminals in the main process', () => {
  it('opens, runs, relays output with its place in the stream, and keeps it for a window that comes back', async () => {
    const { terms, helpers, args, events } = manager()
    const t = terms.open({ kind: 'card', card: 'acme-1' }, { cols: 120, rows: 40 })
    expect(t).toMatchObject({ pane: 'acme-1', n: 1, state: 'starting' })
    await tick()
    expect(args[0]).toEqual(['--cwd', '/w', '--cols', '120', '--rows', '40'])
    helpers[0].say('s', '{"pid":42}')
    helpers[0].say('o', 'hello ')
    helpers[0].say('o', 'world\n')
    await tick()
    expect(terms.list('acme-1')[0].state).toBe('running')
    const data = events.filter((e) => e.channel === 'term-data').map((e) => e.payload)
    expect(data.map((d) => [d.at, Buffer.from(d.data).toString()])).toEqual([[0, 'hello '], [6, 'world\n']])
    expect(terms.attach(t.id)).toMatchObject({ end: 12 })
    expect(Buffer.from(terms.attach(t.id)!.data).toString()).toBe('hello world\n')
  })

  it('sends typing and resizes as frames, and asks what is running', async () => {
    const { terms, helpers } = manager()
    const t = terms.open({ kind: 'home' })
    await tick()
    helpers[0].say('s', '{"pid":1}')
    await tick()
    terms.input(t.id, 'ls -la\r')
    terms.input(t.id, new Uint8Array([3]))
    terms.resize(t.id, 100, 30)
    terms.resize(t.id, 100, 30)
    const asked = terms.busy(t.id)
    await tick()
    helpers[0].say('b', '{"busy":true,"name":"vim"}')
    expect(await asked).toEqual({ busy: true, name: 'vim' })
    const w = helpers[0].written
    expect(w.map((f) => f.kind)).toEqual(['i', 'i', 'r', 'q'])
    expect(w[0].payload.toString()).toBe('ls -la\r')
    expect([...w[1].payload]).toEqual([3])
    expect([w[2].payload.readUInt16BE(0), w[2].payload.readUInt16BE(2)]).toEqual([100, 30])
  })

  it('numbers each pane’s terminals on their own, and a closed one ends its helper', async () => {
    const { terms, helpers, events } = manager()
    const a = terms.open({ kind: 'card', card: 'acme-1' })
    const b = terms.open({ kind: 'card', card: 'acme-1' })
    const c = terms.open({ kind: 'home' })
    expect([a.n, b.n, c.n]).toEqual([1, 2, 1])
    await tick()
    terms.close(a.id)
    await tick()
    expect(helpers[0].written.map((f) => f.kind)).toEqual(['k'])
    expect(events.at(-1)).toEqual({ channel: 'term-state', payload: { id: a.id, closed: true } })
    expect(terms.list('acme-1').map((i) => i.n)).toEqual([2])
    expect(terms.open({ kind: 'card', card: 'acme-1' }).n).toBe(3)
    // It did not exit after Close: killed.
    await new Promise((r) => setTimeout(r, 80))
    expect(helpers[0].killed).toEqual(['SIGKILL'])
  })

  it('says how the shell ended, and starts again in the same place', async () => {
    const { terms, helpers, args } = manager()
    const t = terms.open({ kind: 'home' })
    await tick()
    helpers[0].say('s', '{"pid":1}')
    helpers[0].say('x', '{"code":3,"signal":null}')
    await tick()
    helpers[0].end(0)
    expect(terms.list()[0]).toMatchObject({ state: 'ended', code: 3 })
    terms.restart(t.id)
    await tick()
    expect(args).toHaveLength(2)
    helpers[1].say('s', '{"pid":2}')
    await tick()
    expect(terms.list()[0]).toMatchObject({ state: 'running', code: null })
  })

  it("a machine that can't be reached, and a helper that dies, say so plainly", async () => {
    const { terms, helpers } = manager(async () => {
      throw new MachineError("Can't reach build-box. Is it on and on this network?", 'ssh: connect to host build-box port 22: Connection refused')
    })
    terms.open({ kind: 'card', card: 'build-box:acme-1' })
    await tick()
    expect(terms.list()[0]).toMatchObject({ state: 'failed', machine: 'build-box', error: "Can't reach build-box. Is it on and on this network?" })
    expect(terms.list()[0].details).toMatch(/Connection refused/)
    expect(helpers).toHaveLength(0)

    const m = manager()
    m.terms.open({ kind: 'home' })
    await tick()
    m.helpers[0].stderr.write('Traceback ...\nOSError: out of ptys\n')
    await tick()
    m.helpers[0].end(1)
    expect(m.terms.list()[0]).toMatchObject({ state: 'failed', error: 'This terminal stopped unexpectedly.', details: 'OSError: out of ptys' })
  })

  it('the window keeps a newer state that came before the open call answered', () => {
    const known = new Map<string, TermInfo>()
    const opened = { id: 'term-1', pane: 'acme-1', n: 1, folder: '', machine: null, state: 'starting', code: null, error: null, details: null } as TermInfo
    known.set('term-1', { ...opened, folder: '~/w', state: 'running' })
    expect(keepOpened(known, opened)).toMatchObject({ changed: false, info: { state: 'running', folder: '~/w' } })
    expect(known.get('term-1')?.state).toBe('running')
    expect(keepOpened(known, { ...opened, id: 'term-2' })).toMatchObject({ changed: true, info: { id: 'term-2', state: 'starting' } })
  })

  it('a card marked done or deleted ends its terminals, here and on its machine, and no others', async () => {
    const { terms, helpers, events } = manager()
    const a = terms.open({ kind: 'card', card: 'acme-1' })
    const b = terms.open({ kind: 'card', card: 'acme-1' })
    terms.open({ kind: 'card', card: 'build-box:acme-1' })
    terms.open({ kind: 'home' })
    await tick()
    terms.closePane('acme-1')
    expect(terms.list('acme-1')).toEqual([])
    expect(helpers.slice(0, 2).map((h) => h.written.map((f) => f.kind))).toEqual([['k'], ['k']])
    expect(events.filter((e) => e.payload?.closed).map((e) => e.payload.id)).toEqual([a.id, b.id])
    terms.closePane('build-box:acme-1')
    expect(helpers[2].written.map((f) => f.kind)).toEqual(['k'])
    expect(terms.list().map((i) => i.pane)).toEqual([HOME_PANE])
  })

  it('quitting ends every helper', async () => {
    const { terms, helpers } = manager()
    terms.open({ kind: 'home' })
    terms.open({ kind: 'card', card: 'acme-1' })
    await tick()
    terms.dispose()
    expect(helpers.map((h) => h.killed)).toEqual([['SIGTERM'], ['SIGTERM']])
    expect(terms.list()).toEqual([])
  })
})

// ------------------------------------------------------------------------------------------------ the real thing

describe('with the real helper', () => {
  let dir: string
  let work: string
  let state: string
  const started: Terminals[] = []
  const fakeBin = join(import.meta.dirname, '..', 'helpers', 'fake-ssh')
  // The helper keeps no compiled copy of itself: the system's Python would write one under this HOME while the folder
  // is being removed at the end.
  const env = () => ({
    PATH: `${fakeBin}:/usr/bin:/bin:/usr/sbin:/sbin`, HOME: dir, SHELL: '/bin/sh', LANG: 'C', ENV: '', FAKE_SSH_DIR: state,
    PYTHONDONTWRITEBYTECODE: '1'
  })

  beforeAll(() => {
    dir = realpathSync(mkdtempSync(join(tmpdir(), 'flow-terminals-')))
    work = join(dir, 'acme-shop')
    state = join(dir, 'ssh')
    mkdirSync(work)
    mkdirSync(state)
    mkdirSync(join(dir, 'cm'))
  })
  afterAll(() => {
    for (const t of started) t.dispose()
    rmSync(dir, { recursive: true, force: true })
  })

  function real(resolve: (w: unknown) => Promise<Launch>) {
    const out = new Map<string, string>()
    const events: { channel: string; payload: any }[] = []
    const terms = new Terminals({
      resolve,
      spawn: async (args) => spawn('python3', [HELPER, ...args], { env: env(), stdio: ['pipe', 'pipe', 'pipe'] }),
      emit: (channel, payload) => {
        events.push({ channel, payload })
        const d = payload as { id: string; data: Uint8Array }
        if (channel === 'term-data') out.set(d.id, (out.get(d.id) ?? '') + Buffer.from(d.data).toString('utf8'))
      }
    })
    started.push(terms)
    return { terms, out, events }
  }

  async function until(cond: () => boolean, what: string, ms = 10_000) {
    const end = Date.now() + ms
    while (!cond()) {
      if (Date.now() > end) throw new Error(`timed out waiting for ${what}`)
      await new Promise((r) => setTimeout(r, 25))
    }
  }

  it('a shell in the folder: typing, output, a resize, and its end', async () => {
    const { terms, out } = real(async () => ({ cwd: work, folder: '~/acme-shop', machine: null }))
    const t = terms.open({ kind: 'home' }, { cols: 80, rows: 24 })
    const info = () => terms.list().find((i) => i.id === t.id) as TermInfo
    await until(() => info().state === 'running', 'the shell')
    terms.input(t.id, 'pwd; echo hel""lo\r')
    await until(() => (out.get(t.id) ?? '').includes('hello'), 'echo')
    expect(out.get(t.id)).toContain(work)
    terms.resize(t.id, 101, 33)
    terms.input(t.id, 'stty size\r')
    await until(() => (out.get(t.id) ?? '').includes('33 101'), 'the new size')
    terms.input(t.id, 'exit 4\r')
    await until(() => info().state === 'ended', 'the end')
    expect(info().code).toBe(4)
  })

  it("a card on another machine runs through ssh in the card's folder, and a machine that is down says so", async () => {
    const ssh = new SshManager({ controlPath: join(dir, 'cm', '%h'), env: env, backoff: { first: 100, max: 400 }, connectTimeout: 5000 })
    const where = (host: string): Promise<Launch> => resolveWhere({ kind: 'card', card: `${host}:acme-1` }, {
      demo: false, home: dir, repos: async () => [],
      task: async () => ({ task: { name: 'acme-1', folder: '/f', kind: 'build', title: 'Acme', branch: 'acme-1', worktree: work } }),
      sshCommand: (h, c) => ssh.ttyCommand(h, c)
    })
    try {
      const { terms, out } = real(async () => where('build-box'))
      const t = terms.open({ kind: 'card', card: 'build-box:acme-1' }, { cols: 90, rows: 20 })
      const info = () => terms.list().find((i) => i.id === t.id) as TermInfo
      await until(() => info().state === 'running', 'the remote shell')
      expect(info()).toMatchObject({ machine: 'build-box', folder: work })
      terms.input(t.id, 'pwd\r')
      await until(() => (out.get(t.id) ?? '').includes(work), 'the folder there')
      terms.resize(t.id, 77, 21)
      terms.input(t.id, 'stty size\r')
      await until(() => (out.get(t.id) ?? '').includes('21 77'), 'the resize there')
      terms.close(t.id)

      writeFileSync(join(state, 'down-away-box'), '')
      const down = real(async () => where('away-box'))
      const d = down.terms.open({ kind: 'card', card: 'away-box:acme-1' })
      await until(() => down.terms.list()[0]?.state === 'failed', 'the failure')
      expect(down.terms.list()[0].error).toMatch(/away-box/)
      expect(down.terms.list()[0].id).toBe(d.id)
    } finally {
      ssh.dispose()
    }
  }, 30_000)
})
