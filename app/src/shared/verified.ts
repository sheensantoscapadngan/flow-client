// How each item Flow shows is known (design.md "Only checked findings"): the engine sets `verified` on every item that
// claims something about the code or the change. `confirmed`: confirm-findings held it up against the code.
// `observed`: a test run saw it (a failing test). `unchecked`: a model's claim nothing checked. An unchecked item says
// so with one quiet mark, the same words everywhere, and never holds anything up or counts as serious.

// `plan`: a plan review finding about the plan's own text, with no claim about the code to check: no mark.
export type Verified = 'confirmed' | 'observed' | 'unchecked' | 'plan'

/** The one mark for an unchecked item, wherever it shows. */
export const NOT_CHECKED = 'Not checked against the code'
/** A finding the check could not settle either way (confirm-findings' `unsure`): checked, and not confirmed. */
export const NOT_CONFIRMED = 'Not confirmed in the code'
/** Under a failing test Flow explained: the failure is what the test saw; the why is the model's reading. */
export const EXPLAINED_LINE = "The test saw this fail. Why it fails, and the fix, are Flow's reading of it, not checked against the code."
/** Beside the build's own account of where it differs from the plan. */
export const DEVIATIONS_ASIDE = 'As the build reported it, not checked against the code'
/** Beside a PR's glance in the inbox. */
export const GLANCE_ASIDE = 'From the diff, before the review. Not checked against the code'

/** An item's `verified`, as the engine said it; null when it said nothing (an older engine). */
export function verifiedOf(x: { verified?: unknown } | null | undefined): Verified | null {
  const v = x?.verified
  return v === 'confirmed' || v === 'observed' || v === 'unchecked' || v === 'plan' ? v : null
}

/** The mark an item shows, or null when it is known (confirmed or observed, or nothing said). */
export function checkMark(x: { verified?: unknown; confirmation_verdict?: string | null } | null | undefined): string | null {
  if (verifiedOf(x) !== 'unchecked') return null
  return x?.confirmation_verdict === 'unsure' ? NOT_CONFIRMED : NOT_CHECKED
}
