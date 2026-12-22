// A click that waits (design.md section 43, "Nothing waits on a lock you can see"): an action is never disabled
// because other work runs. Its click is taken at once and waits only for what really conflicts with it, said in
// visible words where it was clicked, with Cancel; then it goes, or says plainly why it can't. This is the pure part
// for the clicks that wait on the app's own reads and runs (a merge check, a delete check, a repair's reply, a
// command running in Try it's terminal, a start waiting for a machine's Flow update); the card's requests wait
// through their intent (shared/intent.ts savedLine).
import type { DeleteCheck, MergeReadiness } from './done'

/** What a click in Repair with Claude or Fix it with Flow waits for: Flow's reply (Undo stops it first: undoing is
 * throwing that work away), or the checks Done runs. */
export function repairWaitLine(what: 'undo' | 'try', on: 'reply' | 'checks'): string {
  if (what === 'undo') return on === 'reply' ? 'Undo: stopping Flow’s reply first, then putting the settings back.' : 'Undo: goes when the checks end.'
  return on === 'reply' ? 'Try again: goes when Flow’s reply ends.' : 'Try again: goes when the checks end.'
}

/** Merge clicked while GitHub is asked whether it can merge. */
export const MERGE_WAIT = 'Merging as soon as GitHub says it can.'

/** What a Merge clicked during the check does once the check answers: merge, or say plainly why not. */
export function mergeAfterCheck(ready: MergeReadiness | null, error: string | null, review: boolean): { go: true } | { go: false; why: string } {
  if (error || !ready) return { go: false, why: `Not merged: GitHub didn’t say whether it can merge (${error ?? 'no answer'}). Merge again to try anyway.` }
  if (!ready.ready || (review && !ready.canMerge)) return { go: false, why: `Not merged: it can’t merge yet${ready.why ? `. ${endStop(ready.why)}` : '.'}` }
  return { go: true }
}

/** What the delete confirm says while Flow checks what deleting would lose. */
export const DELETE_CHECKING = 'Checking what deleting removes: work not committed or not pushed, and what Flow runs on it…'
/** Delete clicked during that check. */
export const DELETE_WAIT = 'Deleting as soon as Flow has checked what it would lose.'

/** What a Delete clicked during the check does once the check answers: delete, ask first (work would be lost), or
 * nothing (this Flow can't delete cards; the confirm says so). */
export function deleteAfterCheck(check: DeleteCheck | null | undefined): 'delete' | 'confirm' | 'none' {
  if (!check) return 'none'
  return check.pending ? 'confirm' : 'delete'
}

/** A start that waits for a machine's Flow to be updated: a change queued for that machine, a review started there
 * from the inbox or New review. Said where it waits, with Cancel beside it, never a silent wait, and in these words
 * only: no view words it itself (tests/unit/start-waits.test.ts). This line on a tile. */
export const updateWaitLine = (machine: string): string => `Waiting for ${machine} to finish updating Flow.`
/** The same, where there is room to say what happens next: New change's page, the inbox's preview, New review. */
export const updateWaitThen = (machine: string): string => `${updateWaitLine(machine)} It starts there by itself then.`

/** A command typed in Try it's terminal while another runs: it runs next, in order. */
export const queuedCommandLine = (n: number): string => (n > 1 ? `Then, in order, when this one ends:` : 'Then, when this one ends:')

const endStop = (s: string) => (/[.!?]$/.test(s.trim()) ? s.trim() : `${s.trim()}.`)

/** An answer to a plan question sent while Flow's reply in the plan's conversation runs: it waits in the queue and goes
 * next, said on its row with Cancel (shared/planquestions.ts takingInLine). */
export const ANSWER_QUEUED = 'Goes to the plan when Flow’s reply ends.'
