import { describe, expect, it } from 'vitest'
import { areaStatus, counted, health, machineFacts, need, phrase, remoteChecks, summary } from '@shared/health'
import { machineAction, machineState, type MachineEntry } from '@shared/machines'
import { remoteStatus } from '@shared/fleet'
import { describe as describeCheck } from '@shared/checks'
import type { DoctorItem } from '@shared/types'

const GB = 2 ** 30
const d = (id: string, level: DoctorItem['level'], over: Partial<DoctorItem> = {}): DoctorItem =>
  ({ id, level, area: id.split('.')[0], message: id, fix: null, required: true, ...over })
const ending = (ends = '2026-12-17') => ({ state: 'ends_soon' as const, from: '2026-12-15', ends })

describe("a machine's checks in one vocabulary", () => {
  it('what a check asks: to fix, to look at (a warning, a sign-in ending), or nothing (an optional tool missing)', () => {
    expect(need(d('docker.running', 'fail'))).toBe('fix')
    expect(need(d('security.firewall', 'warn', { required: false }))).toBe('look')
    expect(need(d('tool.ngrok', 'warn', { required: false }))).toBeNull()
    expect(need(d('signin.claude', 'ok', { signin: ending() }))).toBe('look')
    expect(need(d('signin.claude', 'ok'))).toBeNull()
    expect(need(d('signin.codex', 'ok', { signin: { state: 'expired' } }))).toBe('fix')
    // Flow's links hold This Mac back in placement (every required check not ok does), so they are to fix here too.
    expect(need(d('install.link', 'warn'))).toBe('fix')
    expect(need(d('install.skills.codex', 'warn'))).toBe('fix')
    expect(need(d('install.link', 'ok'))).toBeNull()
  })

  it('This Mac with Flow linked to another copy: to fix, in words that say which flow Terminal finds', () => {
    const terminal = '/Users/tester/flow-old/bin/flow'
    const doctor = [d('tool.git', 'ok'), d('install.link', 'warn', { area: 'install', terminal }),
      d('install.skills.claude', 'warn', { area: 'install', elsewhere: 30 })]
    expect(summary(doctor)).toEqual({ words: '2 to fix before Flow can work here', tone: 'failed' })
    expect(health(doctor).problems.map((x) => describeCheck(x))).toEqual([
      { title: 'Flow in Terminal', text: 'Terminal runs another flow, not the one the app came with.', detail: 'It finds ~/flow-old/bin/flow.', group: 'Flow', own: true },
      { title: 'Flow in Claude Code', text: 'Connected to another copy of Flow.', group: 'Flow', own: true }])
    // Nothing in Terminal at all: as before.
    expect(describeCheck(d('install.link', 'warn', { terminal: null })).text).toBe('Not set up yet.')
  })

  it("one check's phrase is short and in sentence case", () => {
    expect(phrase(d('signin.claude', 'ok', { signin: ending() }))).toBe('Ends Dec 17')
    expect(phrase(d('signin.claude', 'ok', { signin: { state: 'ends_soon' } }))).toBe('Ends soon')
    expect(phrase(d('signin.codex', 'fail', { signin: { state: 'expired' } }))).toBe('Sign-in ended')
    expect(phrase(d('signin.codex', 'fail'))).toBe('Signed out')
    expect(phrase(d('docker.running', 'fail'))).toBe('Not running')
    expect(phrase(d('tool.gh', 'fail'))).toBe('Not installed')
    expect(phrase(d('settings.config', 'fail'))).toBe('1 to fix')
    expect(phrase(d('docker.memory', 'warn'))).toBe('1 to look at')
    expect(phrase(d('tool.git', 'ok'))).toBe('Fine')
  })

  it("an area: one check's phrase, else how many to fix and to look at; a healthy one never counts its checks", () => {
    expect(areaStatus([d('tool.git', 'ok'), d('tool.gh', 'ok'), d('tool.ngrok', 'warn', { required: false })])).toEqual({ words: 'Fine', tone: 'ready' })
    expect(areaStatus([d('docker.running', 'fail'), d('docker.memory', 'ok')])).toEqual({ words: 'Not running', tone: 'failed' })
    expect(areaStatus([d('signin.claude', 'ok', { signin: ending() }), d('signin.gh', 'ok')])).toEqual({ words: 'Ends Dec 17', tone: 'needs' })
    expect(areaStatus([d('a.x', 'fail'), d('a.y', 'warn'), d('a.z', 'warn')])).toEqual({ words: '1 to fix · 2 to look at', tone: 'failed' })
    expect(areaStatus([d('stacks.shop', 'ok')], 1).words).toBe('Fine · 1 note')
    expect(counted([d('a.y', 'warn'), d('a.z', 'warn')])).toBe('2 to look at')
  })

  it('the problems come first, to fix before to look at; the rest fold to the healthy areas by name, in their order', () => {
    const h = health([
      d('tool.git', 'ok'), d('security.firewall', 'warn', { required: false }), d('signin.gh', 'ok'),
      d('docker.running', 'fail'), d('testvideo.chrome', 'ok', { area: 'test video' }), d('install.link', 'ok')
    ])
    expect(h.problems.map((p) => p.id)).toEqual(['docker.running', 'security.firewall'])
    expect(h.areas.map((a) => [a.name, a.status.words])).toEqual([
      ['Containers', 'Not running'], ['Security', '1 to look at'], ['Accounts', 'Fine'], ['Developer tools', 'Fine'], ['Flow', 'Fine'], ['Testing', 'Fine']
    ])
    expect(h.fine).toEqual(['Accounts and connections', 'Developer tools', 'Flow', 'Testing'])
  })

  it('Accounts is always an area (it holds the connections), even with no account checks', () => {
    expect(health([d('tool.git', 'ok')]).areas.map((a) => a.name)).toEqual(['Accounts', 'Developer tools'])
  })

  it("the machine's line: whether Flow can work there, then what is left", () => {
    expect(summary([d('a.x', 'fail'), d('a.y', 'warn')])).toEqual({ words: '1 to fix before Flow can work here', tone: 'failed' })
    expect(summary([d('a.y', 'warn'), d('signin.claude', 'ok', { signin: ending() })])).toEqual({ words: 'Ready · 2 to look at', tone: 'needs' })
    expect(summary([d('a.y', 'ok')])).toEqual({ words: 'Ready', tone: 'ready' })
  })
})

describe('what a machine is, and another machine as the same checks', () => {
  const m = (over: Partial<MachineEntry> = {}): MachineEntry => ({
    id: 'mini', host: 'mini', name: 'mini', this: false, source: 'added', reachable: true, latency_ms: 30, error: null,
    doctor: { ok: true, failing: [] }, capacity: { cpus: 8, memory: { total: 32 * GB, available: 12 * GB } }, ...over
  })

  it('its own name when the page calls it something else, its processors and memory; nothing guessed', () => {
    expect(machineFacts(m({ id: 'local', host: null, name: 'tess-mbp', this: true }))).toEqual(['tess-mbp', '8 cores', '32 GB memory'])
    expect(machineFacts(m({ id: 'local', host: null, name: 'This Mac', this: true, capacity: null }))).toEqual([])
    expect(machineFacts(m({ host: 'mini.lan' }))).toEqual(['mini.lan', '8 cores', '32 GB memory'])
    expect(machineFacts(m())).toEqual(['8 cores', '32 GB memory'])
    expect(machineFacts(undefined)).toEqual([])
  })

  it("another machine's failing checks and ending sign-ins become checks in This Mac's words", () => {
    const checks = remoteChecks(m({ doctor: { ok: false, failing: ['docker.running', 'signin.codex'], signins: { claude: ending(), codex: { state: 'expired' } } } }))
    expect(checks.map((c) => [c.id, c.level, phrase(c)])).toEqual([
      ['docker.running', 'fail', 'Not running'], ['signin.codex', 'fail', 'Sign-in ended'], ['signin.claude', 'ok', 'Ends Dec 17']
    ])
    expect(health(checks).problems.map((c) => c.id)).toEqual(['signin.codex', 'docker.running', 'signin.claude'])
    expect(remoteChecks(m({ reachable: false }))).toEqual([])
    expect(remoteChecks(m({ doctor: null }))).toEqual([])
  })

  it('Flow run as root there is a warning to look at on its page, in plain words; the machine stays ready for work', () => {
    const root = m({ doctor: { ok: true, failing: [], warnings: ['security.root'] } })
    const checks = remoteChecks(root)
    expect(checks.map((c) => [c.id, c.level, c.required, need(c), phrase(c)])).toEqual([['security.root', 'warn', false, 'look', '1 to look at']])
    const words = describeCheck(checks[0])
    expect(words).toMatchObject({ title: 'User', group: 'Security', own: true })
    expect(words.text).toBe('Flow runs as root here, so its agents can change anything on this machine. A regular user is safer.')
    expect(words.detail).toMatch(/still works here/)
    const h = health(checks)
    expect(h.problems.map((c) => c.id)).toEqual(['security.root'])
    expect(h.areas.find((a) => a.name === 'Security')?.status).toEqual({ words: '1 to look at', tone: 'needs' })
    // Never a failure: not to fix, and the machine's status and dot stay ready (shared/fleet.ts, shared/machines.ts).
    expect(summary(checks)).toEqual({ words: 'Ready · 1 to look at', tone: 'needs' })
    expect(remoteStatus(root)).toEqual({ words: 'Ready', tone: 'ready', attention: false })
    expect(machineState(root)).toBe('ready')
    expect(machineAction(root)).toBeNull()
    // As a regular user, This Mac's own check is fine and says so.
    expect(describeCheck(d('security.root', 'ok')).text).toBe('Flow runs as a regular user.')
  })
})
