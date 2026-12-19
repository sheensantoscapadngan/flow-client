// The demo's stand-in for live sessions' notes in a chat (design.md section 45), as the engine streams them: a message
// waiting behind the same conversation open in a terminal, until Take it over; the note where Flow summarised the
// earlier messages for the agent, which opens to that summary; and an answer that is whole before Flow's bookkeeping
// after it ends (`answered`), so the box frees while the turn's stream still runs.
import type { StreamLine } from '../shared/types'

/** What a message waiting behind a terminal session says (bin/flow TERMINAL_WAIT). */
export const TERMINAL_WAIT = 'This conversation is open in the terminal: your message goes on when that session ends.'

/** What the agent was given instead of the earlier messages, invented for the demo. */
export const DEMO_SUMMARY = [
  'The person is checking the members export before it ships.',
  '- Settled: the CSV keeps the email and joined date columns, in that order.',
  '- Settled: an empty list exports a header row only.',
  '- Open: whether the export should skip members who left.',
  'They prefer short answers with the file and line named.'
].join('\n')

/** How long the demo's bookkeeping runs after an answer is whole: long enough to see the box free while it runs. */
export const BOOKKEEPING_MS = 2500

export type LiveDemo = 'terminal' | 'summarised' | 'answered'

/** Which of the live sessions' notes a demo message shows, by its words, or null. */
export function liveDemo(message: string): LiveDemo | null {
  if (/^are you there\b/i.test(message)) return 'terminal'
  if (/^remind me\b/i.test(message)) return 'summarised'
  if (/^and the empty list\b/i.test(message)) return 'answered'
  return null
}

/** The flow lines a demo turn starts with: the wait (naming the terminal's entry to take over) or the summary note. */
export function liveOpening(kind: LiveDemo, entry: string): StreamLine[] {
  const at = new Date().toISOString()
  if (kind === 'terminal') return [{ type: 'flow', event: 'waiting', terminal: true, behind: entry, message: TERMINAL_WAIT, at }]
  if (kind === 'summarised') return [{ type: 'flow', event: 'summarised', kept: { summary: DEMO_SUMMARY }, at }]
  return []
}
