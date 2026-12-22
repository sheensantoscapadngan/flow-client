// A decided row on the Decisions tab (design.md section 19), read at a glance. A decision on a finding or a review
// point keeps the engine's one-word answer ("drop", "change", "note", "deferred"), which on its own does not say what
// it acts on: the row shows what happens instead ("Won’t fix", "Changed in the code"), as a small chip. And each thing
// is said once: a reason that only says the title again is left out, and so are the words that say nothing the chip
// doesn't ("Nothing says yet what you would see if this is followed.").
import { displayText } from './display'
import type { FollowedView, RecDecision } from './record'
import type { Finding } from './types'

export interface Outcome {
  label: string
  /** Changed in the code reads ready; the rest are quiet. */
  tone: 'ready' | 'neutral'
}

type CardKind = 'build' | 'review'

const READY = (label: string): Outcome => ({ label, tone: 'ready' })
const QUIET = (label: string): Outcome => ({ label, tone: 'neutral' })
const LATER = QUIET('Left for later')

// `flow decide` words a note it wrote itself with these (bin/flow `decide`); the chip says the same.
const DECIDE_PREFIX = /^(?:fix it|not worth acting on|noted|deferred to later work):\s*/i
const DEFERRED = /^deferred to later work:/i

// Each source's answers, as what happens (lib/flowrecord.py OPTIONS; bin/flow `decide` and the discuss skill). The
// app's own words for a triage answer ("Ask the author") are there too: a record derived from the status has them.
const TRIAGE: Record<string, Outcome> = {
  comment: QUIET('Will comment'), ask: QUIET('Will ask the author'), 'ask the author': QUIET('Will ask the author'), drop: QUIET('Not raising it')
}
const OUTCOMES: Record<string, Record<string, Outcome>> = {
  // A point in the discussion: on your own change, change the code, drop the point or keep it as a note; on someone
  // else's PR, also a comment or a question for its author (on a review, drop is not raising it).
  discuss: { change: READY('Changed in the code'), drop: QUIET('Won’t fix'), note: QUIET('Noted, no change'), comment: TRIAGE.comment, ask: TRIAGE.ask },
  triage: TRIAGE,
  // What the review-fix loop did with a finding it did not fix.
  review_fix_loop: {
    applied: READY('Fixed in the code'), changed: READY('Fixed in the code'), fixed: READY('Fixed in the code'),
    deferred: QUIET('Left for later'), rejected: QUIET('Won’t fix'), out_of_scope: QUIET('Out of scope')
  },
  plan_review: { changed: QUIET('Plan changed'), kept: QUIET('Plan kept') },
  deviation: { deviated: QUIET('Built differently from the plan') },
  followup: {
    addressed: READY('Addressed'), partly: QUIET('Partly addressed'), 'pushed-back': QUIET('Author disagreed'),
    open: QUIET('Still open'), reopened: QUIET('Reopened')
  }
}

/**
 * What a decision on a finding or a review point does, in words, or null for an answer that already says it (a plan
 * question's "24 hours"). `kind` is the card's: dropping a point on someone else's PR is not raising it.
 */
export function outcomeOf(d: Pick<RecDecision, 'source' | 'chosen' | 'title' | 'why' | 'pending'>, kind?: CardKind): Outcome | null {
  if (d.chosen === null || !d.source) return null
  const word = d.chosen.trim().toLowerCase()
  const out = OUTCOMES[d.source]?.[word]
  if (!out) return null
  if (d.source === 'discuss') {
    // A change decided in the app and not made yet; a note `flow decide` kept for later work.
    if (word === 'change' && d.pending) return QUIET('Not changed yet')
    if (word === 'note' && (DEFERRED.test(d.title.trim()) || DEFERRED.test(d.why.trim()))) return LATER
    if (word === 'drop' && kind === 'review') return TRIAGE.drop
  }
  return out
}

/** What a build card's finding decided says on its folded row: what the record's chip says (a fix made, "Changed in
 * the code"; a fix waiting says Fix pending on the row itself). */
export const findingDecided = (d: NonNullable<Finding['decided']>): string =>
  (d.choice === 'defer' ? LATER : OUTCOMES.discuss[d.choice === 'fix' ? 'change' : d.choice]).label

/** The row's title without the words `flow decide` put before it, which its chip says ("not worth acting on: …"). */
export function outcomeTitle(d: Pick<RecDecision, 'title'>): string {
  const t = d.title.replace(DECIDE_PREFIX, '')
  return t ? t.charAt(0).toUpperCase() + t.slice(1) : d.title
}

const words = (t: string) => displayText(t).replace(DECIDE_PREFIX, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()

/**
 * Whether `text` only says `of` again: the same words, a part of them, or nearly all the same words (a full stop or
 * a word changed). Empty text says nothing, so restates nothing.
 */
export function restates(text: string | null | undefined, of: string | null | undefined): boolean {
  const a = words(text ?? '')
  const b = words(of ?? '')
  if (!a || !b) return false
  if (` ${b} `.includes(` ${a} `)) return true
  const mine = a.split(' ')
  const theirs = new Set(b.split(' '))
  const shared = mine.filter((w) => theirs.has(w)).length
  return shared / Math.max(mine.length, theirs.size) >= 0.85
}

/** The reason a decided row shows under its title: none when it only says the title again. */
export function rowReason(d: Pick<RecDecision, 'title' | 'why'>): string {
  return d.why && !restates(d.why, d.title) ? d.why : ''
}

/**
 * The quiet line under a decision's status, or null when it says nothing the chip doesn't: "Not seen yet" with
 * nothing named to look for is all there is to say.
 */
export function followedWhy(f: Pick<FollowedView, 'state' | 'why' | 'expect' | 'codeOnly'>): string | null {
  if (f.state === 'unseen' && !f.expect.length && !f.codeOnly) return null
  return f.why || null
}
