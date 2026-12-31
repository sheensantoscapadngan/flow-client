// The demo's stand-in for live sessions' notes in a chat (design.md section 45), as the engine streams them: a message
// waiting behind the same conversation open in a terminal, until Take it over; the note on an older chat where an
// earlier Flow summarised the earlier messages for the agent, which opens to that summary; an answer that is whole
// before Flow's bookkeeping after it ends (`answered`), so the box frees while the turn's stream still runs; and
// replies during which the AI tool itself summarises the earlier messages (summarisingTurn), in Claude Code's own
// events.
import type { StreamLine } from '../shared/types'
import { HOLD } from './fixtures-chat-browser'

/** What a message waiting behind a terminal session says (bin/flow TERMINAL_WAIT). */
export const TERMINAL_WAIT = 'This conversation is open in the terminal: your message goes on when that session ends.'

/** What an earlier Flow gave the agent instead of the earlier messages, invented for the demo. */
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

/** The flow lines a demo turn starts with: the wait (naming the terminal's entry to take over), or the summary note
 * an earlier Flow left on a chat it moved to a fresh session. */
export function liveOpening(kind: LiveDemo, entry: string): StreamLine[] {
  const at = new Date().toISOString()
  if (kind === 'terminal') return [{ type: 'flow', event: 'waiting', terminal: true, behind: entry, message: TERMINAL_WAIT, at }]
  if (kind === 'summarised') return [{ type: 'flow', event: 'summarised', kept: { summary: DEMO_SUMMARY }, at }]
  return []
}

// ------------------------------------------------------------------------------------------------ the tool summarises

/** How long the demo's AI tool takes to summarise, and how long the reply then waits before it goes on: long enough to
 * read the status line in each. Real time, never scaled by the demo's speed. */
export const SUMMARISING_MS = 1500
export const AFTER_SUMMARISING_MS = 1200

/**
 * A reply during which the AI tool summarises the conversation's earlier messages by itself:
 * - `first`: before the reply's first words;
 * - `later`: after some words and tool calls, twice in one reply;
 * - `fails`: it cannot, after the reply's first words, and the reply goes on;
 * - `error`: it cannot, and the reply ends in an error;
 * - `restarts`: the agent ends while summarising before its first words, and the one that replaces it answers;
 * - `ends`: the agent ends while summarising after its first words, and the reply fails.
 */
export type SummarisingDemo = 'first' | 'later' | 'fails' | 'error' | 'restarts' | 'ends'

/** Which of them a demo message plays, by its words, or null. */
export function summarisingDemo(message: string): SummarisingDemo | null {
  if (/^go back over\b/i.test(message)) return 'first'
  if (/^check every column\b/i.test(message)) return 'later'
  if (/^carry on with the export\b/i.test(message)) return 'fails'
  if (/^one more pass\b/i.test(message)) return 'error'
  if (/^pick up where\b/i.test(message)) return 'restarts'
  if (/^finish the long check\b/i.test(message)) return 'ends'
  return null
}

/**
 * The lines of such a reply, as Claude Code 2.1 sends them and the engine passes them on: a `status` event when
 * summarising starts (`compacting`) and one when it ends (`compact_result`: success or failed), then, only when it
 * worked, the mark that the earlier messages were replaced (`compact_boundary`) and the summary as a message of the
 * tool's own. `ended`: the lines hold the reply's failed end, so the player adds no end of its own. `n` keeps ids apart
 * between turns.
 */
export function summarisingTurn(kind: SummarisingDemo, n: number): { lines: StreamLine[]; ended: boolean } {
  const at = () => new Date().toISOString()
  const hold = (ms: number) => ({ type: HOLD, ms }) as unknown as StreamLine
  const init: StreamLine = { type: 'system', subtype: 'init', model: 'claude-haiku-5-5' }
  const requesting: StreamLine = { type: 'system', subtype: 'status', status: 'requesting' }
  const started: StreamLine = { type: 'system', subtype: 'status', status: 'compacting', compact_output_chars: 0 }
  const worked: StreamLine[] = [
    { type: 'system', subtype: 'status', status: null, compact_result: 'success' },
    { type: 'system', subtype: 'compact_boundary', compact_metadata: { trigger: 'auto', pre_tokens: 30902, post_tokens: 11394 } },
    { type: 'user', isSynthetic: true, message: { role: 'user', content: [{ type: 'text',
      text: 'This session is being continued from a previous conversation that ran out of context. The summary below covers the earlier portion of the conversation.' }] } }
  ]
  const failed: StreamLine = { type: 'system', subtype: 'status', status: null, compact_result: 'failed', compact_error: 'too_few_groups' }
  const said = (id: string, text: string): StreamLine[] => [
    { type: 'stream_event', event: { type: 'message_start', message: { id } } },
    { type: 'stream_event', event: { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } } },
    { type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } } },
    { type: 'assistant', message: { id, content: [{ type: 'text', text }] } }
  ]
  const tool = (id: string, name: string, input: Record<string, unknown>, output: string): StreamLine[] => [
    { type: 'assistant', message: { id: `msg_${id}`, content: [{ type: 'tool_use', id, name, input }] } },
    { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: output }] } }
  ]
  const done: StreamLine = { type: 'result', subtype: 'success', duration_ms: 5200 }
  // As the engine ends a turn whose agent failed: its error, the turn's end, and the command's exit.
  const fails = (): StreamLine[] => [
    { type: 'flow', event: 'error', message: 'Claude exited with code 1', at: at() },
    { type: 'flow', event: 'turn_end', code: 1, at: at() },
    { type: 'flow', event: 'exit', code: 1, at: at() }
  ]
  const id = `msg_sum_${n}`
  switch (kind) {
    case 'first':
      return { ended: false, lines: [init, requesting, started, hold(SUMMARISING_MS), ...worked, hold(AFTER_SUMMARISING_MS),
        ...said(id, 'The export keeps the email and joined date columns, in that order, and an empty list writes the header row only.'), done] }
    case 'later':
      return { ended: false, lines: [init, requesting,
        ...said(`${id}_a`, 'I will check each column against the export.'),
        ...tool(`toolu_sum_${n}_a`, 'Read', { file_path: '/fixture/repo/members/export.js' }, 'email,joined'),
        requesting, started, hold(SUMMARISING_MS), ...worked, hold(AFTER_SUMMARISING_MS),
        ...tool(`toolu_sum_${n}_b`, 'Bash', { command: 'npm test', description: 'Run the export tests' }, 'Tests: 12 passed'),
        requesting, started, hold(SUMMARISING_MS / 3), ...worked,
        ...said(`${id}_b`, 'Every column matches: email first, then the joined date.'), done] }
    case 'fails':
      return { ended: false, lines: [init, requesting,
        ...said(`${id}_a`, 'Carrying on with the export.'),
        requesting, started, hold(SUMMARISING_MS), failed, hold(AFTER_SUMMARISING_MS),
        ...said(`${id}_b`, 'The header row is written first, then one row for each member.'), done] }
    case 'error':
      return { ended: true, lines: [init, requesting, started, hold(SUMMARISING_MS), failed,
        { type: 'result', subtype: 'error_during_execution', is_error: true, duration_ms: 1600 }, ...fails()] }
    case 'restarts':
      // The agent ended while it summarised: Flow starts another for the same message (lib/flowsessions.py _retry), and
      // all the chat sees of it is the new agent's own start.
      return { ended: false, lines: [init, requesting, started, hold(SUMMARISING_MS), init, requesting, hold(AFTER_SUMMARISING_MS),
        ...said(id, 'Picking up from the export: the columns are settled, and the empty list is next.'), done] }
    case 'ends':
      return { ended: true, lines: [init, requesting,
        ...said(`${id}_a`, 'Checking the long list now.'),
        ...tool(`toolu_sum_${n}_a`, 'Read', { file_path: '/fixture/repo/members/export.js' }, 'email,joined'),
        requesting, started, hold(SUMMARISING_MS), ...fails()] }
  }
}
