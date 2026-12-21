// A review that did not finish (design.md section 24, "A review that did not finish"): the Next panel's sentence names
// the reviews that failed, as the app names them elsewhere, and says why in a line: the engine's plain explanation of a
// cause it knows (lib/flowfailure.py CAUSES), else the first useful line the tool printed. Show details opens each one's
// log; Try again reruns only those (the engine reruns the reviews that are not current). No I/O: unit tested.
import type { FailedReview, NeedsYou } from './types'
import { switchModelAct, type SwitchModelAct } from './models'
import { stageName } from './logic'

const MAX_NAMED = 3

/** The failed reviews from the stop; an older engine sends only their stages, comma-separated, in `detail`. */
export function failedReviews(n: Pick<NeedsYou, 'reviews' | 'detail'>): FailedReview[] {
  if (n.reviews?.length) return n.reviews
  return (n.detail ?? '').split(',').map((x) => x.trim()).filter(Boolean)
    .map((lane) => ({ lane, name: lowerFirst(stageName(lane)) }))
}

const lowerFirst = (s: string) => s.replace(/^[A-Z](?=[a-z])/, (c) => c.toLowerCase())
const upperFirst = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)
const stripEnd = (s: string) => s.trim().replace(/[.\s]+$/, '')

/** "a", "a and b", "a, b and c". */
function listed(xs: string[]): string {
  return xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`
}

/**
 * Who did not finish: "The security review", "The security and usability reviews", "The security review and the
 * simplicity check", "The bugs, security and 4 other reviews". Claude's and Codex's halves of a review are one review.
 */
export function failedNames(list: FailedReview[]): string {
  const names = [...new Set(list.map((r) => lowerFirst(r.name || stageName(r.lane))))]
  if (!names.length) return "One of Flow's reviews"
  const reviews = names.filter((n) => / review$/.test(n)).map((n) => n.replace(/ review$/, ''))
  const others = names.filter((n) => !/ review$/.test(n))
  if (names.length > MAX_NAMED) {
    const words = [...reviews, ...others.map((n) => n.replace(/ check$/, ''))]
    return upperFirst(`the ${words[0]}, ${words[1]} and ${names.length - 2} other reviews`)
  }
  const parts = [...(reviews.length ? [`the ${listed(reviews)} review${reviews.length > 1 ? 's' : ''}`] : []), ...others.map((n) => `the ${n}`)]
  return upperFirst(listed(parts))
}

/** Why one failed, as a sentence: the engine's explanation, else what the tool said. Empty when it said nothing. */
export function failedWhy(r: FailedReview): string {
  if (r.says) return `${stripEnd(r.says)}.`
  return r.line ? `It ended with: ${stripEnd(r.line)}.` : ''
}

/**
 * The Next panel's sentence: who did not finish, then why. One reason for all of them (the usual case: the machine
 * refuses every Claude step) is said once; different reasons say the first one's, naming its review.
 */
export function failedSays(list: FailedReview[]): string {
  const who = `${failedNames(list)} didn't finish.`
  const reasons = [...new Set(list.map(failedWhy).filter(Boolean))]
  if (!reasons.length) return who
  if (reasons.length === 1 && list.every((r) => failedWhy(r))) return `${who} ${reasons[0]}`
  const first = list.find((r) => failedWhy(r))!
  const name = upperFirst(first.name || stageName(first.lane))
  return first.says ? `${who} ${name}: ${failedWhy(first)}` : `${who} The ${lowerFirst(name)} ended with: ${stripEnd(first.line ?? '')}.`
}

/**
 * The switch for a review whose tool refused the model its role is set to, as on a card's own stop (shared/models.ts):
 * the role set to its family's current model, then `action` (the command that runs the failed reviews again). Null
 * for any other failure. `list`: the first refused one's, since one switch is one role.
 */
export function failedSwitch(list: FailedReview[], action: string | null): SwitchModelAct | null {
  const refused = list.find((r) => r.model)
  return refused?.model ? switchModelAct(refused.model, action) : null
}
