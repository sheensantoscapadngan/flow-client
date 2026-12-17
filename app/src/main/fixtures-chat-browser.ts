// Demo data for a card's chat driving the browser in the card's pane (design.md section 16, "A chat drives the
// browser"): a turn that asks for something in the app ("click through checkout and tell me what breaks") plays the
// steps the engine's chat would, as Claude streams them: the Playwright MCP's tool calls (mcp__browser__*), each a
// step in the chat, one with a screenshot, and a pause while Flow's browser is in use, so the pane's live tab can be
// watched. The pane shows the agent browser the e2e tests start (FLOW_APP_BROWSER_ENDPOINT). Without the pane's page
// (the app isn't open there), the chat says the app isn't running and offers Try it, as the engine tells it to.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { StreamLine } from '../shared/types'

/** What the person asks that a chat does in the app. */
export const DRIVES = /\b(click through|in the app|try it out|check (that )?the .+ (is|are) there|open the (app|admin)|what breaks)\b/i

/** A pause in a demo turn, `ms` of real time (never scaled by the demo's speed): the player waits, nothing streams. */
export const HOLD = 'demo_hold'

let shot: string | null = null
function screenshot(dir: string): string | null {
  if (shot == null) {
    try {
      shot = readFileSync(join(dir, 'chat', 'browser-shot.png')).toString('base64')
    } catch {
      shot = ''
    }
  }
  return shot || null
}

/** The lines of a demo turn that drives the browser, or null for a message that asks nothing of the app. `at`: the page
 * the pane shows (sent with the turn); `n` keeps ids apart between turns. */
export function browserTurn(dir: string, message: string, at: string | undefined, n: number): StreamLine[] | null {
  if (!DRIVES.test(message)) return null
  const id = `msg_browser_${n}`
  const say = (text: string, m: string): StreamLine[] => [
    { type: 'stream_event', event: { type: 'message_start', message: { id: m } } },
    { type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: text.slice(0, 30) } } },
    { type: 'assistant', message: { id: m, content: [{ type: 'text', text }] } }
  ]
  if (!at)
    return [...say('The app isn’t running, so I can’t click through it yet. Start it with **Try it** at the top of the card, ' +
      'then ask me again and I’ll do it in the browser beside this chat.', id), { type: 'result', subtype: 'success', duration_ms: 1800 }]
  const start = (() => {
    try {
      return new URL('/checkout', at).toString()
    } catch {
      return at
    }
  })()
  let k = 0
  const step = (name: string, input: Record<string, unknown>, result: unknown, hold = 350): StreamLine[] => {
    const tid = `toolu_browser_${n}_${k++}`
    const m = `${id}_${k}`
    return [
      { type: 'stream_event', event: { type: 'message_start', message: { id: m } } },
      { type: 'stream_event', event: { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: tid, name: `mcp__browser__${name}`, input: {} } } },
      { type: 'assistant', message: { id: m, content: [{ type: 'tool_use', id: tid, name: `mcp__browser__${name}`, input }] } },
      { type: HOLD, ms: hold },
      { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: tid, content: result }] } }
    ]
  }
  const image = screenshot(dir)
  return [
    ...say('I’ll go through checkout in Flow’s browser beside this chat: open the cart, pay with the test card, and check the receipt.', `${id}_intro`),
    ...step('browser_tabs', { action: 'new', url: start }, [{ type: 'text', text: '### Open tabs\n- 1: (current) [Checkout · Acme shop]' }]),
    ...step('browser_snapshot', {}, [{ type: 'text', text: '- heading "Checkout"\n- button "Pay $35.00" [ref=e12]' }]),
    ...step('browser_fill_form', { fields: [{ name: 'Card number', type: 'textbox', target: 'e8', value: '4242 4242 4242 4242' }, { name: 'Expiry', type: 'textbox', target: 'e9', value: '12/30' }] },
      [{ type: 'text', text: 'Filled 2 fields' }]),
    ...step('browser_click', { element: 'Pay $35.00 button', target: 'e12' }, [{ type: 'text', text: '- status "Order #42 placed. Receipt total: $30.00"' }], 2600),
    ...step('browser_take_screenshot', { type: 'png' }, [
      { type: 'text', text: 'Took the viewport screenshot' },
      ...(image ? [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: image } }] : [])
    ], 1200),
    ...say('Checkout works up to the receipt, which is wrong: after **Pay $35.00** the page says “Order #42 placed”, but the ' +
      'receipt total is **$30.00**. It leaves out the $5.00 shipping the cart charged. Everything else I tried worked: the ' +
      'cart, the card form, and the order number.', `${id}_answer`),
    { type: 'result', subtype: 'success', duration_ms: 9200 }
  ]
}
