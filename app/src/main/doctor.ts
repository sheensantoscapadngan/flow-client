// `flow doctor --json --offline` on this Mac, run once for everyone who asks at about the same time. This Mac's page
// (index.ts machine()) and setup's checklist (setup.ts probe) both read it, and the window asks for both often; each
// run starts `claude auth status`, `codex login status`, the keychain and docker, which under load take seconds. Run
// per ask, they piled up (the 2026-12-14 load incident: 53 doctor runs at once).
import { join } from 'node:path'
import { homedir } from 'node:os'
import { doctorEnv, flowRun, loginEnv, type RunResult } from './flow'

/** How long an answer is kept: a Docker started elsewhere or a sign-in done in Terminal shows within this. */
export const DOCTOR_MAX_AGE = 30_000

/** One run at a time per key, its answer kept `maxAge` ms: a caller that asks while it runs shares it. `fresh`
 * asks for a run that starts now (the person pressed Check again, a setup step or a repair ended). */
export function cachedFlight<T>(maxAge: number, now: () => number = Date.now) {
  let last: { key: string; at: number; value: T } | null = null
  let running: { key: string; gen: number; p: Promise<T> } | null = null
  let gen = 0
  const forget = () => {
    last = null
    gen++
  }
  return {
    get(key: string, run: () => Promise<T>, fresh = false): Promise<T> {
      if (fresh) forget()
      if (running && running.key === key && running.gen === gen) return running.p
      if (last && last.key === key && now() - last.at < maxAge) return Promise.resolve(last.value)
      const mine = gen
      const p = run().then((value) => {
        if (mine === gen) last = { key, at: now(), value }
        return value
      }).finally(() => {
        if (running?.p === p) running = null
      })
      running = { key, gen: mine, p }
      return p
    },
    forget
  }
}

const doctor = cachedFlight<RunResult>(DOCTOR_MAX_AGE)

/** Doctor's answer for the engine at `root`, with ~/bin first on the PATH it checks (doctorEnv) and Homebrew's bins
 * on the PATH it runs with (Homebrew may have just been installed by setup). */
export function localDoctor(root: string, fresh = false): Promise<RunResult> {
  return doctor.get(root, async () => {
    const env = await loginEnv()
    const home = process.env.HOME || homedir()
    const more = process.env.FLOW_APP_INHERIT_ENV === '1' ? [join(home, 'bin')] : ['/opt/homebrew/bin', '/usr/local/bin', join(home, 'bin')]
    return flowRun(join(root, 'bin', 'flow'), ['doctor', '--json', '--offline'], undefined,
      { PATH: [env.PATH, ...more].filter(Boolean).join(':'), ...(await doctorEnv()) })
  }, fresh)
}

/** The next ask runs doctor again: something on the Mac changed (a setup step, a repair, Check again). */
export function forgetDoctor(): void {
  doctor.forget()
}
