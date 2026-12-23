// A Behaviour page with many command runs and API calls opens at once: at rest each is plain text. A run is its prompt
// lines and Watch, with no terminal, no recording read and no font waited on until it is played; a call is its one line,
// its bodies formatted only once it is opened. Rendered at rest, neither draws its terminal or its bodies, and the
// terminal library is never even constructed.
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type { TerminalRun } from '../../src/shared/session'

const made = vi.hoisted(() => ({ terms: 0, pretty: 0 }))
vi.mock('@xterm/xterm', () => ({ Terminal: class { constructor() { made.terms++ } } }))
// The card's terminal and its links reach the rest of the app; a run at rest uses neither.
vi.mock('../../src/renderer/src/components/TermLinks', () => ({ useTermLinks: () => ({ attach: () => {}, note: null }) }))
vi.mock('../../src/renderer/src/components/Terminal', () => ({ monoFont: () => 'monospace' }))
vi.mock('../../src/renderer/src/api', () => ({ fileUrl: (task: string, src: string) => `flow-file://${task}/${src}` }))
vi.mock('../../src/shared/exchange', async (actual) => {
  const real = await actual<typeof import('../../src/shared/exchange')>()
  return { ...real, prettyBody: (body: string) => (made.pretty++, real.prettyBody(body)) }
})
const { TerminalRunView } = await import('../../src/renderer/src/components/behaviour/page/CastPlayer')
const { ExchangeView } = await import('../../src/renderer/src/components/Exchange')

const words = (html: string) => html.replace(/<[^>]+>/g, '\n').split('\n').map((x) => x.trim()).filter(Boolean)

const cmd = (command: string, exit: number) => ({ command, cast: { src: `test-casts/${exit}.cast`, exit, duration: 0.5, cut: null }, text: null, exit, duration: 0.5, cut: null })
const run: TerminalRun = {
  key: 'k', beforeLabel: 'Before', captions: [], scenario: null,
  after: [cmd('./bin/shop orders export --format json', 0), cmd('./bin/shop orders count', 0)],
  before: [cmd('./bin/shop orders export --format json', 2), cmd('./bin/shop orders count', 0)]
}
const call = {
  kind: 'http' as const, status: 201, ms: 84,
  request: 'POST /orders/42/refunds\nContent-Type: application/json\n\n{"amount":12.5}',
  response: 'HTTP/1.1 201 Created\nContent-Type: application/json\n\n{"id":7,"status":"pending"}'
}

describe('a command run at rest', () => {
  it('is its prompt lines, Watch and the facts, as plain text: no terminal is drawn', () => {
    const html = renderToStaticMarkup(createElement(TerminalRunView, { task: 'shop-cli', run, size: 'full' }))
    expect(words(html)).toEqual(['Before', 'After', 'Watch', '$', './bin/shop orders export --format json', '$', './bin/shop orders count', '2 commands · each exited 0 · 1.0 s'])
    expect(html).toContain('aria-label="Watch the recording of the commands"')
    expect(html).toContain('data-state="rest"')
    expect(html).not.toContain('terminal-screen')
    expect(made.terms).toBe(0)
  })

  it('is its prompt lines alone in a tile, with nothing to press', () => {
    const html = renderToStaticMarkup(createElement(TerminalRunView, { task: 'shop-cli', run, size: 'cell' }))
    expect(words(html)).toEqual(['$', './bin/shop orders export --format json', '$', './bin/shop orders count'])
    expect(html).not.toContain('<button')
    expect(made.terms).toBe(0)
  })
})

describe('an API call at rest', () => {
  it('is its one line, its bodies not formatted until it is opened', () => {
    const html = renderToStaticMarkup(createElement(ExchangeView, { x: call, before: { ...call, status: 404, response: 'HTTP/1.1 404 Not Found\n\n{}' } }))
    expect(words(html)).toEqual(['POST', '/orders/42/refunds', '→', '201 Created', '· 84 ms', 'Before', 'After'])
    expect(html).toContain('aria-expanded="false"')
    expect(html).not.toContain('exchange-panes')
    expect(made.pretty).toBe(0)
  })
})
