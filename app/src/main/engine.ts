// Flow inside the app (design.md section 9, step 1). Flow.app carries the engine in Contents/Resources/flow at the
// commit it was built from. The bundle is read-only and moves with the app, so on launch the app copies it to
// ~/Library/Application Support/Flow/engine/<commit> (once per commit) and runs that copy: `python3 <copy>/bin/flow`.
// FLOW_APP_ENGINE=<checkout> runs a checkout instead, for development.
import { execFileSync } from 'node:child_process'
import { cpSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync, symlinkSync } from 'node:fs'
import { dirname, join, relative, resolve, sep } from 'node:path'

/** What `.bundled` in the bundle says (written by scripts/bundle-engine.mjs). */
export interface Bundled {
  commit: string
  app_version?: string
  /** Set when the build carried uncommitted engine changes: a hash of what was copied. */
  dirty?: string
  /** The repository it was packaged from, which `flow machine add` clones on another machine. */
  origin?: string
}

/** The engine the app runs. */
export interface Engine {
  /** The folder holding bin/flow. */
  root: string
  /** `<root>/bin/flow`, which the app runs with python3. */
  flow: string
  origin: 'bundled' | 'dev'
  commit: string | null
}

export function readBundled(dir: string): Bundled | null {
  try {
    const b = JSON.parse(readFileSync(join(dir, '.bundled'), 'utf8'))
    return typeof b.commit === 'string' && /^[0-9a-f]{7,40}$/.test(b.commit) ? b : null
  } catch {
    return null
  }
}

/** The folder name for a bundle: its commit, or the commit and a hash of its contents for a working-tree build. */
export const folderName = (b: Bundled) => (b.dirty ? `${b.commit}-dirty-${b.dirty.replace(/[^0-9a-z]/gi, '')}` : b.commit)

/** The engine folder ~/bin/flow points into, if it is one of `base`'s; the terminal keeps using it until relinked. */
export function linkedFolder(base: string, home: string): string | null {
  try {
    const target = realpathSync(join(home, 'bin', 'flow'))
    const rel = relative(realpathSync(base), target)
    if (rel.startsWith('..') || rel.startsWith(sep) || !rel.includes(sep)) return null
    return rel.split(sep)[0]
  } catch {
    return null
  }
}

/**
 * Copies the bundle to `<base>/<commit>` unless it is there already, then removes older copies: every folder in
 * `base` but this one, the one ~/bin/flow points into and any a running process started from, and copies left
 * half-done by an earlier launch. The copy
 * is made in a temporary folder beside it and renamed into place, so a copy cut short is never taken for a whole one.
 */
export function installEngine(bundle: string, base: string, home: string): { root: string; bundled: Bundled } {
  const bundled = readBundled(bundle)
  if (!bundled) throw new Error(`${bundle} has no .bundled file; this copy of the app was built without Flow.`)
  const name = folderName(bundled)
  const root = join(base, name)
  mkdirSync(base, { recursive: true })
  if (!existsSync(join(root, 'bin', 'flow'))) {
    const tmp = join(base, `.tmp-${name}-${process.pid}`)
    rmSync(tmp, { recursive: true, force: true })
    cpSync(bundle, tmp, { recursive: true })
    try {
      renameSync(tmp, root)
    } catch (e) {
      // Another launch finished the same copy first: theirs is as good as ours.
      rmSync(tmp, { recursive: true, force: true })
      if (!existsSync(join(root, 'bin', 'flow'))) throw e
    }
  }
  prune(base, [name, linkedFolder(base, home), ...runningFrom(base)])
  return { root, bundled }
}

/**
 * The copies in `base` a running process was started from: a run or `flow home` the previous build started keeps
 * going after an update, and flow loads lib/, skills/ and hooks/ as it needs them. Those copies go on a later launch.
 */
export function runningFrom(base: string, commands?: string): string[] {
  let text = commands
  if (text === undefined) {
    try {
      text = execFileSync('ps', ['-axo', 'command='], { encoding: 'utf8', timeout: 5000 })
    } catch {
      return []
    }
  }
  const roots = new Set([base])
  try {
    roots.add(realpathSync(base))
  } catch {
    // base is made before this runs; a missing one only means nothing to keep.
  }
  const names = new Set<string>()
  for (const root of roots) {
    const prefix = root.endsWith(sep) ? root : root + sep
    for (let i = text.indexOf(prefix); i >= 0; i = text.indexOf(prefix, i + 1)) {
      const name = text.slice(i + prefix.length).split(/[/\s]/)[0]
      if (name) names.add(name)
    }
  }
  return [...names]
}

/** Removes every folder in `base` but `keep`, and temporary copies more than an hour old (another launch's are newer). */
export function prune(base: string, keep: (string | null)[]): string[] {
  const removed: string[] = []
  for (const n of readdirSync(base)) {
    if (keep.includes(n)) continue
    const p = join(base, n)
    if (n.startsWith('.tmp-') && Date.now() - statSync(p).mtimeMs < 3_600_000) continue
    rmSync(p, { recursive: true, force: true })
    removed.push(n)
  }
  return removed
}

/**
 * The engine to run. FLOW_APP_ENGINE (a checkout, for development) wins; otherwise the bundle, copied into `base`. The
 * bundle is Contents/Resources/flow in the packaged app; FLOW_APP_BUNDLE names one for tests. Null in a development
 * build given neither.
 */
export function resolveEngine(opts: { packaged: boolean; resourcesPath: string; base: string; home: string; env?: NodeJS.ProcessEnv }): Engine | null {
  const env = opts.env ?? process.env
  if (env.FLOW_APP_ENGINE) {
    const root = resolve(env.FLOW_APP_ENGINE)
    return { root, flow: join(root, 'bin', 'flow'), origin: 'dev', commit: null }
  }
  const bundle = env.FLOW_APP_BUNDLE || (opts.packaged ? join(opts.resourcesPath, 'flow') : null)
  if (!bundle) return null
  const { root, bundled } = installEngine(bundle, opts.base, opts.home)
  return { root, flow: join(root, 'bin', 'flow'), origin: 'bundled', commit: bundled.commit }
}

/**
 * The git checkout ~/bin/flow links to when it is not the app's engine (a developer Mac): the terminal keeps that
 * copy and setup leaves the link alone. Null when ~/bin/flow is missing, is the app's, or is not a checkout.
 */
export function terminalCheckout(home: string, engineRoot: string): string | null {
  try {
    const root = dirname(dirname(realpathSync(join(home, 'bin', 'flow'))))
    if (root === realpathSync(engineRoot)) return null
    return existsSync(join(root, '.git')) ? root : null
  } catch {
    return null
  }
}

/** Where install.sh links the skills, in the home folder: Claude Code's and Codex's `skills`. */
const TOOL_FOLDERS = ['.claude', '.codex']

/**
 * Whether the app should run install.sh by itself, so Terminal, Claude Code and Codex use the engine at `engineRoot`
 * (reviews and runs need Flow in Terminal and its skills in both): ~/bin/flow is missing (a new Mac, where setup may
 * not have reached its link step), is a link that leads nowhere (the copy it pointed into is gone), or links into any
 * other copy of Flow that is not a git checkout (an older copy of the app's engine, another app's, one Set up sent here
 * from another Mac), or it is this engine's but a skill of it is missing or linked to another copy. A git checkout on
 * ~/bin/flow is the person's own (terminalCheckout) and a file that is not a link is theirs too: both are left alone.
 */
export function shouldLink(home: string, engineRoot: string): boolean {
  const link = join(home, 'bin', 'flow')
  try {
    if (!lstatSync(link).isSymbolicLink()) return false
  } catch {
    return true
  }
  let root: string
  try {
    root = dirname(dirname(realpathSync(link)))
  } catch {
    return true
  }
  let engine: string
  try {
    engine = realpathSync(engineRoot)
  } catch {
    return false
  }
  if (root !== engine) return !existsSync(join(root, '.git'))
  return TOOL_FOLDERS.some((tool) => {
    const at = skillLinks(join(home, tool, 'skills'), engine)
    return at.elsewhere.length + at.absent.length > 0
  })
}

/**
 * Links the skills a person's own checkout on ~/bin/flow (terminalCheckout) has gained since its install.sh ran: a
 * `git pull` there brings them, and nothing else would link them. Only where Flow is already linked, by doctor's rule
 * (flowops.check_install): a first connection is the person's step. Only names with nothing there: a folder or a link
 * the person put there stays, and so does ~/bin/flow, so this never runs install.sh, which sets every link again.
 * Returns the links it made.
 */
export function linkNewSkills(home: string, engineRoot: string): string[] {
  const checkout = terminalCheckout(home, engineRoot)
  if (!checkout || !existsSync(join(checkout, 'install.sh'))) return []
  const made: string[] = []
  for (const tool of TOOL_FOLDERS) {
    const folder = join(home, tool, 'skills')
    const { linked, elsewhere, absent } = skillLinks(folder, checkout)
    if (linked.length <= elsewhere.length) continue
    for (const name of absent) {
      try {
        symlinkSync(join(checkout, 'skills', name), join(folder, name))
        made.push(join(folder, name))
      } catch {
        // Something took the name first, or the folder can't be written: doctor still names the skill.
      }
    }
  }
  return made
}

/** The skills of the copy of Flow at `root` (its real path), by where a tool's skills folder has them: linked to this
 * copy, a link that leads elsewhere (or nowhere), not there. A folder that is not a link is the person's own;
 * install.sh leaves it, so it is in none. flowops.skill_links reads them the same way for doctor. */
function skillLinks(folder: string, root: string) {
  const out = { linked: [] as string[], elsewhere: [] as string[], absent: [] as string[] }
  let skills: string[]
  try {
    skills = readdirSync(join(root, 'skills'), { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name)
  } catch {
    return out
  }
  for (const name of skills) {
    const at = join(folder, name)
    let link: boolean
    try {
      link = lstatSync(at).isSymbolicLink()
    } catch {
      out.absent.push(name)
      continue
    }
    let real: string | null = null
    try {
      real = realpathSync(at)
    } catch {
      // The link leads nowhere: the copy it pointed into is gone.
    }
    if (real === join(root, 'skills', name)) out.linked.push(name)
    else if (link) out.elsewhere.push(name)
  }
  return out
}

/** Whether ~/bin/flow points into an older copy of the app's engine (so install.sh should move it to this one). */
export function linkedToOldEngine(base: string, home: string, current: string): boolean {
  const n = linkedFolder(base, home)
  return n !== null && n !== current
}
