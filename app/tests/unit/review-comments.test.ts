// Review comments (design.md section 21), rendered: Flow reads each comment and suggests, the person chooses. The
// comment to choose on shows who, what they ask, Flow's read with its evidence and the suggestion, with the four
// choices never disabled; a chosen comment folds to its row with its state; a push back the code disagrees with says so
// on its row and again in the confirm sheet; a fix an earlier Flow made offers Keep and Take it out, and no Post.
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { commentState, groupsOf, toAddress } from '../../src/shared/address'

vi.mock('../../src/renderer/src/intent', () => ({ cancelRequest: () => {}, intentsOf: () => [], useIntent: () => ({ run: () => {}, all: [] }) }))
vi.mock('../../src/renderer/src/resources', () => ({ address: { get: () => ({ value: null }) }, readAddressFresh: async () => {}, taskStatus: { get: () => ({ value: null }), listen: () => () => {} } }))
vi.mock('../../src/renderer/src/api', () => ({ flow: () => ({}) }))
vi.mock('../../src/renderer/src/components/InlineAsk', () => ({ useInlineAsk: () => null }))
// Some modules on the way listen on the window at load (the browser pane): a stand-in with nothing to say.
vi.stubGlobal('window', { addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => true })
const { Choosing, CommentRow, PostSheet } = await import('../../src/renderer/src/components/address/ReviewComments')

const thread = (n: number, over: Record<string, unknown> = {}) => ({
  key: `PRRT_${n}-${n}00`, id: `PRRT_${n}`, url: `https://example.com/acme/shop/pull/7#r${n}`, path: `src/cart${n}.ts`, line: n * 10,
  outdated: false, diff_hunk: '@@ -1 +1 @@', comments: [{ author: 'lead', body: `Round the total once, ${n}`, url: null, created: null }],
  proposal: { action: 'fix', about: 'How the total is rounded', change: 'Round the total once', reply: 'Done.', brief: '', same_as: null, right: true,
    evidence: 'cart.ts:12 rounds each line' },
  decision: null, reply: null, posted: false, ...over
})
const view = (threads: unknown[], over: Record<string, unknown> = {}) =>
  toAddress({ pr: { number: 7, url: 'https://example.com/acme/shop/pull/7' }, threads, answered: [], waiting: [], problems: [], held: null, push: null, preparing: false, ...over })
const words = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/&#x27;|&#39;/g, "'").replace(/&quot;/g, '"').replace(/\s+/g, ' ').trim()

describe('the comment to choose on', () => {
  const render = (v = view([thread(1)])) => renderToStaticMarkup(createElement(Choosing, {
    g: groupsOf(v)[0], at: 1, of: 2, me: null, onChoose: () => {}, onPushBack: () => {}, onRedraft: () => {}, pushingBack: false, redrafting: false, onAsk: () => {}
  }))

  it('shows who, what they ask, Flow\'s read and evidence, and the suggestion; where it is waits under Show the code', () => {
    const html = render()
    const t = words(html)
    expect(html).toContain('data-testid="thread-where">lead</span>')
    expect(html).not.toContain('cart1.ts')
    expect(t).toContain('They ask: How the total is rounded')
    expect(t).toContain('Flow’s read: They’re right. cart.ts:12 rounds each line')
    expect(t).toContain('Suggested: Fix it : Round the total once')
  })

  it('offers the four choices with Adjust and Ask, none of them disabled', () => {
    const html = render()
    for (const id of ['choose-fix', 'choose-push-back', 'choose-answer', 'choose-skip', 'thread-adjust', 'thread-ask']) expect(html).toContain(`data-testid="${id}"`)
    expect(html).not.toMatch(/<button[^>]*\sdisabled=""/)
  })

  it('before Flow\'s read, says it is reading, and the choices are there already', () => {
    const html = render(view([thread(1, { proposal: null })]))
    expect(words(html)).toContain('Flow is reading this one. You can choose now, or wait for its read.')
    expect(html).toContain('data-testid="choose-fix"')
    expect(html).not.toMatch(/<button[^>]*\sdisabled=""/)
  })
})

describe('a chosen comment, folded to its row', () => {
  const row = (over: Record<string, unknown>, extra: Record<string, unknown> = {}) => {
    const t = view([thread(1, over)]).threads[0]
    return renderToStaticMarkup(createElement(CommentRow, {
      state: commentState(t), who: 'lead', where: { path: 'src/cart1.ts', line: 10 }, url: null, what: 'How the total is rounded', also: 0, reply: t.reply, posted: false,
      objection: null, progress: null, pick: null, made: null, missing: null, ...extra
    }))
  }

  it('says its state, who, and its reply; where it is waits behind its code control', () => {
    const html = row({ decision: { decision: 'fix', status: 'decided' }, reply: 'Done.' })
    expect(words(html)).toMatch(/^To fix How the total is rounded lead Reply: “Done\.”/)
    expect(html).toContain('aria-label="1 place in the code"')
    expect(html).not.toContain('cart1.ts')
    expect(row({ decision: { decision: 'fix', status: 'applied' }, reply: 'Done.' })).toContain('data-state="fixed"')
    expect(words(row({ decision: { decision: 'reply', status: 'pushed_back' }, reply: 'Kept it: it is read once.' }))).toContain('Pushed back')
    expect(words(row({ decision: { decision: 'skip', status: 'decided' } }))).toMatch(/^Skipped/)
  })

  it('a push back the code disagrees with says what the code says otherwise', () => {
    const html = row({ decision: { decision: 'reply', status: 'pushed_back' }, reply: 'It cannot be empty.' }, { objection: 'checkout.ts:8 passes an empty list' })
    expect(words(html)).toContain('The code says otherwise: checkout.ts:8 passes an empty list')
  })

  it('a fix an earlier Flow made offers Keep and Take it out, and no Post', () => {
    const html = row({ made: true, reply: 'Done.' }, { made: { keep: () => {}, takeOut: () => {}, undoing: false } })
    expect(html).toContain('data-state="fix_made"')
    expect(words(html)).toMatch(/^Fix already made/)
    expect(html).toContain('data-testid="made-keep"')
    expect(html).toContain('data-testid="made-take-out"')
    expect(html).not.toContain('data-testid="comment-post"')
  })
})

describe('the confirm sheet', () => {
  it('repeats what the code says against a push back before it goes up', () => {
    const t = view([thread(1, { decision: { decision: 'reply', status: 'pushed_back' }, reply: 'It cannot be empty.',
      proposal: { action: 'reply', about: 'a', change: '', reply: 'It cannot be empty.', brief: '', push_back: { reason: 'it cannot be empty', holds: false, objection: 'checkout.ts:8 passes an empty list' } } })]).threads[0]
    const html = renderToStaticMarkup(createElement(PostSheet, { view: view([]), list: [{ key: t.key, text: t.reply!, thread: t }], onCancel: () => {}, onPost: () => {} }))
    expect(words(html)).toContain('The code says otherwise: checkout.ts:8 passes an empty list')
    // A push back that holds says nothing more.
    const holds = { ...t, proposal: { ...t.proposal!, pushBack: { reason: 'x', holds: true, objection: null } } }
    expect(renderToStaticMarkup(createElement(PostSheet, { view: view([]), list: [{ key: t.key, text: t.reply!, thread: holds }], onCancel: () => {}, onPost: () => {} })))
      .not.toContain('post-objection')
  })
})
