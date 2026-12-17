import { describe, expect, it } from 'vitest'
import {
  cardChatEmpty, chatRepoRequest, chatSession, chatStrip, currentChat, isChatSession, MAIN_CHAT, NEW_CHAT_TITLE, sameBrief,
  stillPending, titleFrom, toCardChats, toRepoChat, toRepoChats, turnProposal, type CardChat
} from '../../src/shared/chats'
import type { StreamLine } from '../../src/shared/types'

const chat = (id: string, more: Partial<CardChat> = {}): CardChat =>
  ({ id, title: `Chat ${id}`, created: null, updated: null, turns: 1, closed: false, running: false, ...more })

describe("a card's chats", () => {
  it('reads the status list, and null from an engine without chats', () => {
    expect(toCardChats(undefined)).toBeNull()
    expect(toCardChats({ chats: [{ id: 'c1', title: '', turns: '2', closed: true }, { title: 'no id' }] })).toEqual([
      { id: 'c1', title: NEW_CHAT_TITLE, created: null, updated: null, turns: 2, closed: true, running: false }
    ])
    expect(toCardChats([])).toEqual([])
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

  it('shows the chat picked while it is open, Main otherwise', () => {
    const open = [chat('c1')]
    expect(currentChat('c1', open)).toBe('c1')
    expect(currentChat('c2', open)).toBe(MAIN_CHAT)
    expect(currentChat(null, open)).toBe(MAIN_CHAT)
  })

  it('says what an extra chat may do where the card is', () => {
    expect(cardChatEmpty('build', true)).toMatch(/changing the plan happens in Main/)
    expect(cardChatEmpty('build', false)).toMatch(/can change the code.*Done discussing/)
    expect(cardChatEmpty('review', false)).toMatch(/changes nothing/)
    for (const t of [cardChatEmpty('build', true), cardChatEmpty('build', false), cardChatEmpty('review', false)]) expect(t).not.toMatch(/Claude|Codex/)
  })
})

describe('chats about a repository', () => {
  it('reads a chat as the engine gives it', () => {
    const c = toRepoChat({ id: 'rc-1a2b', title: 'PDF invoices', repos: [{ name: 'app', repo: '/src/app', github: 'acme/app' }, { repo: '/src/tools' }],
      created: '2026-12-15T10:00:00Z', updated: null, turns: 3, running: false, closed: false, cards: [{ task: 'pdf', title: 'Download invoices as PDF' }, { title: 'no task' }],
      proposal: { title: 'Download invoices as PDF', notes: 'One button per row.' } })
    expect(c?.repos).toEqual([{ name: 'app', repo: '/src/app', github: 'acme/app', branch: null }, { name: 'tools', repo: '/src/tools', github: null, branch: null }])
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
})
