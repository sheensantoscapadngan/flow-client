// Running the flow CLI from an app started by Finder, which does not inherit the shell's PATH.
import { execFile, spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { findPython, pythonProblem } from './python'

const run = promisify(execFile)

let shellEnv: NodeJS.ProcessEnv | null = null

// Printed just before `env -0`, so whatever the shell's startup files print first (a banner, a warning) is skipped.
const ENV_MARKER = '__FLOW_ENV_START__'

/** The variables in `env -0` output that follows ENV_MARKER; null when the marker never came. */
export function parseShellEnv(stdout: string): NodeJS.ProcessEnv | null {
  const start = stdout.lastIndexOf(ENV_MARKER)
  if (start < 0) return null
  const env: NodeJS.ProcessEnv = {}
  for (const pair of stdout.slice(start + ENV_MARKER.length).split('\0')) {
    const i = pair.indexOf('=')
    if (i > 0) env[pair.slice(0, i)] = pair.slice(i + 1)
  }
  return env
}

async function readShellEnv(shell: string, flags: string): Promise<NodeJS.ProcessEnv | null> {
  // Startup files that update themselves (oh-my-zsh) would otherwise stop to ask, with nobody to answer.
  const env = { ...process.env, DISABLE_AUTO_UPDATE: 'true', DISABLE_UPDATE_PROMPT: 'true' }
  try {
    const { stdout } = await run(shell, [flags, `printf '%s' ${ENV_MARKER}; env -0`],
      { env, timeout: 10_000, maxBuffer: 4 * 1024 * 1024 })
    return parseShellEnv(stdout)
  } catch {
    return null
  }
}

/** The environment the user's terminal has (PATH with Homebrew, nvm, ~/bin...), read once. The shell runs as an
 * interactive login shell: nvm, fnm and Claude Code's installer put their PATH lines in ~/.zshrc, which a login shell
 * alone skips, so Node, npx and npm-installed tools like Codex looked missing. A login shell is the fallback when the
 * interactive one fails. FLOW_APP_INHERIT_ENV=1 keeps the app's own environment instead: tests run flow on stand-ins
 * first on PATH, which a login shell would reorder.
 *
 * The folders setup installs into come after it (installedBins), there or not: everything the app starts, Flow's service
 * included, then finds a tool installed while the app is open, with no restart. */
export async function loginEnv(): Promise<NodeJS.ProcessEnv> {
  if (shellEnv) return shellEnv
  if (process.env.FLOW_APP_INHERIT_ENV === '1') return (shellEnv = { ...process.env })
  const shell = process.env.SHELL || '/bin/zsh'
  const env = (await readShellEnv(shell, '-ilc')) ?? (await readShellEnv(shell, '-lc'))
  shellEnv = { ...process.env, ...(env ?? {}) }
  const path = (shellEnv.PATH ?? '').split(':').filter(Boolean)
  shellEnv.PATH = [...path, ...installedBins(shellEnv.HOME || homedir()).filter((d) => !path.includes(d))].join(':')
  return shellEnv
}

export interface RunResult {
  code: number
  stdout: string
  stderr: string
}

/** Where setup installs tools that a login shell may not have on PATH yet, added after the login PATH: Homebrew's
 * folders on a Mac, /usr/local/bin on Linux; on both ~/.local/bin (Claude Code's installer, and npm's tools where npm's
 * own folder takes none) and ~/bin (flow). */
export function installedBins(home: string, platform: string = process.platform): string[] {
  if (process.env.FLOW_APP_INHERIT_ENV === '1') return [join(home, 'bin')]
  return [...(platform === 'darwin' ? ['/opt/homebrew/bin'] : []), '/usr/local/bin', join(home, '.local', 'bin'), join(home, 'bin')]
}

/** For `flow doctor`: the PATH a person runs flow from, with ~/bin first. install.sh links flow there, and the app
 * runs flow by its path, so a linked Flow counts as installed even before a shell has ~/bin on its PATH. */
export async function doctorEnv(): Promise<NodeJS.ProcessEnv> {
  const env = await loginEnv()
  return { FLOW_USER_PATH: [join(process.env.HOME || homedir(), 'bin'), env.PATH].filter(Boolean).join(':') }
}

/** What follows the Python that runs `flow` (an engine's bin/flow): the engine's lib/flowboot.py and bin/flow, so
 * flow starts from its compiled code in the cache instead of compiling bin/flow again (bin/flow FLOW_CMD); bin/flow
 * alone for an engine without the launcher (an older checkout, a test's stand-in). */
export function flowArgs(flow: string): string[] {
  const boot = join(flow, '..', '..', 'lib', 'flowboot.py')
  return existsSync(boot) ? [boot, flow] : [flow]
}

/** Runs flow (`<python> <engine>/lib/flowboot.py <engine>/bin/flow`: flowArgs, with a Python new enough for it:
 * python.ts) to completion with the login environment, in `cwd`. With none new enough, it fails at once with why, in
 * one line. */
export async function flowRun(flow: string, args: string[], cwd?: string, extraEnv: NodeJS.ProcessEnv = {}): Promise<RunResult> {
  // No terminal reminders (`run flow sync push`, `run flow update`): they are commands for a terminal, and the app
  // showed one in place of why a command failed. `flow home start` passes this on to what the service runs.
  const env = { ...(await loginEnv()), FLOW_NO_UPDATE_NOTICE: '1', ...extraEnv }
  const py = await findPython(env)
  if (!py.python) return { code: 1, stdout: '', stderr: pythonProblem(py.tried) }
  const python = py.python
  return new Promise((done) => {
    const child = spawn(python, [...flowArgs(flow), ...args], { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (d) => (stdout += d))
    child.stderr.on('data', (d) => (stderr += d))
    child.on('error', (e) => done({ code: -1, stdout, stderr: stderr + String(e) }))
    child.on('close', (code) => done({ code: code ?? -1, stdout, stderr }))
  })
}

export function checkoutOf(flow: string): string {
  return join(flow, '..', '..')
}
