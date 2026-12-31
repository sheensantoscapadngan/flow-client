// The AI tool summarises a long conversation by itself, and the chat says so from the tool's own events (design.md
// section 45, "The tool summarises"): the status line while it does, one quiet line under the reply once the earlier
// messages were replaced, and nothing left of it when it fails, when the agent starts again, or when the reply ends.
// The events are Claude Code 2.1's, as it sends them when run the way Flow runs it.
import { describe, expect, it } from 'vitest'
import { liveStatus, splitTurn, toChat, turnSignature, type ChatTurn } from '@shared/chat'
import { summarisingDemo, summarisingTurn, type SummarisingDemo } from '../../src/main/fixtures-live'

type Line = Record<string, any> & { type: string }
const SAYS = 'Summarising earlier messages…'
const said: Line = { type: 'user_message', text: 'what did we settle about the export?' }
const start: Line = { type: 'flow', event: 'turn_start', text: said.text }
const init: Line = { type: 'system', subtype: 'init', session_id: 's1', model: 'claude-haiku-5-5' }
const requesting: Line = { type: 'system', subtype: 'status', status: 'requesting', session_id: 's1' }
const compacting: Line = { type: 'system', subtype: 'status', status: 'compacting', compact_output_chars: 0, session_id: 's1' }
const worked: Line = { type: 'system', subtype: 'status', status: null, compact_result: 'success', session_id: 's1' }
const failed: Line = { type: 'system', subtype: 'status', status: null, compact_result: 'failed', compact_error: 'too_few_groups', session_id: 's1' }
const boundary: Line = { type: 'system', subtype: 'compact_boundary', session_id: 's1',
  compact_metadata: { trigger: 'auto', pre_tokens: 30902, post_tokens: 11394, cumulative_dropped_tokens: 19508, duration_ms: 4202 } }
const summary: Line = { type: 'user', isSynthetic: true, session_id: 's1', message: { role: 'user', content: [{ type: 'text',
  text: 'This session is being continued from a previous conversation that ran out of context.' }] } }
const words = (id: string, text: string): Line => ({ type: 'assistant', message: { id, content: [{ type: 'text', text }] } })
const read = (id: string): Line => ({ type: 'assistant', message: { id: `m_${id}`, content: [{ type: 'tool_use', id, name: 'Read', input: { file_path: '/shop/export.js' } }] } })
const result: Line = { type: 'result', subtype: 'success', duration_ms: 4000 }
const end: Line = { type: 'flow', event: 'turn_end', code: 0 }
const last = (lines: Line[]): ChatTurn => {
  const turns = toChat(lines)
  return turns[turns.length - 1]
}
const summaryNotes = (t: ChatTurn) => t.notes.filter((n) => n.kind === 'summary')

describe('the AI tool summarising the earlier messages', () => {
  it('says so on the status line before the reply\'s first words, and goes back to the usual words when it ends', () => {
    const before = last([said, start, init, requesting])
    expect([before.summarising, liveStatus(before)]).toEqual([undefined, 'Starting…'])
    const during = last([said, start, init, requesting, compacting])
    expect([during.summarising, liveStatus(during)]).toEqual([true, SAYS])
    const after = last([said, start, init, requesting, compacting, worked, boundary, summary])
    expect([after.summarising, liveStatus(after)]).toEqual([undefined, 'Starting…'])
  })

  it('says so after words and tool calls too, before anything else the status line would say', () => {
    const lines = [said, start, init, words('a', 'I will check each column.'), read('t1'), compacting]
    const during = last(lines)
    expect(liveStatus(during)).toBe(SAYS)
    // The call it was on is still running: without the summarising, the line would name it.
    expect(liveStatus({ ...during, summarising: undefined })).toBe('Reading export.js…')
    expect(liveStatus(last([...lines, worked]))).toBe('Reading export.js…')
    // A reply that is only words so far: the same line.
    expect(liveStatus(last([said, start, init, words('a', 'Carrying on.'), compacting]))).toBe(SAYS)
  })

  it('changes what the chat draws when it starts and when it ends, with no new step in between', () => {
    const lines = [said, start, init, words('a', 'Carrying on.')]
    const [before, during, after] = [lines, [...lines, compacting], [...lines, compacting, failed]].map((l) => last(l))
    expect(before.steps.length).toBe(during.steps.length)
    expect(turnSignature(during)).not.toBe(turnSignature(before))
    expect(turnSignature(after)).not.toBe(turnSignature(during))
    expect(turnSignature(after)).toBe(turnSignature(before))
  })

  it('leaves one quiet line under the reply, with nothing to open, however many times the tool summarised in it', () => {
    const t = last([said, start, init, compacting, worked, boundary, summary, read('t1'), compacting, worked, boundary, summary,
      words('b', 'Email first, then the joined date.'), result, end])
    expect(t.state).toBe('done')
    expect(summaryNotes(t)).toEqual([{ id: expect.any(String), kind: 'summary' }])
    expect(t.summarising).toBeUndefined()
    // The tool's own summary is a message of its own, never shown as the person's or as the answer.
    expect(toChat([said, start, init, compacting, worked, boundary, summary, words('b', 'Yes.'), result, end])).toHaveLength(1)
    expect(splitTurn(t).answer.map((s) => (s.type === 'text' ? s.text : ''))).toEqual(['Email first, then the joined date.'])
  })

  it('reads the same from a transcript opened again as it did live', () => {
    const lines = [said, start, init, compacting, worked, boundary, summary, words('b', 'Yes.'), result, end,
      { type: 'user_message', text: 'and the empty list?' }, { type: 'flow', event: 'turn_start', text: 'and the empty list?' }, init, words('c', 'A header row only.'), result, end]
    const [first, second] = toChat(lines)
    expect(summaryNotes(first)).toHaveLength(1)
    expect(summaryNotes(second)).toHaveLength(0)
  })

  it('keeps the note an earlier Flow left, which opens to the summary Flow wrote, beside the tool\'s own', () => {
    const flows: Line = { type: 'flow', event: 'summarised', kind: 'chat', kept: { summary: 'The person asked about tax.' } }
    const t = last([said, start, init, compacting, worked, boundary, words('b', 'Yes.'), result, end, flows])
    expect(summaryNotes(t)).toEqual([{ id: expect.any(String), kind: 'summary' }, { id: expect.any(String), kind: 'summary', summary: 'The person asked about tax.' }])
  })

  it('stops saying so when the tool cannot summarise, and claims nothing was summarised', () => {
    // The attempt fails and the reply goes on.
    const goesOn = [said, start, init, words('a', 'Carrying on.'), compacting, failed]
    expect([last(goesOn).summarising, liveStatus(last(goesOn))]).toEqual([undefined, 'Working…'])
    const arrived = last([...goesOn, words('b', 'The header row is written first.'), result, end])
    expect([arrived.state, summaryNotes(arrived)]).toEqual(['done', []])
    // The attempt fails and the reply ends in an error.
    const ends = last([said, start, init, compacting, failed, { type: 'result', subtype: 'error_during_execution', is_error: true },
      { type: 'flow', event: 'error', message: 'Claude exited with code 1' }, { type: 'flow', event: 'turn_end', code: 1 }, { type: 'flow', event: 'exit', code: 1 }])
    expect([ends.state, ends.summarising, summaryNotes(ends)]).toEqual(['failed', undefined, []])
  })

  it('stops saying so when the agent starts again: one that ended while summarising is replaced without a word', () => {
    const replaced = [said, start, init, requesting, compacting, init]
    expect([last(replaced).summarising, liveStatus(last(replaced))]).toEqual([undefined, 'Starting…'])
    const answered = last([...replaced, requesting, words('a', 'Picking up from the export.'), result, end])
    expect([answered.state, answered.error, summaryNotes(answered)]).toEqual(['done', undefined, []])
  })

  it('stops saying so when the agent ends while summarising after its first words: the reply fails as any other', () => {
    const t = last([said, start, init, words('a', 'Checking the long list.'), read('t1'), compacting,
      { type: 'flow', event: 'error', message: 'Claude exited with code 1' }, { type: 'flow', event: 'turn_end', code: 1 }, { type: 'flow', event: 'exit', code: 1 }])
    expect([t.state, t.summarising, summaryNotes(t)]).toEqual(['failed', undefined, []])
    expect(t.error).toBe('Flow stopped before it finished.')
  })

  it('stops saying so at the reply\'s next words or tool call, whatever the tool said of its end', () => {
    const base = [said, start, init, compacting]
    expect(last([...base, words('a', 'Yes.')]).summarising).toBeUndefined()
    expect(last([...base, read('t1')]).summarising).toBeUndefined()
    expect(last([...base, { type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Y' } } }]).summarising).toBeUndefined()
    // Its own notes while it works are not words of the reply, and a status about something else (one of the tool's
    // requests starting) does not end it: only the status that says how the summarising went does.
    expect(last([...base, requesting]).summarising).toBe(true)
    expect(liveStatus(last([...base, requesting]))).toBe(SAYS)
    expect(last([...base, requesting, worked]).summarising).toBeUndefined()
    expect(last([...base, requesting, failed]).summarising).toBeUndefined()
    expect(last([...base, { type: 'system', subtype: 'hook_started' }, { type: 'stream_event', event: { type: 'message_start', message: { id: 'm' } } }]).summarising).toBe(true)
  })

  it('ends with the reply when the person stops it while the tool summarises', () => {
    const t = last([said, start, init, compacting, { type: 'result', subtype: 'error_during_execution', is_error: true },
      { type: 'flow', event: 'turn_end', code: 130, stopped: true }, { type: 'flow', event: 'exit', code: 130, stopped: true }])
    expect([t.state, t.summarising, t.error, summaryNotes(t)]).toEqual(['stopped', undefined, undefined, []])
  })

  it('never marks a reply that is not running, and opens no turn of its own', () => {
    expect(toChat([init, compacting, boundary])).toEqual([])
    const t = last([said, start, init, words('a', 'Yes.'), result, end, compacting])
    expect(t.summarising).toBeUndefined()
  })
})

describe('the demo\'s replies in which the tool summarises (fixtures-live.ts)', () => {
  const play = (kind: SummarisingDemo) => {
    const { lines, ended } = summarisingTurn(kind, 0)
    const real = lines.filter((l) => l.type !== 'demo_hold') as Line[]
    return last([said, start, ...real, ...(ended ? [] : [end])])
  }
  it('are named by a message\'s first words', () => {
    expect(['Go back over the whole export', 'Check every column', 'Carry on with the export', 'One more pass', 'Pick up where we left off', 'Finish the long check', 'Hello'].map(summarisingDemo))
      .toEqual(['first', 'later', 'fails', 'error', 'restarts', 'ends', null])
  })
  it('end as the engine\'s do: a line only where the messages were replaced, a failure only where the reply failed', () => {
    const got = (['first', 'later', 'fails', 'error', 'restarts', 'ends'] as const).map((k) => {
      const t = play(k)
      return [k, t.state, summaryNotes(t).length, t.summarising]
    })
    expect(got).toEqual([['first', 'done', 1, undefined], ['later', 'done', 1, undefined], ['fails', 'done', 0, undefined],
      ['error', 'failed', 0, undefined], ['restarts', 'done', 0, undefined], ['ends', 'failed', 0, undefined]])
  })
})
