import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { bannerText, dayWords, daysLeft, endingSignIns, onlyEnded, rowText, stopOnceText, stopText, TERMINAL_SIGN_IN, urgent, type SignInEnd } from '@shared/signins'
import { describe as words } from '@shared/checks'
import { signIn, signInLines, type MachineEntry } from '@shared/machines'
import { nextView } from '@shared/stages'
import { setupState, type SetupProbe } from '@shared/setup'
import type { DoctorItem, TaskStatus } from '@shared/types'

const FIX = join(__dirname, '..', '..', 'fixtures')
const status = (name: string): TaskStatus => JSON.parse(readFileSync(join(FIX, 'status', `${name}.json`), 'utf8'))
// 2026-12-14, mid-morning UTC: the day the sign-in warning said "ends between 2026-12-14 and 2026-12-17".
const NOW = Date.UTC(2026, 11, 14, 10)
const soon: SignInEnd = { state: 'ends_soon', from: '2026-12-14', ends: '2026-12-17', source: 'run' }
const later: SignInEnd = { state: 'ends_soon', from: '2026-12-19', ends: '2026-12-22', source: 'status' }
const ended: SignInEnd = { state: 'expired', from: null, ends: null, source: 'run', line: 'Failed to authenticate: this login reached its time limit' }

const item = (tool: string, level: DoctorItem['level'], signin?: SignInEnd): DoctorItem => ({
  level, area: 'tools', message: `${tool} is signed in`, fix: `${tool} auth login`, id: `signin.${tool}`, required: true,
  action: level === 'ok' ? null : { kind: 'signin', step: tool, argv: [tool, 'auth', 'login'] }, ...(signin ? { signin } : {})
})

const machine = (id: string, signins: MachineEntry['doctor'], over: Partial<MachineEntry> = {}): MachineEntry => ({
  id, host: id === 'local' ? null : id, name: id === 'local' ? 'tess-mbp' : id, this: id === 'local', source: id === 'local' ? 'this' : 'added',
  reachable: true, latency_ms: 0, error: null, doctor: signins, capacity: { cpus: 8 }, ...over
})

describe('sign-ins that end', () => {
  it("covers Gemini's sign-in as Claude's and Codex's, on every machine, and says how to sign in to it in Terminal", () => {
    const list = endingSignIns([item('gemini', 'fail', ended)], [machine('mini', { ok: false, failing: ['signin.gemini'], signins: { gemini: soon } })], NOW)
    expect(list.map((x) => [x.tool, x.machine])).toEqual([['gemini', 'This Mac'], ['gemini', 'mini']])
    expect(bannerText(list)).toBe("Gemini's sign-in on This Mac has ended. One more sign-in ends soon too.")
    expect(stopText('gemini', null)).toBe("Gemini's sign-in expired. Sign in again, then Flow carries on.")
    expect(TERMINAL_SIGN_IN.gemini).toBe('gemini')
    expect(words(item('gemini', 'fail')).title).toBe('Gemini account')
  })

  it("covers Antigravity's sign-in the same way", () => {
    const list = endingSignIns([item('antigravity', 'fail', ended)], [], NOW)
    expect(bannerText(list)).toBe("Antigravity's sign-in on This Mac has ended.")
    expect(stopText('antigravity', null)).toBe("Antigravity's sign-in expired. Sign in again, then Flow carries on.")
    expect(TERMINAL_SIGN_IN.antigravity).toBe('agy login')
    expect(words(item('antigravity', 'fail'))).toMatchObject({ title: 'Antigravity account', text: 'Not signed in yet.' })
  })

  it('says a day as the banner does, and counts the days left to the end of it', () => {
    expect(dayWords('2026-12-17')).toBe('Dec 17')
    expect(daysLeft('2026-12-17', NOW)).toBe(3)
    expect(daysLeft('2026-12-14', NOW)).toBe(0)
    expect(daysLeft('2026-12-13', NOW)).toBe(-1)
  })

  it('needs the banner once a sign-in ends within three days, or has ended', () => {
    expect(urgent(soon, NOW)).toBe(true)
    expect(urgent(later, NOW)).toBe(false)
    expect(urgent(ended, NOW)).toBe(true)
    expect(urgent(null, NOW)).toBe(false)
  })

  it("names This Mac's from its own doctor, other machines' from the list, the most pressing first", () => {
    const list = endingSignIns([item('gh', 'ok'), item('claude', 'ok', soon), item('codex', 'ok')], [
      machine('local', { ok: true, failing: [] }),
      machine('mini', { ok: false, failing: ['signin.codex'], signins: { codex: ended, claude: later } })
    ], NOW)
    expect(list.map((x) => [x.tool, x.machine, x.host, x.end.state])).toEqual([['codex', 'mini', 'mini', 'expired'], ['claude', 'This Mac', null, 'ends_soon']])
    expect(bannerText(list)).toBe("Codex's sign-in on mini has ended. One more sign-in ends soon too.")
    expect(bannerText(list.slice(1))).toBe("Claude's sign-in on This Mac ends by Dec 17.")
    expect(bannerText([])).toBe('')
    // Without This Mac's own doctor, the list's entry for it stands in.
    expect(endingSignIns(undefined, [machine('local', { ok: true, failing: [], signins: { claude: soon } })], NOW).map((x) => x.machine)).toEqual(['This Mac'])
    expect(endingSignIns([item('claude', 'ok', later)], [], NOW)).toEqual([])
  })

  it("words an account row: when it ends, or that it expired, and Claude's quiet line for unattended machines", () => {
    expect(rowText(soon)).toBe('Signed in. Ends by Dec 17.')
    expect(rowText(ended)).toBe('Sign-in expired.')
    expect(rowText(null)).toBeNull()
    expect(words(item('claude', 'ok', soon))).toMatchObject({ title: 'Claude account', text: 'Signed in. Ends by Dec 17.', own: true })
    expect(words(item('claude', 'ok', soon)).detail).toMatch(/claude setup-token/)
    expect(words(item('codex', 'fail', ended))).toMatchObject({ text: 'Sign-in expired.' })
    expect(words(item('codex', 'fail', ended)).detail).toBeUndefined()
    expect(words(item('claude', 'ok'))).toMatchObject({ text: 'Signed in.' })
  })

  it('says it on the Connections lines of every machine', () => {
    const mini = machine('mini', { ok: false, failing: ['signin.claude'], signins: { claude: ended } })
    const box = machine('box', { ok: true, failing: [], signins: { claude: soon } })
    expect(signIn(mini, 'claude')).toEqual({ state: 'out', why: 'expired' })
    expect(signIn(box, 'claude')).toEqual({ state: 'ending', why: 'ends by Dec 17' })
    expect(signIn(box, 'codex')).toEqual({ state: 'in' })
    expect(signInLines([machine('local', { ok: true, failing: [] }), mini, box], 'claude').map((l) => [l.state, l.why, l.machines]))
      .toEqual([['in', null, ['This Mac']], ['ending', 'ends by Dec 17', ['box']], ['out', 'expired', ['mini']]])
  })

  it('keeps a Mac set up when its only problem is a sign-in that ended (the banner signs in again)', () => {
    const doctor = [item('gh', 'ok'), item('claude', 'fail', ended), item('codex', 'ok'),
      { level: 'ok', area: 'tools', message: 'git found', fix: null, id: 'tool.git', required: true } as DoctorItem]
    expect(onlyEnded([doctor[1]])).toBe(true)
    expect(onlyEnded([item('claude', 'fail')])).toBe(false)
    const p: SetupProbe = { clt: true, engine: '/flow', doctor, brew: true, containerApp: null }
    expect(setupState(p).steps.find((s) => s.id === 'claude')).toMatchObject({ status: 'optional', note: 'Signed in before; the sign-in expired.' })
    const out = setupState({ ...p, doctor: [doctor[0], item('claude', 'fail'), doctor[2], doctor[3]] })
    expect(out.steps.find((s) => s.id === 'claude')?.status).toBe('todo')
  })

  it("stops a card refused for it with Sign in again and Carry on; on another machine, Carry on once signed in there", () => {
    const base = status('6-ready-to-test')
    const stopped = { ...base, next: { action: 'run', why: '', state: 'stopped', stopped: { command: 'run', why: 'signin_expired' as const, tool: 'claude' as const, error: 'Failed to authenticate: this login reached its time limit', action: 'run' } } }
    const v = nextView(stopped)
    expect(v.state).toBe('stopped')
    expect(v.says).toBe("Claude's sign-in expired. Sign in again, then Flow carries on.")
    expect(v.primary).toEqual({ kind: 'signin', label: 'Sign in again', tool: 'claude' })
    expect(v.secondary).toEqual({ kind: 'action', label: 'Carry on', action: 'run' })
    const there = nextView(stopped, { elsewhere: 'mini' })
    expect(there.says).toBe("Claude's sign-in on mini expired. Sign in again there from Machines, then carry on.")
    expect(there.primary).toEqual({ kind: 'action', label: 'Carry on', action: 'run' })
    expect(there.secondary).toBeNull()
    expect(stopText('codex', null)).toBe("Codex's sign-in expired. Sign in again, then Flow carries on.")
    // Never signed in there (the CLI's "Not logged in"): not "expired".
    expect(stopText('claude', 'mini', 'Not logged in · Please run /login')).toBe("Claude isn't signed in on mini. Sign in there from Machines, then carry on.")
    expect(stopText('claude', null, 'Not logged in · Please run /login')).toBe("Claude isn't signed in on This Mac. Sign in, then Flow carries on.")
    expect(nextView({ ...stopped, next: { ...stopped.next, stopped: { ...stopped.next.stopped, error: 'Not logged in · Please run /login' } } }, { elsewhere: 'mini' }).says)
      .toBe("Claude isn't signed in on mini. Sign in there from Machines, then carry on.")
  })

  it('says one ended sign-in once: the card it stopped first carries the stop and the count, every other card only waits on it', () => {
    const base = status('6-ready-to-test')
    const stop = { command: 'run', why: 'signin_expired' as const, tool: 'claude' as const, error: null, action: 'run' }
    const first = nextView({ ...base, next: { action: 'run', why: '', state: 'stopped', stopped: { ...stop, others: 2 } } })
    expect(first.says).toBe("Claude's sign-in expired. Sign in again, then Flow carries on. 2 more changes stopped on it too.")
    expect(first.primary).toEqual({ kind: 'signin', label: 'Sign in again', tool: 'claude' })
    const other = nextView({ ...base, next: { action: 'run', why: '', state: 'stopped', stopped: { ...stop, first: { name: 'shop-orders', title: 'Export orders' } } } })
    expect(other.says).toBe('Stopped on the same Claude sign-in as “Export orders”. Sign in again there or from the banner, then carry on.')
    expect(other.primary).toEqual({ kind: 'action', label: 'Carry on', action: 'run' })
    expect(other.secondary).toBeNull()
    expect(other.fix).toBeUndefined()
    expect(stopOnceText('codex', null, null, null, 1)).toBe("Codex's sign-in expired. Sign in again, then Flow carries on. 1 more change stopped on it too.")
  })
})
