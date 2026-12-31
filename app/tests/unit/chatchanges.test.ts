// Several changes from one chat (design.md section 37): the shapes the engine sends and takes for a chat's changes
// are read in one module (shared/chatchanges.ts), which also holds the rules the rows and the sheet share; the
// window's own clicks are laid over the chat's word until the chat says the same (renderer/src/chatChanges.ts).
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  alreadyUnderWay, askedChanges, buildingLine, buildingParts, changeRows, cleanStart, didntStartLine, foldedKey, goesOnSend, isReady, isWaiting, keyChanges, listLine, MAX_CHANGES, NO_OVER,
  offeredAtTop, OLD_CHANGE, oldChange, onlyLabel, overlaid, reasonText, repoKey, startable, startBody, startEvent, toBuild, toChange, toChanges, toTopOffer, TOP_OFFER_BODY,
  turnChanges, underWayLine, type ChatChange, type ChatStart
} from '../../src/shared/chatchanges'
import { chatChanges, toRepoChat } from '../../src/shared/chats'
import type { StreamLine } from '../../src/shared/types'

type Built = { ok: boolean; error?: string; task?: string }
const build = vi.fn<(chat: string, start: ChatStart, onLine: (l: StreamLine) => void) => Promise<Built>>()
vi.mock('../../src/renderer/src/api', () => ({ flow: () => ({ repoChats: { build } }) }))
const store = await import('../../src/renderer/src/chatChanges')

const change = (id: string, title: string, more: Partial<ChatChange> = {}): ChatChange =>
  ({ id, title, line: `${title}.`, notes: `${title}.\n\nDecided:\n- Keep it small.`, repos: ['acme/app'], state: 'offered', draft: false, row: true, waits: null, card: null, failed: null, ...more })
const started = (id: string, title: string, more: Partial<ChatChange> = {}) => change(id, title, { state: 'started', card: { task: id.replace('ch', 'card-'), title }, ...more })
const THREE = [change('ch1', 'Invoice PDFs'), change('ch2', 'Export orders as CSV'), change('ch3', 'Weekly summary email', { waits: { id: 'ch2', words: 'After the export' } })]

describe('a chat’s changes, as the engine gives them', () => {
  it('reads a change whole, and one from a chat kept by an older version', () => {
    expect(toChange({
      id: 'ch2', title: ' Export orders as CSV ', line: 'People download their orders as a CSV file.', notes: 'What to build', repos: ['acme/app', 'acme/api'], state: 'offered',
      draft: false, row: true, waits: { id: 'ch1', words: 'After the PDFs' }, card: null, failed: { message: 'acme/api has no branch release-9 to start from.', reason: 'no_base' }
    })).toEqual({
      id: 'ch2', title: 'Export orders as CSV', line: 'People download their orders as a CSV file.', notes: 'What to build', repos: ['acme/app', 'acme/api'], state: 'offered',
      draft: false, row: true, waits: { id: 'ch1', words: 'After the PDFs' }, card: null, failed: { message: 'acme/api has no branch release-9 to start from.', reason: 'no_base' }
    })
    // A card it started before it kept a list: no line, no notes, and its card.
    expect(toChange({ id: 'ch1', title: 'Invoice PDFs', line: '', notes: '', repos: ['acme/app'], state: 'started', row: false, card: { task: 'invoice-pdfs', title: 'Invoice PDFs' } }))
      .toMatchObject({ state: 'started', line: '', notes: '', row: false, card: { task: 'invoice-pdfs', title: 'Invoice PDFs' }, failed: null })
  })

  it('takes nothing that is not a change, and fills in what an engine leaves out', () => {
    for (const v of [null, 'ch1', [], {}, { id: 'ch1' }, { title: 'No id' }, { id: 'ch1', title: '  ' }]) expect(toChange(v)).toBeNull()
    // No state: started when it has a card, else offered; no row: what is offered or starting shows, a draft never.
    expect(toChange({ id: 'ch1', title: 'A' })).toMatchObject({ state: 'offered', row: true, repos: [], waits: null, card: null })
    expect(toChange({ id: 'ch1', title: 'A', card: { task: 'a' } })).toMatchObject({ state: 'started', card: { task: 'a', title: 'a' } })
    expect(toChange({ id: 'ch1', title: 'A', state: 'starting' })).toMatchObject({ state: 'starting', row: true })
    expect(toChange({ id: 'ch1', title: 'A', state: 'aside' })).toMatchObject({ state: 'aside', row: false })
    expect(toChange({ id: 'ch1', title: 'A', draft: true })).toMatchObject({ draft: true, row: false })
    // A card or a reason on a change in a state that has none is not shown.
    expect(toChange({ id: 'ch1', title: 'A', state: 'offered', card: { task: 'a' } })).toMatchObject({ card: null })
    expect(toChange({ id: 'ch1', title: 'A', state: 'started', card: { task: 'a' }, failed: { message: 'old' } })).toMatchObject({ failed: null })
    expect(toChange({ id: 'ch1', title: 'A', waits: { id: 'ch9', words: ' ' } })).toMatchObject({ waits: null })
    expect(toChange({ id: 'ch1', title: 'A', waits: { words: 'After the export' } })).toMatchObject({ waits: { id: null, words: 'After the export' } })
  })

  it('tells an older engine by the shape of its answer: no list at all', () => {
    expect(toChanges(undefined)).toBeNull()
    expect(toChanges(null)).toBeNull()
    expect(toChanges([])).toEqual([])
    expect(toChanges([{ id: 'ch1', title: 'A' }, 'junk', { id: 'ch2' }])?.map((c) => c.id)).toEqual(['ch1'])
    const chat = { id: 'rc-1', title: 'Invoices', repos: [{ name: 'app', repo: '/work/acme/app', github: 'acme/app' }], turns: 2, cards: [], proposal: { title: 'Invoice PDFs', notes: 'What to build' } }
    // Older: its one proposal reads as a list of one, covering every repository of the chat.
    const old = toRepoChat(chat)!
    expect(old.changes).toBeNull()
    expect(chatChanges(old)).toEqual([oldChange({ title: 'Invoice PDFs', notes: 'What to build' }, ['acme/app'])])
    expect(chatChanges(old)[0]).toMatchObject({ id: OLD_CHANGE, state: 'offered', row: true })
    expect(chatChanges({ ...old, proposal: null })).toEqual([])
    // This engine: the list is the chat's word, and the proposal kept for older apps is ignored.
    const now = toRepoChat({ ...chat, changes: [{ id: 'ch1', title: 'Export orders as CSV' }], drafting: true, cards: [{ task: 'invoice-pdfs', title: 'Invoice PDFs', change: 'ch7' }] })!
    expect(chatChanges(now).map((c) => c.title)).toEqual(['Export orders as CSV'])
    expect(now.drafting).toBe(true)
    expect(now.cards).toEqual([{ task: 'invoice-pdfs', title: 'Invoice PDFs', change: 'ch7' }])
  })

  it('names a repository as a change does: its GitHub name, else its folder', () => {
    expect(repoKey({ github: 'acme/app', repo: '/work/acme/app' })).toBe('acme/app')
    expect(repoKey({ github: null, repo: '/work/notes' })).toBe('/work/notes')
    expect(repoKey({ github: null, repo: null, name: 'notes' })).toBe('notes')
  })
})

describe('the rows above the message box', () => {
  it('are the changes the chat says show, in its order', () => {
    const list = [started('ch1', 'Invoice PDFs', { row: false }), ...THREE.slice(1), change('ch4', 'Audit log', { state: 'aside', row: false }), change('ch5', 'A draft', { draft: true, row: false })]
    expect(changeRows(list).map((c) => c.id)).toEqual(['ch2', 'ch3'])
    expect(isReady(list[1])).toBe(true)
    expect(isWaiting(list[2])).toBe(true)
    expect([list[0], list[3], list[4]].some((c) => isReady(c) || isWaiting(c))).toBe(false)
  })

  it('answer a click at once: Starting, set aside, put away, and why a start never reached Flow', () => {
    const list = [...THREE, started('ch4', 'Audit log')]
    const rows = changeRows(list, { ...NO_OVER, starting: { ch1: 'Invoices as PDF files' }, aside: ['ch3'], hidden: ['ch4'], refused: { ch2: 'Can’t reach build-box.' } })
    expect(rows.map((c) => [c.id, c.state, c.title])).toEqual([['ch1', 'starting', 'Invoices as PDF files'], ['ch2', 'offered', 'Export orders as CSV']])
    expect(rows[1].failed).toEqual({ message: 'Can’t reach build-box.', reason: null })
    expect(overlaid(list, NO_OVER)).toEqual(list)
    // The chat's own word wins: a change it says is starting or started is shown as it says.
    const said = [change('ch1', 'Invoice PDFs', { state: 'starting' }), started('ch2', 'Export orders as CSV')]
    expect(overlaid(said, { starting: { ch1: 'Other words', ch2: 'Other words' }, made: { ch2: { task: 'other', title: 'Other words' } }, aside: ['ch1', 'ch2'], hidden: [], refused: { ch1: 'no', ch2: 'no' } })).toEqual(said)
    // A draft that is started shows its row while it starts, and has a row to say why on when its start made no card.
    const draft = [change('ch1', 'A draft', { draft: true, row: false })]
    expect(changeRows(draft, { ...NO_OVER, starting: { ch1: 'A draft' } })).toHaveLength(1)
    expect(changeRows(draft, { ...NO_OVER, refused: { ch1: 'Can’t reach build-box.' } })).toMatchObject([{ id: 'ch1', draft: false, failed: { message: 'Can’t reach build-box.' } }])
  })

  it('link to a card as soon as its start’s stream names it, before the chat’s list says so', () => {
    const made = { ch1: { task: 'invoices', title: 'Invoices as PDF files' } }
    // The list still says offered, with a reason from an earlier try, and even Starting was sent: the card wins.
    const stale = [change('ch1', 'Invoice PDFs', { failed: { message: 'old', reason: null }, waits: { id: null, words: 'After the export' } }), THREE[1]]
    const rows = changeRows(stale, { ...NO_OVER, made, starting: { ch1: 'Invoices as PDF files' } })
    expect(rows[0]).toMatchObject({ id: 'ch1', state: 'started', title: 'Invoices as PDF files', card: made.ch1, row: true, failed: null, waits: null })
    expect(rows[1]).toEqual(THREE[1])
    // Put away with the person's next message like any started row.
    expect(changeRows(stale, { ...NO_OVER, made, hidden: ['ch1'] }).map((c) => c.id)).toEqual(['ch2'])
  })

  it('say what a lone change waits for, never that it is ready', () => {
    expect(onlyLabel(THREE[0])).toBe('Ready to build')
    expect(onlyLabel(THREE[2])).toBe('After the export')
  })

  it('say on the list’s own line how many didn’t start, so a fold never hides one', () => {
    expect(didntStartLine(THREE)).toBe('')
    const failed = { failed: { message: 'acme/api is no longer on this machine', reason: 'bad_repo' } }
    expect(didntStartLine([change('ch1', 'A', failed), THREE[1]])).toBe('1 didn’t start')
    expect(didntStartLine([change('ch1', 'A', failed), change('ch2', 'B', failed), started('ch3', 'C')])).toBe('2 didn’t start')
  })

  it('show a reason in the chat’s own words, ended as a sentence and never capitalised', () => {
    expect(reasonText('api has no branch called release-9, on GitHub or here; pick another base branch')).toBe('api has no branch called release-9, on GitHub or here; pick another base branch.')
    expect(reasonText(' acme/api is no longer on this machine. ')).toBe('acme/api is no longer on this machine.')
    expect(reasonText('Flow stopped before it made the card.')).toBe('Flow stopped before it made the card.')
    expect(reasonText('')).toBe('')
  })

  it('count what is still to build, and say so in the folded line', () => {
    expect(toBuild(THREE)).toBe(3)
    expect(listLine(THREE)).toBe('3 changes to build')
    const some = [started('ch1', 'Invoice PDFs'), change('ch2', 'Export orders as CSV', { state: 'starting' }), started('ch3', 'Weekly summary email')]
    expect(toBuild(some)).toBe(1)
    expect(listLine(some)).toBe('1 change to build')
    // Only started rows left: the newest, and how many more.
    expect(listLine([started('ch1', 'Invoice PDFs'), started('ch2', 'Export orders as CSV'), started('ch3', 'Weekly summary email')])).toBe('Building: Weekly summary email and 2 more')
    expect(listLine([started('ch1', 'Invoice PDFs')])).toBe('Building: Invoice PDFs')
    expect(listLine([])).toBe('')
    expect(foldedKey('rc-1')).toBe('flow.chat.changes.folded.rc-1')
    expect(MAX_CHANGES).toBe(12)
  })

  it('word the cards a chat started: the newest, then how many more', () => {
    expect(buildingLine([])).toBeNull()
    expect(buildingLine([{ title: 'Invoice PDFs' }])).toBe('Building: Invoice PDFs')
    expect(buildingLine([{ title: 'Invoice PDFs' }, { title: 'Export orders as CSV' }, { title: 'Weekly summary email' }])).toBe('Building: Weekly summary email and 2 more')
    // In two parts, so a narrow row cuts the title and never how many more.
    expect(buildingParts([])).toBeNull()
    expect(buildingParts([{ title: 'Invoice PDFs' }])).toEqual({ building: 'Building: Invoice PDFs', more: '' })
    expect(buildingParts([{ title: 'Invoice PDFs' }, { title: 'Export orders as CSV' }, { title: 'Weekly summary email' }])).toEqual({ building: 'Building: Weekly summary email', more: ' and 2 more' })
  })

  it('keep a started row while another is offered or starting, and let it go at the person’s next message', () => {
    expect(goesOnSend([started('ch1', 'Invoice PDFs'), THREE[1]])).toEqual([])
    expect(goesOnSend([started('ch1', 'Invoice PDFs'), change('ch2', 'Export', { state: 'starting' })])).toEqual([])
    expect(goesOnSend([started('ch1', 'Invoice PDFs'), started('ch2', 'Export')])).toEqual(['ch1', 'ch2'])
    expect(goesOnSend([])).toEqual([])
  })

  it('Build all that can start now leaves out the ones that wait', () => {
    expect(startable(THREE).map((c) => c.id)).toEqual(['ch1', 'ch2'])
    expect(startable([started('ch1', 'A'), change('ch2', 'B', { state: 'starting' }), THREE[2]])).toEqual([])
  })

  it('Build this at the top: the ready ones, else the waiting ones, else the ones set aside', () => {
    const aside = change('ch4', 'Audit log', { state: 'aside', row: false })
    const draft = change('ch5', 'A draft', { draft: true, row: false })
    expect(offeredAtTop([...THREE, aside, draft]).map((c) => c.id)).toEqual(['ch1', 'ch2'])
    expect(offeredAtTop([started('ch1', 'A'), THREE[2], aside]).map((c) => c.id)).toEqual(['ch3'])
    expect(offeredAtTop([started('ch1', 'A'), aside, draft]).map((c) => c.id)).toEqual(['ch4'])
    // Nothing settled is left to offer: Flow is asked (its draft, or that everything has started).
    expect(offeredAtTop([started('ch1', 'A'), draft])).toEqual([])
    expect(offeredAtTop([{ ...draft, state: 'aside' }])).toEqual([])
  })
})

describe('what an answer leaves of the list', () => {
  const said = (changes: unknown, asked: unknown = null): StreamLine => ({ type: 'flow', event: 'changes', chat: 'rc-1', changes, asked })
  const turn = (text: string): StreamLine => ({ type: 'flow', event: 'turn_start', text })

  it('is the newest turn’s line; a turn with none (its pass failed, or has not run) leaves nothing', () => {
    expect(turnChanges([])).toBeNull()
    expect(turnChanges([turn('Split it'), said(THREE)])?.changes.map((c) => c.id)).toEqual(['ch1', 'ch2', 'ch3'])
    expect(turnChanges([turn('Split it'), said(THREE), turn('The pass fails')])).toBeNull()
    expect(turnChanges([turn('Split it'), said(THREE), { type: 'user_message', text: 'More' } as StreamLine])).toBeNull()
    expect(turnChanges([turn('Split it'), said('junk')])).toBeNull()
  })

  it('names the changes the person asked to start, and only the ones still offered', () => {
    const left = turnChanges([turn('Start 1 and 2'), said([started('ch1', 'Invoice PDFs'), THREE[1], THREE[2]], { turn: 3, ids: ['ch1', 'ch2', 'ch9', 4] })])
    expect(left?.asked).toEqual(['ch1', 'ch2', 'ch9'])
    expect(askedChanges(left).map((c) => c.id)).toEqual(['ch2'])
    expect(askedChanges(turnChanges([turn('Thanks'), said(THREE)]))).toEqual([])
    expect(askedChanges(null)).toEqual([])
  })

  it('tells one such line from the next, so the same answer never opens the sheet twice', () => {
    const a = turnChanges([turn('Start 1'), said(THREE, { turn: 3, ids: ['ch1'] })])!
    expect(turnChanges([turn('Start 1'), said(THREE, { turn: 3, ids: ['ch1'] })])!.key).toBe(a.key)
    expect(turnChanges([turn('Start 1'), said(THREE, { turn: 4, ids: ['ch1'] })])!.key).not.toBe(a.key)
    expect(turnChanges([turn('Start 1'), said(THREE)])!.key).not.toBe(a.key)
  })
})

describe('Build this at the top, as Flow answers it', () => {
  it('is asked for the list', () => {
    expect(TOP_OFFER_BODY).toEqual({ changes: true })
  })

  it('reads the changes on offer, and that everything settled has started', () => {
    const offer = toTopOffer({ changes: THREE.slice(0, 2), all_started: false, cards: [{ task: 'audit-log', title: 'Audit log', change: 'ch4' }], title: 'Invoice PDFs', notes: '…' })
    expect(offer.changes.map((c) => c.id)).toEqual(['ch1', 'ch2'])
    expect(offer).toMatchObject({ allStarted: false, cards: [{ task: 'audit-log', title: 'Audit log' }] })
    expect(toTopOffer({ changes: [], all_started: true, cards: [{ task: 'invoice-pdfs', title: 'Invoice PDFs' }], title: '', notes: '' }))
      .toEqual({ changes: [], allStarted: true, cards: [{ task: 'invoice-pdfs', title: 'Invoice PDFs' }] })
    // Nothing on offer and cards made says the same, whatever the flag.
    expect(toTopOffer({ changes: [], cards: [{ task: 'invoice-pdfs' }] }).allStarted).toBe(true)
    expect(toTopOffer({ changes: [], cards: [] }).allStarted).toBe(false)
  })

  it('reads an older engine’s one draft as a list of one', () => {
    const offer = toTopOffer({ title: 'Archive old projects', notes: 'From the chat' })
    expect(offer).toMatchObject({ allStarted: false, cards: [] })
    expect(offer.changes).toEqual([{ ...oldChange({ title: 'Archive old projects', notes: 'From the chat' }), draft: true, row: false }])
    expect(toTopOffer(null).changes[0]).toMatchObject({ id: OLD_CHANGE, title: 'New change', notes: '' })
  })
})

describe('the request that starts changes', () => {
  const start: ChatStart = {
    changes: [{ id: 'ch1', title: 'Invoice PDFs', notes: 'What to build', repos: ['acme/app'] }, { id: 'ch2', title: 'Export orders as CSV', notes: 'An export' }],
    bases: { 'acme/app': 'release-2' }, base: 'release-2'
  }

  it('carries every picked change in one, with the base picked for each repository', () => {
    expect(startBody(start)).toEqual({
      changes: [{ id: 'ch1', title: 'Invoice PDFs', notes: 'What to build', repos: ['acme/app'] }, { id: 'ch2', title: 'Export orders as CSV', notes: 'An export' }],
      bases: { 'acme/app': 'release-2' }
    })
    // No correction: `repos` is not sent (an empty one would be refused). No pick: the sheet still names its bases,
    // none, so every repository starts from its own.
    expect(startBody({ changes: [{ id: 'ch1', title: 'Invoice PDFs', notes: 'What to build', repos: [] }], bases: {} })).toEqual({ changes: [{ id: 'ch1', title: 'Invoice PDFs', notes: 'What to build' }], bases: {} })
  })

  it('names no bases at all for Try again, so Flow starts the change from the ones its last start named', () => {
    const again: ChatStart = { changes: [{ id: 'ch1', title: 'Invoice PDFs', notes: 'What to build' }], bases: null }
    expect(startBody(again)).toEqual({ changes: [{ id: 'ch1', title: 'Invoice PDFs', notes: 'What to build' }] })
    expect('bases' in startBody(again)).toBe(false)
    // The same through the main process.
    expect(cleanStart(again).bases).toBeNull()
    expect(cleanStart({ ...again, bases: {} }).bases).toEqual({})
  })

  it('is the old request for an older Flow’s one proposal: its words and one base', () => {
    const old: ChatStart = { changes: [{ id: OLD_CHANGE, title: 'Invoice PDFs', notes: 'What to build' }], bases: { 'acme/app': 'next' }, base: 'next' }
    expect(startBody(old)).toEqual({ title: 'Invoice PDFs', notes: 'What to build', base: 'next' })
    expect(startBody({ ...old, base: undefined })).toEqual({ title: 'Invoice PDFs', notes: 'What to build' })
    expect(startBody(start, true)).toEqual({ title: 'Invoice PDFs', notes: 'What to build', base: 'release-2' })
  })

  it('is checked where the window hands it over: titles cut to the card’s limit, empty notes filled, junk left out', () => {
    expect(cleanStart({
      changes: [{ id: 'ch1', title: `  Invoice   PDFs ${'x'.repeat(200)}`, notes: '  ', repos: ['acme/app', '', 4] }, 'junk', { id: 'ch2', title: 'Export', notes: 'An export', repos: [] }],
      bases: { 'acme/app': ' release-2 ', 'acme/api': '', other: 3 }, base: ' release-2 '
    })).toEqual({
      changes: [{ id: 'ch1', title: `Invoice PDFs ${'x'.repeat(107)}`, notes: `Invoice PDFs ${'x'.repeat(107)}`, repos: ['acme/app'] }, { id: 'ch2', title: 'Export', notes: 'An export' }],
      bases: { 'acme/app': 'release-2' }, base: 'release-2'
    })
    expect(cleanStart({ changes: [{ id: 'ch1', title: 'A', notes: 'B' }] })).toEqual({ changes: [{ id: 'ch1', title: 'A', notes: 'B' }], bases: null })
    expect(cleanStart({ changes: Array.from({ length: 20 }, (_x, i) => ({ id: `ch${i + 1}`, title: 'A', notes: 'B' })) }).changes).toHaveLength(MAX_CHANGES)
    for (const v of [null, {}, { changes: [] }, { changes: 'ch1' }]) expect(() => cleanStart(v)).toThrow('Pick a change to start.')
    for (const v of [{ changes: [{ id: 'ch1', title: '  ', notes: 'B' }] }, { changes: [{ title: 'A', notes: 'B' }] }]) expect(() => cleanStart(v)).toThrow('Give each change a title.')
  })

  it('reads what each line of its stream says about a change', () => {
    const flowLine = (o: Record<string, unknown>): StreamLine => ({ type: 'flow', ...o }) as StreamLine
    expect(startEvent(flowLine({ event: 'change_starting', chat: 'rc-1', change: 'ch2' }))).toEqual({ kind: 'starting', change: 'ch2' })
    expect(startEvent(flowLine({ event: 'change_card', chat: 'rc-1', change: 'ch2', task: 'export-orders', title: 'Export orders as CSV' })))
      .toEqual({ kind: 'card', change: 'ch2', task: 'export-orders', title: 'Export orders as CSV' })
    expect(startEvent(flowLine({ event: 'card_ready', change: 'ch2', task: 'export-orders' }))).toEqual({ kind: 'ready', change: 'ch2', task: 'export-orders' })
    // An older Flow's stream names no change.
    expect(startEvent(flowLine({ event: 'card_ready', task: 'export-orders' }))).toEqual({ kind: 'ready', change: null, task: 'export-orders' })
    expect(startEvent(flowLine({ event: 'change_failed', change: 'ch3', error: 'this change has already started', reason: 'already_started', card: { task: 'weekly', title: 'Weekly summary email' } })))
      .toEqual({ kind: 'failed', change: 'ch3', error: 'this change has already started', reason: 'already_started', card: { task: 'weekly', title: 'Weekly summary email' } })
    expect(startEvent(flowLine({ event: 'change_failed', change: 'ch3', error: 'acme/api has no branch release-9 to start from.' })))
      .toEqual({ kind: 'failed', change: 'ch3', error: 'acme/api has no branch release-9 to start from.', reason: null, card: null })
    expect(startEvent(flowLine({ event: 'exit', code: 1, failed: ['ch3', 4], error: 'this change has already started', reason: 'already_started' })))
      .toEqual({ kind: 'exit', code: 1, error: 'this change has already started', reason: 'already_started', failed: ['ch3'] })
    expect(startEvent(flowLine({ event: 'exit', code: 0 }))).toEqual({ kind: 'exit', code: 0, error: '', reason: null, failed: [] })
    // The card's own lines, passed on, say nothing of the row.
    for (const l of [flowLine({ event: 'card_created', change: 'ch2', branch: 'export-orders' }), flowLine({ event: 'clone', change: 'ch2' }), flowLine({ event: 'change_card', change: 'ch2' }),
      { type: 'assistant', change: 'ch2' } as StreamLine]) expect(startEvent(l)).toBeNull()
  })

  it('says once that a change is already on its way, and never keeps that on its row', () => {
    expect(alreadyUnderWay('already_started')).toBe(true)
    expect(alreadyUnderWay('starting')).toBe(true)
    for (const r of ['no_base', 'bad_repo', 'stopped', null]) expect(alreadyUnderWay(r)).toBe(false)
    expect(underWayLine('already_started', 'Invoice PDFs')).toBe('“Invoice PDFs” has already started.')
    expect(underWayLine('starting', 'Invoice PDFs')).toBe('“Invoice PDFs” is already starting.')
  })

  it('names a machine’s cards as that machine’s, on every change that has one', () => {
    const key = (task: string) => `build-box:${task}`
    expect(keyChanges([started('ch1', 'Invoice PDFs'), THREE[1]], key)).toEqual([started('ch1', 'Invoice PDFs', { card: { task: 'build-box:card-1', title: 'Invoice PDFs' } }), THREE[1]])
    expect(keyChanges(null, key)).toBeNull()
  })
})

describe('the window’s own clicks, until the chat says the same', () => {
  /** What the window shows ahead of the chat now, and the rows that makes of the chat's list. */
  const now = () => store.changesOver('rc-1')
  const shown = (list: ChatChange[] = THREE) => changeRows(list, now()).map((c) => `${c.id}:${c.failed ? `failed(${c.failed.message})` : c.state}`)
  const read = (list: ChatChange[]) => store.settle('rc-1', list)
  const toast = vi.fn()
  const refresh = vi.fn()

  beforeEach(() => {
    store.resetChangesOver()
    build.mockReset()
    toast.mockReset()
    refresh.mockReset()
  })

  it('says Starting at once, and stops once the chat says how each start went', async () => {
    let line!: (l: StreamLine) => void
    let done!: (r: Built) => void
    build.mockImplementation((_chat, _start, onLine) => (line = onLine, new Promise<Built>((r) => (done = r))))
    const start: ChatStart = { changes: [{ id: 'ch1', title: 'Invoices as PDF files', notes: 'n' }, { id: 'ch2', title: 'Export orders as CSV', notes: 'n' }], bases: {} }
    const going = store.startChanges('rc-1', start, { refresh, toast })
    // In the same frame, before Flow has said anything.
    expect(now().starting).toEqual({ ch1: 'Invoices as PDF files', ch2: 'Export orders as CSV' })
    expect(shown()).toEqual(['ch1:starting', 'ch2:starting', 'ch3:offered'])
    expect(build).toHaveBeenCalledWith('rc-1', start, expect.any(Function))
    // A chat read before Flow took the start still says offered: the rows keep saying Starting.
    read(THREE)
    expect(now().starting).toEqual({ ch1: 'Invoices as PDF files', ch2: 'Export orders as CSV' })
    // Flow took both; the first has its card, the second got none.
    line({ type: 'flow', event: 'change_starting', change: 'ch1' } as StreamLine)
    line({ type: 'flow', event: 'change_starting', change: 'ch2' } as StreamLine)
    line({ type: 'flow', event: 'change_card', change: 'ch1', task: 'invoices', title: 'Invoices as PDF files' } as StreamLine)
    line({ type: 'flow', event: 'change_failed', change: 'ch2', error: 'acme/api is no longer on this machine.', reason: 'bad_repo' } as StreamLine)
    expect(refresh).toHaveBeenCalledTimes(4)
    read([started('ch1', 'Invoices as PDF files'), change('ch2', 'Export orders as CSV', { failed: { message: 'acme/api is no longer on this machine.', reason: 'bad_repo' } }), THREE[2]])
    expect(now().starting).toEqual({})
    done({ ok: true, task: 'invoices' })
    await going
    expect(now()).toEqual(NO_OVER)
    expect(toast).not.toHaveBeenCalled()
  })

  it('puts the rows back with why when the request never reached Flow', async () => {
    build.mockResolvedValue({ ok: false, error: 'ssh: connect to host build-box port 22: Operation timed out' })
    await store.startChanges('rc-1', { changes: [{ id: 'ch1', title: 'Invoice PDFs', notes: 'n' }, { id: 'ch2', title: 'Export orders as CSV', notes: 'n' }], bases: {} }, { refresh, toast })
    expect(now().starting).toEqual({})
    expect(Object.keys(now().refused)).toEqual(['ch1', 'ch2'])
    // Plain words, never ssh's own.
    expect(now().refused.ch1).not.toMatch(/ssh|port 22/)
    expect(shown()[0]).toMatch(/^ch1:failed\(/)
    // It stays through a read of the chat, which knows nothing of it, and goes at the next try.
    read(THREE)
    expect(Object.keys(now().refused)).toEqual(['ch1', 'ch2'])
    build.mockResolvedValue({ ok: true, task: 'invoices' })
    const again = store.startChanges('rc-1', { changes: [{ id: 'ch1', title: 'Invoice PDFs', notes: 'n' }], bases: {} }, { refresh, toast })
    expect(Object.keys(now().refused)).toEqual(['ch2'])
    await again
  })

  it('says why a start made no card as its stream says it, in the words the chat then keeps', async () => {
    build.mockImplementation(async (_chat, _start, onLine) => {
      onLine({ type: 'flow', event: 'change_starting', change: 'ch1' } as StreamLine)
      onLine({ type: 'flow', event: 'change_failed', change: 'ch1', error: 'api has no branch called release-9, on GitHub or here; pick another base branch', reason: 'no_base' } as StreamLine)
      return { ok: false, error: 'api has no branch called release-9, on GitHub or here; pick another base branch' }
    })
    await store.startChanges('rc-1', { changes: [{ id: 'ch1', title: 'Invoice PDFs', notes: 'n' }], bases: {} }, { refresh, toast })
    // A list read before the chat kept the reason: the row says it already, word for word.
    expect(shown()[0]).toBe('ch1:failed(api has no branch called release-9, on GitHub or here; pick another base branch)')
    read([change('ch1', 'Invoice PDFs', { failed: { message: 'api has no branch called release-9, on GitHub or here; pick another base branch', reason: 'no_base' } })])
    expect(now()).toEqual(NO_OVER)
  })

  it('never takes a row back to Build this on a list read a moment too early', async () => {
    let line!: (l: StreamLine) => void
    let done!: (r: Built) => void
    build.mockImplementation((_chat, _start, onLine) => (line = onLine, new Promise<Built>((r) => (done = r))))
    const going = store.startChanges('rc-1', { changes: [{ id: 'ch1', title: 'Invoices as PDF files', notes: 'n' }], bases: {} }, { refresh, toast })
    line({ type: 'flow', event: 'change_starting', change: 'ch1' } as StreamLine)
    line({ type: 'flow', event: 'change_card', change: 'ch1', task: 'invoices', title: 'Invoices as PDF files' } as StreamLine)
    // Its card exists: the row links to it, whatever a list read before then says.
    read(THREE)
    expect(shown()).toEqual(['ch1:started', 'ch2:offered', 'ch3:offered'])
    expect(changeRows(THREE, now())[0].card).toEqual({ task: 'invoices', title: 'Invoices as PDF files' })
    // The request is over, and the list the app holds is still the old one.
    done({ ok: true, task: 'invoices' })
    await going
    read(THREE)
    expect(shown()).toEqual(['ch1:started', 'ch2:offered', 'ch3:offered'])
    // The chat says it: nothing of the window's is left.
    read([started('ch1', 'Invoices as PDF files'), THREE[1], THREE[2]])
    expect(now()).toEqual(NO_OVER)
  })

  it('says once that a change was already started somewhere else, links its row to that card and names the card', async () => {
    build.mockImplementation(async (_chat, _start, onLine) => {
      onLine({ type: 'flow', event: 'change_failed', change: 'ch1', error: 'this change has already started', reason: 'already_started', card: { task: 'invoices', title: 'Invoice PDFs' } } as StreamLine)
      return { ok: false, error: 'this change has already started' }
    })
    const r = await store.startChanges('rc-1', { changes: [{ id: 'ch1', title: 'Invoice PDFs', notes: 'n' }], bases: {} }, { refresh, toast })
    expect(toast).toHaveBeenCalledTimes(1)
    expect(toast).toHaveBeenCalledWith('“Invoice PDFs” has already started.', 'info')
    // The card to open in place of a new one, and the row links to it though the list still says offered.
    expect(r).toMatchObject({ ok: false, already: { ch1: 'invoices' } })
    expect(now().refused).toEqual({})
    expect(shown()[0]).toBe('ch1:started')
    read([started('ch1', 'Invoice PDFs')])
    expect(now()).toEqual(NO_OVER)
  })

  it('keeps saying Starting for a change another window is starting, until the chat has had time to say so', async () => {
    build.mockImplementation(async (_chat, _start, onLine) => {
      onLine({ type: 'flow', event: 'change_failed', change: 'ch1', error: 'this change is already starting', reason: 'starting' } as StreamLine)
      return { ok: false, error: 'this change is already starting' }
    })
    const r = await store.startChanges('rc-1', { changes: [{ id: 'ch1', title: 'Invoice PDFs', notes: 'n' }], bases: {} }, { refresh, toast })
    expect(toast).toHaveBeenCalledWith('“Invoice PDFs” is already starting.', 'info')
    expect(r.already).toEqual({})
    // The list the app holds is from before the other window's start: the row says Starting, not Build this.
    read(THREE)
    expect(shown()[0]).toBe('ch1:starting')
    expect(now().refused).toEqual({})
    // The chat says it is starting: the row is the chat's from here.
    read([change('ch1', 'Invoice PDFs', { state: 'starting' }), THREE[1], THREE[2]])
    expect(now()).toEqual(NO_OVER)
    // And if the chat never does (the other start ended with no card meanwhile), the row lets go after a while.
    await store.startChanges('rc-1', { changes: [{ id: 'ch1', title: 'Invoice PDFs', notes: 'n' }], bases: {} }, { refresh, toast })
    store.settle('rc-1', THREE, Date.now() + store.UNDER_WAY_MS - 1000)
    expect(shown()[0]).toBe('ch1:starting')
    store.settle('rc-1', THREE, Date.now() + store.UNDER_WAY_MS + 1000)
    expect(shown()[0]).toBe('ch1:offered')
  })

  it('Try again sends exactly what the sheet sent when the start never reached Flow, and else leaves the bases to Flow', async () => {
    build.mockResolvedValue({ ok: false, error: 'ssh: connect to host build-box port 22: Operation timed out' })
    const sent: ChatStart = {
      changes: [{ id: 'ch1', title: 'Invoices as PDF files', notes: 'Edited in the sheet', repos: ['acme/app'] }, { id: 'ch2', title: 'Export orders as CSV', notes: 'n' }],
      bases: { 'acme/app': 'release-2' }, base: 'release-2'
    }
    await store.startChanges('rc-1', sent, { refresh, toast })
    read(THREE)
    // Each row's own change, with the title, notes, repositories and bases the sheet held.
    expect(store.retryOf('rc-1', THREE[0])).toEqual({ changes: [sent.changes[0]], bases: { 'acme/app': 'release-2' }, base: 'release-2' })
    expect(store.retryOf('rc-1', THREE[1])).toEqual({ changes: [sent.changes[1]], bases: { 'acme/app': 'release-2' }, base: 'release-2' })
    // Not yet forgets it.
    store.setAside('rc-1', 'ch2')
    expect(store.retryOf('rc-1', THREE[1]).bases).toBeNull()
    // A start Flow took and that failed there is the chat's to keep: its words, and no bases named, so Flow uses the
    // ones it kept with the change.
    const failed = change('ch1', 'Invoices as PDF files', { notes: 'Edited in the sheet', failed: { message: 'api has no branch called release-9', reason: 'no_base' } })
    read([failed, THREE[1], THREE[2]])
    expect(store.retryOf('rc-1', failed)).toEqual({ changes: [{ id: 'ch1', title: 'Invoices as PDF files', notes: 'Edited in the sheet', repos: ['acme/app'] }], bases: null })
  })

  it('Not yet hides a change at once, brings it back when Flow refuses, and lets go once the chat agrees', () => {
    store.setAside('rc-1', 'ch3')
    expect(shown()).toEqual(['ch1:offered', 'ch2:offered'])
    expect(now().aside).toEqual(['ch3'])
    // Refused: back.
    store.setAside('rc-1', 'ch3', true)
    expect(now().aside).toEqual([])
    // Taken: the chat says aside, and the window's own mark goes, so a change that comes back shows again.
    store.setAside('rc-1', 'ch3')
    read([THREE[0], THREE[1], { ...THREE[2], state: 'aside', row: false }])
    expect(now().aside).toEqual([])
  })

  it('puts started rows away when the person sends a message, until the chat does', () => {
    const list = [started('ch1', 'Invoice PDFs'), started('ch2', 'Export orders as CSV')]
    store.putAway('rc-1', goesOnSend(list))
    expect(changeRows(list, now())).toEqual([])
    read(list)
    expect(now().hidden).toEqual(['ch1', 'ch2'])
    read(list.map((c) => ({ ...c, row: false })))
    expect(now().hidden).toEqual([])
    // A message Flow never took: the rows are back.
    store.putAway('rc-1', ['ch1', 'ch2'])
    store.putAway('rc-1', ['ch1', 'ch2'], true)
    expect(changeRows(list, now())).toHaveLength(2)
    // Nothing to put away changes nothing.
    store.putAway('rc-1', [])
    expect(now()).toEqual(NO_OVER)
  })
})

describe('guard: the engine’s shapes for a chat’s changes are read in one place', () => {
  const SRC = join(import.meta.dirname, '../../src')
  const files = (dir: string): string[] =>
    readdirSync(dir).flatMap((f) => (statSync(join(dir, f)).isDirectory() ? files(join(dir, f)) : /\.tsx?$/.test(f) ? [join(dir, f)] : []))
  // The stand-in engine writes the same shapes, so it is the one other place that names them.
  const others = files(SRC).map((f) => relative(SRC, f)).filter((f) => !['shared/chatchanges.ts', 'main/fixtures.ts', 'main/fixtures-chats.ts'].includes(f))

  it('no other file names the lines of a start’s stream, or the list’s keys on the wire', () => {
    for (const f of others) {
      const text = readFileSync(join(SRC, f), 'utf8')
      for (const word of ['change_starting', 'change_card', 'change_failed', 'all_started']) expect(text.includes(word), `${f} names ${word}`).toBe(false)
    }
  })
})
