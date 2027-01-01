import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  ADD_NEEDS, addError, addProgress, otherUser, capacityLine, flowLine, flowProblem, checkWords, CPU_HIGH, loadMeters, MEMORY_LOW, slotsLine, machineAction, machineName, machineState, placementRepos, plainWhyNot,
  names, problems, queuedLine, repairMachine, repairStage, repairTask, signIn, signInLines, reachProblem, roomDetails, runsOnLabel, placeLine, followingLine, toMachines, toPlacement, toQueue, waiting, queuedTileLine, linkFix, type MachineEntry,
  updateFailureStands, type Placement
} from '../../src/shared/machines'

const GB = 2 ** 30
const m = (over: Partial<MachineEntry> = {}): MachineEntry => ({
  id: 'inference-2', host: 'inference-2', name: 'inference-2', this: false, source: 'added', reachable: true, latency_ms: 30,
  error: null, doctor: { ok: true, failing: [] },
  capacity: { slots: [{ repo: 'app', in_use: 2, total: 6 }], memory: { total: 64 * GB, available: 36 * GB }, load: [1.04, 1, 1], headroom: 40 },
  ...over
})

describe("Add a machine's first step", () => {
  it('names the systems Flow sets up, the ones its setup script takes', () => {
    const script = readFileSync(join(import.meta.dirname, '..', '..', '..', 'scripts', 'setup-machine.sh'), 'utf8')
    const taken = /^SUPPORTED="(.*)"$/m.exec(script)![1].replace('RHEL', 'Red Hat')
    const named = /^macOS, or Linux: (.*)$/.exec(ADD_NEEDS.find((n) => n.what === 'System')!.more)![1].split(/, | or /)
    expect(named).toEqual(['Debian', 'Ubuntu', 'Fedora', 'Red Hat', 'Amazon Linux 2023'])
    for (const n of named) expect(taken).toContain(n)
  })
  it('says how to name another user only for an address that names none', () => {
    expect(otherUser('gpu-1')).toBe('If you sign in there as another user, put that user in the address, like ubuntu@gpu-1.')
    expect(otherUser('root@gpu-1')).toBeNull()
  })
})

describe('Repair with Claude', () => {
  it('is named as a card would be, so it reaches the machine\'s own Flow', () => {
    expect(repairTask(null)).toBe('@repair')
    expect(repairTask('mini')).toBe('mini:@repair')
    expect(repairMachine('@repair')).toBeNull()
    expect(repairMachine('mini:@repair')).toBe('mini')
    expect(repairMachine('fix-login')).toBeUndefined()
  })
  it('reads where the repair stands from its conversation', () => {
    expect(repairStage([])).toEqual({ started: false, backup: null, undone: false, ended: false, fixed: false })
    const started = [{ type: 'user_message' }, { type: 'flow', event: 'backup', backup: 'b1' }, { type: 'flow', event: 'turn_start' }]
    expect(repairStage(started)).toEqual({ started: true, backup: 'b1', undone: false, ended: false, fixed: false })
    expect(repairStage([...started, { type: 'flow', event: 'undone', backup: 'b1' }]).undone).toBe(true)
    const ended = [...started, { type: 'flow', event: 'done', outcome: 'problems' }]
    expect(repairStage(ended)).toMatchObject({ ended: true, backup: 'b1' })
    // A turn after Done is a new repair: its own backup, under way again.
    expect(repairStage([...ended, { type: 'flow', event: 'backup', backup: 'b2' }, { type: 'flow', event: 'turn_start' }]))
      .toEqual({ started: true, backup: 'b2', undone: false, ended: false, fixed: false })
  })
  it("knows when a card's Fix it with Flow says the stop is fixed, until a new conversation starts", () => {
    const fixed = [{ type: 'flow', event: 'backup', backup: 'b1' }, { type: 'flow', event: 'turn_start' }, { type: 'flow', event: 'fixed', summary: 'Rebuilt' }]
    expect(repairStage(fixed).fixed).toBe(true)
    // Later turns keep it: Try again stays offered while the person asks more.
    expect(repairStage([...fixed, { type: 'flow', event: 'turn_start' }]).fixed).toBe(true)
    expect(repairStage([...fixed, { type: 'flow', event: 'done' }, { type: 'flow', event: 'backup', backup: 'b2' }]).fixed).toBe(false)
  })
})

describe("a machine row's one button (QA fresh P11)", () => {
  it('offers Set up while something is missing, Repair for the rest, and nothing once it is ready', () => {
    expect(machineAction(m())).toBeNull()
    expect(machineAction({ ...m(), reachable: false })).toBe('setup')
    expect(machineAction({ ...m(), capacity: null })).toBe('setup')
    expect(machineAction({ ...m(), doctor: { ok: false, failing: ['signin.codex'] } })).toBe('setup')
    expect(machineAction({ ...m(), doctor: { ok: false, failing: ['settings.ports'] } })).toBe('repair')
    // Docker not running is Claude's to repair, even with a sign-in missing too: one button.
    expect(machineAction({ ...m(), doctor: { ok: false, failing: ['docker.running', 'signin.codex'] } })).toBe('repair')
    expect(machineAction({ ...m(), this: true, reachable: false })).toBeNull()
  })
})

describe('the registry', () => {
  it('reads the machines and drops what is not one', () => {
    expect(toMachines({ machines: [m(), null, { name: 'x' }] }).map((x) => x.id)).toEqual(['inference-2'])
    expect(toMachines(null)).toEqual([])
  })

  it('says how loaded a machine is in one line: CPU, memory free of total, and what Flow runs there', () => {
    expect(capacityLine({ ...m().capacity, cpu_percent: 35.4, memory: { total: 32 * GB, available: 9.2 * GB } }, 2))
      .toBe('CPU 35% · Memory 9.2 of 32 GB free · 2 running · room for 4 more')
    // Never "load 1.0", and never "Busy": the percentage says it (QA fresh P11).
    expect(capacityLine({ ...m().capacity, cpus: 8, load: [8.4, 6, 5], cpu_percent: 97 }, 2)).toBe('CPU 97% · Memory 36 of 64 GB free · 2 running · room for 4 more')
    // A Flow too old to measure its processors leaves CPU out; nothing is worked out from the load average.
    expect(capacityLine(m().capacity, 2)).toBe('Memory 36 of 64 GB free · 2 running · room for 4 more')
    expect(capacityLine({ slots: [{ repo: 'a', in_use: 1, total: 3 }, { repo: 'b', in_use: 0, total: 2 }], memory: { total: 8 * GB, available: 3.5 * GB } }, 1))
      .toBe('Memory 3.5 of 8.0 GB free · 1 running · room for 4 more')
    // Never the engine's word for it.
    expect(capacityLine({ slots: [{ repo: 'a', in_use: 3, total: 3 }] }, 3)).toBe('3 running · Full')
    expect(capacityLine({ slots: [{ repo: 'a', in_use: null, total: 3 }] }, 1)).toBe('')
    expect(capacityLine({ cpu_percent: 0 }, 0)).toBe('CPU 0%')
    expect(capacityLine(null, 0)).toBe('')
    expect(slotsLine({ slots: [{ repo: 'a', in_use: 4, total: 3 }] }, 4)).toBe('4 running · Full')
    expect(slotsLine(undefined, 2)).toBe('')
  })

  it('counts what runs from the cards, never from the copies of the app in use: those say only the room left', () => {
    // A copy of the app still running with no card running (one waiting for the person, or started by hand): nothing
    // runs, and it takes one place of three.
    expect(slotsLine({ slots: [{ repo: 'a', in_use: 1, total: 3 }] }, 0)).toBe('0 running · room for 2 more')
    // Cards running that hold no copy yet (planning, reviewing): they run, and the room is all there.
    expect(slotsLine({ slots: [{ repo: 'a', in_use: 0, total: 3 }] }, 2)).toBe('2 running · room for 3 more')
    // Every copy in use by cards waiting for the person: full, with nothing running.
    expect(slotsLine({ slots: [{ repo: 'a', in_use: 3, total: 3 }] }, 0)).toBe('0 running · Full')
  })

  it('fills each bar by how full it is, amber from 85% CPU or under a tenth of the memory free', () => {
    expect(CPU_HIGH).toBe(85)
    expect(MEMORY_LOW).toBe(0.1)
    const [cpu, memory] = loadMeters({ cpu_percent: 35, memory: { total: 32 * GB, available: 8 * GB } })
    expect(cpu).toEqual({ kind: 'cpu', label: 'CPU', value: '35%', fill: 0.35, high: false })
    expect(memory).toEqual({ kind: 'memory', label: 'Memory', value: '8.0 of 32 GB free', fill: 0.75, high: false })
    expect(loadMeters({ cpu_percent: 84.4 })[0].high).toBe(false)
    expect(loadMeters({ cpu_percent: 84.6 })[0]).toMatchObject({ value: '85%', high: true })
    expect(loadMeters({ cpu_percent: 140 })[0]).toMatchObject({ value: '100%', fill: 1, high: true })
    expect(loadMeters({ cpu_percent: -3 })[0]).toMatchObject({ value: '0%', fill: 0 })
    expect(loadMeters({ memory: { total: 32 * GB, available: 3.3 * GB } })[0].high).toBe(false)
    expect(loadMeters({ memory: { total: 32 * GB, available: 3.1 * GB } })[0]).toMatchObject({ value: '3.1 of 32 GB free', high: true })
    // What can't be read is left out, never a bar at zero.
    expect(loadMeters({ cpu_percent: null, memory: { total: 0, available: 0 } })).toEqual([])
    expect(loadMeters({ cpu_percent: Number.NaN })).toEqual([])
    expect(loadMeters(null)).toEqual([])
  })

  it('names this Mac as This Mac and the others as they name themselves', () => {
    expect(machineName(m({ this: true, name: 'tess-mbp' }))).toBe('This Mac')
    expect(machineName(m({ name: '', host: 'box' }))).toBe('box')
  })

  it('gives each machine a state and its problems in plain words', () => {
    expect(machineState(m())).toBe('ready')
    expect(problems(m())).toEqual([])
    const sick = m({ doctor: { ok: false, failing: ['docker.running', 'signin.codex', 'odd.check'] } })
    expect(machineState(sick)).toBe('problem')
    expect(problems(sick)).toEqual(['Docker isn’t running', 'Codex isn’t signed in', 'Odd check'])
    const away = m({ reachable: false, capacity: null, error: 'ssh: connect to host box port 22: Operation timed out' })
    expect(machineState(away)).toBe('away')
    expect(problems(away)).toEqual(["Can't reach inference-2. Is it on and on this network?"])
    expect(checkWords('git.identity')).toBe('Git has no name and email')
  })

  it("says where a machine's Flow stands as flow home keeps it, with Update now or Try now", () => {
    const here = m({ id: 'local', this: true, flow: { commit: 'a'.repeat(40), bundled: true, app_version: '0.5.8' } })
    const at = (update: MachineEntry['update']) => flowLine(m({ update }), [here])
    const said = (update: MachineEntry['update']) => {
      const l = at(update)
      return l && [l.words, l.action, l.busy]
    }
    expect(said({ state: 'current', to: '0.5.8' })).toEqual(['Up to date', null, false])
    expect(at({ state: 'current', to: '0.5.8' })?.tone).toBe('ready')
    expect(said({ state: 'checking', to: '0.5.8' })).toEqual(['Checking its version…', null, true])
    expect(said({ state: 'updating', to: '0.5.8' })).toEqual(['Updating to 0.5.8…', null, true])
    expect(said({ state: 'due', to: '0.5.8' })).toEqual(['Updating to 0.5.8…', null, true])
    expect(said({ state: 'updating', to: null })).toEqual(['Updating…', null, true])
    // Never under a card: it waits for them, and Update now (which asks first) is still the person's.
    expect(said({ state: 'waiting', to: '0.5.8', cards: 2 })).toEqual(['Will update when 2 cards finish', 'update', false])
    expect(said({ state: 'waiting', to: '0.5.8', cards: 1 })).toEqual(['Will update when 1 card finishes', 'update', false])
    expect(said({ state: 'away', to: '0.5.8' })).toEqual(['Couldn’t reach it; will try again', 'try', false])
    expect(said({ state: 'failed', to: '0.5.8' })).toEqual(['Couldn’t update it; will try again', 'try', false])
    // A newer Flow, which another computer put there, is never taken back: nothing to press.
    expect(said({ state: 'newer', to: '0.5.8' })).toEqual(['Newer than this Mac’s; left as it is', null, false])
    expect(said({ state: 'other', to: '0.5.8' })).toEqual(['Not the same version as on this Mac', 'update', false])
    // Nothing to say, and nothing for this Mac.
    expect(at(null)).toBeNull()
    expect(flowLine(here, [here])).toBeNull()
    // What a click's update ended on holds while the machine is as that left it: not once it is on this Mac's Flow or a
    // newer one, however it got there, nor while another update of it runs. A look at its version, or an update about
    // to start, ends nothing: the machine is still behind. Nothing said of its Flow changes nothing.
    const stands = (state: NonNullable<MachineEntry['update']>['state']) => updateFailureStands(at({ state, to: '0.5.8' }))
    expect((['other', 'waiting', 'away', 'failed', 'due', 'checking'] as const).map(stands)).toEqual([true, true, true, true, true, true])
    expect((['current', 'newer', 'updating'] as const).map(stands)).toEqual([false, false, false])
    expect(updateFailureStands(null)).toBe(true)
    // From a Flow older than flow home's updates: the commit alone, the same or another with Update now.
    const older = m({ flow: { commit: 'b'.repeat(40) } })
    expect(flowLine(older, [here, older])?.words).toBe('Not the same version as on this Mac')
    expect(flowLine(m({ flow: { commit: 'a'.repeat(40) } }), [here])?.words).toBe('Up to date')
    expect(flowLine({ ...older, reachable: false }, [here, older])).toBeNull()
    expect(flowLine(m({ flow: null }), [here])).toBeNull()
    for (const update of [{ state: 'waiting' as const, cards: 2 }, { state: 'away' as const }, { state: 'updating' as const, to: '0.5.8' }]) {
      expect(at(update)?.words).not.toMatch(/[0-9a-f]{7,}|--|flow machine|ssh/)
    }
    expect(plainWhyNot('flow on box is too old for this app; run `flow machine update box`')).toBe('Its Flow is too old for this app: update it')
  })

  it('says a machine that answers without Flow needs it, in its own words, never a command to run', () => {
    // What the engine says for the terminal (`flow machines`), and the app's words for it.
    const bare = m({ id: 'build-box', capacity: null, doctor: null, flow: null, flow_problem: 'missing',
      error: 'flow is not installed there; run `flow machine add build-box`' })
    expect(problems(bare)).toEqual(['Flow isn’t on this machine yet.'])
    expect(problems(bare).join(' ')).not.toMatch(/`|flow machine/)
    expect(flowProblem(bare)).toEqual({ kind: 'missing', line: 'Flow isn’t on this machine yet.', details: null })
    const broken = m({ capacity: null, flow_problem: 'failed', error: 'flow did not answer there: ImportError: boom' })
    expect(problems(broken)).toEqual(['Flow is on this machine but didn’t answer.'])
    expect(flowProblem(broken).details).toBe('flow did not answer there: ImportError: boom')
    // From an engine before flow_problem, its words still read as missing.
    expect(flowProblem({ error: 'flow is not installed there; run `flow machine add x`' }).kind).toBe('missing')
    expect(plainWhyNot('flow is not installed there; run `flow machine add build-box`')).toBe("Flow isn't on it yet")
    expect(plainWhyNot('flow did not answer there: boom')).toBe("Flow isn't answering there")
  })

  it("says why a machine can't be reached in a sentence with no SSH words, and keeps what ssh said for Details", () => {
    const away = (error: string | null) => reachProblem(m({ id: 'box', host: 'box', name: 'box', reachable: false, capacity: null, error }))
    expect(away('ssh: connect to host box port 22: Operation timed out')).toEqual({
      line: "Can't reach box. Is it on and on this network?", details: 'connect to host box port 22: Operation timed out' })
    expect(away('ssh: Could not resolve hostname box: nodename nor servname provided, or not known').line).toBe("Can't find box. Check its name or address.")
    expect(away('ssh: connect to host box port 22: Connection refused').line).toBe("box is on but isn't letting Flow in. Check that remote login is turned on there.")
    expect(away('t@box: Permission denied (publickey).').line).toBe("box doesn't know this Mac yet. Set up signs in to it once.")
    expect(away('Host key verification failed.').line).toBe("box isn't the machine Flow connected to before. If it was rebuilt, forget it and add it again.")
    expect(away('ssh: connect to host box port 22: No route to host').line).toBe("Can't reach box from this network. Check you're on the right network or VPN.")
    expect(away('Connection to box closed by remote host.').line).toBe('box dropped the connection. Try again in a moment.')
    expect(away('kex_exchange_identification: something odd')).toEqual({ line: "Can't reach box. Is it on and on this network?", details: 'kex_exchange_identification: something odd' })
    expect(away(null)).toEqual({ line: "Can't reach box. Is it on and on this network?", details: null })
    const lines = [away('Operation timed out'), away('Permission denied'), away('Host key verification failed'), away('Connection refused')].map((x) => x.line)
    expect(lines.join(' ')).not.toMatch(/\bSSH\b|\bssh\b|Terminal|port \d/)
  })
})

describe('placement', () => {
  const p: Placement = {
    repos: ['app'], choice: 'inference-2', queued: false, reason: 'inference-2, 2 of 6 slots in use',
    machines: [
      { id: 'inference-2', name: 'inference-2', this: false, eligible: true, room: true, reason: '2 of 6 slots in use', why_not: null },
      { id: 'local', name: 'tess-mbp', this: true, eligible: true, room: true, reason: '1 of 3 slots in use', why_not: null }
    ]
  }

  it('says quietly where it will run, picked by Flow or by the person, and nothing while looking', () => {
    expect(runsOnLabel(p, 'auto')).toBe('Runs on inference-2')
    expect(runsOnLabel({ ...p, choice: 'local' }, 'auto')).toBe('Runs on This Mac')
    expect(runsOnLabel(p, 'local')).toBe('Runs on This Mac')
    expect(runsOnLabel(p, 'inference-2')).toBe('Runs on inference-2')
    expect(runsOnLabel({ ...p, choice: null, queued: true }, 'auto')).toBe('Waits for room on your machines')
    expect(runsOnLabel({ ...p, choice: null, queued: false }, 'auto')).toBe('No machine can run it now')
    expect(runsOnLabel(null, 'auto')).toBeNull()
    expect(toPlacement({ nope: 1 })).toBeNull()
  })

  it("says why a machine can't run it without the engine's commands, ids or words", () => {
    expect(plainWhyNot('flow doctor fails on mini: docker.running, signin.codex')).toBe('Needs fixing: Docker isn’t running, Codex isn’t signed in')
    expect(plainWhyNot('not reachable: ssh: Could not resolve hostname x')).toBe("Can't reach it")
    expect(plainWhyNot("the card's attachments are on this Mac")).toBe('Its files are on this Mac')
    expect(plainWhyNot('/Users/t/src/lone is a checkout with no GitHub origin, so only this Mac has it')).toBe('Only this Mac has lone')
  })

  it('says which flow This Mac\'s Terminal runs when that is what holds it back, and offers its fix', () => {
    const why = 'flow doctor fails on this Mac: install.link, install.skills.claude, install.skills.codex'
    const engine = '/Users/tester/Library/Application Support/Flow/engine/abc123/bin/flow'
    expect(plainWhyNot(why, engine)).toBe('Needs fixing: Terminal runs another flow (~/Library/Application Support/Flow/engine/abc123/bin/flow)')
    expect(plainWhyNot('flow doctor fails on this Mac: install.link, signin.gh', '/opt/acme/bin/flow'))
      .toBe('Needs fixing: Terminal runs another flow (/opt/acme/bin/flow), GitHub isn’t signed in')
    // No flow in Terminal at all: said as before.
    expect(plainWhyNot('flow doctor fails on this Mac: install.link', null)).toBe('Needs fixing: Flow isn’t in Terminal')
    const here = { ...p.machines[0], this: true, eligible: false, room: false, why_not: why, terminal: engine }
    expect(placeLine(here)).toMatch(/^Needs fixing: Terminal runs another flow/)
    expect(linkFix(here)).toBe('install.link')
    expect(linkFix({ ...here, why_not: 'flow doctor fails on this Mac: install.skills.codex' })).toBe('install.skills.codex')
    // Only Flow's links, and only This Mac: anything else is not fixed from the menu.
    expect(linkFix({ ...here, why_not: 'flow doctor fails on this Mac: install.link, signin.gh' })).toBeNull()
    expect(linkFix({ ...here, this: false })).toBeNull()
    expect(linkFix({ ...here, eligible: true })).toBeNull()
  })

  it('says what follows a change to a machine, and its progress while it does', () => {
    const m = p.machines[0]
    expect(placeLine(m)).toBe('Has room')
    expect(placeLine({ ...m, follow: { clone: ['app'], data: ['app', 'web'] } })).toBe('Has room · gets app and web first')
    expect(placeLine({ ...m, room: false })).toBe('No room now')
    expect(placeLine({ ...m, room: false, updating: true, reason: 'updating its Flow to 0.5.8' })).toBe('Updating its Flow')
    expect(placeLine({ ...m, eligible: false, why_not: 'not reachable: timed out' })).toBe("Can't reach it")
    const f = (step: string, repo?: string) => ({ type: 'flow', event: 'following', machine: 'gpu-1', step, repo })
    expect(followingLine([])).toBeNull()
    expect(followingLine([f('settings')])).toBe('Copying your settings')
    expect(followingLine([f('settings'), f('data', 'acme')])).toBe("Copying acme's data")
    expect(followingLine([f('settings'), f('done')])).toBeNull()
  })

  it('asks about owner/name where known, else the checkout', () => {
    expect(placementRepos({ repo: '/Users/t/src/app' })).toEqual(['/Users/t/src/app'])
    expect(placementRepos({ repos: [{ repo: '/x/app', github: 'acme/app' }, { github: 'acme/web' }] })).toEqual(['acme/app', 'acme/web'])
  })
})

describe('the queue', () => {
  it('says what a queued card waits for, and the full reason without machine talk', () => {
    const one = 'No machine has room: inference-2 (all 6 app slots in use)'
    const two = 'No machine has room: inference-2 (all 6 app slots in use); this Mac (all 3 app slots in use)'
    const tile = (reason: string | null, position = 1) => queuedTileLine({ reason, position })
    expect(tile(one)).toBe('Next in line · starts when a change on inference-2 finishes')
    expect(tile(two, 2)).toBe('2nd in line · starts when a change on inference-2 or this Mac finishes')
    expect(tile(`${two}; mini (all 2 app slots in use)`, 3)).toBe('3rd in line · starts when a machine has room')
    expect(tile(null, 4)).toBe('4th in line · starts when a machine has room')
    // One waiting for a machine's Flow update, the machine it was asked for or the only one with a place for it: the
    // shared wait line (shared/waiting.ts), on the tile as everywhere else.
    expect(tile('build-box is updating its Flow to 0.5.8')).toBe('Waiting for build-box to finish updating Flow.')
    expect(tile('No machine has room: build-box (updating its Flow to 0.5.8)')).toBe('Waiting for build-box to finish updating Flow.')
    expect(tile('No machine has room: build-box (updating its Flow to 0.5.8); this Mac (all 3 app slots in use)')).toBe('Next in line · starts when a machine has room')
    expect(queuedLine('build-box is updating its Flow to 0.5.8')).toBe('Waiting for build-box to finish updating Flow. It starts there by itself then.')
    expect(queuedLine(one)).toBe('Waiting for room. It starts by itself when a change on inference-2 finishes.')
    expect(roomDetails(two)).toBe('inference-2: all 6 app slots in use; this Mac: all 3 app slots in use')
    expect(roomDetails('Something else')).toBe('Something else')
  })

  it('numbers the waiting cards and keeps the ones starting or failed', () => {
    const q = toQueue({ cards: [
      { id: 'Q1', state: 'started', notes: '' }, { id: 'Q2', state: 'queued', notes: '' }, { id: 'Q3', state: 'starting', notes: '' },
      { id: 'Q4', state: 'queued', notes: '' }, { id: 'Q5', state: 'failed', notes: '' }
    ] })
    expect(waiting(q).map((c) => [c.id, c.position])).toEqual([['Q2', 1], ['Q3', undefined], ['Q4', 2], ['Q5', undefined]])
  })
})

describe('adding a machine', () => {
  it('follows the steps, the sign-ins left, and the end', () => {
    const lines = [
      { event: 'machine_step', id: 'install' }, { event: 'output', text: 'Installed' }, { event: 'machine_step_end', id: 'install', ok: true },
      { event: 'machine_step', id: 'sign-ins' }, { event: 'sign_in_needed', tool: 'claude', command: 'claude auth login' },
      { event: 'machine_step_end', id: 'sign-ins', ok: true }, { event: 'machine_step', id: 'clone' }
    ]
    const p = addProgress(lines)
    expect(p.steps.map((s) => s.state)).toEqual(['done', 'done', 'running', 'pending', 'pending', 'pending'])
    expect(p.signIns).toEqual([{ tool: 'claude', command: 'claude auth login' }])
    expect(p.output).toEqual(['Installed'])
    expect(p.done).toBe(false)
    const end = addProgress([...lines, { event: 'machine_step_end', id: 'clone', ok: true },
      { event: 'machine_step', id: 'doctor' }, { event: 'machine_step_end', id: 'doctor', ok: false },
      { event: 'machine_added', ok: true, doctor: { ok: false, failing: ['signin.claude', 'docker.running'] } }])
    expect(end.done && end.ok).toBe(true)
    expect(end.steps.find((s) => s.id === 'doctor')!.state).toBe('done')
    expect(end.failing).toEqual(['docker.running'])
  })

  it("says a failure as one plain sentence", () => {
    expect(addError('could not reach x over SSH: ssh: Could not resolve hostname x: nodename nor servname provided, or not known'))
      .toEqual({ line: "Can't find x. Check its name or address.", details: 'Could not resolve hostname x: nodename nor servname provided, or not known' })
    expect(addError("Couldn't reach nowhere over SSH: connect to host nowhere port 22: Operation timed out"))
      .toEqual({ line: "Can't reach nowhere. Is it on and on this network?", details: 'connect to host nowhere port 22: Operation timed out' })
    expect(addError('could not put flow there')).toEqual({ line: "Couldn't put flow there.", details: null })
  })

  it('marks the step that failed with the reason', () => {
    const p = addProgress([{ event: 'machine_step', id: 'install' },
      { event: 'machine_step_end', id: 'install', ok: false, error: 'could not reach x over SSH' },
      { event: 'machine_added', ok: false, error: 'could not reach x over SSH' }, { event: 'exit', code: 1 }])
    expect(p.steps[0]).toMatchObject({ state: 'failed', error: 'could not reach x over SSH' })
    expect(p.done && !p.ok && p.error).toBe('could not reach x over SSH')
  })
})

describe('connections on every machine', () => {
  it('reads a sign-in from the doctor\'s failing checks, and says when it can\'t tell', () => {
    expect(signIn(m(), 'gh')).toEqual({ state: 'in' })
    expect(signIn(m({ doctor: { ok: false, failing: ['signin.gh'] } }), 'gh')).toEqual({ state: 'out' })
    expect(signIn(m({ doctor: { ok: false, failing: ['tool.gh'] } }), 'gh')).toEqual({ state: 'missing' })
    expect(signIn(m({ doctor: { ok: false, failing: ['signin.gh'] } }), 'claude')).toEqual({ state: 'in' })
    expect(signIn(m({ reachable: false }), 'gh')).toEqual({ state: 'unknown', why: 'not reachable' })
    expect(signIn(m({ capacity: null }), 'gh')).toEqual({ state: 'unknown', why: 'Flow isn’t answering there' })
    expect(signIn(m({ doctor: null }), 'gh')).toEqual({ state: 'unknown', why: 'Flow hasn’t checked it' })
    expect(signIn(m({ doctor: { ok: false, failing: ['doctor'] } }), 'gh')).toEqual({ state: 'unknown', why: 'Flow’s check didn’t finish' })
  })

  it('groups the machines by state, signed in first', () => {
    const list = [m({ id: 'local', this: true, doctor: { ok: false, failing: ['signin.codex'] } }), m(),
      m({ id: 'mini', name: 'mini', doctor: { ok: false, failing: ['signin.codex'] } }), m({ id: 'box', name: 'box', reachable: false, doctor: null })]
    expect(signInLines(list, 'codex')).toEqual([
      { state: 'in', why: null, machines: ['inference-2'], thisMac: false, hosts: ['inference-2'] },
      { state: 'out', why: null, machines: ['This Mac', 'mini'], thisMac: true, hosts: ['mini'] },
      { state: 'unknown', why: 'not reachable', machines: ['box'], thisMac: false, hosts: ['box'] }
    ])
    expect(names(['This Mac'])).toBe('This Mac')
    expect(names(['This Mac', 'mini', 'box'])).toBe('This Mac, mini and box')
  })
})
