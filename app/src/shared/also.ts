// The same problem from several sources, folded under one finding (bin/flow fold_sources, design.md "Answered once"):
// what its row says of the others, once, in plain words. The engine folds; this only words what it sends.
import { stageName } from './logic'
import type { Finding, FindingAlso } from './types'

const lowerFirst = (t: string) => (/^[A-Z][a-z]/.test(t) ? t.charAt(0).toLowerCase() + t.slice(1) : t)

/** "a", "a and b", "a, b and c". */
function listed(xs: string[]): string {
  return xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`
}

/** One place it was also found, as a reader says it: "the security review", "the security review on older code",
 * "your review of this branch", "the fix rounds", "the merge check", the failing test “Checkout with a coupon”. */
export function alsoPlace(a: FindingAlso): string {
  const review = a.review ? `the ${lowerFirst(stageName(a.review))}` : 'another review'
  switch (a.found_in) {
    case 'stale': return `${review} on older code`
    case 'own_review': return 'your review of this branch'
    case 'deferred': return 'the fix rounds'
    case 'merge': return 'the merge check'
    case 'test': return a.name ? `the failing test “${a.name.replace(/^["“]|["”]$/g, '')}”` : 'a failing test'
    default: return review
  }
}

/**
 * "Also found by the security review on older code and the failing test “Checkout with a coupon”.": where else the
 * finding was found, each place once, never the finding's own review again. Null when nothing else found it.
 */
export function alsoFoundBy(f: Pick<Finding, 'also' | 'review' | 'stale'>): string | null {
  const own = f.review ? alsoPlace({ found_in: f.stale ? 'stale' : 'current', review: f.review }) : null
  const places = [...new Set((f.also ?? []).map(alsoPlace))].filter((p) => p !== own)
  return places.length ? `Also found by ${listed(places)}.` : null
}

/**
 * "The walkthrough also raises this as a risk: Slow imports on large shops.": the walkthrough's choices that restate
 * the finding (bin/flow fold_choices), decided with it. Null when none does.
 */
export function restatedBy(f: Pick<Finding, 'choices'>): string | null {
  const cs = f.choices ?? []
  if (!cs.length) return null
  const risks = cs.filter((c) => c.kind === 'risk').map((c) => c.title)
  const points = cs.filter((c) => c.kind === 'raise').map((c) => c.title)
  const parts = [risks.length ? `as ${risks.length === 1 ? 'a risk' : 'risks'}: ${risks.join('; ')}` : '',
    points.length ? `as ${points.length === 1 ? 'a point worth raising' : 'points worth raising'}: ${points.join('; ')}` : ''].filter(Boolean)
  const said = parts.join(', and ')
  return `The walkthrough also raises this ${said}${/[.!?]$/.test(said) ? '' : '.'}`
}
