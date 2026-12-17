// A card's chat driving Flow's browser in the card's pane (design.md section 16, "A chat drives the browser"): where
// the live tab goes and what it says, which stream lines start a browser step, and how the steps read in the chat.
import { describe, expect, it } from 'vitest'
import { liveDriver, paneFor, placeLive, targetKey, toRequest } from '../../src/shared/pane-model'
import { LIVE_TAB, startsBrowserStep } from '../../src/shared/pane-tabs'
import { browserWords, claudeTool, liveStatus, toChat, turnShots, workCounts } from '../../src/shared/chat'

const tab = (kind: string, id: number) => ({ kind, id })

describe('the live tab', () => {
  it('is one tab, asked for like any other target, in the card pane', () => {
    expect(targetKey({ kind: 'live' })).toBe('live')
    expect(toRequest({ task: 'acme-1', target: { kind: 'live' } })).toEqual({ kind: 'live' })
    expect(paneFor('acme-1', { kind: 'live' })).toBe('acme-1')
    expect(LIVE_TAB).toBe('Flow’s browser')
  })

  it('sits after the card’s own tabs (its apps and pages), before what else was opened', () => {
    const live = tab('live', 9)
    expect(placeLive([tab('app', 1), tab('page', 2), tab('file', 3), tab('web', 4)], live).map((t) => t.id)).toEqual([1, 2, 9, 3, 4])
    expect(placeLive([tab('app', 1), tab('page', 2)], live).map((t) => t.id)).toEqual([1, 2, 9])
    expect(placeLive([], live).map((t) => t.id)).toEqual([9])
  })

  it('says who drives: Flow while a chat uses it, the person once they take over, nobody after', () => {
    expect(liveDriver(true, false)).toBe('flow')
    expect(liveDriver(true, true)).toBe('you')
    expect(liveDriver(false, true)).toBe('you')
    expect(liveDriver(false, false)).toBe('idle')
  })
})

describe('a browser step in the stream', () => {
  const start = (name: string) => ({ type: 'stream_event', event: { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 't1', name, input: {} } } })
  it('is a tool call of the browser MCP, streamed or whole', () => {
    expect(startsBrowserStep(start('mcp__browser__browser_click'))).toBe(true)
    expect(startsBrowserStep({ type: 'assistant', message: { content: [{ type: 'text', text: 'hi' }, { type: 'tool_use', name: 'mcp__browser__browser_navigate' }] } })).toBe(true)
    expect(startsBrowserStep(start('Bash'))).toBe(false)
    expect(startsBrowserStep(start('mcp__claude-in-chrome__navigate'))).toBe(false)
    expect(startsBrowserStep({ type: 'user', message: { content: [] } })).toBe(false)
    expect(startsBrowserStep(null)).toBe(false)
    expect(startsBrowserStep('mcp__browser__browser_click')).toBe(false)
  })
})

describe('browser steps in words', () => {
  it('reads as what was done, on the app’s own pages by path only', () => {
    expect(browserWords('navigate', { url: 'http://slot1.localhost:8201/orders/42' })).toEqual({ done: 'Opened /orders/42', doing: 'Opening /orders/42' })
    expect(browserWords('navigate', { url: 'http://127.0.0.1:8025/' }).done).toBe('Opened /')
    expect(browserWords('navigate', { url: 'https://example.com/docs' }).done).toBe('Opened example.com/docs')
    expect(browserWords('click', { element: 'Pay button', target: 'e12' })).toEqual({ done: 'Clicked Pay button', doing: 'Clicking Pay button' })
    expect(browserWords('click', { element: 'Row', doubleClick: true }).done).toBe('Double-clicked Row')
    expect(browserWords('click', {}).done).toBe('Clicked an element')
    expect(browserWords('type', { element: 'Email', text: 'tester@example.com' }).done).toBe('Typed in Email')
    expect(browserWords('fill_form', { fields: [{ name: 'Card number' }, { name: 'Expiry' }] }).done).toBe('Filled in 2 fields')
    expect(browserWords('fill_form', { fields: [{ name: 'Email' }] }).done).toBe('Filled in Email')
    expect(browserWords('select_option', { element: 'Plan', values: ['Team'] }).done).toBe('Chose Team in Plan')
    expect(browserWords('press_key', { key: 'Enter' }).done).toBe('Pressed Enter')
    expect(browserWords('take_screenshot', {}).done).toBe('Took a screenshot')
    expect(browserWords('snapshot', {}).done).toBe('Read the page')
    expect(browserWords('wait_for', { text: 'Paid' }).done).toBe('Waited for “Paid”')
    expect(browserWords('tabs', { action: 'new', url: 'http://slot1.localhost:8201/admin' }).done).toBe('Opened a tab at /admin')
    expect(browserWords('handle_dialog', { accept: true }).done).toBe('Accepted a dialog')
    expect(browserWords('something_new', {}).done).toBe('Used the browser: something new')
  })

  it('is a browser step in the chat, counted as one, and says what it is doing while it runs', () => {
    const call = claudeTool('t1', 'mcp__browser__browser_click', { element: 'Pay button' })
    expect(call.kind).toBe('browser')
    expect(call.title).toBe('Clicked Pay button')
    expect(workCounts([{ type: 'tool', id: 't1', call }, { type: 'tool', id: 't2', call: { ...call, id: 't2' } }])).toBe('took 2 steps in the browser')
    const turn = { id: 't', user: null, steps: [{ type: 'tool' as const, id: 't1', call }], notes: [], state: 'running' as const, startedAt: null, endedAt: null, durationMs: null }
    expect(liveStatus(turn)).toBe('Clicking Pay button…')
  })

  it('keeps the screenshot a step returned, for the chat to show small', () => {
    const png = 'iVBORw0KGgo='
    const turns = toChat([
      { type: 'flow', event: 'turn_start', text: 'click through checkout' },
      { type: 'assistant', message: { id: 'm1', content: [{ type: 'tool_use', id: 's1', name: 'mcp__browser__browser_take_screenshot', input: {} }] } },
      { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 's1', content: [{ type: 'text', text: 'Took it' }, { type: 'image', source: { type: 'base64', media_type: 'image/png', data: png } }] }] } },
      { type: 'assistant', message: { id: 'm2', content: [{ type: 'tool_use', id: 's2', name: 'mcp__browser__browser_click', input: { element: 'Pay' } }] } },
      { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 's2', content: [{ type: 'image', source: { type: 'base64', media_type: 'text/html', data: 'x' } }] }] } },
      { type: 'flow', event: 'turn_end', code: 0 }
    ])
    const shots = turnShots(turns[0])
    expect(shots).toEqual([{ id: 's1', src: `data:image/png;base64,${png}`, title: 'Took a screenshot' }])
  })
})
