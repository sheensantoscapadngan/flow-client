import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { answerText, chatBusy, linkIds, liveStatus, refusalWords, splitTurn, toChat, turnSignature, workSummary, type ChatTurn, type Step } from '@shared/chat'
import { reasonLine } from '@shared/reasons'

const FIX = join(__dirname, '..', '..', 'fixtures')
type Line = Record<string, any> & { type: string }
const jsonl = (file: string): Line[] => readFileSync(join(FIX, file), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))
const tools = (t: ChatTurn) => t.steps.flatMap((s) => (s.type === 'tool' ? [s.call] : []))
const kinds = (steps: Step[]) => steps.map((s) => s.type)

describe('a recorded Claude turn (fixtures/turn.jsonl)', () => {
  const lines = jsonl('turn.jsonl')
  const live = toChat([{ type: 'user_message', text: 'what happens with an empty list?' }, ...lines])

  it('is one turn: the words, thinking, three tool calls with results, then the answer', () => {
    expect(live).toHaveLength(1)
    const [t] = live
    expect(t.user).toEqual({ text: 'what happens with an empty list?', attachments: [] })
    expect(t.state).toBe('done')
    expect(t.durationMs).toBe(6979)
    expect(tools(t).map((c) => [c.name, c.status])).toEqual([['Bash', 'error'], ['Bash', 'done'], ['Read', 'done']])
    expect(tools(t)[2]).toMatchObject({ kind: 'read', title: 'Read average.js', target: '/fixture/repo/average.js' })
    expect(tools(t)[1]).toMatchObject({ kind: 'run', title: 'Find average.js in the primary working directory' })
    expect(t.steps.filter((s) => s.type === 'reasoning')).toHaveLength(2)
    const { work, answer } = splitTurn(t)
    expect(answer).toHaveLength(1)
    expect(answerText(t)).toContain('TypeError')
    expect(workSummary(t, work)).toBe('Worked for 7s · read 1 file, ran 2 commands')
  })

  it('reads the same from the transcript, where only whole messages are kept', () => {
    const fromDisk = toChat([{ type: 'user_message', text: 'what happens with an empty list?' }, ...lines.filter((l) => l.type !== 'stream_event')])
    const shape = (ts: ChatTurn[]) => ts.map((t) => ({ state: t.state, steps: t.steps.map((s) => (s.type === 'tool' ? [s.call.title, s.call.status] : [s.type, s.type === 'text' ? s.text : ''])) }))
    expect(shape(fromDisk)).toEqual(shape(live))
  })

  it('streams: text grows before its whole message arrives, and the live line says what Claude is doing', () => {
    const cut = lines.findIndex((l) => l.type === 'assistant' && JSON.stringify(l).includes('"type":"text"'))
    const [t] = toChat([{ type: 'user_message', text: 'hi' }, ...lines.slice(0, cut)])
    const text = t.steps[t.steps.length - 1]
    expect(text).toMatchObject({ type: 'text', streaming: true })
    expect(text.type === 'text' && text.text.length).toBeGreaterThan(10)
    expect(t.state).toBe('running')
    expect(liveStatus(t)).toBe('Writing…')
    expect(chatBusy([t])).toBe(true)

    const readAt = lines.findIndex((l) => l.type === 'assistant' && l.message.content.some((c: Line) => c.name === 'Read'))
    const [r] = toChat([{ type: 'user_message', text: 'hi' }, ...lines.slice(0, readAt + 1)])
    expect(liveStatus(r)).toBe('Reading average.js…')
  })
})

describe('a turn with edits, attachments and flow notes (fixtures/chat/edit-turn.jsonl)', () => {
  const [t] = toChat(jsonl('chat/edit-turn.jsonl'))

  it('keeps what was attached, the order of the steps, and the plan update', () => {
    expect(t.user?.attachments).toEqual([{ id: '20261212-090000-error.png', name: 'error.png', kind: 'image', size: 48211, preview: undefined }])
    expect(kinds(t.steps)).toEqual(['reasoning', 'text', 'tool', 'tool', 'tool', 'tool', 'tool', 'text'])
    expect(t.notes).toEqual([{ id: expect.any(String), kind: 'plan-updated' }])
    expect(t.startedAt).toBe(Date.parse('2026-12-12T09:00:00'))
    expect(t.durationMs).toBe(12400)
  })

  it('folds everything before the answer, and counts the work in plain words', () => {
    const { work, answer } = splitTurn(t)
    expect(kinds(work)).toEqual(['reasoning', 'text', 'tool', 'tool', 'tool', 'tool', 'tool'])
    expect(answer).toHaveLength(1)
    expect(workSummary(t, work)).toBe('Worked for 12s · read 1 file, searched once, ran 1 command, edited 2 files')
  })

  it('shows edits as diffs, a new file as all added', () => {
    const [edit, write] = tools(t).filter((c) => c.kind === 'edit')
    expect(edit.title).toBe('Edited average.js')
    expect(edit.diff).toEqual([{ path: '/repo/average.js', hunks: [{
      removed: ['module.exports = xs => xs.reduce((a, b) => a + b) / xs.length;'],
      added: ['module.exports = xs => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);']
    }] }])
    expect(write).toMatchObject({ title: 'Wrote average.test.js', diff: [{ path: '/repo/average.test.js', created: true }] })
    expect(write.diff![0].hunks[0].added).toHaveLength(2)
  })

  it('reads the person\'s words once, whether the app showed them first or not', () => {
    const lines = jsonl('chat/edit-turn.jsonl')
    const live = toChat([{ type: 'user_message', text: 'Guard empty lists, like the screenshot', attachments: [{ id: 'a', name: 'error.png', kind: 'image', preview: 'data:image/png;base64,AAAA' }] }, ...lines])
    expect(live).toHaveLength(1)
    expect(live[0].user?.attachments[0].preview).toBe('data:image/png;base64,AAAA')
    expect(live[0].startedAt).toBe(Date.parse('2026-12-12T09:00:00'))
  })
})

describe('a stopped turn (fixtures/chat/stopped-turn.jsonl)', () => {
  const lines = jsonl('chat/stopped-turn.jsonl')
  it('ends as stopped, not failed, and the next turn goes on as usual', () => {
    const [t] = toChat(lines)
    expect(t.state).toBe('stopped')
    expect(t.error).toBeUndefined()
    expect(t.notes).toEqual([])
    expect(tools(t)[0]).toMatchObject({ title: 'Run the test suite', status: 'error' })
    expect(t.durationMs).toBe(9000)
    const next = toChat([...lines, ...jsonl('chat/edit-turn.jsonl')])
    expect(next.map((x) => x.state)).toEqual(['stopped', 'done'])
  })
  it('says what is running while the stream is live', () => {
    const [t] = toChat(lines.slice(0, 9))
    expect(t.state).toBe('running')
    expect(liveStatus(t)).toBe('Run the test suite…')
  })
})

describe('a failed turn (fixtures/chat/failed-turn.jsonl)', () => {
  it('says why, once, in plain words, and keeps the log for Show log', () => {
    const [t] = toChat(jsonl('chat/failed-turn.jsonl'))
    expect(t.state).toBe('failed')
    expect(t.error).toBe('This reply ran too long and stopped before it finished.')
    expect(t.log).toBe('/logs/discuss-turn.log')
    expect(tools(t)[0]).toMatchObject({ status: 'error', output: 'make: *** No rule to make target' })
  })

  it('never shows flow\'s exit code and path: a sentence, and the log kept', () => {
    const [t] = toChat([
      { type: 'flow', event: 'turn_start', text: 'Why?' },
      { type: 'flow', event: 'error', message: 'Claude exited with code 1; see /u/.config/flow/tasks/x/logs/discuss-turn-1.log', log: '/u/.config/flow/tasks/x/logs/discuss-turn-1.log' },
      { type: 'flow', event: 'turn_end', code: 1 }
    ])
    expect(t).toMatchObject({ state: 'failed', error: 'Flow stopped before it finished.', log: '/u/.config/flow/tasks/x/logs/discuss-turn-1.log' })
  })

  it('says why in the app\'s words whichever line says it failed, never the agent\'s or flow\'s own (failedWords)', () => {
    // Every line that can fail a turn, each carrying raw words: the agent's result (an API's error), flow's error line
    // (with and without its log), flow's exit line (with a reason code, and without).
    const api = 'API Error: 529 {"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}'
    const start = { type: 'flow', event: 'turn_start', text: 'Why?' }
    const result = (r: Record<string, unknown>) => ({ type: 'result', is_error: true, ...r })
    const error = (message: string, log?: string) => ({ type: 'flow', event: 'error', message, ...(log ? { log } : {}) })
    const exit = (r: Record<string, unknown>) => ({ type: 'flow', event: 'exit', code: 1, ...r })
    const raw = ['API Error', 'overloaded_error', 'exited with code', 'Traceback', '.log', 'flow:', 'risk:4', '--json']
    const words = new Set(['Flow stopped before it finished.', 'This reply ran too long and stopped before it finished.', reasonLine('failed.gone')])
    const cases: [string, Line[], string][] = [
      ['the agent\'s own error result, then flow\'s error line and its end', [start, result({ subtype: 'success', result: api }), error('Claude exited with code 1; see /w/logs/t.log', '/w/logs/t.log'), { type: 'flow', event: 'turn_end', code: 1 }], 'Flow stopped before it finished.'],
      ['the agent\'s own error result alone (a stream with no flow lines after it)', [start, result({ subtype: 'error_during_execution', result: api })], 'Flow stopped before it finished.'],
      ['the agent out of turns, its words aside', [start, result({ subtype: 'error_max_turns', result: 'Reached max turns (30)' })], 'This reply ran too long and stopped before it finished.'],
      ['flow\'s error line without its log', [start, error('Traceback (most recent call last): flow: boom')], 'Flow stopped before it finished.'],
      ['flow\'s exit line with no code the app knows', [start, exit({ error: 'flow: a thread turn needs a message (--message)' })], 'Flow stopped before it finished.'],
      ['the agent\'s error, then flow\'s refusal with a code the app knows', [start, result({ result: api }), exit({ error: 'flow: no finding risk:4 (`flow status --json`)', reason: { code: 'failed.gone', fields: {} } })], reasonLine('failed.gone')]
    ]
    for (const [what, lines, want] of cases) {
      const [t] = toChat(lines)
      expect([what, t.state, t.error]).toEqual([what, 'failed', want])
      expect(words.has(t.error!)).toBe(true)
      for (const r of raw) expect(t.error, `${what}: ${r}`).not.toContain(r)
    }
  })

  it('a turn refused because the tool is not signed in says which tool, not the CLI\'s "run /login"', () => {
    const [t] = toChat([
      { type: 'flow', event: 'turn_start', text: 'Plan it' },
      { type: 'result', subtype: 'success', is_error: true, result: 'Not logged in · Please run /login' },
      { type: 'flow', event: 'error', message: "Claude isn't signed in on this machine. Sign in, then send your message again.", log: '/w/logs/plan-turn.log', signin: 'claude', line: 'Not logged in · Please run /login' },
      { type: 'flow', event: 'turn_end', code: 1 }
    ])
    expect(t).toMatchObject({ state: 'failed', signin: 'claude', log: '/w/logs/plan-turn.log' })
    expect(t.error).not.toMatch(/login/)
  })
})

describe('flow\'s own lines', () => {
  it('puts outcomes in words after the turn they follow, and hides bookkeeping', () => {
    const turns = toChat([
      ...jsonl('chat/edit-turn.jsonl'),
      { type: 'flow', event: 'review_started' },
      { type: 'flow', event: 'review_done', verdict: 'approve', round: 1 },
      { type: 'flow', event: 'done', outcome: 'ready', message: 'Fable approved the plan. It is ready to approve.' },
      { type: 'flow', event: 'exit', code: 0 },
      { type: 'flow', event: 'exit', code: 1, error: 'Traceback\nflow: the plan is locked' }
    ])
    expect(turns).toHaveLength(1)
    expect(turns[0].state).toBe('done')
    expect(turns[0].notes.map((n) => (n.kind === 'status' ? `${n.tone}:${n.text}` : n.kind))).toEqual([
      'plan-updated',
      'info:Reviewing the plan…',
      'good:Plan review: approved',
      'good:The plan review approved the plan. It is ready to approve.',
      'bad:Flow stopped before it finished.'
    ])
  })
  it('says why a turn waits before it starts, on the same turn, and why one that never started failed', () => {
    const waiting = { type: 'flow', event: 'warning', message: 'Flow is waiting for another chat on this card to finish.' }
    const [t] = toChat([
      { type: 'user_message', text: 'rename the helper' },
      waiting,
      { type: 'flow', event: 'turn_start', text: 'rename the helper' },
      { type: 'assistant', message: { id: 'm', content: [{ type: 'text', text: 'Renamed.' }] } },
      { type: 'flow', event: 'turn_end', code: 0 }
    ])
    expect([t.user?.text, t.state, answerText(t)]).toEqual(['rename the helper', 'done', 'Renamed.'])
    expect(t.notes).toMatchObject([{ kind: 'status', tone: 'info', text: waiting.message }])
    const [failed] = toChat([
      { type: 'user_message', text: 'rename the helper' },
      waiting,
      { type: 'flow', event: 'exit', code: 1, error: 'flow: code or reports changed during confirmation; rerun' }
    ])
    expect([failed.state, failed.error]).toEqual(['failed', 'Flow stopped before it finished.'])
  })
  it('says why a turn could not run in the app\'s words, never flow\'s own: those stay in the turn\'s log', () => {
    const raw = 'flow: reading ahead failed\nflow: no finding with key risk:4 on this review (`flow status --json` lists them under findings)\nflow-reason: {"code": "failed.gone", "fields": {}}'
    const [gone] = toChat([
      { type: 'user_message', text: 'is this real?' },
      { type: 'flow', event: 'exit', code: 1, error: raw, reason: { code: 'failed.gone', fields: {} }, log: '/home/tester/flow/shop/logs/thread-turn.log' }
    ])
    expect([gone.state, gone.error, gone.refused, gone.log]).toEqual(['failed', reasonLine('failed.gone'), true, '/home/tester/flow/shop/logs/thread-turn.log'])
    expect(gone.error).not.toMatch(/risk:4|--json|flow status|flow-reason|`/)
    // A reason the app has no words for, or none at all: that it stopped, with the log behind Details.
    const [other] = toChat([
      { type: 'user_message', text: 'is this real?' },
      { type: 'flow', event: 'exit', code: 1, error: 'flow: a thread turn needs a message (--message)', log: '/tmp/x.log' }
    ])
    expect([other.error, other.refused, other.log]).toEqual(['Flow stopped before it finished.', undefined, '/tmp/x.log'])
    expect(refusalWords({ code: 'failed.not_a_code' })).toBeNull()
  })
  it('shows nothing of a turn\'s timing (bin/flow turn_timing): it is for the logs', () => {
    const [t] = toChat([
      { type: 'flow', event: 'turn_start', text: 'what is left?' },
      { type: 'assistant', message: { id: 'm', content: [{ type: 'text', text: 'Two findings.' }] } },
      { type: 'flow', event: 'timing', steps: { findings: 40 }, meanwhile: { manifest: 20 }, before_spawn: 400,
        first_event: 900, first_text: 1500, total: 6000, runner: 'claude', browser: false },
      { type: 'flow', event: 'turn_end', code: 0 }
    ])
    expect([t.state, answerText(t), t.notes]).toEqual(['done', 'Two findings.', []])
  })
  it('reads a reply Flow carried on with the browser (browser_continue) as one answer, without the ask', () => {
    const ask = [
      { type: 'flow', event: 'turn_start', text: 'does the save button work on /orders/42?' },
      { type: 'assistant', message: { id: 'm1', content: [{ type: 'text', text: 'I\'ll open /orders/42 and click Save.\n\nI need the browser for that.' }] } },
      { type: 'result', subtype: 'success', duration_ms: 2000 },
      { type: 'flow', event: 'timing', steps: {}, meanwhile: {}, before_spawn: 300, first_event: 600, first_text: 900, total: 2500,
        runner: 'claude', browser: false },
      { type: 'flow', event: 'browser_continue' }
    ]
    const live = toChat(ask)
    expect(live).toHaveLength(1)
    expect([live[0].state, chatBusy(live)]).toEqual(['running', true])
    expect(answerText(live[0])).not.toContain('I need the browser')
    const rest = [
      { type: 'assistant', message: { id: 'm2', content: [{ type: 'tool_use', id: 'b1', name: 'mcp__browser__browser_navigate', input: { url: 'http://localhost:8101/orders/42' } }] } },
      { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'b1', content: 'ok' }] } },
      { type: 'assistant', message: { id: 'm3', content: [{ type: 'text', text: 'Save works: the order shows as saved.' }] } },
      { type: 'result', subtype: 'success', duration_ms: 5000 },
      { type: 'flow', event: 'turn_end', code: 0 }
    ]
    const turns = toChat([...ask, ...rest])
    expect(turns).toHaveLength(1)
    const [t] = turns
    expect([t.user?.text, t.state, t.durationMs]).toEqual(['does the save button work on /orders/42?', 'done', 7000])
    expect(t.steps.map((s) => (s.type === 'text' ? s.text : s.type))).toEqual(['I\'ll open /orders/42 and click Save.', 'tool', 'Save works: the order shows as saved.'])
    expect(answerText(t)).toBe('Save works: the order shows as saved.')
    expect(t.notes).toEqual([])
    // A reply that was only the ask leaves no empty words behind.
    const [only] = toChat([
      { type: 'flow', event: 'turn_start', text: 'try it' },
      { type: 'assistant', message: { id: 'm1', content: [{ type: 'text', text: '**I need the browser for that.**' }] } },
      { type: 'flow', event: 'browser_continue' },
      { type: 'assistant', message: { id: 'm2', content: [{ type: 'text', text: 'It works.' }] } },
      { type: 'flow', event: 'turn_end', code: 0 }
    ])
    expect(only.steps.map((s) => (s.type === 'text' ? s.text : s.type))).toEqual(['It works.'])
  })
  it('opens a turn without words for the first planning turn, with the card made before it', () => {
    const turns = toChat([
      { type: 'flow', event: 'card_created', branch: 'eng-1' },
      { type: 'flow', event: 'turn_start', first: true, text: null },
      { type: 'assistant', message: { id: 'm', content: [{ type: 'text', text: 'Planning.' }] } },
      { type: 'flow', event: 'turn_end', code: 0 }
    ])
    expect(turns.map((t) => [t.user, t.state])).toEqual([[null, 'done']])
    expect(turns[0].notes).toMatchObject([{ kind: 'status', text: 'Card created on branch eng-1', tone: 'good' }])
  })
  it('replaces streamed text with the whole message even when the stream names no message', () => {
    const [t] = toChat([
      { type: 'user_message', text: 'hi' },
      { type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'Turn 1 of' } } },
      { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'Turn 1 of the discuss conversation.' }] } }
    ])
    expect(t.steps).toEqual([{ type: 'text', id: expect.any(String), text: 'Turn 1 of the discuss conversation.', streaming: false }])
  })
  it('says once that a message waits behind a terminal session, offering to take it over, until its turn starts', () => {
    const waiting = { type: 'flow', event: 'waiting', reason: { code: 'wait.conversation', fields: {} },
      message: 'Waiting for the discussion to end. Press Ctrl+C to cancel.', terminal: true, behind: 'e7' }
    const held = toChat([{ type: 'user_message', text: 'is the total right?' }, waiting, waiting])
    expect(held).toHaveLength(1)
    expect(held[0].notes).toEqual([{ id: expect.any(String), kind: 'waiting', text: 'Waiting for the discussion to end.', behind: 'e7' }])
    const [t] = toChat([
      { type: 'user_message', text: 'is the total right?' },
      waiting,
      { type: 'flow', event: 'turn_start', text: 'is the total right?' },
      { type: 'assistant', message: { id: 'm', content: [{ type: 'text', text: 'Yes.' }] } },
      { type: 'flow', event: 'turn_end', code: 0 }
    ])
    expect([t.state, answerText(t), t.notes]).toEqual(['done', 'Yes.', []])
    const [other] = toChat([{ type: 'user_message', text: 'hi' }, { ...waiting, terminal: undefined, behind: undefined }])
    expect(other.notes).toEqual([{ id: expect.any(String), kind: 'waiting', text: 'Waiting for the discussion to end.' }])
  })
  it('marks where an earlier Flow summarised the earlier messages for the agent, with what it was given', () => {
    const [t] = toChat([
      { type: 'user_message', text: 'what does tax do here?' },
      { type: 'assistant', message: { id: 'm', content: [{ type: 'text', text: 'It is charged first.' }] } },
      { type: 'flow', event: 'turn_end', code: 0 },
      { type: 'flow', event: 'summarised', kind: 'thread', kept: { summary: 'The person asked about tax.', preferences: [], record_items: 2, verbatim_turns: 3 } }
    ])
    expect(t.notes).toEqual([{ id: expect.any(String), kind: 'summary', summary: 'The person asked about tax.' }])
  })
  it('says under the reply that recorded it what the person chose there, once, with the row Change opens', () => {
    const [t] = toChat([
      { type: 'user_message', text: 'Let us go with the download link, emails get lost' },
      { type: 'assistant', message: { id: 'm', content: [{ type: 'text', text: 'Recorded: the download link.' }] } },
      { type: 'flow', event: 'turn_end', code: 0 },
      { type: 'flow', event: 'recorded', decision: 'rec:3', chosen: 'A download link', entity: 'plan:Q1' },
      { type: 'flow', event: 'recorded', decision: 'rec:3', chosen: 'A download link', entity: 'plan:Q1' },
      { type: 'flow', event: 'result', thread: 'ABC-123/plan:Q1', recorded: 'rec:3' }
    ])
    expect(t.notes).toEqual([{ id: expect.any(String), kind: 'recorded', chosen: 'A download link', entity: 'plan:Q1' }])
    // Nothing recorded, nothing said: a reply while the person still weighs it.
    const [weighing] = toChat([{ type: 'user_message', text: 'is a link safer?' }, { type: 'flow', event: 'turn_end', code: 0 },
      { type: 'flow', event: 'result', thread: 'ABC-123/plan:Q1', recorded: null }])
    expect(weighing.notes).toEqual([])
  })
  it('reads a turn as answered at its result, with nothing shown for Flow\'s answered line or the bookkeeping after it', () => {
    const lines = [
      { type: 'user_message', text: 'and the empty list?' },
      { type: 'assistant', message: { id: 'm', content: [{ type: 'text', text: 'A header row only.' }] } },
      { type: 'result', subtype: 'success', duration_ms: 900 },
      { type: 'flow', event: 'answered' }
    ]
    const [t] = toChat(lines)
    expect([t.state, answerText(t), t.notes, chatBusy([t])]).toEqual(['done', 'A header row only.', [], false])
    const [after] = toChat([...lines, { type: 'flow', event: 'timing' }, { type: 'flow', event: 'turn_end', code: 0 }])
    expect([after.state, after.notes]).toEqual(['done', []])
  })
})

describe('what makes a turn draw again', () => {
  const turn = (text: string, at: string) => [
    { type: 'flow', event: 'turn_start', text, at },
    { type: 'assistant', message: { id: `m${text}`, content: [{ type: 'text', text: 'Yes.' }] } },
    { type: 'flow', event: 'turn_end', code: 0, at }
  ]
  const first = (...lines: ReturnType<typeof turn>) => turnSignature(toChat(lines)[0])

  it('is another message in its place, or the same one sent at another time, even with an answer of the same size', () => {
    const was = first(...turn('Two?', '2027-01-02T09:00:00Z'))
    expect(first(...turn('Three?', '2027-01-02T09:00:00Z'))).not.toBe(was)
    expect(first(...turn('Two?', '2027-01-02T09:05:00Z'))).not.toBe(was)
    expect(first(...turn('Two?', '2027-01-02T09:00:00Z'))).toBe(was)
  })
  it('is another when a picture sent with it is there to see, or has its place on disk', () => {
    const [said, ...rest] = turn('Two?', '2027-01-02T09:00:00Z')
    const withPicture = (id: string, preview?: string) => first({ ...said, attachments: [{ id, name: 'Notes.png', kind: 'image', preview }] } as unknown as typeof said, ...rest)
    const drawn = [withPicture(''), withPicture('', 'data:,'), withPicture('a1', 'data:,')]
    expect(new Set(drawn).size).toBe(3)
  })
})

describe('IDs as links', () => {
  const known = { 'BUG-1': 'findings', Q1: 'decisions', T1: 'plan' }
  it('links IDs the card knows, outside code, and nothing else', () => {
    expect(linkIds('See BUG-1 and Q1; T12 and XBUG-1 are not ours.', known))
      .toBe('See [BUG-1](#flow/findings/BUG-1) and [Q1](#flow/decisions/Q1); T12 and XBUG-1 are not ours.')
    expect(linkIds('`Q1` stays code, ```\nT1\n``` too, but **T1** links', known)).toBe('`Q1` stays code, ```\nT1\n``` too, but **[T1](#flow/plan/T1)** links')
    expect(linkIds('[BUG-1](https://x) is already a link; BUG-1@8bcf29 links its key', known))
      .toBe('[BUG-1](https://x) is already a link; [BUG-1](#flow/findings/BUG-1)@8bcf29 links its key')
  })
})

describe('images before upload', () => {
  it('scales the long edge down to 1568px, keeping the shape, and leaves small ones alone', async () => {
    const { fitWithin } = await import('@shared/chat')
    expect(fitWithin(3136, 1000)).toEqual({ width: 1568, height: 500 })
    expect(fitWithin(1000, 4000)).toEqual({ width: 392, height: 1568 })
    expect(fitWithin(1568, 1568)).toBeNull()
    expect(fitWithin(800, 600)).toBeNull()
  })
})
