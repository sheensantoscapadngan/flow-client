import { describe, expect, it } from 'vitest'
import {
  aboutLabel, aboutOf, cardChatEmpty, cardStrip, chatActions, chatChanged, chatRepoRequest, chatSession, chatStrip, currentChat, DRAFT_CHAT, EARLIER_CHAT, findChats, flowRoundLine, flowsOwnTurn,
  isChatSession, NEW_CHAT_TITLE, PLAN_CHAT, REVIEW_CHAT, sameBrief, stillPending, titleFrom, toCardChats, toRepoChat, toRepoChats,
  turnProposal, type CardChat, type StripPlace
} from '../../src/shared/chats'
import type { ChatTurn } from '../../src/shared/chat'
import type { StreamLine } from '../../src/shared/types'

const chat = (id: string, more: Partial<CardChat> = {}): CardChat =>
  ({ id, title: `Chat ${id}`, created: null, updated: null, turns: 1, closed: false, running: false, edits: null, ...more })
const build = (more: Partial<StripPlace> = {}): StripPlace => ({ kind: 'build', planning: false, planned: true, earlier: false, ...more })
const ids = (l: { id: string }[]) => l.map((c) => c.id)
const turn = (text: string | null, more: Partial<ChatTurn> = {}): ChatTurn =>
  ({ id: text ?? 'flow', user: text == null ? null : { text, attachments: [] }, steps: [], notes: [], state: 'done', startedAt: null, endedAt: null, durationMs: null, ...more })

describe("a card's chats", () => {
  it('reads the status list, and null from an engine without chats', () => {
    expect(toCardChats(undefined)).toBeNull()
    expect(toCardChats({ chats: [{ id: 'c1', title: '', turns: '2', closed: true }, { title: 'no id' }] })).toEqual([
      { id: 'c1', title: NEW_CHAT_TITLE, created: null, updated: null, turns: 2, closed: true, running: false, edits: null }
    ])
    // Whether a chat has edited, from an engine that says.
    expect(toCardChats([{ id: 'c1', edits: true }, { id: 'c2', edits: false }])?.map((c) => c.edits)).toEqual([true, false])
    expect(toCardChats([])).toEqual([])
    // The card's own conversation shown as a chat says which it is, and whether it is closed.
    expect(toCardChats([{ id: REVIEW_CHAT, session: 'discuss', closed: true }])).toEqual([
      { id: REVIEW_CHAT, title: NEW_CHAT_TITLE, created: null, updated: null, turns: 0, closed: true, running: false, edits: null, session: 'discuss' }
    ])
  })

  it('names the session the way thread sessions are named', () => {
    expect(chatSession('c2')).toBe('chat:c2')
    expect(isChatSession('chat:c2')).toBe(true)
    expect(isChatSession('thread:F1')).toBe(false)
  })

  it('lists open chats by number with the closed ones apart', () => {
    const { open, closed } = chatStrip([chat('c10'), chat('c2', { closed: true }), chat('c1')])
    expect(open.map((c) => c.id)).toEqual(['c1', 'c10'])
    expect(closed.map((c) => c.id)).toEqual(['c2'])
  })

  it('lets what was just done here stand in until the status agrees', () => {
    const status = [chat('c1'), chat('c2')]
    const pending = [chat('c2', { closed: true }), chat('c3', { title: NEW_CHAT_TITLE, turns: 0 })]
    expect(chatStrip(status, pending).closed.map((c) => c.id)).toEqual(['c2'])
    expect(chatStrip(status, pending).open.map((c) => c.id)).toEqual(['c1', 'c3'])
    expect(stillPending(status, pending).map((c) => c.id)).toEqual(['c2', 'c3'])
    // The status has caught up: the closed chat, the new one (titled by its first message since), a rename.
    const later = [chat('c1', { title: 'Renamed' }), chat('c2', { closed: true }), chat('c3', { title: 'Will it time out?' })]
    expect(stillPending(later, [...pending, chat('c1', { title: 'Renamed' })])).toEqual([])
  })

  it('has no Main chat: Plan while the plan is open, then the person\'s own chats, with Plan and Earlier discussion to read', () => {
    const chats = chatStrip([chat('c1'), chat('c2', { closed: true })])
    const planning = cardStrip(build({ planning: true, planned: false }), chats)
    expect(ids(planning.open)).toEqual([PLAN_CHAT, 'c1'])
    expect(planning.open[0]).toMatchObject({ title: 'Plan', session: 'plan', own: false, readOnly: false })
    expect(ids(planning.closed)).toEqual(['c2'])
    // Approved: Plan is closed, to read; an old card's discussion the person typed in is Earlier discussion, beside it.
    const built = cardStrip(build({ earlier: true }), chats)
    expect(ids(built.open)).toEqual(['c1'])
    expect(built.closed.map((c) => [c.id, c.title, c.readOnly])).toEqual([[PLAN_CHAT, 'Plan', true], [EARLIER_CHAT, 'Earlier discussion', true], ['c2', 'Chat c2', false]])
    expect(built.closed[1].session).toBe('discuss')
    // Nothing planned yet in the app (a card made from the terminal): no Plan to read.
    expect(ids(cardStrip(build({ planned: false }), chats).closed)).toEqual(['c2'])
    expect(JSON.stringify(cardStrip(build({ planning: true }), chats))).not.toMatch(/Main/)
  })

  it('sets Plan aside while the plan is open, to reopen; once approved Plan is to read, whatever it said', () => {
    const chats = chatStrip(toCardChats([chat('c1'), { id: PLAN_CHAT, session: 'plan', closed: true }])!)
    const planning = cardStrip(build({ planning: true }), chats)
    expect(ids(planning.open)).toEqual(['c1'])
    expect(planning.closed.map((c) => [c.id, c.readOnly])).toEqual([[PLAN_CHAT, false]])
    expect(cardStrip(build(), chats).closed.map((c) => [c.id, c.readOnly])).toEqual([[PLAN_CHAT, true]])
    // An engine that lists no conversations of the card's (older): Plan is open while the plan is.
    expect(ids(cardStrip(build({ planning: true }), chatStrip([chat('c1')])).open)).toEqual([PLAN_CHAT, 'c1'])
  })

  it("puts a review's own chat first, titled by its first message", () => {
    const strip = cardStrip({ kind: 'review', planning: false, planned: false, earlier: false, reviewFirst: 'Why is the average rounded down?\nmore' }, chatStrip([chat('c1')]))
    expect(strip.open.map((c) => [c.id, c.title, c.session])).toEqual([[REVIEW_CHAT, 'Why is the average rounded down?', 'discuss'], ['c1', 'Chat c1', 'chat:c1']])
    expect(cardStrip({ kind: 'review', planning: false, planned: false, earlier: false }, chatStrip([])).open[0].title).toBe(NEW_CHAT_TITLE)
    // Closed, it waits first under Closed, titled and talked in as before.
    const closed = cardStrip({ kind: 'review', planning: false, planned: false, earlier: false, reviewFirst: 'Why is the average rounded down?' },
      chatStrip(toCardChats([chat('c1'), { id: REVIEW_CHAT, session: 'discuss', closed: true }])!))
    expect(ids(closed.open)).toEqual(['c1'])
    expect(closed.closed.map((c) => [c.id, c.title, c.session, c.readOnly])).toEqual([[REVIEW_CHAT, 'Why is the average rounded down?', 'discuss', false]])
  })

  it('marks the chat Flow is answering in, whichever it is: the plan, a review\'s own chat, a chat of the card\'s own', () => {
    const review = (discuss: boolean) => cardStrip({ kind: 'review', planning: false, planned: false, earlier: false, replying: { plan: false, discuss } },
      chatStrip([chat('c1', { running: true }), chat('c2')]))
    expect(review(true).open.map((c) => [c.id, c.running])).toEqual([[REVIEW_CHAT, true], ['c1', true], ['c2', false]])
    expect(review(false).open.map((c) => [c.id, c.running])).toEqual([[REVIEW_CHAT, false], ['c1', true], ['c2', false]])
    const planning = (plan: boolean) => cardStrip({ ...build({ planning: true }), replying: { plan, discuss: false } }, chatStrip([chat('c1')]))
    expect(planning(true).open.map((c) => [c.id, c.running])).toEqual([[PLAN_CHAT, true], ['c1', false]])
    expect(planning(false).open[0].running).toBe(false)
  })

  it('shows a conversation opened to read, else the chat picked while it is open, else the first open chat, else the box alone', () => {
    const strip = cardStrip(build({ earlier: true }), chatStrip([chat('c1'), chat('c2', { closed: true })]))
    expect(currentChat('c1', strip)).toBe('c1')
    // Plan and Earlier discussion are read when opened from Closed just now; a Plan picked while planning gives way
    // once the plan is approved.
    expect(currentChat('c1', strip, PLAN_CHAT)).toBe(PLAN_CHAT)
    expect(currentChat('c1', strip, EARLIER_CHAT)).toBe(EARLIER_CHAT)
    expect(currentChat(PLAN_CHAT, strip)).toBe('c1')
    expect(currentChat(EARLIER_CHAT, strip)).toBe('c1')
    // A closed chat of the person's own, read on a finished card (elsewhere it is reopened instead).
    expect(currentChat('c1', strip, 'c2')).toBe('c2')
    // A closed chat of the person's own is reopened, not read: the first open chat shows meanwhile.
    expect(currentChat('c2', strip)).toBe('c1')
    // An old card remembered Main: the first open chat.
    expect(currentChat('main', strip)).toBe('c1')
    expect(currentChat(null, strip)).toBe('c1')
    expect(currentChat(DRAFT_CHAT, strip)).toBe(DRAFT_CHAT)
    // No chat open after approval: the box alone, where sending starts one.
    expect(currentChat('main', cardStrip(build(), chatStrip([])))).toBe(DRAFT_CHAT)
    // While the plan is open, Plan.
    expect(currentChat(null, cardStrip(build({ planning: true }), chatStrip([])))).toBe(PLAN_CHAT)
  })

  // Guard: no chat in the row is special. Every open chat on an unfinished card offers close, whichever it is
  // (the person's own, Plan while the plan is open, a review's own chat); closed through the same change the app lays
  // on the status, it waits under Closed with Reopen, its conversation the same, and reopened it is back where it was.
  // A finished card's chats are read: none closes or reopens.
  describe('every chat closes alike', () => {
    // As the engine lists a card's chats (lib/flowchats.py card_shown): the person's, then the card's own
    // conversations.
    const listed = (kind: 'build' | 'review') => ({ chats: [chat('c1'), chat('c2', { closed: true }), chat('c3'),
      kind === 'review' ? { id: REVIEW_CHAT, session: 'discuss', closed: false } : { id: PLAN_CHAT, session: 'plan', closed: false }] })
    const review: StripPlace = { kind: 'review', planning: false, planned: false, earlier: false, reviewFirst: 'Why is the average rounded down?' }
    const places: [string, StripPlace][] = [
      ['a change while its plan is written', build({ planning: true, planned: false })],
      ['a change whose plan is open to change', build({ planning: true })],
      ['a change after approval, from before chats', build({ earlier: true })],
      ['a review', review],
      ['a review with no message yet', { ...review, reviewFirst: null }]
    ]
    const stripOf = (place: StripPlace, status: { chats?: unknown }) => cardStrip(place, chatStrip(toCardChats(status.chats)!))
    for (const [where, place] of places) {
      it(`on ${where}`, () => {
        const status = listed(place.kind)
        const before = stripOf(place, status)
        expect(before.open.length).toBeGreaterThan(1)
        for (const c of before.open) {
          expect([c.id, chatActions(c, before)]).toEqual([c.id, { close: true, reopen: false, rename: c.own }])
          expect([c.id, chatActions(c, before, true)]).toEqual([c.id, { close: false, reopen: false, rename: false }])
          const shut = chatChanged(c.id, { closed: true })(status)
          const after = stripOf(place, shut)
          expect(ids(after.open)).toEqual(ids(before.open).filter((id) => id !== c.id))
          const aside = after.closed.find((x) => x.id === c.id)
          expect(aside).toEqual(c)
          expect([c.id, chatActions(aside!, after)]).toEqual([c.id, { close: false, reopen: true, rename: c.own }])
          expect(stripOf(place, chatChanged(c.id, { closed: false })(shut))).toEqual(before)
        }
        // What is under Closed reopens, but what is there only to read (Plan once approved, Earlier discussion).
        for (const c of before.closed) expect([c.id, chatActions(c, before).reopen]).toEqual([c.id, !c.readOnly])
      })
    }
  })

  it("tells Flow's own turns in the discussion from what the person typed there", () => {
    expect(flowsOwnTurn(turn('Make the fixes I decided now, then tell me in a few lines what you changed.'))).toBe(true)
    expect(flowsOwnTurn(turn('Make these fixes for the review comments on my PR, together, then tell me…'))).toBe(true)
    expect(flowsOwnTurn(turn('Make the code follow this decision: archived orders stay out.'))).toBe(true)
    expect(flowsOwnTurn(turn(null))).toBe(true)
    expect(flowsOwnTurn(turn('Why does the export skip archived orders?'))).toBe(false)
  })

  it("says how Flow's latest round went, in a line", () => {
    const note = (text: string, tone: 'info' | 'good' | 'bad') => ({ id: text, kind: 'status' as const, text, tone })
    const fix = 'Make the fixes I decided now, then tell me in a few lines what you changed.'
    expect(flowRoundLine([])).toBeNull()
    expect(flowRoundLine([turn('Why?')])).toBeNull()
    expect(flowRoundLine([turn(fix, { notes: [note('Checking the fixes…', 'info'), note('The fixes check out', 'good')] })])).toBe('Flow made the fixes · they check out')
    expect(flowRoundLine([turn(fix, { notes: [note('Checking the fixes…', 'info'), note('The fixes still need work', 'info')] })])).toBe('Flow made the fixes · they still need work')
    expect(flowRoundLine([turn(fix, { notes: [note('Checking the fixes…', 'info')] })])).toBe('Flow made the fixes · checking them')
    expect(flowRoundLine([turn(fix, { state: 'running' })])).toBeNull()
    expect(flowRoundLine([turn(fix, { state: 'failed' })])).toBe('Flow’s fixes stopped before they were made')
  })

  it('says what a chat may do where the card is', () => {
    expect(cardChatEmpty('build', true)).toMatch(/the plan itself changes in the Plan chat/)
    expect(cardChatEmpty('build', false)).toMatch(/can change the code.*Done discussing/)
    expect(cardChatEmpty('review', false)).toMatch(/changes nothing/)
    for (const t of [cardChatEmpty('build', true), cardChatEmpty('build', false), cardChatEmpty('review', false)]) expect(t).not.toMatch(/Claude|Codex|Main/)
  })
})

describe('chats about a repository', () => {
  it('reads a chat as the engine gives it', () => {
    const c = toRepoChat({ id: 'rc-1a2b', title: 'PDF invoices', repos: [{ name: 'app', repo: '/src/app', github: 'acme/app' }, { repo: '/src/tools' }],
      created: '2026-12-15T10:00:00Z', updated: null, turns: 3, running: false, closed: false, cards: [{ task: 'pdf', title: 'Download invoices as PDF' }, { title: 'no task' }],
      proposal: { title: 'Download invoices as PDF', notes: 'One button per row.' } })
    expect(c?.repos).toEqual([{ name: 'app', repo: '/src/app', github: 'acme/app', branch: null, pr: null }, { name: 'tools', repo: '/src/tools', github: null, branch: null, pr: null }])
    // An engine from before chats read a chosen branch gives no `branch`: the chips offer none.
    expect(c?.branches).toBe(false)
    expect(c?.cards).toEqual([{ task: 'pdf', title: 'Download invoices as PDF' }])
    expect(c?.proposal).toEqual({ title: 'Download invoices as PDF', notes: 'One button per row.' })
    expect(toRepoChat({ id: 'x', proposal: { notes: 'no title' } })?.proposal).toBeNull()
    expect(toRepoChats({ chats: [{ id: 'a' }, null, { title: 'no id' }] }).map((x) => x.id)).toEqual(['a'])
  })

  it('asks for a checkout by its path and anything else by GitHub name, three at most', () => {
    expect(chatRepoRequest([{ path: '/src/app', github: 'acme/app' }, { path: null, github: 'acme/api' }, { path: null, github: null },
      { path: '/a', github: null }, { path: '/b', github: null }])).toEqual([{ repo: '/src/app' }, { github: 'acme/api' }, { repo: '/a' }])
  })

  it('titles a chat by its first line, cut near 60 characters', () => {
    expect(titleFrom('How does sign-up send its emails?\nmore')).toBe('How does sign-up send its emails?')
    const long = titleFrom('Could people download every one of their invoices as a single PDF file from the billing page?')
    expect(long.length).toBeLessThanOrEqual(61)
    expect(long.endsWith('…')).toBe(true)
    expect(titleFrom('  ')).toBe(NEW_CHAT_TITLE)
    expect(titleFrom('Is this right?\n\nFrom Notes:\n\n> Orders ship free.')).toBe('Is this right?')
    expect(titleFrom('From Notes:\n\n>\n> Orders ship free.\n> Always.')).toBe('Orders ship free.')
    expect(titleFrom('Why does this fail:\n\n> Orders ship free.')).toBe('Why does this fail:')
  })

  it('finds what the latest turn proposed, and nothing once the person speaks again', () => {
    const lines: StreamLine[] = [
      { type: 'flow', event: 'turn_start', text: 'Could we?' },
      { type: 'flow', event: 'turn_end' },
      { type: 'flow', event: 'proposal', title: 'PDF invoices', notes: 'n' },
      { type: 'flow', event: 'result' }
    ]
    expect(turnProposal(lines)).toEqual({ title: 'PDF invoices', notes: 'n' })
    expect(turnProposal([...lines, { type: 'user_message', text: 'Not yet' }])).toBeNull()
    expect(turnProposal([...lines, { type: 'flow', event: 'proposal', notes: 'untitled' }])).toEqual({ title: 'PDF invoices', notes: 'n' })
    expect(sameBrief({ title: 'a', notes: 'b' }, { title: 'a', notes: 'b' })).toBe(true)
    expect(sameBrief({ title: 'a', notes: 'b' }, null)).toBe(false)
  })

  const about = (o: object) => toRepoChats([{ id: 'rc-1', title: 'Invoices', repos: [], ...o }])[0]
  it('starts a new one about the same repositories, and never on a folder of another machine', () => {
    const app = { name: 'app', repo: '/src/app', github: 'acme/app', branch: null, pr: null }
    const here = aboutOf(about({ repos: [app, { ...app, name: 'api', repo: null, github: 'acme/api', branch: 'next' }] }))
    expect(here.machine).toBeNull()
    expect(chatRepoRequest(here.repos)).toEqual([{ repo: '/src/app' }, { github: 'acme/api', branch: 'next' }])
    expect(here.repos.map(aboutLabel)).toEqual(['acme/app', 'acme/api · next'])
    const there = aboutOf({ ...about({ repos: [app, { ...app, name: 'notes', repo: '/src/notes', github: null }] }), machine: 'build-box' })
    expect(there.machine).toBe('build-box')
    expect(chatRepoRequest(there.repos, true)).toEqual([{ github: 'acme/app' }])
    expect(aboutOf(null)).toEqual({ repos: [], machine: null })
  })

  it('finds chats by every word typed, in their title, repositories or machine', () => {
    const app = { name: 'app', repo: '/src/app', github: 'acme/app', branch: null, pr: null }
    const chats = [about({ id: 'rc-1', title: 'How do invoice totals add up?', repos: [app] }),
      { ...about({ id: 'rc-2', title: 'A weekly digest', repos: [app, { ...app, name: 'api', github: 'acme/api' }] }), machine: 'build-box' }]
    const found = (q: string) => findChats(chats, q).map((c) => c.id)
    expect(found('')).toEqual(['rc-1', 'rc-2'])
    expect(found(' ACME/api ')).toEqual(['rc-2'])
    expect(found('app totals')).toEqual(['rc-1'])
    expect(found('build-box digest')).toEqual(['rc-2'])
    expect(found('digest totals')).toEqual([])
  })
})
