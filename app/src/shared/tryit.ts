// Try it (design.md section 26): one labelled button in a change's or a review's header that opens what fits the
// software - the browser pane for a web UI, a terminal in the worktree for a CLI, the run log and a way to send it
// something for a service or an agent, the output and the mock cluster for a job. The stack profile's `kind` says which
// (STACK.md); an older profile is a web app. No I/O: unit tested.
import type { AppState, SoftwareKind } from './browser'
import type { BuildStage } from './stages'

/** What Try it's pane asks the engine to run (POST /api/tasks/<id>/try): one command in the worktree, or the running
 * slot's log, followed. */
export type TryAsk = { command: string } | { log: true }

/** A line of a run, as the engine streams it. */
export type TryLine =
  | { event: 'started'; command: string; cwd: string; url: string | null }
  | { event: 'output'; text: string }
  | { event: 'exit'; code: number; stopped: boolean }

export function toTryLine(l: Record<string, unknown>): TryLine | null {
  if (l.event === 'started') return { event: 'started', command: String(l.command ?? ''), cwd: String(l.cwd ?? ''), url: typeof l.url === 'string' ? l.url : null }
  if (l.event === 'output') return { event: 'output', text: String(l.text ?? '') }
  if (l.event === 'exit') return { event: 'exit', code: Number(l.code ?? 0), stopped: l.stopped === true }
  return null
}

export type TryState = 'loading' | 'running' | 'testing' |'starting' | 'not_set_up' | 'failed' | 'busy' | 'ready'

/** Whether a change has something to try: once it is built, from Discussion until it is merged, In review too, when a
 * reviewer's comment most needs checking (QA fresh P2). Its stack stays until the change is done (lib/flowdone.py). */
export const offersTry = (stage: BuildStage) => stage === 'discussion' || stage === 'in_review'

/**
 * The top bar's one control for the pane (2026-12-14: a Try it beside a Browser button did the same thing).
 * `try`: Try it, whenever there is something to try. Otherwise `browser`, a quiet toggle, only while the pane still
 * has a use: it is open (a step to do in the app opened it, or it was left open) or Claude's browser is testing in it.
 * Otherwise nothing. ⌘T and ⌘B do what the control does.
 */
export function paneControl(offered: boolean, open: boolean, testing: boolean): 'try' | 'browser' | null {
  if (offered) return 'try'
  return open || testing ? 'browser' : null
}

/** The button: hidden when there is nothing to try; otherwise its state, in a word or two after "Try it", with a dot
 * for the ones worth a glance (green running; pulsing while it starts or Claude tests in it; red when it failed). */
export function tryButton(app: AppState | null, hidden: boolean, testing = false): { hidden: boolean; state: TryState; words: string | null } {
  if (hidden) return { hidden: true, state: 'ready', words: null }
  if (!app) return { hidden: false, state: 'loading', words: null }
  switch (app.state) {
    case 'running':
      // Claude's browser is in it: the person's own look waits until Claude finishes (the pane says so).
      if (testing && app.kind === 'web') return { hidden: false, state: 'testing', words: 'Flow is testing' }
      // A CLI has no app to keep running: its stack (a database, mocks) running is not news.
      return { hidden: false, state: 'running', words: app.kind === 'cli' ? null : 'Running' }
    case 'starting':
      return { hidden: false, state: 'starting', words: 'Starting' }
    case 'no_setup':
      return { hidden: false, state: 'not_set_up', words: 'Not set up' }
    case 'failed':
      return { hidden: false, state: 'failed', words: "Didn't start" }
    case 'busy':
      return { hidden: false, state: 'busy', words: 'Others running' }
    default:
      return { hidden: false, state: 'ready', words: null }
  }
}

/** What the pane is called for each kind. */
export const TRY_TITLE: Record<SoftwareKind, string> = { web: 'Browser', cli: 'Terminal', service: 'Run log', agent: 'Run log', job: 'Output' }

/** Whether Try it starts the software when it is not running: everything but a CLI, which the terminal runs itself. */
export const startsOnTry = (kind: SoftwareKind) => kind !== 'cli'

/**
 * Whether the pane starts the app by itself, with no Run this PR to press (2026-12-16): starting a review is the
 * person's choice to try the PR, so its pane does not ask again. `runsItself`: a review card, not ended, whose PR's code
 * Flow may run (lib/flowtrust.py: Run their code still comes first for an author it does not trust). Only an app that
 * is not running (never started, or stopped by something else); never one the person stopped on this card
 * (`stoppedByYou`, until they start it again), while Flow's own test pass is starting it (`flowStarting`), or a CLI,
 * whose terminal runs it. A failed start, no setup and every slot in use keep their own words and buttons.
 */
export function startsByItself(o: { runsItself: boolean; app: AppState | null; stoppedByYou: boolean; flowStarting: boolean }): boolean {
  if (!o.runsItself || !o.app || o.stoppedByYou || o.flowStarting) return false
  return (o.app.state === 'none' || o.app.state === 'stopped') && startsOnTry(o.app.kind)
}

/** A backticked span from the plan that reads as a command to type: `./bin/acme --help`, `npm run cli -- list`. */
function commandLike(span: string): boolean {
  const c = span.trim()
  if (!c || c.length > 200 || /[\n\r]/.test(c)) return false
  if (/^(\.{0,2}\/|bin\/|npx |npm |pnpm |yarn |node |python3? |go run |cargo run |make |curl |\$ )/.test(c)) return true
  // A word with arguments (acme list --json), never a bare identifier, a path alone, or code (calls, assignments).
  return /^[a-z][\w.-]*\s+\S/.test(c) && !/[(){};=]|=>/.test(c)
}

/**
 * The terminal's suggestions: the profile's own commands first, then the commands the plan's test scenarios name in
 * backticks, each once, at most `most`.
 */
export function trySuggestions(scenarios: { how?: string | null }[] | undefined, profile: string[], most = 6): string[] {
  const out: string[] = []
  const add = (c: string) => {
    const t = c.trim().replace(/^\$\s+/, '')
    if (t && !out.includes(t)) out.push(t)
  }
  profile.forEach(add)
  for (const s of scenarios ?? []) for (const m of (s.how ?? '').matchAll(/`([^`]+)`/g)) if (commandLike(m[1])) add(m[1])
  return out.slice(0, most)
}
