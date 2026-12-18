// What each answer on a walkthrough choice does (behaviour/ToDecide.tsx, shared/behaviour.ts changeChoices), said on
// its button before the click and in the row after it, so a click always shows that it took and what follows.
// A risk's Fix it first is a fix to make: the engine writes it into the discussion's notes, and Flow makes it with the
// other fixes the person chose (bin/flow sync_risk_fixes). Every other answer only records the choice.

/** What the engine says became of a risk's Fix it first (bin/flow record_add `fix`): written as a fix to make, or
 * waiting for Flow's current work on the change to end first. Absent from an engine older than this. */
export type RiskFix = 'pending' | 'waiting'

export const RISK_FIX = 'Fix it first'

/** The engine's answer to recording a choice: what it says became of a risk's fix. */
export function riskFixOf(value: unknown): RiskFix | null {
  const d = value && typeof value === 'object' ? (value as { decision?: unknown }).decision : null
  const fix = d && typeof d === 'object' ? (d as { fix?: unknown }).fix : null
  return fix === 'pending' || fix === 'waiting' ? fix : null
}

/** The button's hint: what clicking it does, in a line. */
export function choiceHint(card: 'build' | 'review', option: string): string {
  if (option === RISK_FIX) return 'Records your answer and adds this to the fixes Flow makes: it makes them together, or now with Make the fixes.'
  if (option === 'Accept it') return 'Records that you accept this risk. Nothing in the code changes.'
  if (option === 'Raise it') return 'Records your answer and opens a thread with Flow about it beside this card. Nothing goes to GitHub.'
  if (option === 'Comment on it') return 'Records your answer and drafts a review comment for you to check. Nothing goes to GitHub until you post it.'
  if (option === 'Drop it') return card === 'review' ? 'Records that you leave it out of your review.' : "Records that it isn't worth raising. Nothing changes."
  return 'Records your answer.'
}

/** The row's line once the answer is recorded: what was chosen, and what happens next. */
export function choiceDoneLine(option: string, fix: RiskFix | null): string {
  if (option === RISK_FIX && fix === 'pending') return `Recorded: ${option}. Flow makes this fix with the other fixes you chose, or now with Make the fixes.`
  if (option === RISK_FIX && fix === 'waiting') return `Recorded: ${option}. Flow is working on this change, so the fix joins the fixes to make once that work ends.`
  if (option === 'Accept it') return `Recorded: ${option}. Nothing in the code changes.`
  return `Recorded: ${option}`
}

/** Whether an answer goes on to its conversation: raising a point (its thread) or commenting on a review (the draft).
 * A risk's Fix it first does not: it is a fix to make, not something to talk through first. */
export const opensConversation = (option: string, first: boolean): boolean => first && option !== RISK_FIX

/** An engine or machine that cannot record the answer: said, never taken for recorded. */
export const CANT_RECORD = "This version of Flow can't record that. Update Flow, then answer again."
