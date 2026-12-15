// Repair with Claude for the fixture source (design.md section 13): `flow fix` as a conversation, played by a stand-in.
// FLOW_APP_DEMO_DOCTOR=1 gives this Mac a failing doctor (a settings file that does not read, two apps on the same
// ports, Codex signed out); the first turn fixes the first two and names the sign-in for the person to run, Done checks
// again, and Undo puts the settings back. On another demo machine (FLOW_APP_DEMO_MACHINES=1, mini) it starts the
// containers and leaves the sign-in. Nothing here signs in.
import { repairMachine } from '../shared/machines'
import type { DoctorItem, StreamLine } from '../shared/types'

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const now = () => new Date().toISOString()

/** This Mac's checks as the demo has them: before the repair, and with its two fixes made. */
function thisMacDoctor(fixed: boolean): DoctorItem[] {
  return [
    { id: 'signin.gh', level: 'ok', area: 'accounts', message: 'gh is signed in', fix: null },
    { id: 'signin.claude', level: 'ok', area: 'accounts', message: 'claude is signed in', fix: null },
    { id: 'signin.codex', level: 'fail', area: 'accounts', message: 'codex is not signed in', fix: 'codex login --device-auth', action: { kind: 'signin' } as DoctorItem['action'] },
    { id: 'tool.git', level: 'ok', area: 'tools', message: 'git found', fix: null },
    { id: 'docker.running', level: 'ok', area: 'docker', message: 'docker is running', fix: null, runtime: 'OrbStack' },
    fixed ? { id: 'settings.config', level: 'ok', area: 'settings', message: 'config.json reads', fix: null }
      : { id: 'settings.config', level: 'fail', area: 'settings', message: "config.json does not read: Expecting ',' delimiter at line 4", fix: 'flow fix' },
    fixed ? { id: 'stacks.ports.8200', level: 'ok', area: 'stacks', message: 'no two stacks share ports', fix: null }
      : { id: 'stacks.ports.8200', level: 'fail', area: 'stacks', message: 'shop and blog both start at port 8200', fix: 'flow fix' }
  ]
}

/**
 * This Mac set up and checked, for the machine page's screenshots (FLOW_APP_DEMO_DOCTOR): "fine", everything fine;
 * "look", Docker short of memory; "ending", Claude's sign-in ends in two days.
 */
function setUpDoctor(mode: 'fine' | 'look' | 'ending'): DoctorItem[] {
  const ok = (id: string, area: string, extra: Partial<DoctorItem> = {}): DoctorItem => ({ id, level: 'ok', area, message: `${id} ok`, fix: null, required: true, ...extra })
  const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10)
  return [
    ok('signin.gh', 'accounts'),
    ok('signin.claude', 'accounts', mode === 'ending' ? { signin: { state: 'ends_soon', from: day(1), ends: day(2), source: 'status' } } : {}),
    ok('signin.codex', 'accounts'),
    ok('git.identity', 'accounts'),
    ...['git', 'python3', 'claude', 'codex', 'gh'].map((t) => ok(`tool.${t}`, 'tools')),
    ok('docker.running', 'docker', { runtime: 'OrbStack' }),
    mode === 'look' ? { id: 'docker.memory', level: 'warn', area: 'docker', message: 'docker has 4 GB', fix: null, required: false } : ok('docker.memory', 'docker'),
    ok('install.link', 'install'),
    ok('install.skills.claude', 'install'),
    ok('install.skills.codex', 'install'),
    ok('settings.folder', 'settings'),
    ok('settings.permissions', 'settings'),
    ok('stacks.shop', 'stacks'),
    ok('security.firewall', 'security'),
    ok('testvideo.ffmpeg', 'test video'),
    ok('testvideo.chrome', 'test video')
  ]
}

interface Repair {
  lines: StreamLine[]
  backup: string | null
  /** The fixes are made (until Undo). */
  fixed: boolean
  /** Another machine's containers were started (outside the settings, so Undo leaves them running). */
  started: boolean
  ended: boolean
}

export class DemoRepair {
  private repairs = new Map<string, Repair>()
  private stops = new Set<string>()

  /** @param failing sets a demo machine's failing checks, as its registry entry shows them. */
  constructor(private speed: number, private failing: (machine: string, ids: string[]) => void) {}

  static on(): boolean {
    return process.env.FLOW_APP_DEMO_DOCTOR === '1'
  }

  /** This Mac's doctor in the demo: failing ("1"), set up ("fine", "look", "ending"), or undefined when
   * FLOW_APP_DEMO_DOCTOR is not set (no checks, as before). */
  doctor(): DoctorItem[] | undefined {
    const mode = process.env.FLOW_APP_DEMO_DOCTOR
    if (mode === 'fine' || mode === 'look' || mode === 'ending') return setUpDoctor(mode)
    return DemoRepair.on() ? thisMacDoctor(this.of('@repair').fixed) : undefined
  }

  private of(name: string): Repair {
    let r = this.repairs.get(name)
    if (!r) this.repairs.set(name, (r = { lines: [], backup: null, fixed: false, started: false, ended: false }))
    return r
  }

  transcript(name: string): StreamLine[] {
    return this.of(name).lines
  }

  stop(name: string) {
    this.stops.add(name)
  }

  async turn(name: string, message: string, onLine: (l: StreamLine) => void) {
    const machine = repairMachine(name) ?? null
    let r = this.of(name)
    // A turn after Done is a new repair, as `flow fix --turn` starts one.
    if (r.ended) {
      this.repairs.set(name, (r = { lines: [], backup: null, fixed: r.fixed, started: r.started, ended: false }))
    }
    this.stops.delete(name)
    const push = (l: StreamLine) => (r.lines.push(l), onLine(l))
    const first = !r.backup
    if (first) {
      r.backup = `20261213-0930${String(this.repairs.size).padStart(2, '0')}-fix`
      push({ type: 'flow', event: 'backup', backup: r.backup, at: now() })
    }
    push({ type: 'flow', event: 'turn_start', first, text: message, at: now() })
    let n = r.lines.length
    const say = async (text: string) => {
      const id = `msg_repair_${n++}`
      push({ type: 'stream_event', event: { type: 'message_start', message: { id } } })
      for (const w of text.match(/\S+\s*/g) ?? []) {
        if (this.stops.has(name)) return false
        push({ type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: w } } })
        await sleep(6 / this.speed)
      }
      push({ type: 'assistant', message: { id, content: [{ type: 'text', text }] } })
      return true
    }
    const tool = async (name: string, input: Record<string, unknown>, result: string) => {
      const id = `toolu_repair_${n++}`
      push({ type: 'assistant', message: { id: `msg_repair_${n++}`, content: [{ type: 'tool_use', id, name, input }] } })
      await sleep(300 / this.speed)
      push({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: result }] } })
    }
    const stopped = () => {
      this.stops.delete(name)
      push({ type: 'flow', event: 'turn_end', code: 143, stopped: true, at: now() })
    }
    if (!first) {
      if (!(await say('When you have run the sign-in, click Done and I will check again.'))) return stopped()
    } else if (machine) {
      if (!(await say(`I'll start from what the checks found on ${machine}: the containers are not running, and Codex is signed out.`))) return stopped()
      await tool('Bash', { command: 'open -a OrbStack && sleep 5 && docker info --format "{{.ServerVersion}}"', description: 'Start the container runtime' }, '27.3.1')
      r.fixed = true
      r.started = true
      this.failing(machine, ['signin.codex'])
      if (!(await say(`The containers are running again on ${machine}.\n\nOne is yours: **Codex is signed out there.** Signing in is your step, so run this on ${machine}, then click Done:\n\n\`\`\`\ncodex login --device-auth\n\`\`\``))) return stopped()
    } else {
      if (!(await say("I'll start from what the checks found: your settings file does not read, two apps start on the same ports, and Codex is signed out."))) return stopped()
      await tool('Read', { file_path: '~/.config/flow/config.json' }, '1\t{\n2\t  "work_dir": "~/work",\n3\t  "review_fix_rounds": 3\n4\t  "autopilot": true\n5\t}')
      await tool('Edit', { file_path: '~/.config/flow/config.json', old_string: '"review_fix_rounds": 3\n', new_string: '"review_fix_rounds": 3,\n' }, 'The file has been updated.')
      await tool('Edit', { file_path: '~/.config/flow/repos/blog/stack/stack.json', old_string: '"web_port_base": 8200', new_string: '"web_port_base": 8300' }, 'The file has been updated.')
      await tool('Bash', { command: 'flow doctor --offline', description: 'Check again' }, 'FAIL accounts: codex is not signed in (fix: codex login --device-auth)')
      r.fixed = true
      if (!(await say('Fixed two things:\n\n1. **Settings.** `config.json` was missing a comma after `"review_fix_rounds": 3`.\n2. **App ports.** blog and shop both started at 8200; blog now starts at 8300.\n\nOne is yours: **Codex is signed out.** Signing in is your step: click **Sign in** on Codex in this machine’s row on the Machines page, then click Done here.'))) return stopped()
    }
    push({ type: 'result', subtype: 'success', duration_ms: 4200 })
    push({ type: 'flow', event: 'turn_end', code: 0, at: now() })
  }

  async done(name: string, onLine: (l: StreamLine) => void) {
    const r = this.of(name)
    const machine = repairMachine(name) ?? null
    const left = machine ? (r.started ? 1 : 2) : thisMacDoctor(r.fixed).filter((d) => d.level === 'fail').length
    r.ended = true
    const l: StreamLine = { type: 'flow', event: 'done', outcome: left ? 'problems' : 'repaired', backup: r.backup, fails: left, warns: 0,
      message: `Checked again: ${left ? `${left} still to fix` : 'everything passes'}.`, at: now() }
    r.lines.push(l)
    onLine(l)
  }

  async undo(name: string) {
    const r = this.of(name)
    if (!r.backup) throw new Error('this repair has not changed anything to undo')
    if (!r.fixed) throw new Error('the newest backup is not the one this repair made, so undoing would put back an older folder')
    // The settings come back; what ran outside them (the containers started on another machine) stays as it is.
    r.fixed = false
    r.lines.push({ type: 'flow', event: 'undone', backup: r.backup, message: 'Undone: the settings are back as they were before this repair.', at: now() })
    return { restored: r.backup }
  }
}
