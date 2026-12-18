// A finding a later check gave a new key, decided before under its old one (bin/flow with_earlier, design.md section
// 19): the words its row says about that decision.
import type { EarlierDecision } from './types'

const WORDS: Record<EarlierDecision['choice'], string> = { fix: 'Fix it', drop: 'Drop', note: 'Note', defer: 'Later' }

/** The decision in a word or two: "Drop", "Fix it (made)". */
export function earlierChoice(e: Pick<EarlierDecision, 'choice' | 'made'>): string {
  const word = WORDS[e.choice] ?? e.choice
  return e.choice === 'fix' && e.made ? `${word} (made)` : word
}

/** On a row asked again with its earlier answer (tier c, design.md "Answered once"), in the words a walkthrough
 * choice uses for the same thing: "You answered this before as: Drop, only admins see it." */
export function earlierLine(e: Pick<EarlierDecision, 'choice' | 'made' | 'note'>): string {
  const note = (e.note ?? '').trim().replace(/[.\s]+$/, '')
  return `You answered this before as: ${earlierChoice(e)}${note ? `, ${note}` : ''}.`
}

/** Under it: why it is asked again. */
export const EARLIER_CHANGED = 'The code it points at changed since, so Flow asks again.'

/** Or, when it was asked again because it reads too differently to be sure: what it read then, as a walkthrough
 * choice says it. Null when the code changed (EARLIER_CHANGED says why), or the engine did not say. */
export function earlierReadLine(e: Pick<EarlierDecision, 'why' | 'read'>): string | null {
  return e.why === 'reworded' && e.read ? `It read then: ${e.read}` : null
}

/** Why it is asked again, in one line, by the engine's `why` (lib/flowcarry.py tier c): the code it rested on
 * `changed` (EARLIER_CHANGED), or it was only `reworded` ("Reworded since you decided it.", with what it read then).
 * The code line is said only when the code changed: never for a rewording over code that is the same. An older engine
 * that sends no `why` says the code changed only by `unchanged: false`. */
export function earlierWhyLine(e: Pick<EarlierDecision, 'why' | 'read' | 'unchanged'>): string | null {
  if (e.why === 'reworded') return `${EARLIER_REWORDED}${e.read ? ` It read then: ${e.read}` : ''}`
  if (e.why === 'changed' || (!e.why && e.unchanged === false)) return EARLIER_CHANGED
  return null
}
export const EARLIER_REWORDED = 'Reworded since you decided it.'

/** The badge on a row asked again with an earlier answer beside it (tier c): never "Decided before", which is a carried
 * row's (tier b, settled silently). The same on findings and on walkthrough risk cards. */
export const ASKED_AGAIN = 'Asked again'

/** A row settled by that decision, the code unchanged: "Decided before: Drop". */
export const decidedBeforeLabel = (e: Pick<EarlierDecision, 'choice' | 'made'>): string => `Decided before: ${earlierChoice(e)}`

/** The fold of those rows, closed. */
export const decidedBeforeFold = (n: number): string => `Found again, decided before · ${n}`

/** An early row's mark, and what it says on hover. */
export const EARLY_MARK = 'Early'
export const EARLY_TITLE = 'Early: the reviews are still running.'
