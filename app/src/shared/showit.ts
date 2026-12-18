// Show it working (design.md section 19): a behaviour only read in the code is not "Proven", and its row on Behaviour can
// ask Flow for real evidence. Its chip says how it is known (shown working in the app, tested, found in the code,
// failing); Show it working on a row has Flow write a test for it and run it on the card's own app with video and
// screenshots (`flow test --show`); Gather evidence does that for every row only found in the code, as one pass with one
// progress line. Flow also does it by itself, once the code settles, on a card whose app can run (lib/flowautoshow.py,
// the status's `test.auto_show`): those rows say "Flow is capturing this" meanwhile. Clicked while something holds the
// card, a row waits in the card's queue ("Up next") and goes once it is free (showQueue).
import type { EvidenceState, RecEvidence } from './record'
import type { TestRun } from './tests'

/** How a behaviour is known, for its chip: shown working in the app (a test with its video or screenshots, or what you
 * saw), tested (a test passed, with nothing to watch), found in the code (a reading of the code, a contract, CI: the row
 * shows that code, shared/codeproof.ts), or as its evidence state says. */
export type ProofKind = 'shown' | 'tested' | 'code' | 'stale' | 'fails' | 'unproven'

export const PROOF_LABEL: Record<ProofKind, string> = {
  shown: 'Shown working',
  tested: 'Tested',
  code: 'Found in the code',
  stale: 'Out of date',
  fails: 'Fails',
  unproven: 'Not proven'
}

/** What a behaviour's chip says, from its state (shared/record.ts evidenceState) and the evidence under it. */
export function proofKind(state: EvidenceState, items: RecEvidence[]): ProofKind {
  if (state !== 'proven') return state
  const ran = items.filter((e) => e.fresh && e.result === 'holds' && (e.kind === 'scenario' || e.kind === 'observation'))
  if (ran.some((e) => e.kind === 'observation' || e.media.some((m) => m.kind === 'video' || m.kind === 'image'))) return 'shown'
  return ran.length ? 'tested' : 'code'
}

/** Whether a behaviour's row also says it was checked against the code: only where that is news. Next to a test that
 * ran (passing or failing), or what you saw, it is noise; where it is all there is, the chip already says "Found in the code". A check that
 * found it fails, or could not confirm it, always says so. */
export function saysCodeCheck(state: EvidenceState, items: RecEvidence[]): boolean {
  const codex = items.filter((e) => e.kind === 'codex' && e.fresh)
  if (!codex.length) return false
  if (codex.some((e) => e.result !== 'holds')) return true
  const ran = items.some((e) => e.fresh && (e.kind === 'scenario' || e.kind === 'observation'))
  return !ran && proofKind(state, items) !== 'code'
}

/** Whether a row offers Show it working: on a review, every row not shown working yet; on a build card, only a row
 * checked in the code alone (the others have Prove it). */
export const offersShow = (kind: 'build' | 'review', k: ProofKind): boolean => (kind === 'review' ? k !== 'shown' : k === 'code')

/** The rows Gather evidence takes: only checked in the code, and on a review also those with nothing for them at all
 * (a build card's have Prove it, and Flow tests them by itself). */
export const gathers = (kind: 'build' | 'review', k: ProofKind): boolean => k === 'code' || (kind === 'review' && k === 'unproven')

// ------------------------------------------------------------------------------------------------ Flow's own

/** `offer`: more rows than Flow shows unasked (lib/flowautoshow.py CAP), so the card offers them to the person;
 * `stopped`: the person stopped Flow's run, and it does not start again until the code changes. */
export type AutoShowState = 'capturing' | 'idle' | 'tried' | 'stopped' | 'offer' | 'waiting' | 'held' | 'due'

/** The service's `test.auto_show` (lib/flowautoshow.py): Flow showing the rows only found in the code by itself. */
export interface AutoShow {
  state: AutoShowState
  /** The rows it shows (or is showing, or offers). */
  behaviours: string[]
  /** About how long showing them takes, in minutes; null from an engine that does not say. */
  minutes: number | null
}

const SHOW_STATES: AutoShowState[] = ['capturing', 'idle', 'tried', 'stopped', 'offer', 'waiting', 'held', 'due']

/** The card's automatic Show it working, or null where Flow does not do it (no app to run, turned off, an older engine). */
export function autoShowOf(s: object | null | undefined): AutoShow | null {
  const t = (s as { test?: unknown } | null | undefined)?.test
  const a = t && typeof t === 'object' ? (t as { auto_show?: unknown }).auto_show : null
  if (!a || typeof a !== 'object') return null
  const o = a as Record<string, unknown>
  if (!SHOW_STATES.includes(o.state as AutoShowState)) return null
  return { state: o.state as AutoShowState, behaviours: Array.isArray(o.behaviours) ? o.behaviours.filter((x): x is string => typeof x === 'string') : [],
    minutes: typeof o.minutes === 'number' && o.minutes > 0 ? Math.round(o.minutes) : null }
}

/** The most rows Flow shows by itself in one run; more are offered (lib/flowautoshow.py CAP). */
export const AUTO_SHOW_MAX = 8

const many = (n: number) => (n === 1 ? '1 behaviour' : `${n} behaviours`)
const about = (m: number | null) => (m ? ` takes about ${m === 1 ? 'a minute' : `${m} minutes`}` : ' takes a while')

/** What the card says when Flow offers its run instead of starting it: too many to start without asking. */
export const offerLine = (a: AutoShow): string =>
  `${many(a.behaviours.length)} ${a.behaviours.length === 1 ? 'is' : 'are'} only found in the code. Showing ${a.behaviours.length === 1 ? 'it' : 'them'} working in the app${about(a.minutes)}, so Flow didn't start it without you.`

/** The offer's button: "Show 12 behaviours working". */
export const offerLabel = (n: number): string => `Show ${many(n)} working`

/** What the card says after the person stopped Flow's own run. */
export const STOPPED_LINE = "You stopped Flow showing these. It won't start again until the code changes."

/** Whether Flow is capturing this row now, or has it next (quiet long enough, after what runs first): the row says
 * "Flow is capturing this". While the code is still settling it says nothing: nothing is happening yet. */
export const capturing = (a: AutoShow | null, id: string): boolean => Boolean(a && ['capturing', 'held', 'due'].includes(a.state) && a.behaviours.includes(id))

/** Whether Flow will show these rows by itself, so Gather evidence would only do what Flow is about to. */
export const autoShowPending = (a: AutoShow | null): boolean => Boolean(a && ['capturing', 'held', 'due', 'waiting'].includes(a.state) && a.behaviours.length)

// ------------------------------------------------------------------------------------------------ the run going on

/** `flow test --show` going on, as the engine reports it (`test.running.show`), or as started here until it does. */
export interface ShowRun {
  /** The behaviours being shown. */
  behaviours: string[]
  /** The one row whose Show it working started it: only that row says "Testing…". Null for Gather evidence. */
  clicked: string | null
  /** Flow is still writing the tests: no scenario runs yet. */
  writing: boolean
  /** How many of the behaviours have a result in this run. */
  done: number
}

type Running = (TestRun & { show?: string[] | null }) | null | undefined

/**
 * The show run going on: the engine's (`running.show`), else one started here (`local`) that the engine has not
 * reported yet. `scenariosOf` gives a behaviour's scenarios (its own tests, and the cases kept for it), to count which
 * have a result.
 */
export function showRun(running: Running, local: { ids: string[]; clicked: string | null } | null, scenariosOf: (id: string) => string[]): ShowRun | null {
  const ids = running?.show?.length ? running.show : local?.ids ?? null
  if (!ids?.length) return null
  // A row's own click, while the run is that row alone.
  const clicked = local?.clicked && ids.length === 1 && ids[0] === local.clicked ? local.clicked : null
  const only = running?.only ?? []
  const progress = running?.progress ?? {}
  const writing = !running?.show || !only.length
  const done = writing ? 0 : ids.filter((id) => {
    const mine = scenariosOf(id).filter((s) => only.includes(s))
    return mine.length > 0 && mine.every((s) => typeof progress[s] === 'string' && progress[s] !== 'running')
  }).length
  return { behaviours: ids, clicked, writing, done }
}

/** The one line at the top of the list while Gather evidence runs: "Writing a test for each of 12 behaviours…", then
 * "Showing 4 of 12…"; Flow's own run (`auto`) is "Flow is capturing 12 behaviours in the app (4 of 12 done)". Null for a
 * row's own click (its row says it) or with no run. */
export function showLine(run: ShowRun | null, auto = false): string | null {
  if (!run || run.clicked) return null
  const n = run.behaviours.length
  if (auto) return `Flow is capturing ${n === 1 ? 'one behaviour' : `${n} behaviours`} in the app${run.writing ? '…' : ` (${Math.min(run.done, n)} of ${n} done)`}`
  if (run.writing) return n === 1 ? 'Writing a test for one behaviour…' : `Writing a test for each of ${n} behaviours…`
  return `Showing ${Math.min(run.done + 1, n)} of ${n}…`
}

/**
 * What waits to be shown working (design.md section 19): the card's queue as the engine keeps it (`test.show_queue`),
 * and clicks made here it has not reported yet, less what the run going on already shows. In the order asked.
 */
export function showQueue(kept: string[] | null | undefined, asked: string[], run: ShowRun | null): string[] {
  const out: string[] = []
  for (const id of [...(kept ?? []), ...asked]) if (!out.includes(id) && !run?.behaviours.includes(id)) out.push(id)
  return out
}

/** The top line's word for what waits: "2 behaviours waiting to be shown". */
export const queuedLine = (n: number): string => `${n === 1 ? '1 behaviour' : `${n} behaviours`} waiting to be shown`

/** Gather evidence's button: "Gather evidence for 12 behaviours". */
export const gatherLabel = (n: number): string => `Gather evidence for ${n === 1 ? '1 behaviour' : `${n} behaviours`}`

/** Why Flow could not show it working, in one line, and the fix where there is one: `setup` opens Set up how it runs. */
export interface ShowWhy {
  text: string
  fix: 'setup' | null
}

/** The line for a card with no app to run: nothing can be shown working until it has one. */
export const NO_APP: ShowWhy = { text: "Flow can't run this app yet, so it can't show these working.", fix: 'setup' }

/** The engine's refusal or failure, as one plain line. */
export function showWhy(error: string): ShowWhy {
  const e = error.replace(/^Error:\s*/, '')
  if (/has a stack|no stack|run the app in/i.test(e)) return NO_APP
  if (/slot/i.test(e) && /(in use|free|busy|could not start)/i.test(e)) return { text: "Every app slot is in use. Stop another change's app, then try again.", fix: null }
  if (/already running/i.test(e)) return { text: 'Something else is running on this card. Try again once it ends.', fix: null }
  if (/could not write a test|draft pass failed|could not turn/i.test(e)) return { text: "Flow couldn't write a test for it this time. Try again.", fix: null }
  return { text: `Flow couldn't show it working: ${e.replace(/\.$/, '')}.`, fix: null }
}

// ------------------------------------------------------------------------------------------------ what was seen

// What reads as code, a URL, markup or a test account rather than words: kept behind Details.
const TECHNICAL = /[<>{}`$|\\]|=["']|https?:\/\/|(?:^|\s)\/[\w.-]+\/[\w.-]+|\?\w+=|%[0-9A-F]{2}|\b[A-Z]\d{2,}\b|\b\w+\(\)|\b\w+\.\w+\(|\.(?:js|ts|tsx|py|rb|go|java)\b|\b\d{3} (?:to|from) \/|^[1-5]\d\d\b|\b(?:HTTP|status) [1-5]\d\d\b|\b[a-z]\w*\.[a-z]+[A-Z]\w*/

// Test shorthand a reader without the test cannot follow (lib/flowwriting.py's `context` check, the writing rules'
// "Lines that stand alone"): a formula, "now+1h", "6 ticks", a time as code writes it ("10s").
const SHORTHAND = /\b(?:min|max|avg|sum|abs|ceil|floor|clamp|len)\([^()\n]*\)|\bnow\s*[+-]\s*\d|\b(?:\d+|one|two|three|four|five|six|seven|eight|nine|ten|twelve)\s+(?:[a-z]+\s+)?ticks?\b|(?<![\w.])(?!\d{4}s\b)\d+(?:\.\d+)?(?:ms|s|h)\b/i

/** Whether text reads as code, a URL, markup, a status line or a test account rather than words. */
export const isTechnical = (s: string): boolean => TECHNICAL.test(s)

const upper = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)
const clean = (s: string) => s.trim().replace(/[.\s]+$/, '')

/**
 * What a test saw, in plain words, with what is technical kept for Details: the text itself when it reads as words;
 * else the test's checks ("Didn't hold: the heading escapes the term. Held: the search box escapes the term."); else,
 * for a failure, that it did not do what was expected. `plainSaid` is what the test pass wrote in plain words (its
 * `seen`): it leads when there is one. Test shorthand ("6 ticks, next check now+1h") is treated like the technical.
 */
export function seenWords(observed: string, result: RecEvidence['result'], checks?: { what?: string | null; result?: string | null }[] | null, plainSaid?: string | null): { plain: string | null; raw: string | null } {
  const text = observed.trim()
  // What the test pass said it saw in plain words (its `seen`) leads; what it measured stays under Details.
  const own = plainSaid?.trim()
  if (own && !TECHNICAL.test(own)) return { plain: own, raw: text && text !== own ? text : null }
  if (!text) return { plain: null, raw: null }
  const technical = TECHNICAL.test(text)
  if (!technical && !SHORTHAND.test(text)) return { plain: text, raw: null }
  const named = (checks ?? []).filter((c) => c.what?.trim() && !TECHNICAL.test(c.what) && !SHORTHAND.test(c.what))
  const failed = named.filter((c) => c.result === 'fail').map((c) => clean(c.what!))
  const held = named.filter((c) => c.result === 'pass').map((c) => clean(c.what!))
  const said = [failed.length && `Didn’t hold: ${failed.join('; ')}.`, held.length && `Held: ${held.join('; ')}.`].filter(Boolean).join(' ')
  if (said) return { plain: upper(said), raw: text }
  // Shorthand with nothing plainer to say it with is still what the test saw: shown, not hidden.
  if (!technical) return { plain: text, raw: null }
  return { plain: result === 'fails' ? 'It didn’t do what was expected.' : null, raw: text }
}
