// The first tests (design.md section 51): the main few of the plan's tests, run beside the reviews where the repository
// asks for it, so the change is seen working, or not, before the build ends. Read from the status's `early` (bin/flow
// early_view), which is only there while they say something the test pass at the end has not: a card without it, an
// older Flow's too, shows nothing. Always quiet: nothing here asks anything of the person, and the build never waits on
// what they saw. No DOM, no Node: unit-tested.
import { displayText } from './display'
import type { TaskStatus } from './types'

/** What a test showed: `none` when it ran and could not tell (it needs a person, or cannot be tested here). */
export type FirstResult = 'worked' | 'failed' | 'none'

export interface FirstTest {
  id: string
  name: string
  /** Null while it is not known: `trying` it now, or still to come. */
  result: FirstResult | null
  trying: boolean
  /** What the tester saw, in its words. */
  saw: string | null
  /** Its pictures and recording, as paths in the card's folder. They land with the report, after the results. */
  shots: string[]
  video: string | null
}

export interface FirstTests {
  /** `none`: they gave nothing to show, and `line` says why. */
  state: 'waiting' | 'running' | 'done' | 'none'
  /** One quiet line: what is going on, or what these results are worth. */
  line: string
  tests: FirstTest[]
  worked: number
  failed: number
  /** The code changed since they were seen. */
  changed: boolean
  /** When they ended, for the pictures' addresses. */
  seen: string | null
}

const RESULTS: Record<string, FirstResult> = { pass: 'worked', fail: 'failed', 'needs-you': 'none', untestable: 'none' }

/** Why they did not run, in the app's words (lib/flowearly.py WHYS). */
const WHY: Record<string, string> = {
  app: "the app didn't start",
  slot: 'there was no room to start the app',
  tool: "the AI tool that tests can't use a browser",
  busy: 'the app was in use',
  reviews_done: 'the reviews were done first',
  time: 'they took too long',
  stopped: 'they were stopped',
  error: 'something went wrong while they ran'
}

const text = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null)
const paths = (v: unknown): string[] => (Array.isArray(v) ? v.filter((p): p is string => typeof p === 'string' && p !== '') : [])

function toTest(v: unknown): FirstTest | null {
  const x = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>
  const id = text(x.id)
  if (!id) return null
  return { id, name: text(x.name) ?? id, result: RESULTS[String(x.result)] ?? null, trying: x.trying === true, saw: text(x.saw), shots: paths(x.shots), video: text(x.video) }
}

/** The card's first tests, or null when it has none to speak of. */
export function firstTests(s: Pick<TaskStatus, 'early'> | null | undefined): FirstTests | null {
  const e = s?.early
  if (!e || typeof e !== 'object' || typeof e.status !== 'string') return null
  const tests = (Array.isArray(e.tests) ? e.tests : []).map(toTest).filter((t): t is FirstTest => Boolean(t))
  const changed = e.changed === true
  const count = (r: FirstResult) => tests.filter((t) => t.result === r).length
  const base = { tests, worked: count('worked'), failed: count('failed'), changed, seen: text(e.finished) }
  if (e.status === 'waiting') return { ...base, state: 'waiting', line: 'They start as soon as the app is free, while the reviews run.' }
  if (e.status === 'running') return { ...base, state: 'running', line: 'Flow is trying the main few while the reviews run. The full test pass comes at the end.' }
  const known = tests.filter((t) => t.result)
  // Ended part-way: what was seen until then is still worth showing, without the ones nothing is known of.
  if (known.length)
    return { ...base, tests: known.map((t) => ({ ...t, trying: false })), state: 'done',
      line: changed ? 'Seen before the latest changes to the code. They run again at the end.' : 'The main few, seen early. The full test pass comes at the end.' }
  const why = WHY[String(e.why)]
  return { ...base, tests: [], state: 'none', line: `The first tests didn't run${why ? `: ${why}` : ''}. They run at the end, as usual.` }
}

/** "2 worked, 1 didn't": what the first tests showed, for the Next panel's note and the one notification. Null when
 * they showed nothing either way. */
export function firstTally(n: { worked: number; failed: number }): string | null {
  const { worked, failed } = n
  if (!worked && !failed) return null
  if (!failed) return worked === 1 ? 'it worked' : 'they worked'
  if (!worked) return failed === 1 ? "it didn't work yet" : "they didn't work yet"
  return `${worked} worked, ${failed} didn't yet`
}

/** The whole sentence: "The first tests are in: 2 worked, 1 didn't yet". */
export function firstSays(n: { worked: number; failed: number }): string | null {
  const tally = firstTally(n)
  return tally && `${n.worked + n.failed === 1 ? 'The first test is in' : 'The first tests are in'}: ${tally}`
}

/** What a card's tile carries of them, once they are in (lib/flowapi.py board_item `first_tests`): what the one
 * notification says, and by `at` that it says it once. */
export interface FirstSeen {
  at: string
  worked: number
  failed: number
}

export function toFirstSeen(v: unknown): FirstSeen | null {
  const x = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>
  const at = text(x.at)
  const n = (k: string) => Math.max(0, Math.floor(Number(x[k]) || 0))
  return at && (n('worked') || n('failed')) ? { at, worked: n('worked'), failed: n('failed') } : null
}

/** The same from a whole status (the demo's tiles are made of these). */
export function firstSeen(s: Pick<TaskStatus, 'early'> | null | undefined): FirstSeen | null {
  const f = firstTests(s)
  return f?.state === 'done' && f.seen ? toFirstSeen({ at: f.seen, worked: f.worked, failed: f.failed }) : null
}

/** What a test's row says at its end, and what it saw, in words for the page. */
export function firstMark(t: FirstTest): { text: string; tone: 'ready' | 'failed' | 'quiet' } {
  if (t.result === 'worked') return { text: 'Worked', tone: 'ready' }
  if (t.result === 'failed') return { text: "Didn't work yet", tone: 'failed' }
  if (t.result === 'none') return { text: "Couldn't tell", tone: 'quiet' }
  return { text: t.trying ? 'Trying it now' : 'Next', tone: 'quiet' }
}

export const firstSaw = (t: FirstTest): string | null => (t.result === 'worked' || t.result === 'failed') && t.saw ? displayText(t.saw) : null
