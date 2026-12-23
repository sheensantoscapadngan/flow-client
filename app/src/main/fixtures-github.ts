// GitHub on demo data, for the pickers' lists (design.md section 14, "Shown from what is known"). Left alone it answers
// at once. A spec that sets `globalThis.__github` in the main process says otherwise:
//   { holds?: true      GitHub answers nothing until it is taken off; what was asked before is still known, as the
//                       engine's kept lists are (lib/flowkept.py)
//     branches?: {...}  the branches of a repository, in place of the demo's }
// FLOW_APP_DEMO_GITHUB=holds starts the app with GitHub answering nothing, from its first question on.
// Demo data only.
import type { Listing } from '../shared/repos'

type Github = { holds?: boolean; branches?: Record<string, string[]> }
const g = globalThis as { __github?: Github }
if (process.env.FLOW_APP_DEMO_GITHUB === 'holds') g.__github ??= { holds: true }
const github = () => g.__github

const answered = new Map<string, unknown>()
let rev = 0

/** Once GitHub answers again. */
export async function githubAnswers(): Promise<void> {
  while (github()?.holds) await new Promise((done) => setTimeout(done, 20))
}

/** One of the lists GitHub gives, asked for as the engine is: `whole` is GitHub's answer, `known` what this machine
 * knows with no answer yet. */
export async function fromGithub<T extends object>(key: string, after: number | undefined, whole: () => T, known: () => T): Promise<T & Listing> {
  if (!github()) return whole()
  // The engine holds a request for something newer while GitHub is being asked.
  while (after !== undefined && github()?.holds) await new Promise((done) => setTimeout(done, 20))
  if (!github()?.holds) {
    const all = whole()
    answered.set(key, all)
    return { ...all, refreshing: false, rev: ++rev }
  }
  const last = answered.get(key) as T | undefined
  return { ...(last ?? known()), refreshing: true, rev, ...(last ? {} : { partial: true }) }
}

/** The branches a spec gives a repository, else the demo's. */
export const githubBranches = (repo: string, demo: string[]): string[] => github()?.branches?.[repo] ?? demo
