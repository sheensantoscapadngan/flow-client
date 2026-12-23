// Setting up this computer when the app runs on Linux (design.md section 9): the same checklist as a Mac's, where the
// system's own packages take the Command Line Tools' place, setup-machine.sh's Linux steps install the tools (there
// is no Homebrew), and Docker Engine is installed and started as on another Linux machine. Each step that needs root
// runs setup-machine.sh once, as root for this person (--user), so it asks for the password once: through the
// desktop's own prompt (pkexec), or sudo's askpass dialog (resources/askpass-linux.sh) where no polkit agent runs.
// Flow never sees the password. Every other step is the Mac's (SetupRunner).
import { realpathSync } from 'node:fs'
import { homedir, userInfo } from 'node:os'
import { join } from 'node:path'
import { packageWords, setupState, stripAnsi, type SetupLine, type SetupProbe, type SetupRunId } from '../shared/setup'
import { AI_TOOLS } from '../shared/models'
import type { DoctorItem } from '../shared/types'
import { forgetDoctor } from './doctor'
import { terminalCheckout } from './engine'
import { SetupRunner, type ExecOpts, type SetupInput } from './setup'

/** What setup-machine.sh's system and packages steps say (--dry-run --json): the system, why Flow cannot set it up,
 * and the packages it would add. */
export function readSystem(out: string): { system: string | null; unsupported: string | null; packages: string | null } {
  const lines = out.split('\n').flatMap((l) => {
    try {
      const j = JSON.parse(l) as { step?: string; state?: string; message?: string }
      return j.step ? [j] : []
    } catch {
      return []
    }
  })
  const system = lines.find((l) => l.step === 'system')
  const packages = lines.find((l) => l.step === 'packages')
  return {
    system: system?.state === 'ok' ? system.message ?? null : null,
    unsupported: system?.state === 'failed' ? system.message ?? 'Flow cannot set up this system.' : !system ? 'Flow could not tell what system this is.' : null,
    packages: packages?.state === 'add' ? packages.message ?? 'some' : null
  }
}

/** setup-machine.sh's steps that need root: the system's packages and repositories, Docker, and the npm tools it
 * installs globally. claude, playwright-ffmpeg and path are the person's own. */
const ROOT_STEPS = new Set(['packages', 'docker', 'docker-start', 'docker-group', 'gh', 'node', 'ngrok', 'codex', 'gemini'])

/** The setup-machine.sh steps doctor's install actions name (each --only), once each, in order. */
export function scriptSteps(items: DoctorItem[]): string[] {
  const steps: string[] = []
  for (const d of items) {
    const argv = d.action?.kind === 'install' ? d.action.argv : undefined
    if (!argv?.[0]?.endsWith('setup-machine.sh')) continue
    argv.forEach((a, i) => argv[i - 1] === '--only' && !steps.includes(a) && steps.push(a))
  }
  return steps
}

/** How a run gets root: none needed; sudo without a password; the desktop's prompt; sudo's askpass dialog. */
export type Elevation = 'none' | 'sudo-n' | 'pkexec' | 'sudo-A'

/** One run of setup-machine.sh for these steps: as the person, or as root setting them up (--user). */
export function scriptCommand(script: string, steps: string[], how: Elevation, user: string): string[] {
  const only = steps.flatMap((s) => ['--only', s])
  if (how === 'none') return ['sh', script, ...only, '--json']
  const root = ['/bin/sh', script, '--user', user, ...only, '--json']
  return how === 'pkexec' ? ['pkexec', ...root] : ['sudo', how === 'sudo-n' ? '-n' : '-A', ...root]
}

/** Whether any of these steps needs root. */
export const needsRoot = (steps: string[]): boolean => steps.some((s) => ROOT_STEPS.has(s))

/** pkexec when no polkit agent answers in this session (a bare window manager): it looks for one in a terminal,
 * and the app has none. sudo's dialog instead. */
const NO_AGENT = /No authentication agent found|textual authentication agent/i
/** pkexec or sudo when the prompt was closed, or the password not taken. */
const REFUSED = /Request dismissed|Not authorized|incident has been reported|no password was provided|incorrect password attempt/i

export class LinuxSetupRunner extends SetupRunner {
  override async probe(fresh = false): Promise<SetupProbe> {
    const { root: engine, error: engineError } = this.opts.engine()
    const facts = engine
      ? readSystem((await this.exec(['sh', join(engine, 'scripts', 'setup-machine.sh'), '--only', 'system', '--only', 'packages', '--dry-run', '--json'])).out)
      : { system: null, unsupported: null, packages: null }
    const clt = !facts.packages && !facts.unsupported
    const doc = clt && engine ? await this.doctor(engine, fresh) : { items: null, error: null }
    const home = process.env.HOME || homedir()
    let real = home
    try {
      real = realpathSync(home)
    } catch {
      // the home folder as HOME spells it
    }
    this.last = {
      clt, engine, engineError, terminalCheckout: engine ? terminalCheckout(home, engine) : null,
      doctor: doc.items, doctorError: doc.error, brew: true, containerApp: null, home: real, os: 'linux', ...facts
    }
    return this.last
  }

  /** npm's tools go where everyone's do, which needs root here, with Node (new enough for both) in the same run: one
   * password. Claude Code is the person's own. */
  protected override async installTool(id: unknown, emit: (l: SetupLine) => void, log: (t: string) => void): Promise<{ ok: boolean; error?: string }> {
    const tool = AI_TOOLS.find((t) => t.id === id)
    const { root, error } = this.opts.engine()
    if (!tool || !root) return { ok: false, error: error ?? 'Nothing to install.' }
    emit({ type: 'status', text: `Installing ${tool.title}…` })
    const steps = tool.id === 'claude' ? ['claude'] : ['node', tool.id]
    return this.installed(tool.id, await this.runSteps(join(root, 'scripts', 'setup-machine.sh'), steps, emit, log, { key: 'install-ai', group: true }))
  }

  override async run(step: SetupRunId, input: SetupInput, emit: (l: SetupLine) => void): Promise<{ ok: boolean; error?: string }> {
    const log = (t: string) => {
      const text = stripAnsi(t)
      if (text.trim()) emit({ type: 'log', text })
    }
    const status = (text: string) => emit({ type: 'status', text })
    if (step === 'install-ai' || step === 'gemini') return super.run(step, input, emit)
    const p = this.last ?? (await this.probe())
    const items = (p.engine && p.doctor ? setupState(p).steps.find((s) => s.id === step)?.items : []) ?? []
    const todo = items.filter((d) => d.level !== 'ok')
    const script = p.engine ? join(p.engine, 'scripts', 'setup-machine.sh') : null
    switch (step) {
      case 'clt': {
        if (!script) return { ok: false, error: p.engineError || 'This copy of the app has no Flow in it.' }
        status(`Installing ${p.packages ? packageWords(p.packages) : 'the system packages'}…`)
        const why = await this.runSteps(script, ['packages'], emit, log)
        forgetDoctor()
        return why ? { ok: false, error: `Couldn't install the system packages: ${why}` } : { ok: true }
      }
      case 'tools': {
        const steps = scriptSteps(todo)
        if (!script || !steps.length) return { ok: true }
        status(`Installing ${packageWords(steps.join(' '))}…`)
        const why = await this.runSteps(script, steps, emit, log)
        forgetDoctor()
        return why ? { ok: false, error: `Couldn't install everything: ${why}` } : { ok: true }
      }
      case 'containers': {
        // Docker Engine when it is missing, started, and this person let in, all in one run: the start and the docker
        // group only show in doctor once Docker is installed, so they are named with it.
        const steps = todo.some((d) => d.id === 'tool.docker') ? ['docker', 'docker-start', 'docker-group'] : scriptSteps(todo)
        if (script && steps.length) {
          status(steps.includes('docker') ? 'Installing Docker…' : 'Starting Docker…')
          const why = await this.runSteps(script, steps, emit, log)
          forgetDoctor()
          if (why) return { ok: false, error: `Couldn't set up Docker: ${why}` }
        }
        status('Waiting for Docker to answer…')
        return this.until(async () => (await this.exec(['docker', 'info'])).code === 0, 90,
          'Docker is installed, but it doesn’t answer you yet. Log out and back in (you joined its docker group), then check again.')
      }
      default:
        return super.run(step, input, emit)
    }
  }

  /** Runs setup-machine.sh once for these steps, as root when one needs it (one password for all of them), and says
   * why it failed, or null. */
  private async runSteps(script: string, steps: string[], emit: (l: SetupLine) => void, log: (t: string) => void, opts: ExecOpts = {}): Promise<string | null> {
    const user = userInfo().username
    const said: string[] = []
    const go = (how: Elevation) => this.install(scriptCommand(script, steps, how, user), emit, (t) => (said.push(t), log(t)), opts)
    if (!needsRoot(steps) || process.getuid?.() === 0) return go('none')
    if ((await this.exec(['sudo', '-n', 'true'])).code === 0) return go('sudo-n')
    if ((await this.exec(['sh', '-c', 'command -v pkexec'])).code !== 0) return go('sudo-A')
    let why = await go('pkexec')
    if (why && NO_AGENT.test(said.join(''))) {
      said.length = 0
      why = await go('sudo-A')
    }
    return why && REFUSED.test(said.join('')) ? "the password wasn't given (the prompt was closed, or the password was wrong)" : why
  }
}
