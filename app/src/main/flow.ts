// Running the flow CLI from an app started by Finder, which does not inherit the shell's PATH.
import { execFile, spawn } from 'node:child_process'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'

const run = promisify(execFile)

let shellEnv: NodeJS.ProcessEnv | null = null

/** The user's login-shell environment (PATH with Homebrew, nvm, ~/bin...), read once. FLOW_APP_INHERIT_ENV=1 keeps
 * the app's own environment instead: tests run flow on stand-ins first on PATH, which a login shell would reorder. */
export async function loginEnv(): Promise<NodeJS.ProcessEnv> {
  if (shellEnv) return shellEnv
  if (process.env.FLOW_APP_INHERIT_ENV === '1') return (shellEnv = { ...process.env })
  const shell = process.env.SHELL || '/bin/zsh'
  try {
    const { stdout } = await run(shell, ['-l', '-c', 'env -0'], { timeout: 10_000, maxBuffer: 4 * 1024 * 1024 })
    const env: NodeJS.ProcessEnv = {}
    for (const pair of stdout.split('\0')) {
      const i = pair.indexOf('=')
      if (i > 0) env[pair.slice(0, i)] = pair.slice(i + 1)
    }
    shellEnv = { ...process.env, ...env }
  } catch {
    shellEnv = { ...process.env }
  }
  return shellEnv
}

export interface RunResult {
  code: number
  stdout: string
  stderr: string
}

/** For `flow doctor`: the PATH a person runs flow from, with ~/bin first. install.sh links flow there, and the app
 * runs flow by its path, so a linked Flow counts as installed even before a shell has ~/bin on its PATH. */
export async function doctorEnv(): Promise<NodeJS.ProcessEnv> {
  const env = await loginEnv()
  return { FLOW_USER_PATH: [join(process.env.HOME || homedir(), 'bin'), env.PATH].filter(Boolean).join(':') }
}

/** Runs flow (`python3 <engine>/bin/flow`) to completion with the login environment, in `cwd`. */
export async function flowRun(flow: string, args: string[], cwd?: string, extraEnv: NodeJS.ProcessEnv = {}): Promise<RunResult> {
  const env = { ...(await loginEnv()), ...extraEnv }
  return new Promise((done) => {
    const child = spawn('python3', [flow, ...args], { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] })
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
