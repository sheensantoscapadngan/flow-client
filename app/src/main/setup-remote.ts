// Setting up another machine (design.md section 13) from the same checklist as This Mac (section 9): the runner is
// This Mac's SetupRunner with every command sent over SSH, on flow's shared connection (~/.ssh/flow-cm-%C). A bare
// machine first gets its system packages and Flow (this app's version, put there by the app's engine with `flow
// machine update`, which also adds it to the list and sends your settings), then whatever its own `flow doctor`
// says is missing, step by step, exactly as on This Mac.
//
// Sign-ins run there in a terminal of their own (ssh -tt): GitHub's one-time code, Claude's and Codex's pages are
// shown here, and the person signs in in their browser. Installs that need root ask for the sudo password once; it
// stays in this process's memory until the setup closes, reaches the machine on the SSH session's stdin, and sudo
// reads it through an askpass helper made for that one command, from a file only its owner can read in a folder only
// its owner can open, both removed when the command ends. The command itself and what it runs (installers, their
// scripts) never see it in their environment; it is never logged, put on a command line, or written on this Mac.
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, hostname, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { ipcMain, type WebContents } from 'electron'
import { packageWords, setupState, stripAnsi, type GoogleTool, type RemoteFacts, type SetupLine, type SetupProbe, type SetupRunId, type SetupState, type SetupStepId, type SignInStep } from '../shared/setup'
import type { DoctorItem, StreamLine } from '../shared/types'
import { SetupRunner, toolsArgs, type ExecOpts, type SetupInput } from './setup'
import { linkArgs } from './link'
import { flowKeyPath, hostArgs, lastLine, shellQuote, sshSaid, sshSaidTo } from './ssh'

/** What a non-login SSH session leaves off PATH: flow's ~/bin, Claude Code's ~/.local/bin, and Homebrew's on a Mac.
 * (Tests keep only their stand-ins: FLOW_APP_INHERIT_ENV, as setup.ts does.) */
const remotePath = () => process.env.FLOW_APP_INHERIT_ENV === '1'
  ? 'PATH="$HOME/bin:$HOME/.local/bin:$PATH"; export PATH; '
  : 'PATH="$HOME/bin:$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"; export PATH; '

const SCRIPT = '~/.cache/flow/setup-machine.sh'
const SEP = '@@flow-setup@@'

/** One argument for the remote shell: `~/x` stays the home folder there, anything else is quoted as it is. */
function arg(a: string): string {
  return a.startsWith('~/') ? `"$HOME"/${shellQuote(a.slice(2))}` : shellQuote(a)
}

/**
 * The one string ssh runs there: the command with flow on PATH and `env` exported. With `sudo`, the first line of
 * stdin is the password: written by the shell's own printf (no command line) to a 0600 file in a 0700 temp folder,
 * which a throwaway askpass helper prints for sudo -A, and never exported, so the command and the installers it runs
 * don't get it in their environment; the folder goes when the command ends. Pure, for the tests.
 */
export function remoteCommand(argv: string[], env: Record<string, string | undefined> = {}, opts: { sudo?: boolean } = {}): string {
  const exports = Object.entries(env).map(([k, v]) => (v === undefined || v === '' ? `unset ${k}; ` : `${k}=${shellQuote(v)}; export ${k}; `)).join('')
  const command = argv.map(arg).join(' ')
  const body = opts.sudo
    ? [
        'unset flow_pw; IFS= read -r flow_pw || exit 1',
        'flow_umask=$(umask); umask 077',
        'd=$(mktemp -d) || exit 1',
        `trap 'rm -rf "$d"' EXIT HUP INT TERM`,
        `printf '%s\\n' "$flow_pw" > "$d/password"; unset flow_pw`,
        `printf '#!/bin/sh\\nexec cat "%s/password"\\n' "$d" > "$d/askpass"`,
        'chmod 700 "$d/askpass"; umask "$flow_umask"',
        'SUDO_ASKPASS="$d/askpass"; export SUDO_ASKPASS',
        `${command} </dev/null`
      ].join('\n')
    : `exec ${command}`
  return `sh -c ${shellQuote(remotePath() + exports + body)}`
}

/** What one probe call prints there, read back into facts: setup-machine.sh's system and packages lines, uname,
 * sudo, Flow's version, the settings folder, and (when Flow is there) its doctor. Pure, for the tests. */
export function readProbe(host: string, out: string, ourCommit: string | null): { facts: Omit<RemoteFacts, 'hasPassword'>; doctor: DoctorItem[] | null; doctorError: string | null } {
  const [setup = '', uname = '', sudo = '', version = '', settings = '', clt = '', doctor = ''] = out.split(SEP).map((s) => s.trim())
  const lines = setup.split('\n').flatMap((l) => {
    try {
      const j = JSON.parse(l) as { step?: string; state?: string; message?: string }
      return j.step ? [j] : []
    } catch {
      return []
    }
  })
  const os: RemoteFacts['os'] = uname.split('\n')[0] === 'Darwin' ? 'mac' : 'linux'
  const system = lines.find((l) => l.step === 'system')
  const packages = lines.find((l) => l.step === 'packages')
  let flow: RemoteFacts['flow'] = 'missing'
  if (version && version !== 'missing') {
    let theirs: string | null = null
    let known = true
    try {
      theirs = (JSON.parse(version.split('\n').pop() ?? '') as { commit?: string }).commit ?? null
    } catch {
      // An older flow without version --json, or one that doesn't run: it is there, and not this app's.
      known = false
    }
    flow = !known || (theirs && ourCommit && theirs !== ourCommit) ? 'other' : 'same'
  }
  const items = flow === 'missing' ? null : doctorJson(doctor)
  const doctorError = flow === 'missing' || items ? null : lastLine(stripAnsi(doctor)) ?? 'it printed nothing'
  return {
    facts: {
      host, os,
      system: system?.state === 'ok' ? system.message ?? null : null,
      unsupported: system?.state === 'failed' ? system.message ?? 'Flow cannot set up this system.' : !system && os === 'linux' ? 'Flow could not tell what system this is.' : null,
      // On a Mac the system's part is the Command Line Tools.
      packages: os === 'mac' ? (clt === 'clt' ? null : 'the Command Line Tools') : packages?.state === 'add' ? packages.message ?? 'some' : null,
      flow,
      settings: settings === 'settings',
      sudo: (['root', 'nopass', 'password', 'none'] as const).find((s) => s === sudo) ?? 'none'
    },
    doctor: items,
    doctorError
  }
}

/** Doctor's JSON array from what it printed with its stderr (2>&1): a warning before or after it is not part of it.
 * Its array starts a line of its own; the first such line that parses, to the end or to its last `]` line, is it. */
export function doctorJson(text: string): DoctorItem[] | null {
  const end = text.lastIndexOf('\n]')
  for (const m of text.matchAll(/^\[/gm)) {
    for (const body of [text.slice(m.index), end > m.index ? text.slice(m.index, end + 2) : null]) {
      if (body === null) continue
      try {
        const parsed = JSON.parse(body)
        if (Array.isArray(parsed)) return parsed
      } catch {
        // not this one
      }
    }
  }
  return null
}

/** This Mac's private folder has settings to send (its config.json). */
function localSettings(): boolean {
  return existsSync(join(process.env.FLOW_CONFIG_DIR || join(process.env.HOME || homedir(), '.config', 'flow'), 'config.json'))
}

export interface RemoteOpts {
  askpass: string
  engine: () => { root: string | null; error: string | null }
  /** The commit of the Flow this app runs, which the machine should run too. */
  engineCommit: () => string | null
  openExternal: (url: string) => void
  /** Flow is on a machine now: it joins the list the app shows (the demo's; flow's own has it already). */
  added?: (host: string) => Promise<void>
}

export class RemoteSetup extends SetupRunner {
  /** The sudo password, while this setup is open. */
  private password: string | null = null
  private facts: RemoteFacts | null = null
  /** Whether this machine is on This Mac's list yet, from this setup. */
  private listed = false

  constructor(readonly host: string, private remote: RemoteOpts) {
    super(remote)
  }

  private sshArgs(tty: boolean): string[] {
    const control = process.env.FLOW_APP_SSH_CONTROL || join(process.env.HOME || homedir(), '.ssh', 'flow-cm-%C')
    try {
      mkdirSync(join(control, '..'), { recursive: true, mode: 0o700 })
    } catch {
      // ssh says what is wrong with it
    }
    return ['-o', 'ControlMaster=auto', '-o', `ControlPath=${control}`, '-o', 'ControlPersist=120', '-o', 'BatchMode=yes',
      '-o', 'ConnectTimeout=15', ...hostArgs(this.host), ...(tty ? ['-tt'] : []), this.host]
  }

  /** Every step's command goes over SSH; a password held for this setup goes with each one that neither is a terminal nor
   * takes something on its stdin itself. */
  protected override async exec(argv: string[], onText?: (t: string) => void, opts: ExecOpts = {}) {
    const env = { NONINTERACTIVE: '1', GH_PROMPT_DISABLED: '1', ...(opts.env as Record<string, string | undefined>) }
    const sudo = Boolean(this.password) && !opts.pty && !opts.asks && opts.input === undefined
    const command = remoteCommand(argv, env, { sudo })
    return this.ssh(command, onText, { key: opts.key, tty: opts.pty, input: sudo ? `${this.password}\n` : opts.input })
  }

  /** gh with its prompts on asks the terminal for its colours and cursor, then whether to set git up, before showing
   * its code; nothing answers over ssh, so on a Linux machine (no git credential helper) it waited there for good.
   * Without prompts it shows the code at once and waits for the browser; Enter, sent anyway, does nothing. */
  protected override signInEnv(step: SignInStep): Record<string, string> {
    return step === 'github' ? { GH_BROWSER: 'true', GH_PROMPT_DISABLED: '1' } : {}
  }

  /** The Flow there runs it, with the Python that runs that Flow. */
  protected override async googleArgv(tool: GoogleTool, what: 'status' | 'key' | 'google'): Promise<string[]> {
    return ['/usr/bin/python3', '~/flow/lib/flowsignin.py', tool, what]
  }

  private async ssh(command: string, onText?: (t: string) => void, o: { key?: string; tty?: boolean; input?: string } = {}) {
    return super.exec(['ssh', ...this.sshArgs(Boolean(o.tty)), command], onText, { key: o.key, input: o.input, env: {} })
  }

  /** What a failed call of this.ssh said. Those calls share a connection that persists, where ssh hides remote
   * access's own line: when ssh itself failed (255) without it, remote access is asked why (ssh.ts linkWhy). */
  private async said(r: { code: number; out: string }): Promise<string | null> {
    return r.code === 255 ? sshSaidTo(this.host, r.out, await this.env()) : sshSaid(r.out)
  }

  /** A command on this Mac (the app's own engine putting Flow there). */
  private local(argv: string[], onText?: (t: string) => void) {
    return super.exec(argv, onText)
  }

  override async probe(): Promise<SetupProbe> {
    // setup-machine.sh goes first, from the Flow this app runs: it says what the system is before Flow is there.
    const { root, error } = this.remote.engine()
    if (!root) throw new Error(error ?? 'This copy of the app has no Flow in it.')
    const put = await this.ssh(`sh -c ${shellQuote(`mkdir -p ~/.cache/flow && cat > ${SCRIPT}`)}`, undefined, {
      input: readFileSync(join(root, 'scripts', 'setup-machine.sh'), 'utf8')
    })
    if (put.code !== 0) {
      const said = sshSaid(put.out) ?? `ssh exited with ${put.code}`
      // It answered, but doesn't know this Mac yet: a password once, or (when it takes only keys) Flow's key added there.
      const denied = /permission denied \(([^)]*)\)/i.exec(said)
      if (denied) throw new LoginNeeded(this.host, /password|keyboard-interactive/.test(denied[1]) ? 'password' : 'key', said)
      throw new Error(`Couldn't reach ${this.host} over SSH: ${(await this.said(put)) ?? said}`)
    }
    const script = [
      `sh ${SCRIPT} --only system --only packages --dry-run --json 2>/dev/null`,
      `echo ${SEP}; uname -s`,
      `echo ${SEP}; if [ "$(id -u)" = 0 ]; then echo root; elif ! command -v sudo >/dev/null 2>&1; then echo none; elif sudo -n true 2>/dev/null; then echo nopass; else echo password; fi`,
      `echo ${SEP}; if [ -x ~/flow/bin/flow ]; then FLOW_NO_UPDATE_NOTICE=1 ~/flow/bin/flow version --json 2>/dev/null || echo unknown; else echo missing; fi`,
      `echo ${SEP}; [ -f ~/.config/flow/config.json ] && echo settings`,
      `echo ${SEP}; xcode-select -p >/dev/null 2>&1 && echo clt`,
      `echo ${SEP}; [ -x ~/flow/bin/flow ] && FLOW_NO_UPDATE_NOTICE=1 ~/flow/bin/flow doctor --json --offline 2>&1`,
      'true'
    ].join('\n')
    const r = await this.ssh(`sh -c ${shellQuote(remotePath() + script)}`)
    if (r.code === 255) throw new Error(`Couldn't reach ${this.host} over SSH: ${(await this.said(r)) ?? 'the connection dropped'}`)
    const { facts, doctor, doctorError } = readProbe(this.host, r.out, this.remote.engineCommit())
    // Settings there count as sent when This Mac has none to send (it runs on Flow's defaults too).
    this.facts = { ...facts, settings: facts.settings || !localSettings(), hasPassword: Boolean(this.password) }
    // A machine set up before, added here: it joins the list now, as one Set up puts Flow on does.
    if (facts.flow !== 'missing' && !this.listed) await this.remember(root)
    this.last = {
      clt: !facts.packages, engine: facts.flow === 'missing' ? null : '~/flow', engineError: null, terminalCheckout: null,
      doctor, doctorError, brew: true, containerApp: null, remote: this.facts
    }
    return this.last
  }

  override async state(): Promise<SetupState> {
    return setupState(await this.probe(), false)
  }

  /**
   * Signs in to the machine once with its password, to put Flow's own key there (made on this Mac the first time), so
   * no step asks again. The password goes to ssh through a throwaway askpass, never on a command line; when the same
   * password is the one sudo takes there, it is kept for this setup as that too.
   */
  async login(password: string): Promise<SetupState> {
    const pub = await this.ensureKey()
    const add = `umask 077; mkdir -p ~/.ssh && touch ~/.ssh/authorized_keys && { grep -qxF ${shellQuote(pub)} ~/.ssh/authorized_keys || printf '%s\\n' ${shellQuote(pub)} >> ~/.ssh/authorized_keys; }`
    const dir = mkdtempSync(join(tmpdir(), 'flow-login-'))
    const askpass = join(dir, 'askpass')
    writeFileSync(askpass, '#!/bin/sh\nprintf \'%s\\n\' "$FLOW_SSH_PASSWORD"\n')
    chmodSync(askpass, 0o700)
    let r: { code: number; out: string }
    try {
      r = await super.exec(['ssh', '-o', 'ControlMaster=no', '-o', 'ControlPath=none', '-o', 'StrictHostKeyChecking=accept-new',
        '-o', 'PubkeyAuthentication=no', '-o', 'PreferredAuthentications=keyboard-interactive,password', '-o', 'NumberOfPasswordPrompts=1',
        '-o', 'ConnectTimeout=15', ...linkArgs(this.host), this.host, `sh -c ${shellQuote(add)}`], undefined,
      { env: { SSH_ASKPASS: askpass, SSH_ASKPASS_REQUIRE: 'force', DISPLAY: process.env.DISPLAY || ':0', FLOW_SSH_PASSWORD: password } })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
    if (r.code !== 0) {
      const said = sshSaid(r.out) ?? ''
      if (/permission denied/i.test(said)) throw new LoginNeeded(this.host, 'password', said, `That password didn't work on ${this.host}.`)
      throw new Error(`Couldn't reach ${this.host} over SSH: ${said || 'the connection dropped'}`)
    }
    const p = await this.probe()
    // Often the same password installs as root there: then the steps that need it don't ask.
    if (p.remote?.sudo === 'password' && !this.password) await this.takePassword(password)
    return setupState(this.last!, false)
  }

  /** Flow's key on this Mac, made the first time; its public half, for a machine's authorized_keys. */
  async ensureKey(): Promise<string> {
    const key = flowKeyPath()
    if (!existsSync(key)) {
      mkdirSync(dirname(key), { recursive: true, mode: 0o700 })
      const g = await this.local(['ssh-keygen', '-q', '-t', 'ed25519', '-N', '', '-C', `flow@${hostname().replace(/\.local$/, '')}`, '-f', key])
      if (g.code !== 0) throw new Error(`Couldn't make Flow's key on this Mac: ${lastLine(g.out) ?? 'ssh-keygen stopped'}`)
    }
    return readFileSync(`${key}.pub`, 'utf8').trim()
  }

  /** Your name and email on This Mac, which the machine's commits should carry too; else its GitHub account's. */
  override async identityDefaults(): Promise<{ name: string; email: string }> {
    const git = async (k: string) => (await this.local(['git', 'config', '--global', k])).out.trim()
    const name = await git('user.name')
    const email = await git('user.email')
    if (name && email) return { name, email }
    const gh = await this.exec(['gh', 'api', 'user', '--jq', '[.name // .login, .email // ""] | @tsv'])
    const [n = '', e = ''] = gh.code === 0 ? gh.out.trim().split('\t') : []
    return { name: name || n, email: email || e }
  }

  /** Checks the sudo password there before keeping it: sudo -k forgets any earlier one, so this one is really asked. */
  private async takePassword(password: string): Promise<string | null> {
    const r = await this.ssh(remoteCommand(['sudo', '-k', '-A', 'true'], {}, { sudo: true }), undefined, { input: `${password}\n` })
    if (r.code === 255) return `Couldn't reach ${this.host} over SSH.`
    if (r.code !== 0) return `That password didn't work on ${this.host}.`
    this.password = password
    if (this.facts) this.facts.hasPassword = true
    return null
  }

  override async run(step: SetupRunId, input: SetupInput & { password?: string }, emit: (l: SetupLine) => void): Promise<{ ok: boolean; error?: string }> {
    const log = (t: string) => {
      const text = stripAnsi(t)
      if (text.trim()) emit({ type: 'log', text })
    }
    const status = (text: string) => emit({ type: 'status', text })
    if (typeof input.password === 'string' && input.password) {
      status(`Checking the password on ${this.host}…`)
      const why = await this.takePassword(input.password)
      if (why) return { ok: false, error: why }
    }
    const p = this.last ?? (await this.probe())
    const r = p.remote!
    const st = setupState(p, false).steps.find((s) => s.id === step)
    if (st?.password && !this.password) return { ok: false, error: `Flow needs your password on ${this.host} for this step.` }
    const items = st?.items ?? []
    const todo = items.filter((d) => d.level !== 'ok')
    switch (step) {
      case 'clt': {
        if (r.os === 'mac') {
          // No one at that Mac's screen: Software Update installs the Command Line Tools without its dialog.
          status('Installing the Command Line Tools…')
          const res = await this.exec(['sh', '-c', CLT_HEADLESS], log)
          return res.code === 0 ? { ok: true } : { ok: false, error: `Couldn't install the Command Line Tools on ${this.host}: ${lastLine(res.out) ?? 'see Details'}` }
        }
        status(`Installing ${r.packages ? packageWords(r.packages) : 'the system packages'}…`)
        const why = await this.install(['sh', SCRIPT, '--only', 'packages', '--json'], emit, log)
        return why ? { ok: false, error: `Couldn't install the system packages: ${why}` } : { ok: true }
      }
      case 'flow':
        return this.putFlow(r, emit, log)
      case 'agents': {
        const args = toolsArgs(input.tools)
        if (!args) return { ok: false, error: 'Choose at least one AI tool.' }
        // By its own first line (/usr/bin/python3), as the probe's doctor and version run it there.
        const res = await this.exec(['~/flow/bin/flow', ...args], log)
        return res.code === 0 ? { ok: true } : { ok: false, error: `Couldn't save your AI tools on ${this.host}; see Details.` }
      }
      case 'antigravity':
      case 'gemini':
        return this.signInGoogle(step, input, emit, log)
      case 'tools':
        return this.installAll(todo, emit, log)
      case 'containers': {
        let res = await this.installAll(todo, emit, log)
        if (!res.ok) return res
        // Docker just arrived: its doctor now names what starts it (the service, the docker group).
        const next = setupState(await this.probe(), false).steps.find((s) => s.id === 'containers')!
        res = await this.installAll(next.items.filter((d) => d.level !== 'ok' && d.id !== 'tool.docker'), emit, log)
        if (!res.ok) return res
        // Joining the docker group takes effect at the next login: the next command logs in afresh.
        await this.local(['ssh', '-o', `ControlPath=${process.env.FLOW_APP_SSH_CONTROL || join(process.env.HOME || homedir(), '.ssh', 'flow-cm-%C')}`, '-O', 'exit', ...linkArgs(this.host), this.host])
        status('Waiting for Docker to answer…')
        return this.until(async () => (await this.exec(['docker', 'info'])).code === 0, 90, `Docker is installed on ${this.host} but doesn't answer yet. Give it a minute, then check again.`)
      }
      case 'github':
      case 'codex':
      case 'claude': {
        // Codex's own sign-in waits for a browser on that machine; its device sign-in works from any browser.
        const action = todo[0]?.action
        const argv = step === 'codex' ? ['codex', 'login', '--device-auth'] : action?.argv
        const res = await this.signIn(step, argv ? { kind: 'signin', step, argv } : action, emit, log)
        // Without its prompts gh doesn't set git up to push with this account: done here, as its prompt would have.
        if (res.ok && step === 'github') await this.exec(['gh', 'auth', 'setup-git'], log)
        return res
      }
      case 'identity': {
        const name = input.name?.trim()
        const email = input.email?.trim()
        if (!name || !email || !/^[^\s@]+@[^\s@]+$/.test(email)) return { ok: false, error: 'A name and an email address, please.' }
        for (const [k, v] of [['user.name', name], ['user.email', email]]) {
          const res = await this.exec(['git', 'config', '--global', k, v], log)
          if (res.code !== 0) return { ok: false, error: `git config ${k} failed on ${this.host}; see Details.` }
        }
        return { ok: true }
      }
      case 'rest': {
        const d = items.find((x) => x.id === input.item)
        if (d?.id === 'settings.folder') return this.sendSettings(emit, log)
        if (!d?.action) return { ok: false, error: 'Nothing to run for that.' }
        return this.fix(d, d.action, p, emit, log)
      }
      default:
        return { ok: false, error: 'Nothing to run for that.' }
    }
  }

  /** Flow there, on this app's version (`flow machine update`, which also adds the machine to the list), then your
   * settings when it has none yet. */
  private async putFlow(r: RemoteFacts, emit: (l: SetupLine) => void, log: (t: string) => void): Promise<{ ok: boolean; error?: string }> {
    const { root } = this.remote.engine()
    if (!root) return { ok: false, error: 'This copy of the app has no Flow in it.' }
    if (r.flow !== 'same') {
      emit({ type: 'status', text: `Putting Flow on ${this.host}…` })
      let error: string | null = null
      let ended = false
      let buf = ''
      const res = await this.local(await this.flowArgv(root, ['machine', 'update', this.host, '--json']), (t) => {
        buf += t
        let i: number
        while ((i = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, i)
          buf = buf.slice(i + 1)
          try {
            const j = JSON.parse(line) as { event?: string; text?: string; ok?: boolean; error?: string }
            if (j.event === 'output' && j.text) log(`${j.text}\n`)
            if (j.event === 'machine_updated') ((ended = true), (error = j.ok ? null : j.error ?? 'it did not finish'))
            continue
          } catch {
            // flow's own words
          }
          log(`${line}\n`)
        }
      })
      if (error || !ended || res.code !== 0) return { ok: false, error: `Couldn't put Flow on ${this.host}: ${error ?? lastLine(res.out) ?? 'it stopped'}` }
      this.listed = true
      await this.remote.added?.(this.host).catch(() => {})
    } else {
      // The same Flow, but its links (the terminal's flow, the skills) are not all there.
      emit({ type: 'status', text: `Linking Flow on ${this.host}…` })
      const res = await this.exec(['sh', '~/flow/install.sh'], log)
      if (res.code !== 0) return { ok: false, error: `Couldn't link Flow on ${this.host}; see Details.` }
    }
    return r.settings ? { ok: true } : this.sendSettings(emit, log)
  }

  /** The machine on This Mac's list (`flow machines remember`); the list is checked again when the setup closes. */
  private async remember(root: string) {
    this.listed = true
    await this.local(await this.flowArgv(root, ['machines', 'remember', this.host, '--json']))
    await this.remote.added?.(this.host).catch(() => {})
  }

  /** Your private folder from This Mac, with each stack's env file and baseline (`flow sync push <host> --data`). */
  private async sendSettings(emit: (l: SetupLine) => void, log: (t: string) => void): Promise<{ ok: boolean; error?: string }> {
    const { root } = this.remote.engine()
    // Nothing here to send: it runs on Flow's defaults, as This Mac does.
    if (!localSettings()) return { ok: true }
    if (!root) return { ok: false, error: 'This copy of the app has no Flow in it.' }
    emit({ type: 'status', text: `Sending your settings to ${this.host}…` })
    const res = await this.local(await this.flowArgv(root, ['sync', 'push', this.host, '--yes', '--data']), log)
    return res.code === 0 ? { ok: true } : { ok: false, error: `Couldn't send your settings to ${this.host}: ${lastLine(res.out) ?? 'see Details'}` }
  }

  /** The setup closed: the password goes, and anything still running stops. */
  close() {
    this.password = null
    this.stopAll()
  }
}

/** The Command Line Tools on a Mac nobody is in front of, as Homebrew's installer does it: the marker file makes
 * Software Update list them, and the newest is installed as root. */
const CLT_HEADLESS = [
  'marker=/tmp/.com.apple.dt.CommandLineTools.installondemand.in-progress',
  'touch "$marker"',
  'label=$(softwareupdate -l 2>/dev/null | sed -n \'s/^[* ]*Label: //p\' | grep "Command Line Tools" | sort -V | tail -n 1)',
  'if [ -z "$label" ]; then rm -f "$marker"; echo "Software Update has no Command Line Tools to install"; exit 1; fi',
  'echo "Installing $label"',
  'sudo -A softwareupdate -i "$label"; rc=$?',
  'rm -f "$marker"',
  'exit $rc'
].join('\n')

/** The machine answered but doesn't take this Mac yet: `password` (it takes one) or `key` (only keys). */
export class LoginNeeded extends Error {
  constructor(readonly host: string, readonly kind: 'password' | 'key', readonly said: string, message?: string) {
    super(message ?? `${host} doesn't know this Mac yet.`)
  }
}

type Streamed = (sender: WebContents, id: string, run: (onLine: (l: StreamLine) => void) => Promise<Record<string, unknown>>) => Promise<Record<string, unknown>>

const HOST = /^(?!-)[A-Za-z0-9_.@:[\]-]{1,200}$/

/**
 * The IPC for another machine's setup: its checklist (`machine-setup-state`), a step with its output, text for a
 * sign-in's terminal, Start over, the identity form's defaults, and close (which forgets the password). With demo data
 * the machines are not real, so nothing connects, except in tests with a stand-in ssh (FLOW_APP_SSH_CONTROL).
 */
export function registerRemoteSetupIpc(streamed: Streamed, opts: RemoteOpts & { demo: () => boolean; logStep?: (host: string, step: string, ok: boolean, error?: string) => void }) {
  const runners = new Map<string, RemoteSetup>()
  const runner = (host: unknown): RemoteSetup => {
    const h = String(host ?? '').trim()
    if (!HOST.test(h)) throw new Error('Enter a host name as you use it with ssh, like inference-2 or you@10.0.0.5.')
    if (opts.demo() && !process.env.FLOW_APP_SSH_CONTROL) throw new Error("These are demo machines, so Flow doesn't connect to them.")
    let r = runners.get(h)
    if (!r) runners.set(h, (r = new RemoteSetup(h, opts)))
    return r
  }
  const result = async <T>(f: () => Promise<T>) => {
    try {
      return { ok: true, value: await f() }
    } catch (e) {
      // Signing in there comes first: the dialog asks for the password, or shows Flow's key to add.
      if (e instanceof LoginNeeded) {
        const key = e.kind === 'key' ? await runners.get(e.host)?.ensureKey().catch(() => null) : null
        return { ok: false, error: e.message, login: { kind: e.kind, key, details: e.said } }
      }
      return { ok: false, error: String((e as Error)?.message ?? e) }
    }
  }
  ipcMain.handle('machine-setup-state', (_e, host: unknown) => result(() => runner(host).state()))
  ipcMain.handle('machine-setup-login', (_e, host: unknown, password: unknown) => result(() => runner(host).login(String(password ?? ''))))
  ipcMain.handle('machine-setup-run', (e, id: string, host: unknown, step: SetupStepId, input: unknown) =>
    streamed(e.sender, id, async (onLine) => {
      const r = await runner(host).run(step, (input ?? {}) as SetupInput, onLine as unknown as (l: SetupLine) => void)
      opts.logStep?.(String(host), step, r.ok, r.error)
      if (!r.ok) throw new Error(r.error ?? 'That step did not finish.')
      return {}
    }))
  ipcMain.handle('machine-setup-input', (_e, host: unknown, step: string, text: string) => runners.get(String(host))?.input(step, text) ?? false)
  ipcMain.handle('machine-setup-stop', (_e, host: unknown, step: string) => runners.get(String(host))?.stop(step) ?? false)
  ipcMain.handle('machine-setup-identity', async (_e, host: unknown) => runner(host).identityDefaults())
  ipcMain.handle('machine-setup-close', (_e, host: unknown) => {
    runners.get(String(host))?.close()
    runners.delete(String(host))
  })
  return { stopAll: () => runners.forEach((r) => r.close()), open: (host: string) => runners.has(host) }
}
