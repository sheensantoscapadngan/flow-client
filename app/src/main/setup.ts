// Setting up this Mac from the main process (design.md section 9). Flow may not run yet (python3 needs the Command
// Line Tools), so nothing here goes through the service: the runner checks the Mac itself, runs the engine's own
// scripts and doctor by path (the copy the app came with), and streams
// each step's output. Apple's dialogs (the Command Line Tools installer, the admin password through the askpass
// helper) are the only windows it does not draw; passwords never reach the app.
import { spawn, type ChildProcess } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, realpathSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { accountName, AI_TOOLS, TOOL_IDS, type ToolId } from '../shared/models'
import { GITHUB_DEVICE, isGoogle, isGreen, normalize, parseLogin, setupState, SIGN_IN_STATUS, signedIn, stripAnsi,
  type GoogleTool, type SetupLine, type SetupProbe, type SetupRunId, type SetupState, type SignInStep } from '../shared/setup'
import type { DoctorAction, DoctorItem } from '../shared/types'
import { terminalCheckout } from './engine'
import { flowArgs, installedBins, loginEnv } from './flow'
import { forgetDoctor, localDoctor } from './doctor'
import { findPython } from './python'

export interface SetupInput {
  name?: string
  email?: string
  /** One doctor item's fix, from "Everything else". */
  item?: string
  /** The AI tools step: the tools this person uses. */
  tools?: string[]
  /** `install-ai`: the tool to install. */
  tool?: string
  /** `antigravity` and `gemini`: the API key to keep. Without one, the step signs a Google account in, in the browser
   * (Gemini CLI: a company's). Never logged. */
  key?: string
  /** `gemini`, a company account: its company's Google Cloud project, when it has one for this. */
  project?: string
}

/** `flow models set` with the AI tools chosen in setup: the answer setup's first step sends to a machine's Flow. */
export function toolsArgs(tools: unknown): string[] | null {
  const list = Array.isArray(tools) ? TOOL_IDS.filter((t) => tools.includes(t)) : []
  return list.length ? ['models', 'set', JSON.stringify({ tools: list }), '--json'] : null
}

interface Ran {
  code: number
  out: string
}

export interface ExecOpts {
  cwd?: string
  env?: NodeJS.ProcessEnv
  /** Stops with stop(key), and takes input(key, …). */
  key?: string
  /** In a terminal of its own (a sign-in that wants one). */
  pty?: boolean
  /** Written to its stdin first, which is then closed (a password, a file). Never logged. */
  input?: string
  /** It asks for something on its stdin and needs no terminal (a code to paste): what input() writes is all it gets. */
  asks?: boolean
  /** With `key`: stop() ends everything it started too (an installer's own commands). */
  group?: boolean
}

const home = () => process.env.HOME || homedir()
const realHome = () => {
  try {
    return realpathSync(home())
  } catch {
    return home()
  }
}

// Runs argv in a pty: its output to stdout, stdin into it, and the child's exit code as its own. (pty.spawn would
// keep waiting on stdin after the child exits.)
const PTY = [
  'import os, pty, select, sys',
  'pid, fd = pty.fork()',
  'if pid == 0:',
  '    os.execvp(sys.argv[1], sys.argv[1:])',
  'ins = [fd, 0]',
  'while True:',
  '    r = select.select(ins, [], [])[0]',
  '    if fd in r:',
  '        try:',
  '            d = os.read(fd, 4096)',
  '        except OSError:',
  '            d = b""',
  '        if not d:',
  '            break',
  '        os.write(1, d)',
  '    if 0 in r:',
  '        d = os.read(0, 4096)',
  '        if d:',
  '            os.write(fd, d)',
  '        else:',
  '            ins.remove(0)',
  'sys.exit(os.waitstatus_to_exitcode(os.waitpid(pid, 0)[1]))'
].join('\n')

export class SetupRunner {
  protected running = new Map<string, ChildProcess>()
  private project = ''
  private groups = new WeakSet<ChildProcess>()
  protected last: SetupProbe | null = null

  constructor(
    protected opts: {
      askpass: string
      /** The engine the app runs (the copy it came with), or why there is none. */
      engine: () => { root: string | null; error: string | null }
      openExternal: (url: string) => void
    }
  ) {}

  protected async env(extra: NodeJS.ProcessEnv = {}): Promise<NodeJS.ProcessEnv> {
    const env = await loginEnv()
    // Homebrew may have just arrived: its bin is on PATH for every later step (tests keep only their stand-ins).
    const more = installedBins(home())
    const path = [env.PATH, ...more].filter(Boolean).join(':')
    return { ...env, PATH: path, NONINTERACTIVE: '1', SUDO_ASKPASS: this.opts.askpass, GH_PROMPT_DISABLED: '1', ...extra }
  }

  /** flow at `root` on this Mac, run with a Python new enough for it (python.ts); with none, python3, so flow's own
   * one-line refusal says why. */
  protected async flowArgv(root: string, args: string[]): Promise<string[]> {
    const py = await findPython(await this.env())
    return [py.python ?? 'python3', ...flowArgs(join(root, 'bin', 'flow')), ...args]
  }

  /** Runs a command to its end; `onText` gets its output as it comes. `input` is written to it first, and its stdin
   * then closed. */
  protected async exec(argv: string[], onText?: (t: string) => void, opts: ExecOpts = {}): Promise<Ran> {
    const env = await this.env(opts.env)
    // A sign-in that wants a terminal gets one from Python's pty module (script(1) needs a terminal of its own, and a
    // native module would need rebuilding for Electron). Python is there once the Command Line Tools are.
    const [cmd, ...args] = opts.pty ? ['python3', '-c', PTY, ...argv] : argv
    return new Promise((done) => {
      let out = ''
      let child: ChildProcess
      try {
        child = spawn(cmd, args, { cwd: opts.cwd, env, stdio: ['pipe', 'pipe', 'pipe'], detached: Boolean(opts.group) })
        if (opts.group) this.groups.add(child)
      } catch (e) {
        return done({ code: -1, out: String(e) })
      }
      if (opts.key) this.running.set(opts.key, child)
      // input() writes to a child that may have just exited: that write's EPIPE must not reach the main process.
      child.stdin?.on('error', () => {})
      if (opts.input !== undefined) child.stdin?.end(opts.input)
      const take = (d: Buffer) => {
        const t = d.toString()
        out += t
        onText?.(t)
      }
      child.stdout?.on('data', take)
      child.stderr?.on('data', take)
      child.on('error', (e) => {
        out += String(e)
      })
      child.on('close', (code) => {
        // Start over may already have put a new run under this key.
        if (opts.key && this.running.get(opts.key) === child) this.running.delete(opts.key)
        done({ code: code ?? -1, out })
      })
    })
  }

  /** Stops a running step (Start over on a sign-in whose code ran out, Cancel on an install). */
  stop(step: string): boolean {
    const child = this.running.get(step)
    if (!child) return false
    this.end(child)
    return true
  }

  private end(child: ChildProcess) {
    try {
      if (this.groups.has(child) && child.pid) process.kill(-child.pid, 'SIGTERM')
      else child.kill()
    } catch {
      // gone already
    }
  }

  /** Text for a running step's terminal (a code pasted back to a sign-in). */
  input(step: string, text: string): boolean {
    const child = this.running.get(step)
    if (!child?.stdin?.writable) return false
    child.stdin.write(text.endsWith('\n') ? text : `${text}\n`)
    return true
  }

  // ---------------------------------------------------------------------------------------------- checking

  private async which(name: string): Promise<boolean> {
    return (await this.exec(['/bin/sh', '-c', `command -v ${name}`])).code === 0
  }

  /** This Mac's doctor, shared with This Mac's page and kept half a minute (doctor.ts); `fresh` runs it now. */
  protected async doctor(checkout: string, fresh: boolean): Promise<{ items: DoctorItem[] | null; error: string | null }> {
    const ran = await localDoctor(checkout, fresh)
    const r = { code: ran.code, out: ran.stdout + ran.stderr }
    try {
      const items = JSON.parse(r.out.slice(r.out.indexOf('[')))
      if (Array.isArray(items)) return { items, error: null }
    } catch {
      // not JSON
    }
    return { items: null, error: stripAnsi(r.out).trim().slice(-300) || `exit ${r.code}` }
  }

  async probe(fresh = false): Promise<SetupProbe> {
    const clt = (await this.exec(['xcode-select', '-p'])).code === 0
    const { root: engine, error: engineError } = this.opts.engine()
    const doc = clt && engine ? await this.doctor(engine, fresh) : { items: null, error: null }
    const apps = process.env.FLOW_APP_APPLICATIONS || '/Applications'
    const containerApp = existsSync(join(apps, 'OrbStack.app')) ? 'OrbStack' : existsSync(join(apps, 'Docker.app')) ? 'Docker' : null
    this.last = {
      clt, engine, engineError, terminalCheckout: engine ? terminalCheckout(home(), engine) : null,
      doctor: doc.items, doctorError: doc.error,
      brew: await this.which('brew'),
      containerApp, home: realHome()
    }
    return this.last
  }

  async state(fresh = false): Promise<SetupState> {
    return setupState(await this.probe(fresh))
  }

  /** Name and email for the git identity form: the GitHub account's once signed in, else git's own. */
  async identityDefaults(): Promise<{ name: string; email: string }> {
    const gh = await this.exec(['gh', 'api', 'user', '--jq', '[.name // .login, .email // ""] | @tsv'])
    const [name = '', email = ''] = gh.code === 0 ? gh.out.trim().split('\t') : []
    const git = async (k: string) => (await this.exec(['git', 'config', '--global', k])).out.trim()
    return { name: name || (await git('user.name')), email: email || (await git('user.email')) }
  }

  // ---------------------------------------------------------------------------------------------- running

  async run(step: SetupRunId, input: SetupInput, emit: (l: SetupLine) => void): Promise<{ ok: boolean; error?: string }> {
    const log = (t: string) => {
      const text = stripAnsi(t)
      if (text.trim()) emit({ type: 'log', text })
    }
    const status = (text: string) => emit({ type: 'status', text })
    // One tool, whatever the rest of this Mac's setup says.
    if (step === 'install-ai') return this.installTool(input.tool, emit, log)
    if (isGoogle(step)) return this.signInGoogle(step, input, emit, log)
    const p = this.last ?? (await this.probe())
    const items = (p.engine && p.doctor ? setupState(p).steps.find((s) => s.id === step)?.items : []) ?? []
    const todo = items.filter((d) => d.level !== 'ok')
    switch (step) {
      case 'clt': {
        status("Apple's installer is open. Follow it; this step finishes by itself when the tools are in.")
        await this.exec(['xcode-select', '--install'], log)
        return this.until(async () => (await this.exec(['xcode-select', '-p'])).code === 0, 30 * 60, 'The Command Line Tools did not arrive.')
      }
      case 'tools': {
        if (!p.brew) {
          status('Installing Homebrew. macOS asks for your password in its own window.')
          const why = await this.install(['/bin/sh', `${p.engine}/scripts/setup-machine.sh`, '--only', 'homebrew', '--json'], emit, log)
          if (why) return { ok: false, error: `Couldn't install Homebrew: ${why}` }
        }
        return this.installAll(todo, emit, log)
      }
      case 'link': {
        // A developer's own checkout on ~/bin/flow stays: with it linked as doctor wants, the step is done without
        // touching it; else doctor's own fix runs (that checkout's install.sh).
        const own = p.terminalCheckout ? todo.find((d) => d.action?.kind === 'command' && d.action.argv?.length)?.action?.argv : null
        if (p.terminalCheckout && !own) return { ok: true }
        status('Linking Flow into Terminal, Claude Code and Codex…')
        const r = await this.exec(['/bin/sh', ...(own ?? [`${p.engine}/install.sh`])], log)
        return r.code === 0 ? { ok: true } : { ok: false, error: "Couldn't link Flow into Terminal. Details has install.sh's output." }
      }
      case 'containers': {
        let app = p.containerApp
        if (!app) {
          status('Installing OrbStack…')
          const why = await this.install(['/bin/sh', `${p.engine}/scripts/setup-machine.sh`, '--only', 'orbstack', '--json'], emit, log)
          if (why) return { ok: false, error: `Couldn't install OrbStack: ${why}` }
          app = 'OrbStack'
        }
        status(`Starting ${app}…`)
        await this.exec(['open', '-a', app], log)
        return this.until(async () => (await this.exec(['docker', 'info'])).code === 0, 180, `${app} started but docker does not answer yet. Give it a minute, then check again.`)
      }
      case 'agents': {
        const args = toolsArgs(input.tools)
        if (!args || !p.engine) return { ok: false, error: 'Choose at least one AI tool.' }
        const r = await this.exec(await this.flowArgv(p.engine, args), log)
        forgetDoctor()
        return r.code === 0 ? { ok: true } : { ok: false, error: "Couldn't save your AI tools; see Details." }
      }
      case 'github':
      case 'codex':
      case 'claude':
        return this.signIn(step, todo[0]?.action, emit, log)
      case 'identity': {
        const name = input.name?.trim()
        const email = input.email?.trim()
        if (!name || !email || !/^[^\s@]+@[^\s@]+$/.test(email)) return { ok: false, error: 'A name and an email address, please.' }
        for (const [k, v] of [['user.name', name], ['user.email', email]]) {
          const r = await this.exec(['git', 'config', '--global', k, v], log)
          if (r.code !== 0) return { ok: false, error: `git config ${k} failed; see Details.` }
        }
        return { ok: true }
      }
      case 'rest': {
        // A check's own fix, from This Mac's page: any check of doctor's, whichever step it belongs to.
        const d = (p.engine && p.doctor ? normalize(p.doctor) : []).find((x) => x.id === input.item)
        if (!d?.action) return { ok: false, error: 'Nothing to run for that.' }
        return this.fix(d, d.action, p, emit, log)
      }
      default:
        // `flow` is another machine's step: This Mac's Flow came with the app.
        return { ok: false, error: 'Nothing to run for that.' }
    }
  }

  /** Installs one AI tool, with what it needs first: Codex and Gemini CLI come from npm (Node, from Homebrew). */
  protected async installTool(id: unknown, emit: (l: SetupLine) => void, log: (t: string) => void): Promise<{ ok: boolean; error?: string }> {
    const tool = AI_TOOLS.find((t) => t.id === id)
    const { root, error } = this.opts.engine()
    if (!tool || !root) return { ok: false, error: error ?? 'Nothing to install.' }
    const script = join(root, 'scripts', 'setup-machine.sh')
    const node = tool.npm && !(await this.which('npm'))
    if (node && !(await this.which('brew'))) {
      emit({ type: 'status', text: `Installing Homebrew, which ${tool.title} comes with. macOS asks for your password in its own window.` })
      const why = await this.install(['/bin/sh', script, '--only', 'homebrew', '--json'], emit, log, { key: 'install-ai', group: true })
      if (why) return { ok: false, error: `Couldn't install Homebrew: ${why}` }
    }
    emit({ type: 'status', text: `Installing ${tool.title}…` })
    return this.installed(tool.id, await this.install(['/bin/sh', script, ...(node ? ['--only', 'node'] : []), '--only', tool.id, '--json'], emit, log, { key: 'install-ai', group: true }))
  }

  /** How an AI tool's install went: `why` it failed, or that nothing runs by its name though the installer was happy. */
  protected async installed(id: ToolId, why: string | null): Promise<{ ok: boolean; error?: string }> {
    const { title, bin } = AI_TOOLS.find((t) => t.id === id)!
    if (why) return { ok: false, error: `Couldn't install ${title}: ${why}` }
    return (await this.which(bin)) ? { ok: true } : { ok: false, error: `${title} was installed, but Flow can't find it. See Details.` }
  }

  /** Flow's own command for a Google tool's sign-in (lib/flowsignin.py): whether it is signed in, its API key checked
   * with Google and kept, and a Google account signed in. */
  protected async googleArgv(tool: GoogleTool, what: 'status' | 'key' | 'google'): Promise<string[]> {
    const py = await findPython(await this.env())
    return [py.python ?? 'python3', join(this.opts.engine().root ?? '', 'lib', 'flowsignin.py'), tool, what]
  }

  /** Antigravity or Gemini CLI signed in: with the API key given, or a Google account in the browser (Gemini CLI: a
   * company's, with its Google Cloud project when it has one). */
  protected async signInGoogle(tool: GoogleTool, input: SetupInput, emit: (l: SetupLine) => void, log: (t: string) => void): Promise<{ ok: boolean; error?: string }> {
    if (typeof input.key !== 'string') {
      // Start over begins the same sign-in again.
      if (typeof input.project === 'string') this.project = input.project.trim()
      const project = tool === 'gemini' && this.project ? [this.project] : []
      return this.signIn(tool, { kind: 'signin', step: tool, argv: [...(await this.googleArgv(tool, 'google')), ...project] }, emit, log)
    }
    if (!input.key.trim()) return { ok: false, error: 'Paste your Gemini API key first.' }
    emit({ type: 'status', text: 'Checking the key with Google…' })
    // The key goes in by stdin alone, and nothing it prints is passed on: it never reaches a log.
    const r = await this.exec(await this.googleArgv(tool, 'key'), undefined, { input: `${input.key.trim()}\n` })
    try {
      const said = JSON.parse(r.out.trim().split('\n').pop() ?? '') as { ok?: boolean; error?: string | null }
      return said.ok ? { ok: true } : { ok: false, error: said.error ?? "The key wasn't saved. Try again." }
    } catch {
      return { ok: false, error: "The key wasn't saved: Flow's check didn't run. Try again." }
    }
  }

  /** Installs what each item's action names, once per setup-machine.sh step (on Linux git, Python and rsync are all
   * the one `packages` step). */
  protected async installAll(todo: DoctorItem[], emit: (l: SetupLine) => void, log: (t: string) => void): Promise<{ ok: boolean; error?: string }> {
    const failed: string[] = []
    const ran = new Set<string>()
    let why = ''
    for (const d of todo) {
      if (d.action?.kind !== 'install' || !d.action.argv) continue
      const key = d.action.step ?? d.action.argv.join(' ')
      if (ran.has(key)) continue
      ran.add(key)
      const name = d.id?.replace('tool.', '') ?? 'a tool'
      emit({ type: 'status', text: d.id === 'docker.running' ? 'Starting Docker…' : `Installing ${name}…` })
      const w = await this.install(d.action.argv, emit, log)
      if (w) (failed.push(name), (why ||= w))
    }
    return failed.length ? { ok: false, error: failed.length === 1 ? `Couldn't install ${failed[0]}: ${why}` : `Couldn't install ${failed.join(', ')}. The first said: ${why}` } : { ok: true }
  }

  protected async fix(d: DoctorItem, a: DoctorAction, p: SetupProbe, emit: (l: SetupLine) => void, log: (t: string) => void) {
    if (a.kind === 'form' && a.step === 'settings-folder') {
      // "Start with defaults": an empty private folder, readable by this user only. Its config.json is `{}`: flow
      // layers config.defaults.json underneath, and config.example.json is placeholders (example repos and the like)
      // that flow would act on. A config.json already there is kept.
      const dir = process.env.FLOW_CONFIG_DIR || join(home(), '.config', 'flow')
      mkdirSync(dir, { recursive: true, mode: 0o700 })
      chmodSync(dir, 0o700)
      const target = join(dir, 'config.json')
      if (!existsSync(target)) writeFileSync(target, '{}\n', { mode: 0o600, flag: 'wx' })
      chmodSync(target, 0o600)
      emit({ type: 'status', text: 'Made Flow’s settings folder from its defaults.' })
      return { ok: true }
    }
    if (a.kind === 'install' && a.argv) return (await this.install(a.argv, emit, log)) ? { ok: true } : { ok: false, error: 'It did not install; see Details.' }
    if ((a.kind === 'command' || a.kind === 'open') && a.argv?.length) {
      // A script (install.sh) runs through sh, whether or not its copy kept the executable bit.
      const r = await this.exec(a.argv[0].endsWith('.sh') ? ['/bin/sh', ...a.argv] : a.argv, log)
      return r.code === 0 ? { ok: true } : { ok: false, error: `${d.message}: it did not work; see Details.` }
    }
    return { ok: false, error: d.fix ?? 'This one needs doing by hand.' }
  }

  /**
   * setup-machine.sh --json: one line per step on stdout, the commands' own output on stderr. Resolves with null when
   * it worked, else the one line that says why (the failed step's message, or the command's last words).
   */
  protected async install(argv: string[], emit: (l: SetupLine) => void, log: (t: string) => void, opts: ExecOpts = {}): Promise<string | null> {
    let failed = false
    let why = ''
    let last = ''
    let buf = ''
    const r = await this.exec(argv, (t) => {
      buf += t
      let i: number
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i)
        buf = buf.slice(i + 1)
        try {
          const j = JSON.parse(line) as { step: string; state: string; message: string }
          if (j.step && j.state) {
            emit({ type: 'item', step: j.step, state: j.state, message: j.message })
            if (j.state === 'failed') {
              failed = true
              why ||= j.message
            }
            continue
          }
        } catch {
          // a command's own output
        }
        if (line.trim()) last = line.trim()
        log(`${line}\n`)
      }
    }, opts)
    if (r.code === 0 && !failed) return null
    return (why || last || 'it stopped without saying why').replace(/^(error|fatal):\s*/i, '').slice(0, 200)
  }

  protected async signIn(step: SignInStep, action: DoctorAction | null | undefined, emit: (l: SetupLine) => void, log: (t: string) => void) {
    const argv = action?.argv ?? { github: ['gh', 'auth', 'login', '--web', '-h', 'github.com', '-p', 'https'], codex: ['codex', 'login'], claude: ['claude', 'auth', 'login'], antigravity: ['agy', 'login'], gemini: ['gemini'] }[step]
    emit({ type: 'status', text: step === 'github' ? 'Copy the code, then sign in on GitHub.' : 'Your browser opens to sign in. Come back here when it says you are done.' })
    let seen = ''
    let shown: { url?: string; code?: string; asksCode?: boolean } = {}
    let opened = false
    let page: string | undefined
    const r = await this.exec(argv, (t) => {
      log(t)
      seen += t
      const l = parseLogin(seen, step)
      if (l.url !== shown.url || l.code !== shown.code || l.asksCode !== shown.asksCode) {
        shown = l
        emit({ type: 'login', ...l })
      }
      // gh waits for Enter before it polls; the app opens the page itself (GH_BROWSER does nothing), once the code
      // is on screen.
      if (step === 'github' && l.code && !opened) {
        opened = true
        setTimeout(() => {
          this.input(step, '')
          this.opts.openExternal(GITHUB_DEVICE)
        }, 1500)
      }
      // Google's tools print their page and wait for the code it shows (Gemini CLI: a new page after a wrong one).
      if (isGoogle(step) && l.url && l.url !== page) this.opts.openExternal((page = l.url))
      // Antigravity's needs no terminal, which would show the pasted code again in Details.
    }, { key: step, ...(step === 'antigravity' ? { asks: true, group: true } : { pty: true }), env: this.signInEnv(step) })
    // Flow's own Google sign-ins end on why, in a line for the person.
    if (r.code !== 0) return { ok: false, error: (isGoogle(step) && lastSaid(r.out)) || 'The sign-in did not finish; see Details, then try again.' }
    // The tool can end without the sign-in holding (its keyring, a second question it asked): checked here, the way
    // flow doctor checks it, so the step says why instead of coming back as if nothing happened.
    const status = await this.exec(isGoogle(step) ? await this.googleArgv(step, 'status') : SIGN_IN_STATUS[step])
    if (signedIn(step, status.code, status.out)) {
      // The checklist goes by flow doctor, which can still disagree (a run there refused before this sign-in, a
      // check that didn't answer in time): then the step says what doctor says, instead of coming back undone.
      const left = setupState(await this.probe(true)).steps.find((s) => s.id === step)?.items.find((d) => d.id?.startsWith('signin.') && !isGreen(d))
      if (!left) return { ok: true }
      log(`flow doctor: ${left.message}\n`)
      return { ok: false, error: `${accountName(step) ?? 'GitHub'} says you are signed in, but Flow's check still says: "${left.message}". See Details, then try again.` }
    }
    log(status.out)
    const said = isGoogle(step) ? null : lastSaid(status.out)
    return { ok: false, error: `${accountName(step) ?? 'GitHub'}'s sign-in ended, but it still says you are not signed in${said ? `: "${said}"` : ''}. See Details, then try again.` }
  }

  /** The sign-in's environment. gh's `--web` sign-in, with prompts on, waits for Enter before polling (sent once its
   * code is shown); GH_BROWSER keeps it from opening a browser, since the app opens the page itself. */
  protected signInEnv(step: SignInStep): Record<string, string> {
    return step === 'github' ? { GH_BROWSER: 'true', GH_PROMPT_DISABLED: '' } : {}
  }

  protected async until(check: () => Promise<boolean>, seconds: number, error: string) {
    const end = Date.now() + seconds * 1000
    const every = Number(process.env.FLOW_APP_SETUP_POLL_MS || 3000)
    while (Date.now() < end) {
      if (await check()) return { ok: true }
      await new Promise((ok) => setTimeout(ok, every))
    }
    return { ok: false, error }
  }

  stopAll() {
    for (const c of this.running.values()) this.end(c)
  }
}

/** The last line a command printed. */
const lastSaid = (out: string) => stripAnsi(out).split('\n').map((l) => l.trim()).filter(Boolean).pop()?.slice(0, 200)

/** The askpass helper's path (macOS's dialog, or the Linux desktop's): shipped beside the app, executable. */
export function askpassPath(appPath: string, resourcesPath: string, packaged: boolean, platform: string = process.platform): string {
  const name = platform === 'darwin' ? 'askpass.sh' : 'askpass-linux.sh'
  const p = packaged ? join(resourcesPath, name) : join(appPath, 'resources', name)
  try {
    if ((statSync(p).mode & 0o111) === 0) chmodSync(p, 0o755)
  } catch {
    // missing in a broken build; sudo then fails and says so
  }
  return p
}
