// The card's last attempt that did not finish (bin/flow last_view): the one quiet line in the Next panel that says what
// became of it, and what starting it again keeps. A stop the person chose is a fact the engine noted where the stop
// was carried out, never read from words or timing; the card is otherwise back at its ordinary next step. No I/O:
// unit tested.
import { duration, toResume, type Resume } from './progress'

export interface LastAttempt {
  command: string
  /** The person stopped it; its process ended part-way; or it ended on an error (`error`). */
  why: 'you' | 'interrupted' | 'failed'
  error: string | null
  /** How long it had run, in seconds. */
  ran: number | null
  /** Its log on the card (the task's logs folder), when the app started it. */
  log: string | null
  resume: Resume | null
  /** The flag that makes the command do all of its work again, when starting again would carry on. */
  startOver: string | null
}

type Raw = Record<string, unknown>
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null)
const str = (v: unknown): string | null => (typeof v === 'string' && v ? v : null)

/** The engine's `next.last`, or null (none, or an engine before it). */
export function toLast(v: unknown): LastAttempt | null {
  if (!v || typeof v !== 'object') return null
  const x = v as Raw
  if (!str(x.command) || (x.why !== 'you' && x.why !== 'interrupted' && x.why !== 'failed')) return null
  return { command: String(x.command), why: x.why, error: str(x.error), ran: num(x.ran_s), log: str(x.log), resume: toResume(x.resume), startOver: str(x.start_over) }
}

// Each restartable command as the thing an attempt of it was (bin/flow RESTARTABLE).
const ATTEMPTS: Record<string, string> = {
  approve: 'the plan review', run: 'the last build', test: 'the last test pass', 'run-code': 'the last test pass', finish: 'the final checks',
  'merge-check': 'the last merge check', doc: 'the last update of the walkthrough', review: 'the last review', followup: 'the last check of the new commits',
  'update-base': 'the last update from the base branch'
}
const attemptWords = (command: string) => ATTEMPTS[command] ?? 'the last run'
const upperFirst = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)
const UNITS: Record<string, [string, string]> = { reviews: ['review', 'reviews'], tests: ['test', 'tests'], parts: ['part', 'parts'], merges: ['merge', 'merges'], steps: ['step', 'steps'] }

/** "You stopped the last review after 12 min", "The last review failed: the tool could not start", "The last build
 * stopped before finishing". `plain`: the engine's error in the app's words. */
export function lastLine(l: LastAttempt, plain: (s: string) => string = (s) => s): string {
  const what = attemptWords(l.command)
  if (l.why === 'you') return `You stopped ${what}${l.ran ? ` after ${duration(l.ran)}` : ''}`
  if (l.why === 'failed' && l.error) {
    // An error that says the same first ("the plan review failed", "plan review failed") is said once, with whatever
    // it adds; one with no words left for the app (it only said where its log is) is not said.
    const said = plain(l.error).replace(/^the /i, '')
    if (!said) return `${upperFirst(what)} failed`
    const same = `${what.replace(/^the (?:last )?/, '')} failed`
    return said.toLowerCase().startsWith(same) ? `${upperFirst(what)} failed${said.slice(same.length)}` : `${upperFirst(what)} failed: ${plain(l.error)}`
  }
  return `${upperFirst(what)} stopped before finishing`
}

/** How much of it was done: "6 of 10 reviews were done", "1 of 4 tests was done"; null when that is not counted. */
function doneWords(r: Resume): string | null {
  if (r.mode !== 'carry_on' || !r.done || !r.of) return null
  const [one, many] = UNITS[r.unit ?? ''] ?? ['step', 'steps']
  return `${r.done} of ${r.of} ${r.of === 1 ? one : many} ${r.done === 1 ? 'was' : 'were'} done`
}

/** What a run that follows an attempt that did not finish is doing, in one plain line (its progress's `resumed`):
 * "Carrying on: 6 of 10 reviews were done", "Carrying on from where it stopped", "Starting again from the beginning". */
export function resumedLine(r: Resume): string {
  if (r.mode === 'again') return 'Starting again from the beginning'
  const done = doneWords(r)
  return done ? `Carrying on: ${done}` : 'Carrying on from where it stopped'
}

/** Before it is started again, beside the last attempt's line and the buttons that start it: what of it holds.
 * "6 of 10 reviews were done", "It carries on from where it stopped", "Starting it again starts from the beginning". */
export function resumeLine(r: Resume): string {
  if (r.mode === 'again') return 'Starting it again starts from the beginning'
  const done = doneWords(r)
  return done ? upperFirst(done) : 'It carries on from where it stopped'
}
