// Terminals (design.md, "Terminals"): the frames between the main process and lib/flowpty.py, the output kept for a
// window that comes back, where a terminal opens (a card's folder, on its machine over ssh; the home folder; a known
// repository; another machine Flow has, in its home folder there; a throwaway folder with demo data), and the
// manager's life cycle against a stand-in helper. Then the real thing: the Python helper started by the manager, and a
// card on another machine, and a terminal opened on a machine, through the stand-in ssh (tests/helpers/fake-ssh), so
// typing, output, a resize and the end all go through real processes.
import { spawn, type ChildProcess } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  demoName, encodeFrame, FrameReader, helperScript, noMachine, placeFile, REMOTE_HOME, remoteCommand, resolveWhere, Scrollback, terminalEnv, Terminals, type Launch,
  type ResolveContext
} from '../../src/main/terminals'
import { MachineError, SshManager } from '../../src/main/ssh'
import {
  anotherLabel, cardLabel, cardOfPane, chatCheckouts, closeQuestion, endedLine, HOME_PANE, keepOpened, nextNumber, onCard, onMachine, otherMachines, outsideCards,
  outsideLabel, paneOfWhere, replayPane, tabName, termTheme, termTitle, termToShow, tildePath, toTermInfos, toWhere, type TermInfo, type TermWhere
} from '../../src/shared/terminal'
import { chatOpen, toRepoChats } from '../../src/shared/chats'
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

  it('a machine, by the name ssh knows it by: never an option, a command, or this computer', () => {
    expect(toWhere({ kind: 'machine', machine: 'build-box' })).toEqual({ kind: 'machine', machine: 'build-box' })
    expect(toWhere({ kind: 'machine', machine: 'tester@10.0.0.5', command: 'rm -rf ~' })).toEqual({ kind: 'machine', machine: 'tester@10.0.0.5' })
    for (const bad of ['-oProxyCommand=sh', 'build-box; rm -rf ~', 'build box', '', 'local', 'x'.repeat(201), 7, null])
      expect(toWhere({ kind: 'machine', machine: bad })).toBeNull()
    expect(toWhere({ kind: 'machine' })).toBeNull()
    // With the terminals outside cards: it belongs to no card.
    expect(paneOfWhere({ kind: 'machine', machine: 'build-box' })).toBe(HOME_PANE)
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
    replay: async (card, scenario) => ({ argv: ['/opt/flow/bin/flow', 'replay', card.split(':').pop()!, scenario, '--stay'], cwd: '/srv/work/it\'s here' }),
    sshCommand: async (host, command) => (ssh.push([host, command]), ['ssh', '-tt', host, command]),
    demoFolder: (name) => `/tmp/flow-demo-terminals/${demoName(name)}`,
    isFolder: () => true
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

  it('a test’s replay runs what the card’s own Flow says, there: the window names the test only', async () => {
    expect(toWhere({ kind: 'replay', card: 'acme-1', scenario: 'T4', argv: ['rm'] })).toEqual({ kind: 'replay', card: 'acme-1', scenario: 'T4' })
    for (const bad of [{ kind: 'replay', card: 'acme-1' }, { kind: 'replay', card: 'acme-1', scenario: 'T4; ls' }, { kind: 'replay', card: '', scenario: 'T4' }]) expect(toWhere(bad)).toBeNull()
    expect(await resolveWhere({ kind: 'replay', card: 'acme-1', scenario: 'T4' }, ctx)).toEqual({
      cwd: '/srv/work/it\'s here', folder: '/srv/work/it\'s here', machine: null, argv: ['/opt/flow/bin/flow', 'replay', 'acme-1', 'T4', '--stay'] })
    expect(await resolveWhere({ kind: 'replay', card: 'build-box:acme-1', scenario: 'T4' }, ctx)).toMatchObject({ cwd: '/home/tester', machine: 'build-box' })
    expect(ssh.at(-1)).toEqual(['build-box', `cd '/srv/work/it'"'"'s here' && exec '/opt/flow/bin/flow' 'replay' 'acme-1' 'T4' '--stay'`])
    // In no panel, but the card's own: its links and files go where the card's do.
    expect([cardOfPane(replayPane('build-box:acme-1')), cardOfPane('acme-1'), cardOfPane(HOME_PANE)]).toEqual(['build-box:acme-1', 'acme-1', null])
  })

  it('a machine that cannot be reached says so', async () => {
    const down = { ...ctx, sshCommand: async () => { throw new MachineError("Can't reach build-box. Is it on and on this network?", 'ssh: connect to host build-box port 22: Connection refused') } }
    await expect(resolveWhere({ kind: 'card', card: 'build-box:acme-1' }, down)).rejects.toThrow("Can't reach build-box")
  })

  it('the home folder, a known repository, and never a folder only the window named', async () => {
    expect(await resolveWhere({ kind: 'home' }, ctx)).toEqual({ cwd: '/home/tester', folder: '~', machine: null })
    expect((await resolveWhere({ kind: 'repo', repo: 'acme/shop' }, ctx)).cwd).toBe('/home/tester/src/shop')
    expect((await resolveWhere({ kind: 'repo', repo: '/home/tester/src/shop' }, ctx)).folder).toBe('~/src/shop')
    expect(await resolveWhere({ kind: 'repo', repo: '/etc' }, ctx)).toEqual({ cwd: '/home/tester', folder: '~', machine: null, missing: 'etc' })
    await expect(resolveWhere({ kind: 'card', card: 'acme-none' }, ctx)).rejects.toThrow(/no folder/)
  })

  it('a repository that is not on this computer, or not any more: the home folder, saying which one is missing', async () => {
    expect(await resolveWhere({ kind: 'repo', repo: 'acme/api' }, ctx)).toEqual({ cwd: '/home/tester', folder: '~', machine: null, missing: 'acme/api' })
    // Its folder was moved or deleted since.
    expect(await resolveWhere({ kind: 'repo', repo: '/home/tester/src/shop' }, { ...ctx, isFolder: () => false }))
      .toEqual({ cwd: '/home/tester', folder: '~', machine: null, missing: 'acme/shop' })
  })

  it('a chat’s repository opens whether or not the list of repositories has it, without waiting for that list', async () => {
    const chats = toRepoChats([{ id: 'rc-1', repos: [{ name: 'docs', repo: '/home/tester/work/docs', github: 'acme/docs' }, { name: 'api', github: 'acme/api' }] }])
    const listed: string[] = []
    const at = { ...ctx, chatRepos: async () => chatCheckouts(chats), repos: async () => (listed.push('asked'), repos) }
    expect((await resolveWhere({ kind: 'repo', repo: '/home/tester/work/docs' }, at)).cwd).toBe('/home/tester/work/docs')
    expect(listed).toEqual([])
    expect((await resolveWhere({ kind: 'repo', repo: 'acme/shop' }, at)).cwd).toBe('/home/tester/src/shop')
    // A Flow that can't say its chats just now: the list still answers.
    expect((await resolveWhere({ kind: 'repo', repo: 'acme/shop' }, { ...at, chatRepos: async () => { throw new Error('down') } })).cwd).toBe('/home/tester/src/shop')
  })

  it('a machine Flow has opens its home folder there, in the person’s own login shell; one it doesn’t have is never dialled', async () => {
    const calls = ssh.length
    const has = { ...ctx, machine: async (id: string) => (id === 'build-box' ? 'ssh' as const : id === 'inference-2' ? 'demo' as const : null) }
    expect(await resolveWhere({ kind: 'machine', machine: 'build-box' }, has))
      .toEqual({ cwd: '/home/tester', folder: '~', machine: 'build-box', argv: ['ssh', '-tt', 'build-box', REMOTE_HOME] })
    expect(ssh.at(-1)).toEqual(['build-box', 'exec "$SHELL" -l'])
    // A host only the window named: said plainly, and ssh is never run for it.
    await expect(resolveWhere({ kind: 'machine', machine: 'elsewhere.example.com' }, has)).rejects.toThrow(noMachine('elsewhere.example.com'))
    await expect(resolveWhere({ kind: 'machine', machine: 'build-box' }, ctx)).rejects.toThrow('Flow has no machine called build-box any more.')
    expect(ssh.length).toBe(calls + 1)
    // One of the demo data's machines is no real host: a throwaway folder here, named as the machine.
    expect(await resolveWhere({ kind: 'machine', machine: 'inference-2' }, has)).toEqual({ cwd: '/tmp/flow-demo-terminals/inference-2', folder: '~', machine: 'inference-2' })
    expect(ssh.length).toBe(calls + 1)
  })

  it('a machine that cannot be reached says so, for a terminal opened on it too', async () => {
    const down = { ...ctx, machine: async () => 'ssh' as const,
      sshCommand: async () => { throw new MachineError("Can't reach build-box. Is it on and on this network?", 'ssh: connect to host build-box port 22: Connection refused') } }
    await expect(resolveWhere({ kind: 'machine', machine: 'build-box' }, down)).rejects.toThrow("Can't reach build-box")
  })

  it('a file pasted into a terminal goes where its shell runs: the card, the machine, or the app’s own folder here', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'flow-term-files-'))
    const sent: string[] = []
    const file = { name: 'shot.png', type: 'image/png', bytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]) }
    const at = {
      dir, here: 'This Mac',
      upload: async (card: string, f: { anyKind?: boolean }) => (sent.push(`card ${card} ${f.anyKind}`), { path: '/srv/work/acme-1/attachments/shot.png' }),
      toMachine: async (machine: string, f: { anyKind?: boolean }) => {
        sent.push(`machine ${machine} ${f.anyKind}`)
        return machine === 'inference-2' ? null : machine === 'old-box' ? {} : { path: '/home/tester/work/.app-uploads/attachments/shot.png' }
      }
    }
    try {
      expect(await placeFile({ kind: 'card', card: 'build-box:acme-1' }, file, at)).toBe('/srv/work/acme-1/attachments/shot.png')
      // On a machine: that machine's Flow keeps it, whatever its kind, and says where.
      expect(await placeFile({ kind: 'machine', machine: 'build-box' }, file, at)).toBe('/home/tester/work/.app-uploads/attachments/shot.png')
      // Its Flow is older than that: said plainly, nothing typed.
      await expect(placeFile({ kind: 'machine', machine: 'old-box' }, file, at)).rejects.toThrow('Flow on old-box needs an update to take files pasted into its terminal.')
      // A demo machine's shell is here, so the file is kept here, as the home folder's is.
      expect(await placeFile({ kind: 'machine', machine: 'inference-2' }, file, at)).toMatch(new RegExp(`^${dir}/.*shot\\.png$`))
      expect(await placeFile({ kind: 'home' }, file, at)).toMatch(new RegExp(`^${dir}/.*shot\\.png$`))
      expect(sent).toEqual(['card build-box:acme-1 true', 'machine build-box true', 'machine old-box true', 'machine inference-2 true'])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('with demo data, a throwaway folder, never a real repository', async () => {
    const demo = { ...ctx, demo: true }
    expect((await resolveWhere({ kind: 'card', card: 'acme-1' }, demo)).cwd).toBe('/tmp/flow-demo-terminals/acme-1')
    expect((await resolveWhere({ kind: 'home' }, demo)).cwd).toBe('/tmp/flow-demo-terminals/home')
    expect((await resolveWhere({ kind: 'repo', repo: 'acme/shop' }, demo)).cwd).toBe('/tmp/flow-demo-terminals/acme-shop')
  })
})

describe('which folder the terminal button opens, page by page', () => {
  const [one, two, far, none] = toRepoChats([
    { id: 'rc-1', title: 'One', repos: [{ name: 'shop', repo: '/src/shop', github: 'acme/shop' }] },
    { id: 'rc-2', title: 'Two', repos: [{ name: 'api', github: 'acme/api' }, { name: 'docs', repo: '/src/docs', github: 'acme/docs' }, { name: 'shop', repo: '/src/shop', github: 'acme/shop' }] },
    { id: 'rc-3', title: 'Far', repos: [{ name: 'api', github: 'acme/api' }] },
    { id: 'rc-4', title: 'None', repos: [] }
  ])
  const t = (id: string, repo: string | null) => ({ id, repo })
  const fresh = { up: null, page: null }

  it('a card its own folder; a chat its first repository here; anything else the home folder', () => {
    expect(onCard('acme-1').start).toEqual({ kind: 'card', card: 'acme-1' })
    expect(outsideCards(null).start).toEqual({ kind: 'home' })
    expect(outsideCards(one).start).toEqual({ kind: 'repo', repo: '/src/shop' })
    // The first of several that is on this computer; the others that are here are offered, the one that isn't is named.
    expect(outsideCards(two)).toMatchObject({ start: { kind: 'repo', repo: '/src/docs' }, away: ['acme/api'],
      repos: [{ path: '/src/docs', name: 'acme/docs' }, { path: '/src/shop', name: 'acme/shop' }] })
    expect(outsideCards(far)).toMatchObject({ start: { kind: 'home' }, repos: [], away: ['acme/api'] })
    expect(outsideCards(none).start).toEqual({ kind: 'home' })
  })

  it('the chat open is the one picked, else the newest that isn’t closed, as the Chat page shows it', () => {
    const list = toRepoChats([{ id: 'a', closed: true }, { id: 'b' }, { id: 'c' }])
    expect(chatOpen(list, null)?.id).toBe('b')
    expect(chatOpen(list, 'a')?.id).toBe('a')
    expect(chatOpen(list, 'gone')).toBeNull()
    expect(chatOpen(null, null)).toBeNull()
  })

  it('with no terminal it opens one there; with some it comes back as it was left', () => {
    expect(termToShow([], outsideCards(null), fresh)).toEqual({ open: { kind: 'home' } })
    expect(termToShow([], outsideCards(one), fresh)).toEqual({ open: { kind: 'repo', repo: '/src/shop' } })
    const list = [t('1', null), t('2', '/src/shop'), t('3', null)]
    expect(termToShow(list, outsideCards(null), { up: '2', page: '' })).toEqual({ show: '2' })
    // The one that was up is closed: the latest.
    expect(termToShow(list, outsideCards(null), { up: '9', page: '' })).toEqual({ show: '3' })
    expect(termToShow([t('1', null)], onCard('acme-1'), fresh)).toEqual({ show: '1' })
  })

  it('asked for in a chat, after being left elsewhere, it is in one of the chat’s repositories', () => {
    const home = [t('1', null)]
    const left = { up: '1', page: '' }
    expect(termToShow(home, outsideCards(one), left)).toEqual({ open: { kind: 'repo', repo: '/src/shop' } })
    // One is there already: that one, not another.
    expect(termToShow([...home, t('2', '/src/shop'), t('3', '/src/docs')], outsideCards(one), left)).toEqual({ show: '2' })
    expect(termToShow([...home, t('2', '/src/shop')], outsideCards(two), { up: '2', page: 'chat:rc-1' })).toEqual({ show: '2' })
    // Hidden in this very chat with the home folder's up: as it was left.
    expect(termToShow([...home, t('2', '/src/shop')], outsideCards(one), { up: '1', page: 'chat:rc-1' })).toEqual({ show: '1' })
    // A chat with none of its repositories here has no better place.
    expect(termToShow(home, outsideCards(far), left)).toEqual({ show: '1' })
  })

  it('another machine’s page: a terminal there is one on that machine, the latest already there or a new one', () => {
    const box = onMachine({ id: 'build-box', name: 'build-box' })
    const on = (id: string, machine: string | null) => ({ id, repo: null, machine })
    expect(box).toMatchObject({ page: 'machine:build-box', start: { kind: 'machine', machine: 'build-box' }, repos: [], away: [] })
    expect(termToShow([], box, fresh)).toEqual({ open: { kind: 'machine', machine: 'build-box' } })
    // Left on another page with a shell on this computer up: that one is not what the button offered.
    const left = { up: '1', page: '' }
    expect(termToShow([on('1', null)], box, left)).toEqual({ open: { kind: 'machine', machine: 'build-box' } })
    expect(termToShow([on('1', null), on('2', 'inference-2')], box, { up: '2', page: 'machine:inference-2' })).toEqual({ open: { kind: 'machine', machine: 'build-box' } })
    // One is there already: that one, the latest of them, not another.
    expect(termToShow([on('1', null), on('2', 'build-box'), on('3', 'build-box'), on('4', 'inference-2')], box, left)).toEqual({ show: '3' })
    // Hidden on this very page with another up: as it was left.
    expect(termToShow([on('1', null), on('2', 'build-box')], box, { up: '1', page: 'machine:build-box' })).toEqual({ show: '1' })
    // And back on a page about nothing in particular, the machine's comes back as it was left.
    expect(termToShow([on('1', null), on('2', 'build-box')], outsideCards(null), { up: '2', page: 'machine:build-box' })).toEqual({ show: '2' })
    // A chat about a repository still goes by its repository, whatever machine a terminal is on.
    expect(termToShow([on('2', 'build-box')], outsideCards(one), { up: '2', page: 'machine:build-box' })).toEqual({ open: { kind: 'repo', repo: '/src/shop' } })
  })

  it('the machines a terminal can be opened on: every one but this computer, reachable or not', () => {
    const list = [
      { id: 'local', host: null, name: 'tess-mbp', this: true, reachable: true },
      { id: 'build-box', host: 'build-box', name: 'build-box', this: false, reachable: true },
      { id: 'tester@10.0.0.5', host: 'tester@10.0.0.5', name: '', this: false, reachable: false },
      { id: 'not a host', host: null, name: 'odd', this: false, reachable: true }
    ]
    expect(otherMachines(list)).toEqual([{ id: 'build-box', name: 'build-box', reachable: true }, { id: 'tester@10.0.0.5', name: 'tester@10.0.0.5', reachable: false }])
    expect([otherMachines(undefined), otherMachines(null), otherMachines([list[0]])]).toEqual([[], [], []])
  })

  it('a tab outside cards names the machine of a terminal that is not on this computer; a card’s never does', () => {
    expect(tabName({ n: 1, pane: HOME_PANE, machine: null })).toBe('Terminal')
    expect(tabName({ n: 2, pane: HOME_PANE, machine: 'build-box' })).toBe('Terminal 2 · build-box')
    expect(tabName({ n: 2, pane: 'build-box:acme-1', machine: 'build-box' })).toBe('Terminal 2')
    expect(tabName({ n: 1, pane: replayPane('build-box:acme-1'), machine: 'build-box' })).toBe('Terminal')
  })

  it('says what a click does', () => {
    const box = onMachine({ id: 'tester@10.0.0.5', name: 'build-box' })
    expect(outsideLabel(false, termToShow([], box, fresh), box)).toBe('Terminal on build-box')
    expect(outsideLabel(false, termToShow([{ id: '1', repo: null, machine: null }], box, { up: '1', page: '' }), box)).toBe('Terminal on build-box')
    expect(outsideLabel(false, termToShow([{ id: '1', repo: null, machine: 'tester@10.0.0.5' }], box, fresh), box)).toBe('Show the terminals')
    expect(anotherLabel(box)).toBe('New terminal on build-box')
    const says = (list: { id: string; repo: string | null }[], here: ReturnType<typeof outsideCards>, shown = false) => outsideLabel(shown, termToShow(list, here, fresh), here)
    expect(says([], outsideCards(null))).toBe('Terminal in your home folder')
    expect(says([], outsideCards(one))).toBe('Terminal in acme/shop’s folder')
    expect(says([t('1', null)], outsideCards(null))).toBe('Show the terminals')
    expect(says([t('1', null)], outsideCards(one))).toBe('Terminal in acme/shop’s folder')
    expect(says([t('1', null)], outsideCards(one), true)).toBe('Hide the terminals')
    expect([cardLabel(false, 'build'), cardLabel(true, 'review')]).toEqual(['Terminal in this change’s folder', 'Hide this review’s terminals'])
    expect([anotherLabel(onCard('acme-1')), anotherLabel(outsideCards(two))]).toEqual(['New terminal', 'New terminal in acme/docs’s folder'])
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

function manager(resolve: (w: TermWhere, again?: boolean) => Promise<Launch> = async () => ({ cwd: '/w', folder: '~/w', machine: null })) {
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

  it('what is typed before the shell has started is its input once it has, in order, and never another run’s', async () => {
    const { terms, helpers } = manager()
    const t = terms.open({ kind: 'home' })
    terms.input(t.id, 'acme auth ')
    await tick()
    terms.input(t.id, 'login')
    await tick()
    expect(helpers[0].written).toEqual([])
    helpers[0].say('s', '{"pid":1}')
    await tick()
    terms.input(t.id, ' --web')
    await tick()
    expect(helpers[0].written.map((f) => f.kind + f.payload.toString())).toEqual(['iacme auth ', 'ilogin', 'i --web'])
    // Typed for a start that failed, or was started over: gone with it.
    terms.restart(t.id)
    terms.input(t.id, 'lost')
    await tick()
    helpers[1].say('e', '{"error":"No shell."}')
    await tick()
    terms.input(t.id, 'lost too')
    terms.restart(t.id)
    await tick()
    helpers[2].say('s', '{"pid":2}')
    await tick()
    expect(helpers[2].written).toEqual([])
    // Never more than one paste's worth is held.
    terms.restart(t.id)
    terms.input(t.id, new Uint8Array(3 * 1024 * 1024))
    terms.input(t.id, new Uint8Array(3 * 1024 * 1024))
    await tick()
    helpers[3].say('s', '{"pid":3}')
    await tick()
    expect(helpers[3].written.map((f) => f.payload.length)).toEqual([3 * 1024 * 1024])
  })

  it('answers a program that asks about the keys, with or without a window, and says what it asked for', async () => {
    const { terms, helpers, events } = manager()
    const t = terms.open({ kind: 'home' })
    await tick()
    helpers[0].say('s', '{"pid":1}')
    helpers[0].say('o', 'hi \x1b[?')
    helpers[0].say('o', 'u\x1b[c')
    await tick()
    expect(helpers[0].written.map((f) => f.kind + f.payload.toString())).toEqual(['i\x1b[?0u'])
    const states = () => events.filter((e) => e.channel === 'term-state').map((e) => e.payload.keys)
    expect(states().at(-1)).toBe(0)
    helpers[0].say('o', '\x1b[>5u')
    await tick()
    expect(terms.list()[0].keys).toBe(1)
    expect(states().at(-1)).toBe(1)
    // A new shell starts with none.
    terms.restart(t.id)
    expect(terms.list()[0].keys).toBe(0)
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

  it('a terminal keeps the repository it was opened for, and says when that one isn’t here', async () => {
    const { terms } = manager(async (w: TermWhere) => ({ cwd: '/w', folder: '~', machine: null, ...(w.kind === 'repo' && w.repo === 'acme/api' ? { missing: 'acme/api' } : {}) }))
    terms.open({ kind: 'repo', repo: '/src/shop' })
    terms.open({ kind: 'repo', repo: 'acme/api' })
    terms.open({ kind: 'home' })
    await tick()
    expect(terms.list(HOME_PANE).map((i) => [i.repo, i.missing])).toEqual([['/src/shop', null], ['acme/api', 'acme/api'], [null, null]])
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

  it('Try again is the person asking: the machine is tried now, for a card’s terminal and one opened on a machine', async () => {
    const asked: [string, boolean][] = []
    const ctx: ResolveContext = {
      demo: false, home: '/home/tester', repos: async () => [], replay: async () => { throw new Error('no') },
      task: async () => ({ task: { worktree: '/srv/work/acme-1' } }) as TaskStatus,
      machine: async () => 'ssh',
      sshCommand: async (host, _command, again) => {
        asked.push([host, Boolean(again)])
        if (!again) throw new MachineError('build-box dropped the connection. Try again in a moment.', 'Connection to build-box closed by remote host.')
        return ['ssh', '-tt', host, 'sh']
      }
    }
    const { terms, helpers } = manager((w, again) => resolveWhere(w, ctx, again))
    const onMachine = terms.open({ kind: 'machine', machine: 'build-box' })
    const onCard = terms.open({ kind: 'card', card: 'build-box:acme-1' })
    await tick()
    expect(terms.list().map((t) => t.state)).toEqual(['failed', 'failed'])
    expect(helpers).toHaveLength(0)
    terms.restart(onMachine.id)
    terms.restart(onCard.id)
    await tick()
    expect(asked).toEqual([['build-box', false], ['build-box', false], ['build-box', true], ['build-box', true]])
    expect(helpers).toHaveLength(2)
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
    terms.closeCard('acme-1')
    expect(terms.list('acme-1')).toEqual([])
    expect(helpers.slice(0, 2).map((h) => h.written.map((f) => f.kind))).toEqual([['k'], ['k']])
    expect(events.filter((e) => e.payload?.closed).map((e) => e.payload.id)).toEqual([a.id, b.id])
    terms.closeCard('build-box:acme-1')
    expect(helpers[2].written.map((f) => f.kind)).toEqual(['k'])
    expect(terms.list().map((i) => i.pane)).toEqual([HOME_PANE])
  })

  it('a card has one replay at a time: a new one closes the one before, and it goes with the card', async () => {
    const { terms, helpers } = manager()
    terms.open({ kind: 'card', card: 'acme-1' })
    const first = terms.open({ kind: 'replay', card: 'acme-1', scenario: 'T1' })
    await tick()
    const second = terms.open({ kind: 'replay', card: 'acme-1', scenario: 'T2' })
    await tick()
    expect([first.pane, second.n]).toEqual([replayPane('acme-1'), 1])
    // In a pane of its own: never among the card's terminals.
    expect(terms.list('acme-1')).toHaveLength(1)
    expect(terms.list(replayPane('acme-1')).map((t) => t.id)).toEqual([second.id])
    expect(helpers).toHaveLength(3)
    terms.closeCard('acme-1')
    expect(terms.list()).toEqual([])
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
    // Only a login shell reads this: a terminal opened on a machine is one.
    writeFileSync(join(dir, '.profile'), 'FLOW_TEST_LOGIN=yes\n')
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
      demo: false, home: dir, repos: async () => [], replay: async () => { throw new Error('none') },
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

      // A replay there: what that machine's Flow said to run, exactly, in the terminal over the same connection.
      const replayed = real((w) => resolveWhere(w as TermWhere, {
        demo: false, home: dir, repos: async () => [], task: async () => ({ task: null }), sshCommand: (h, c) => ssh.ttyCommand(h, c),
        replay: async () => ({ argv: ['/bin/sh', '-c', 'echo "$1 in $PWD on $(tty | cut -c1-5)"', 'sh', "it's $HOME"], cwd: work })
      }))
      const r = replayed.terms.open({ kind: 'replay', card: 'build-box:acme-1', scenario: 'T1' })
      await until(() => (replayed.out.get(r.id) ?? '').includes(`it's $HOME in ${work} on /dev/`), 'the replay there')

      // A terminal opened on the machine itself: the person's login shell in their home folder there, over the same
      // connection, and only for a machine Flow has.
      const onIt = real((w) => resolveWhere(w as TermWhere, {
        demo: false, home: dir, repos: async () => [], task: async () => ({ task: null }), replay: async () => { throw new Error('none') },
        sshCommand: (h, c) => ssh.ttyCommand(h, c), machine: async (id) => (id === 'build-box' ? 'ssh' : null)
      }))
      const m = onIt.terms.open({ kind: 'machine', machine: 'build-box' }, { cols: 90, rows: 20 })
      const mInfo = () => onIt.terms.list().find((i) => i.id === m.id) as TermInfo
      expect(mInfo()).toMatchObject({ pane: HOME_PANE, machine: 'build-box', state: 'starting' })
      await until(() => mInfo().state === 'running', 'the shell on the machine')
      expect(mInfo()).toMatchObject({ machine: 'build-box', folder: '~' })
      onIt.terms.input(m.id, 'echo "at $PWD, login $FLOW_TEST_LOGIN"\r')
      await until(() => (onIt.out.get(m.id) ?? '').includes(`at ${dir}, login yes`), 'the login shell in the home folder there')
      onIt.terms.resize(m.id, 66, 19)
      onIt.terms.input(m.id, 'stty size\r')
      await until(() => (onIt.out.get(m.id) ?? '').includes('19 66'), 'the resize there')
      onIt.terms.input(m.id, 'exit 3\r')
      await until(() => mInfo().state === 'ended', 'its end')
      expect(mInfo().code).toBe(3)
      // A host Flow doesn't have: it fails in words, and ssh was never run for it.
      const other = onIt.terms.open({ kind: 'machine', machine: 'elsewhere.example.com' })
      await until(() => onIt.terms.list().find((i) => i.id === other.id)?.state === 'failed', 'the refusal')
      expect(onIt.terms.list().find((i) => i.id === other.id)?.error).toBe('Flow has no machine called elsewhere.example.com any more.')
      expect(readFileSync(join(state, 'calls.log'), 'utf8')).not.toContain('elsewhere.example.com')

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
