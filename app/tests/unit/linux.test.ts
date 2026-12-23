// The app on Linux: its words and shortcut keys (shared/platform.ts), the pane's shortcuts, this computer's setup
// checklist (shared/setup.ts with os 'linux'), what setup-machine.sh says about the system (setup-linux.ts), the
// askpass helper, the tools' folders on PATH, and which copies update themselves. A Mac's answers are checked beside
// each, unchanged.
import { describe, expect, it } from 'vitest'
import { keyLabel, machineName, modKey, osOf, otherKey } from '../../src/shared/platform'
import { appShortcut } from '../../src/shared/shortcuts'
import { setupState, type SetupProbe } from '../../src/shared/setup'
import type { DoctorAction, DoctorItem } from '../../src/shared/types'
import { needsRoot, readSystem, scriptCommand, scriptSteps } from '../../src/main/setup-linux'
import { askpassPath } from '../../src/main/setup'
import { installedBins } from '../../src/main/flow'
import { updatesOff } from '../../src/main/autoupdate'

describe('the system', () => {
  it('is a Mac on darwin (and when nothing says), Linux otherwise', () => {
    expect(osOf('darwin')).toBe('mac')
    expect(osOf(undefined)).toBe('mac')
    expect(osOf('linux')).toBe('linux')
  })

  it('names this machine for it', () => {
    expect(machineName('mac')).toBe('This Mac')
    expect(machineName('linux')).toBe('This computer')
  })
})

describe('shortcut keys', () => {
  it('are written with ⌘ on a Mac and Ctrl on Linux', () => {
    for (const k of ['⌘K', '⌘↵', '⌘1 ⌘2 ⌘3', '⌘.', '⌘ ']) expect(keyLabel(k, 'mac')).toBe(k)
    expect(keyLabel('⌘K', 'linux')).toBe('Ctrl+K')
    expect(keyLabel('⌘↵', 'linux')).toBe('Ctrl+Enter')
    expect(keyLabel('⌘1 ⌘2 ⌘3', 'linux')).toBe('Ctrl+1 Ctrl+2 Ctrl+3')
    expect(keyLabel('⌘,', 'linux')).toBe('Ctrl+,')
    expect(keyLabel('⌘ ', 'linux')).toBe('Ctrl+')
  })

  it('are pressed with ⌘ on a Mac and Ctrl on Linux', () => {
    const meta = { metaKey: true, ctrlKey: false }
    const ctrl = { metaKey: false, ctrlKey: true }
    expect([modKey(meta, 'mac'), modKey(ctrl, 'mac')]).toEqual([true, false])
    expect([modKey(meta, 'linux'), modKey(ctrl, 'linux')]).toEqual([false, true])
    expect([otherKey(ctrl, 'mac'), otherKey(meta, 'linux')]).toEqual([true, true])
  })

  it('reach Flow from the pane with Ctrl alone on Linux, and with ⌘ alone on a Mac as before', () => {
    const input = (mods: Partial<{ meta: boolean; control: boolean; alt: boolean; shift: boolean }>, key = 't') =>
      ({ type: 'keyDown', key, meta: false, control: false, alt: false, shift: false, ...mods })
    expect(appShortcut(input({ control: true }), 'linux')).toBe('t')
    expect(appShortcut(input({ meta: true }), 'linux')).toBeNull()
    expect(appShortcut(input({ control: true, meta: true }), 'linux')).toBeNull()
    expect(appShortcut(input({ control: true, shift: true }), 'linux')).toBeNull()
    expect(appShortcut(input({ control: true }, 'k'), 'linux')).toBeNull()
    expect(appShortcut(input({ meta: true }))).toBe('t')
    expect(appShortcut(input({ control: true }))).toBeNull()
  })
})

const install = (step: string): DoctorAction => ({ kind: 'install', step, argv: ['/home/x/.config/Flow/engine/abc/scripts/setup-machine.sh', '--only', step, '--json'] })
const item = (level: DoctorItem['level'], id: string, required: boolean, action: DoctorAction | null = null): DoctorItem =>
  ({ level, area: id.split('.')[0], message: id, fix: null, id, required, action: level === 'ok' ? null : action })
const linux = (p: Partial<SetupProbe> = {}): SetupProbe => ({
  clt: true, engine: '/home/x/.config/Flow/engine/abc', doctor: [], brew: true, containerApp: null, os: 'linux',
  system: 'Ubuntu 24.04.1 LTS · aarch64', packages: null, unsupported: null, ...p
})
const step = (p: SetupProbe, id: string) => setupState(p).steps.find((s) => s.id === id)!

describe("this computer's setup on Linux", () => {
  it('starts with the system packages, named and counted, and everything else waits on them', () => {
    const s = setupState(linux({ clt: false, packages: 'git python3 rsync', doctor: null }))
    expect(s.steps[0]).toMatchObject({ id: 'clt', title: 'System packages', status: 'todo',
      why: "git, Python and curl, from Ubuntu 24.04.1 LTS's own packages.",
      note: 'Installs git, python3 and rsync. Your system asks for your password.' })
    expect(s.current).toBe('clt')
    expect(s.steps[1]).toMatchObject({ status: 'blocked', note: 'Needs the system packages first.' })
  })

  it('says what the system is once its packages are there', () => {
    expect(step(linux(), 'clt')).toMatchObject({ status: 'done', note: 'Ubuntu 24.04.1 LTS · aarch64' })
  })

  it('stops on a system Flow cannot set up, saying why once', () => {
    const s = setupState(linux({ clt: false, unsupported: 'Flow sets up Debian, Ubuntu, Fedora and RHEL-family systems; this is Gentoo.' }))
    expect(s.problem).toContain('this is Gentoo')
    expect(s.done).toBe(false)
    expect(s.steps[0]).toMatchObject({ status: 'blocked', note: 'Not supported' })
  })

  it('installs the tools without Homebrew, and Docker Engine for containers', () => {
    const doctor = [
      item('ok', 'agents.chosen', true),
      item('fail', 'tool.gh', true, install('gh')),
      item('warn', 'tool.docker', true, install('docker'))
    ]
    expect(step(linux({ doctor }), 'tools')).toMatchObject({ status: 'todo', why: 'Your AI tools and what Flow uses with them.' })
    expect(step(linux({ doctor }), 'tools').note).toBeUndefined()
    expect(step(linux({ doctor }), 'containers')).toMatchObject({ status: 'todo', note: 'Installs Docker Engine, then starts it.' })
    const stopped = [item('ok', 'tool.docker', true), item('warn', 'docker.running', true, install('docker-start'))]
    expect(step(linux({ doctor: stopped }), 'containers')).toMatchObject({ status: 'todo', note: 'Starts Docker.' })
  })

  it('links Flow into a terminal rather than Terminal', () => {
    expect(step(linux(), 'link').why).toBe("Lets Claude and Codex use Flow's reviews and tests. Also adds flow to your terminal.")
  })

  it("leaves a Mac's checklist as it was", () => {
    const mac = setupState({ clt: false, engine: '/e', doctor: null, brew: false, containerApp: null })
    expect(mac.steps[0]).toMatchObject({ id: 'clt', title: 'Command Line Tools', status: 'todo' })
    expect(mac.steps[1]).toMatchObject({ status: 'blocked', note: 'Needs the Command Line Tools first.' })
    const tools = setupState({ clt: true, engine: '/e', doctor: [item('ok', 'agents.chosen', true), item('fail', 'tool.gh', true, install('gh'))], brew: false, containerApp: null })
    expect(tools.steps.find((s) => s.id === 'tools')!.note).toBe('Homebrew comes first; macOS asks for your password once.')
  })
})

describe("setup-machine.sh's answer about the system", () => {
  const line = (step: string, state: string, message: string) => JSON.stringify({ step, state, message })
  it('reads the system and the packages it would add', () => {
    expect(readSystem([line('system', 'ok', 'Ubuntu 24.04.1 LTS · x86_64'), '  would run: apt-get install', line('packages', 'add', 'git rsync')].join('\n')))
      .toEqual({ system: 'Ubuntu 24.04.1 LTS · x86_64', unsupported: null, packages: 'git rsync' })
    expect(readSystem([line('system', 'ok', 'Fedora Linux 41 · x86_64'), line('packages', 'ok', 'all there')].join('\n')).packages).toBeNull()
  })

  it('says why a system cannot be set up, or that it could not tell', () => {
    expect(readSystem(line('system', 'failed', 'Gentoo is not supported')).unsupported).toBe('Gentoo is not supported')
    expect(readSystem('sh: 1: not found').unsupported).toBe('Flow could not tell what system this is.')
  })
})

describe('one password for each step on Linux', () => {
  const script = '/home/x/.config/Flow/engine/abc/scripts/setup-machine.sh'
  it("gathers a step's installs into one run of setup-machine.sh", () => {
    const docker = { kind: 'install' as const, step: 'docker-start', argv: [script, '--only', 'docker-start', '--only', 'docker-group', '--json'] }
    const items = [item('fail', 'tool.gh', true, install('gh')), item('fail', 'tool.npx', true, install('node')),
      item('fail', 'tool.claude', true, install('claude')), item('warn', 'docker.running', true, docker),
      item('fail', 'agents.chosen', true, { kind: 'form', step: 'agent-tools' }), item('fail', 'tool.gh', true, install('gh'))]
    expect(scriptSteps(items)).toEqual(['gh', 'node', 'claude', 'docker-start', 'docker-group'])
  })

  it('runs it as root for this person, through the desktop prompt or sudo, only when a step needs root', () => {
    expect(needsRoot(['claude', 'path'])).toBe(false)
    expect(needsRoot(['claude', 'codex'])).toBe(true)
    expect(scriptCommand(script, ['claude'], 'none', 'tess')).toEqual(['sh', script, '--only', 'claude', '--json'])
    expect(scriptCommand(script, ['packages'], 'pkexec', 'tess')).toEqual(['pkexec', '/bin/sh', script, '--user', 'tess', '--only', 'packages', '--json'])
    expect(scriptCommand(script, ['gh', 'node'], 'sudo-A', 'tess')).toEqual(['sudo', '-A', '/bin/sh', script, '--user', 'tess', '--only', 'gh', '--only', 'node', '--json'])
    expect(scriptCommand(script, ['docker'], 'sudo-n', 'tess').slice(0, 3)).toEqual(['sudo', '-n', '/bin/sh'])
  })
})

describe('what setup runs with on Linux', () => {
  it("asks for sudo's password through the desktop's dialog, and macOS's on a Mac", () => {
    expect(askpassPath('/app', '/res', true, 'linux')).toBe('/res/askpass-linux.sh')
    expect(askpassPath('/app', '/res', false, 'linux')).toBe('/app/resources/askpass-linux.sh')
    expect(askpassPath('/app', '/res', true, 'darwin')).toBe('/res/askpass.sh')
  })

  it("finds the tools setup installed: Claude Code's ~/.local/bin on Linux, Homebrew's on a Mac", () => {
    expect(installedBins('/home/x', 'linux')).toEqual(['/usr/local/bin', '/home/x/.local/bin', '/home/x/bin'])
    expect(installedBins('/Users/x', 'darwin')).toEqual(['/opt/homebrew/bin', '/usr/local/bin', '/Users/x/.local/bin', '/Users/x/bin'])
  })

  it('updates an AppImage itself, and leaves a .deb or .rpm to the package manager', () => {
    expect(updatesOff({ packaged: true, signed: true, env: {}, os: 'linux' })).toBeNull()
    expect(updatesOff({ packaged: true, signed: false, env: {}, os: 'linux' })).toBe('installed from a package: update it with your package manager')
    expect(updatesOff({ packaged: true, signed: false, env: {} })).toBe('not signed with a Developer ID')
  })
})
