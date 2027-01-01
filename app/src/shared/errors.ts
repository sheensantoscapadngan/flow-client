// What flow's app API says when it refuses, as one sentence a person can read: never its JSON, a pid or a stack.
import { sshProblem } from './machines'
import { engineReason, lastSaid } from './display'
import { isReason, reasonLine } from './reasons'

/** A reason that is a word for the app, never words to show: a code of lib/flowreasons.json (`failed.worktree_gone`),
 * or a refusal word of the engine's own, from before the codes or from a Flow older than this app (`no_chat`,
 * `no_repo`). Words to show have spaces. */
const REASON_WORD = /^[a-z][a-z0-9]*(?:[._][a-z0-9]+)*$/

/**
 * The engine's refusal words whose text names what it didn't find by its id ("no chat review on this card"), in the
 * app's words instead. An unknown chat is mostly one a Flow older than this app doesn't have yet (a review's own chat,
 * Plan), on a machine not updated yet.
 */
const REFUSED: Record<string, string> = {
  no_chat: 'That chat isn’t one Flow knows here. If the card runs on another machine, its Flow may be older than this app’s: try again once it’s updated.'
}

const PROBLEM = 'Flow ran into a problem. Try again.'

/** One sentence from an error answer: the app's words for its reason code (shared/reasons.ts), or for a refusal word
 * of the engine's that names an id (REFUSED), when it has one, never the engine's free text then; else the engine's
 * `{error, reason}` (or plain text), with a reason that is a word for the app left out (REASON_WORD), or the status
 * when it said nothing. */
export function apiError(status: number, body: string): string {
  let error = body.trim()
  let reason = ''
  try {
    const j = JSON.parse(error) as { error?: unknown; reason?: unknown; message?: unknown; fields?: unknown }
    if (j && typeof j === 'object') {
      if (isReason(j.reason)) return reasonLine({ code: j.reason, fields: j.fields && typeof j.fields === 'object' ? j.fields as Record<string, unknown> : {} })
      if (typeof j.reason === 'string' && Object.prototype.hasOwnProperty.call(REFUSED, j.reason)) return REFUSED[j.reason]
      error = typeof j.error === 'string' ? j.error : typeof j.message === 'string' ? j.message : ''
      reason = typeof j.reason === 'string' ? j.reason : ''
    }
  } catch {
    // plain text
  }
  // A reason code (lib/flowreasons.json: failed.worktree_gone) or an engine's refusal word (no_repo) is for the app to
  // word, never words to show.
  if (REASON_WORD.test(reason)) reason = error ? '' : "Flow couldn't do that. Try again"
  // An action an older engine doesn't know (Open the PR now before API level 19) is the same: too old, not a fault.
  if (status === 404 && (!error || /no such endpoint|unknown action/i.test(error)))
    return 'This copy of Flow is too old for that. Update Flow, then try again.'
  if (!error && !reason) return status >= 500 ? PROBLEM : `Flow did not accept that (${status}).`
  return sentence(reason && reason !== error ? (error ? `${clause(error)}: ${clause(reason)}` : reason) : error) || PROBLEM
}

/** The engine's words, tidied: the first line, no pid, no trailing period (the sentence adds one). */
const clause = (s: string) =>
  s.split('\n')[0].replace(/(?<!\s)\s*\(pid \d+\)/g, '').replace(/\s+/g, ' ').trim().replace(/(?<![.:;,])[.:;,]+$/, '')

/** The engine's or a program's words where a sentence of the app's carries on with them ("Cleanup stopped: …"): one
 * short line with no internal names, no path or file of Flow's, no code marks and no mark at its end, the first letter
 * as written (shared/display.ts engineReason). Empty when it said nothing. */
export const reasonWords = (s: string | null | undefined): string => engineReason(s)

/** Capitalised, ended, and short; no internal names (an ID, a decision's subject), no path or file of Flow's and no
 * code marks. */
export function sentence(s: string | null | undefined): string {
  let t = reasonWords(s)
  if (!t) return ''
  // A repository or a path keeps its own spelling at the start of a sentence too: "acme/api is no longer here."
  if (!/^[\w.@~-]*\/\S/.test(t)) t = t[0].toUpperCase() + t.slice(1)
  return /[.!?…]$/.test(t) ? t : `${t}.`
}

/** How a command that stopped ended, as one sentence, from the end of all it printed (a stream's exit `error`, a
 * queued start's): its last line with anything in it. */
export const endedWith = (output: string | null | undefined): string => sentence(lastSaid(output))

/** An error as the renderer gets it from the main process, without Electron's "Error invoking remote method" wrapper. */
export function plainError(e: unknown): string {
  const m = String((e as Error)?.message ?? e).replace(/^Error invoking remote method '[\w-]+': (?:\w*Error: )?/, '').trim()
  // ssh's own words never reach the person: another machine that couldn't be reached says so plainly.
  const out = m.startsWith('{') ? apiError(0, m) : sentence(m)
  // Words that were only where a log is leave nothing to show: it says that it failed.
  return sshProblem(m.startsWith('{') ? out : m) ?? (out || (m ? PROBLEM : ''))
}

/** A failed action as a toast says it: "Couldn't start the build: the worktree has uncommitted changes." */
export function couldnt(verb: string, e: unknown): string {
  // "Flow approve stopped: <why>" says the verb twice; the reason is what is left.
  const why = (e == null || e === '' ? '' : plainError(e)).replace(/^Flow \w+ (?:stopped|failed|refused)(?::\s*|\.$)/, '')
  if (!why) return `Couldn't ${verb}.`
  // "The worktree…" reads on after the colon in lower case; "GitHub…", "PR…" and "Flow…" keep theirs.
  const rest = /^[A-Z][a-z]*(?=[\s,.:;']|$)/.test(why) && !/^(?:I|Flow)\b/.test(why) ? why[0].toLowerCase() + why.slice(1) : why
  return `Couldn't ${verb}: ${rest}`
}

const VERBS: Record<string, string> = {
  approve: 'start the build',
  run: 'start building',
  finish: 'finish',
  stop: 'stop',
  test: 'start the test',
  draft: 'draft the comments',
  post: 'post the review',
  followup: 'check the new commits',
  review: 'start the review',
  'run-code': 'run their code',
  fix: 'make the fixes',
  'update-base': 'bring in the base branch',
  'update-base-push': 'push the update',
  'update-base-undo': 'undo the update',
  'update-base-accept': 'use what Flow resolved',
  'pr-now': 'open the pull request',
  pr: 'open the pull request',
  'merge-check': 'check the merge',
  'revise-plan': 'revise the plan',
  'change-here': 'make the change here',
  'change-match': 'make the code match the plan',
  'change-undo': 'undo your edit'
}

/** The words for an action in "Couldn't …". */
export const actionVerb = (action: string) => VERBS[action] ?? 'do that'

/** What the main process says when flow home runs but is too busy to answer in time (a Mac under load): the service
 * is there and the app is waiting on it, which is not the same as "Can't reach Flow". */
export const FLOW_BUSY = 'Flow is busy — reconnecting…'

/** A card's line while its status cannot be read: busy or unreachable, then that it shows the `what` as it last was. */
export function offlineLine(error: string | null | undefined, what: 'change' | 'review'): string {
  return (error ?? '').includes(FLOW_BUSY)
    ? `${FLOW_BUSY} This is the ${what} as it last was; its actions wait until Flow answers.`
    : `Can't reach Flow. This is the ${what} as it last was; its actions wait until Flow is back.`
}
