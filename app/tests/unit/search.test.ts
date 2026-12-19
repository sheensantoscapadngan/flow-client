import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  cardDocs, chatTurns, findDoc, findIn, groupHits, mergeSearch, normalQuery, readText, samePlace, searchCards, shownSnippet,
  snippet, toCardSearch, whereWords, type CardSearch
} from '../../src/shared/search'
import { toRecord } from '../../src/shared/record'
import type { StreamLine, TaskStatus } from '../../src/shared/types'

describe('the matching rule', () => {
  it('matches the words as typed, any case, any run of spaces', () => {
    expect(normalQuery('  Shop   Export ')).toBe('shop export')
    expect(normalQuery('   ')).toBe('')
    const docs = [findDoc('a', 'Behaviour', { tab: 'behaviour' }, 'Export', ['The shop  export keeps every order'])!]
    expect(findIn(docs, 'SHOP EXPORT')).toHaveLength(1)
    expect(findIn(docs, 'export shop')).toHaveLength(0)
    expect(findIn(docs, '')).toEqual([])
  })

  it('reads markdown as it shows: links, marks, headings and list marks gone', () => {
    expect(readText('## Orders\n- **Bold** and `code` and [a link](https://example.com) and _soft_')).toBe('Orders Bold and code and a link and soft')
    expect(readText(null)).toBe('')
  })

  it('cuts a snippet at words around the match, with … where the text goes on', () => {
    const text = 'one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen'
    const at = text.indexOf('eight')
    const s = snippet(text, at, 5, 16)
    expect(s.match).toBe('eight')
    expect(s.before.startsWith('…')).toBe(true)
    expect(s.after.endsWith('…')).toBe(true)
    // Cut at a word: no part of a word on either side.
    expect(s.before).toBe('…five six seven ')
    expect(s.after).toBe(' nine ten eleven…')
    expect(snippet('short one', 0, 5)).toEqual({ before: '', match: 'short', after: ' one' })
  })

  it('finds each doc once, at its first match, in order, and caps the list', () => {
    const docs = ['red', 'blue red red', 'green'].map((t, i) => findDoc(`d${i}`, i < 2 ? 'Decisions' : 'Behaviour', { tab: 'decisions' }, t, [t])!)
    const hits = findIn(docs, 'red')
    expect(hits.map((h) => [h.doc.key, h.at])).toEqual([['d0', 0], ['d1', 5]])
    expect(findIn(docs, 'red', 1)).toHaveLength(1)
    expect(groupHits(hits.map((h) => ({ group: h.doc.group, key: h.doc.key })))).toEqual([{ group: 'Decisions', hits: [{ group: 'Decisions', key: 'd0' }, { group: 'Decisions', key: 'd1' }] }])
  })

  it('takes a chat turn as the same place as its chat, a different row as another', () => {
    expect(samePlace({ tab: 'conversation', chat: 'c2', turn: 3 }, { tab: 'conversation', chat: 'c2', turn: 0 })).toBe(true)
    expect(samePlace({ tab: 'decisions', entity: 'd1' }, { tab: 'decisions', entity: 'd2' })).toBe(false)
  })
})

const status = (over: Partial<TaskStatus> = {}): TaskStatus => ({ name: 'shop-export', ...over } as TaskStatus)

describe("a card's words", () => {
  const record = toRecord({
    behaviours: [
      { id: 'b1', statement: 'Orders export as a file', before: 'Nothing to download', after: 'A file with every order from /orders/42 on', origin: 'intended' },
      { id: 'b2', statement: 'A finding someone raised', origin: 'threatened' }
    ],
    decisions: [
      { id: 'plan:Q1', question: 'Which columns come first?', options: ['name first', 'date first'], chosen: 'name first', why: 'Matches the table on screen', source: 'plan' },
      { id: 'plan:Q2', question: 'Where does the batch size live?', options: ['in settings', 'a constant'], chosen: 'in settings', why: 'Shop owners tune it', kind: 'build', source: 'plan' }
    ],
    evidence: []
  })

  it('reads every tab in the card\'s order, threatened rows left out, a decision about the code on How it\'s built', () => {
    const docs = cardDocs({
      kind: 'build', s: status(), record,
      choices: [{ id: 'risk:1', title: 'A large shop times out', detail: 'The export runs in the request' }],
      built: { choices: [{ id: 'plan:Q2', choice: 'In settings' }], intro: 'The **export** runs in a job', chapters: [{ id: 'jobs', title: 'The job', md: 'It writes the file in pages' }] },
      chats: [{ id: 'c2', title: 'Column order', closed: true, turns: [{ you: 'Which order?', flow: 'Name, then email.' }] }]
    })
    expect(docs.map((d) => [d.key, d.place.tab])).toEqual([
      ['b:b1', 'behaviour'], ['d:plan:Q1', 'decisions'], ['d:plan:Q2', 'built'], ['c:risk:1', 'decisions'],
      ['built:intro', 'built'], ['ch:jobs', 'built'], ['chat:c2:0:you', 'conversation'], ['chat:c2:0:flow', 'conversation']
    ])
    const hit = findIn(docs, 'every order')[0]
    expect(hit.doc.place).toEqual({ tab: 'behaviour', entity: 'b1' })
    expect(findIn(docs, 'tune it')[0].doc.place).toEqual({ tab: 'built', entity: 'plan:Q2' })
    expect(findIn(docs, 'in pages')[0].doc.place).toEqual({ tab: 'built', chapter: 'jobs' })
    const said = findIn(docs, 'then email')[0].doc
    expect(said).toMatchObject({ group: 'Chat · Column order (closed)', label: 'Flow', place: { tab: 'conversation', chat: 'c2', turn: 0 } })
    expect(findIn(docs, 'someone raised')).toEqual([])
  })

  it('names a review\'s Decisions its Findings', () => {
    const docs = cardDocs({ kind: 'review', s: status({ findings: { open: [{ key: 'F-1', title: 'The export skips archived orders' }] } as never }), record: null })
    expect(docs[0]).toMatchObject({ group: 'Findings', place: { tab: 'decisions', entity: 'F-1' } })
    expect(whereWords('review', { tab: 'decisions' }, null)).toBe('Findings')
    expect(whereWords('build', { tab: 'conversation' }, 'Column order')).toBe('Chat · Column order')
  })

  it('reads a chat turn by turn, only what the person typed for Earlier discussion', () => {
    const lines = [
      { type: 'user_message', text: 'Can the export be split?' },
      { type: 'assistant', message: { content: [{ type: 'text', text: 'Yes, by month.' }] } }
    ] as unknown as StreamLine[]
    const turns = chatTurns(lines)
    expect(turns).toHaveLength(1)
    expect(turns[0].you).toBe('Can the export be split?')
  })
})

describe('a card whose Behaviour is the evidence page', () => {
  const page = JSON.parse(readFileSync(join(import.meta.dirname, '..', '..', 'fixtures', 'record', 'shop-orders-page.json'), 'utf8'))
  const s = { record: { page }, test: { scenarios: [{ id: 'T1', name: 'A test the old view listed', result: 'pass' }] } } as unknown as TaskStatus
  const docs = cardDocs({ kind: 'review', s, record: toRecord({ behaviours: [{ id: 'b1', statement: 'A row of the old view', origin: 'intended' }] }) })
  const at = (q: string) => findIn(docs, q).map((h) => h.doc.place)

  it('finds the words of every item, the pane\'s too, at the item: titles, captions, never-seen lines and detail', () => {
    // A cell's title, a broken row's expected, a never-seen line, a check on existing behaviour, a detail's before.
    expect(at('ten newest')[0]).toMatchObject({ tab: 'behaviour', entity: expect.stringMatching(/^page:/) })
    expect(at('Older is hidden on the last full page')).toContainEqual({ tab: 'behaviour', entity: `page:problem:BUG-1@a1b2c3` })
    expect(at("signed in with a real shopper")).toContainEqual({ tab: 'behaviour', entity: 'page:scenario:H1' })
    expect(at('usage: shop orders search')[0]).toEqual({ tab: 'behaviour', entity: 'page:scenario:T2' })
    // The change, which stands where the headline was; the headline, not shown beside it, is not found.
    expect(at("a word from the order's note")).toContainEqual({ tab: 'behaviour' })
    expect(at('ten matches at a time')).toContainEqual({ tab: 'behaviour' })
    expect(at('Lets a shopper search their own orders')).toEqual([])
    for (const id of page.unchanged.items as string[]) expect(docs.some((d) => d.place.entity === `page:obs:${id}`)).toBe(true)
  })

  it('leaves out the old view\'s rows and tests, which the page does not show', () => {
    expect(findIn(docs, 'A row of the old view')).toEqual([])
    expect(findIn(docs, 'A test the old view listed')).toEqual([])
  })
})

describe('every card (⌘K)', () => {
  const answer = {
    hits: [
      { card: 'shop-export', title: 'Export shop orders', kind: 'build', place: { tab: 'conversation', chat: 'c2', turn: 1 }, chat: 'Column order', label: 'Flow', snippet: { before: '…the ', match: 'order', after: ' of…' } },
      { card: 'bad', title: 'x', kind: 'build', place: { tab: 'nowhere' }, snippet: { match: 'x' } },
      { card: 'shop-review', title: 'Review the cart', kind: 'review', place: { tab: 'decisions', entity: 'F-1' }, chat: null, label: 'A finding', snippet: { before: '', match: 'Order', after: ' lost' } }
    ],
    more: true
  }

  it('reads the route\'s answer tolerantly, dropping what it cannot place', () => {
    const r = toCardSearch(answer)!
    expect(r.more).toBe(true)
    expect(r.hits.map((h) => h.card)).toEqual(['shop-export', 'shop-review'])
    expect(r.hits[0].place).toEqual({ tab: 'conversation', entity: null, chapter: null, chat: 'c2', turn: 1 })
    expect(toCardSearch(null)).toBeNull()
    expect(toCardSearch({ error: 'no such endpoint' })).toBeNull()
  })

  it('merges homes in order, this Mac first, capped', () => {
    const a = toCardSearch(answer)!
    const b: CardSearch = { hits: a.hits.map((h) => ({ ...h, card: `build-box/${h.card}` })), more: false }
    const m = mergeSearch([a, null, b], 3)!
    expect(m.hits.map((h) => h.card)).toEqual(['shop-export', 'shop-review', 'build-box/shop-export'])
    expect(m.more).toBe(true)
    expect(mergeSearch([null, null])).toBeNull()
  })

  it('keeps the spaces around a match when it reads the snippet as shown', () => {
    const s = shownSnippet({ before: '…the ', match: 'order', after: ' of the file' })
    expect(s.before + s.match + s.after).toBe('…the order of the file')
  })

  it('answers from cards\' docs as the route does, with more past the cap', () => {
    const docs = (n: number) => Array.from({ length: n }, (_, i) => findDoc(`d${i}`, 'Decisions', { tab: 'decisions', entity: `d${i}` }, 'Row', [`order ${i}`])!)
    const r = searchCards([{ card: 'shop-export', title: 'Export shop orders', kind: 'build', docs: docs(3), chats: {} }], 'order', 2)
    expect(r.hits).toHaveLength(2)
    expect(r.more).toBe(true)
    expect(r.hits[0]).toMatchObject({ card: 'shop-export', place: { tab: 'decisions', entity: 'd0' }, chat: null })
  })
})
