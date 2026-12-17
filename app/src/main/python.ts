// Which Python runs flow. The app starts flow as `<python> <engine>/bin/flow`, so the script's own first line does not
// choose it: a version manager's older python3 first on the login PATH would run it, and flow does not run on one
// older than MIN_PYTHON (bin/flow refuses it in one line). The app looks for one new enough instead, and says plainly
// when there is none (design.md section 9). Flow itself runs what it starts with the same Python (sys.executable).
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import type { DoctorItem } from '../shared/types'

/** The oldest Python flow runs on: bin/flow's MIN_PYTHON. */
export const MIN_PYTHON: readonly [number, number] = [3, 8]
const NEED = `Python ${MIN_PYTHON[0]}.${MIN_PYTHON[1]} or newer`

/** What was tried: the command, and its version (null when it is not there or did not answer). */
export interface PythonTry {
  cmd: string
  version: string | null
}

/** The Python to run flow with, or null with what was tried when none is new enough. */
export interface PythonChoice {
  python: string | null
  tried: PythonTry[]
}

/** In order: the python3 the person's shell finds, the system's, then versioned names newest first. A Mac's
 * /usr/bin/python3 is only tried with the Command Line Tools there: before them it pops up Apple's installer. */
export function pythonCandidates(platform: string = process.platform, hasSystem: () => boolean = systemPython): string[] {
  const versioned: string[] = []
  for (let minor = 14; minor >= MIN_PYTHON[1]; minor--) versioned.push(`python3.${minor}`)
  const system = platform !== 'darwin' || hasSystem() ? ['/usr/bin/python3'] : []
  return ['python3', ...system, ...versioned]
}

function systemPython(): boolean {
  return existsSync('/Library/Developer/CommandLineTools/usr/bin/python3') || existsSync('/Applications/Xcode.app')
}

/** "3.9.6" from what the probe prints; null for anything else. */
export function parseVersion(out: string): [number, number, number] | null {
  const m = /^(\d+)\.(\d+)\.(\d+)\s*$/.exec(out.trim())
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null
}

export function newEnough(version: string | null): boolean {
  const v = version ? parseVersion(version) : null
  return Boolean(v && (v[0] > MIN_PYTHON[0] || (v[0] === MIN_PYTHON[0] && v[1] >= MIN_PYTHON[1])))
}

const PROBE = "import sys; print('%d.%d.%d' % sys.version_info[:3])"

function probe(cmd: string, env: NodeJS.ProcessEnv): Promise<PythonTry> {
  return new Promise((done) =>
    execFile(cmd, ['-c', PROBE], { env, timeout: 10_000 }, (err, stdout) =>
      done({ cmd, version: !err && parseVersion(String(stdout)) ? String(stdout).trim() : null })))
}

/** Tries each candidate in turn until one is new enough. `ask` runs one (a stand-in in tests). */
export async function choosePython(candidates: string[], ask: (cmd: string) => Promise<PythonTry>): Promise<PythonChoice> {
  const tried: PythonTry[] = []
  for (const cmd of candidates) {
    const t = await ask(cmd)
    tried.push(t)
    if (newEnough(t.version)) return { python: cmd, tried }
  }
  return { python: null, tried }
}

/** Why flow cannot run here, in one line: the newest Python found, which one it is, and what flow needs. */
export function pythonProblem(tried: PythonTry[]): string {
  const best = newest(tried)
  return best
    ? `Flow needs ${NEED}, and the newest Python here is Python ${best.version} (${best.cmd}). Install a newer Python, then check again.`
    : `Flow needs ${NEED}, and there is no python3 here. Install Python, then check again.`
}

function newest(tried: PythonTry[]): PythonTry | null {
  const key = (v: string | null) => (parseVersion(v ?? '') ?? [0, 0, 0]).reduce((n, x) => n * 1000 + x, 0)
  return tried.filter((t) => t.version).sort((a, b) => key(b.version) - key(a.version))[0] ?? null
}

/** Doctor's check for it, in the shape bin/flow gives when it refuses an older Python (`doctor --json`), so This
 * Mac's page and setup show it as the Python row (shared/checks.ts). */
export function pythonItem(tried: PythonTry[]): DoctorItem {
  const best = newest(tried)
  return {
    level: 'fail', area: 'tools', id: 'tool.python3', required: true, fix: `Install ${NEED}.`, action: null,
    message: best ? `Python ${best.version} runs flow, and flow needs ${NEED}` : 'python3 is not installed (runs flow)'
  }
}

// Per PATH. A Python found is kept; none found is asked again next time (one may have been installed since).
const found = new Map<string, string>()

/** The Python to run flow with on this PATH. */
export async function findPython(env: NodeJS.ProcessEnv): Promise<PythonChoice> {
  const key = env.PATH ?? ''
  const known = found.get(key)
  if (known) return { python: known, tried: [] }
  const choice = await choosePython(pythonCandidates(), (cmd) => probe(cmd, env))
  if (choice.python) found.set(key, choice.python)
  return choice
}

/** The next run looks again: a setup step or Check again may have changed what is installed. */
export function forgetPython(): void {
  found.clear()
}
