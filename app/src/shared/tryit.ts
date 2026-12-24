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

export type TryState = 'loading' | 'running' | 'testing' |'starting' | 'not_set_up' | 'failed' | 'busy' | 'ready' | TryHeld

/**
 * Why there is nothing to try yet on a card that has not ended. The button is there all the same (it is never hidden
 * or disabled for something still missing): it says which in a word or two, and the pane it opens says why, with the
 * way on when there is one.
 * `not_built`: a change Flow has not built yet (there is something to try from Discussion until it is merged, In
 * review too, when a reviewer's comment most needs checking, QA fresh P2; its stack stays until the change is done,
 * lib/flowdone.py). `being_built`: the same change once its first tests are in (early.ts): it runs, and may still change.
 * `not_allowed`: a review whose PR's code Flow may not run until Run their code (lib/flowtrust.py).
 */
export type TryHeld = 'not_built' | 'being_built' | 'not_allowed'

export function tryHeld(card: { kind: 'build'; stage: BuildStage; firstSeen?: boolean } | { kind: 'review'; codeNotRun: boolean }): TryHeld | null {
  if (card.kind === 'review') return card.codeNotRun ? 'not_allowed' : null
  if (card.stage === 'discussion' || card.stage === 'in_review') return null
  return card.firstSeen ? 'being_built' : 'not_built'
}

const HELD_WORDS: Record<TryHeld, string> = { not_built: 'Not built yet', being_built: 'Still being built', not_allowed: 'Not allowed yet' }

/** Whether what holds Try it back shows now, on the button and in the pane, in place of the app's own state. A PR's
 * code that may not run: whenever the app is not running or starting anyway (one started while it was still allowed),
 * since nothing else can be done about it meanwhile. A change not built yet: only while the app is idle; one that
 * runs, starts, failed to start or has no setup (Flow's own test pass starts it, and so does a step to do in the app)
 * says that, with its own way on. */
export function heldNow(held: TryHeld | null | undefined, app: AppState | null): held is TryHeld {
  if (!held) return false
  if (held === 'not_allowed') return app?.state !== 'running' && app?.state !== 'starting'
  return !app || app.state === 'none' || app.state === 'stopped'
}

/** Whether the card's app may be started at all meanwhile. A change not built yet has nothing of its own to try, but
 * its app still starts for what needs it (a step to do in the app, a page a chat opens); a PR's code Flow may not run
 * starts for nothing until Run their code. */
export const mayStart = (held: TryHeld | null | undefined): boolean => held !== 'not_allowed'

/**
 * The top bar's one control for the pane (2026-12-14: a Try it beside a Browser button did the same thing).
 * `try`: Try it, on every card that has not ended (`live`), whatever is still missing (TryHeld). On a card that has
 * ended, `browser`, a quiet toggle, only while the pane still has a use: it is open (a step to do in the app opened it,
 * or it was left open) or Claude's browser is testing in it; otherwise nothing. ⌘T and ⌘B do what the control does.
 */
export function paneControl(live: boolean, open: boolean, testing: boolean): 'try' | 'browser' | null {
  if (live) return 'try'
  return open || testing ? 'browser' : null
}

/** The button: its state, in a word or two after "Try it", with a dot for the ones worth a glance (green running;
 * pulsing while it starts or Claude tests in it; red when it failed). What holds it back (`held`) is said in place of
 * the app's own state, which can't change until that is settled. */
export function tryButton(app: AppState | null, testing = false, held: TryHeld | null = null): { state: TryState; words: string | null } {
  if (!app) return { state: 'loading', words: null }
  if (heldNow(held, app)) return { state: held, words: HELD_WORDS[held] }
  switch (app.state) {
    case 'running':
      // Claude's browser is in it: the person's own look waits until Claude finishes (the pane says so).
      if (testing && app.kind === 'web') return { state: 'testing', words: 'Flow is testing' }
      // A CLI has no app to keep running: its stack (a database, mocks) running is not news.
      return { state: 'running', words: app.kind === 'cli' ? null : 'Running' }
    case 'starting':
      return { state: 'starting', words: 'Starting' }
    case 'no_setup':
      return { state: 'not_set_up', words: 'Not set up' }
    case 'failed':
      return { state: 'failed', words: "Didn't start" }
    case 'busy':
      return { state: 'busy', words: 'Others running' }
    default:
      return { state: 'ready', words: null }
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
