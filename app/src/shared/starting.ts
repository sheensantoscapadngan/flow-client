// What a click says between the press and the work showing up (design.md section 30, "Clicks answer at once"): the
// action's own words at once ("Starting the build…"), that it is still starting past a while, and that it didn't start
// past a longer one, with Try again. The renderer's intents (renderer/src/intent.ts) keep the clock.

/** Past this, still nothing from the engine: the line says it is still starting (never a quiet reset). */
export const STILL_MS = 15_000

/**
 * Past this, it didn't start: the line says so and offers Try again, and the button is free again. A healthy start
 * shows in the card's status within a few seconds (flow home answers the POST once it has spawned the command, which
 * takes the card's lock at once); on another machine over SSH, or a Mac under load where the polls back off, it can
 * take tens of seconds. A minute is past any healthy start, and still short enough that a person waiting on the button
 * hears back before they give up on it.
 */
export const GAVE_UP_MS = 60_000

/** Each action that starts a run on the card: what it says while starting, and what it is, for "… didn't start".
 * Drafting the comments is not one: Flow starts it by itself, and the card says it is drafting from the moment it is
 * asked for (shared/review.ts drafting). */
const WORDS: Record<string, [doing: string, what: string]> = {
  run: ['Starting the build', 'The build'],
  approve: ['Starting the plan review', 'The plan review'],
  'revise-plan': ['Revising the plan', 'Revising the plan'],
  test: ['Starting the test pass', 'The test pass'],
  finish: ['Starting the final checks', 'The final checks'],
  pr: ['Opening the pull request', 'Opening the pull request'],
  'pr-now': ['Opening the pull request', 'Opening the pull request'],
  stop: ['Stopping', 'Stopping'],
  post: ['Posting your review', 'Posting your review'],
  followup: ['Checking the new commits', 'Checking the new commits'],
  review: ['Starting the review', 'The review'],
  'run-code': ['Starting their code', 'Running their code'],
  'update-base': ['Bringing in the base branch', 'Bringing in the base branch'],
  'change-match': ['Starting the fix', 'The fix'],
  'change-here': ['Starting the change', 'The change'],
  fix: ['Starting the fixes', 'The fixes'],
  // A test played again in Flow's browser (design.md section 41): the pane's replay tab says it, not the card.
  replay: ['Starting the replay', 'The replay']
}

/** Whether a click's starting line shows its Cancel: an action it has words for, until it gives up. Otherwise the
 * request's own row under the panel carries its Cancel (shared/intent.ts workRows). */
export const startingCancels = (start: { action: string; late: boolean; cancel?: () => void }): boolean =>
  Boolean(start.cancel) && !start.late && start.action in WORDS

export type StartingPhase = 'starting' | 'slow' | 'late'

/** Where a start is, `ms` after the press. */
export const startingPhase = (ms: number): StartingPhase => (ms >= GAVE_UP_MS ? 'late' : ms >= STILL_MS ? 'slow' : 'starting')

const lower = (s: string) => s.replace(/^./, (c) => c.toLowerCase())

/**
 * The card's line while an action starts: "Starting the build…", then "Still starting the build · Flow hasn't
 * picked it up yet", then "The build didn't start within a minute." (with Try again); null for an action that starts
 * no run.
 */
export function startingWords(action: string, phase: StartingPhase): string | null {
  const w = WORDS[action]
  if (!w) return null
  if (phase === 'starting') return `${w[0]}…`
  if (phase === 'slow') return action === 'stop' ? 'Still stopping · Flow hasn’t stopped it yet' : `Still ${lower(w[0])} · Flow hasn’t picked it up yet`
  return action === 'stop' ? 'It hasn’t stopped after a minute.' : `${w[1]} didn’t start within a minute.`
}
