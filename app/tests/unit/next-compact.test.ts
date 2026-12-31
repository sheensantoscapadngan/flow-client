// The Next panel says the same on every tab (Bug: "9 behaviours aren't proven yet" and the PR's comments line showed on
// Decisions but not on Chat). `compact`, the Chat tab's, tightens the spacing and lets the lines under the sentence fold
// so the conversation keeps its room (shared/room.ts): rendered both ways, the panel's text, its lines and their
// buttons are the same, and the sentence and the panel's buttons are never among the lines that fold.
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type { NextView } from '../../src/shared/stages'

vi.mock('../../src/renderer/src/intent', () => ({ cancelRequest: () => {}, stopWork: () => {} }))
const { NextPanel } = await import('../../src/renderer/src/components/Next')
const { ReplanBanner } = await import('../../src/renderer/src/components/Replan')

const view = {
  state: 'ready', says: 'Ready for review.', working: null, fix: null,
  primary: { kind: 'action', action: 'pr', label: 'Open the pull request' }, secondary: { kind: 'tab', tab: 'conversation', label: 'Ask Flow' },
  notes: [
    { text: '9 behaviors aren’t proven yet', needs: true, tab: 'behaviour' },
    { text: 'It changes the database', needs: false, tab: 'behaviour' },
    { text: 'The base branch moved on', needs: false }
  ]
} as unknown as NextView

/** What a person reads: the text of each element, tags and classes aside. */
const words = (html: string) => html.replace(/<[^>]+>/g, '\n').split('\n').map((x) => x.trim()).filter(Boolean)

describe('the Next panel on every tab', () => {
  it('says the same lines with and without compact', () => {
    const render = (compact: boolean) => renderToStaticMarkup(createElement(NextPanel, { view, onAct: () => {}, onNote: () => {}, compact } as never))
    const full = render(false)
    const tight = render(true)
    // The same words; over the chat the notes come after the buttons, with the lines that fold.
    expect(words(tight).sort()).toEqual(words(full).sort())
    for (const n of view.notes) expect(tight).toContain(n.text)
    expect(tight.match(/data-testid="next-note"/g)?.length).toBe(3)
    expect(full).not.toContain('data-testid="room-rest"')
  })

  it('over the chat, the sentence and the buttons stay out of the lines that fold, and every note is one of them', () => {
    const flowLine = { text: 'Flow made the fixes', onOpen: () => {} }
    const extra = createElement('p', { 'data-testid': 'an-extra' }, 'What setup left')
    const tight = renderToStaticMarkup(createElement(NextPanel, { view, onAct: () => {}, onNote: () => {}, compact: true, flowLine, extra } as never))
    const [head, rest] = tight.split('data-testid="room-rest"')
    expect(rest).toBeTruthy()
    for (const id of ['next-says', 'primary', 'next-secondary']) {
      expect(head).toContain(`data-testid="${id}"`)
      expect(rest).not.toContain(`data-testid="${id}"`)
    }
    for (const id of ['next-note', 'flow-log-line', 'an-extra']) {
      expect(head).not.toContain(`data-testid="${id}"`)
      expect(rest).toContain(`data-testid="${id}"`)
    }
    // Each line folds whole: three notes, Flow's line and what the page adds are five rows, one marked as needing the person.
    expect(rest.match(/data-room-row/g)?.length).toBe(5)
    expect(rest.match(/data-room-needs/g)?.length).toBe(1)
    // Before the page is measured nothing is folded, so nothing is ever hidden without its fold line.
    expect(tight).not.toContain('data-testid="room-more"')
  })

  it('the plan banner says the same too', () => {
    const replan = { says: 'Say what to change in the chat.', primary: { kind: 'action', action: 'revise-plan', label: 'Done changing' }, secondary: { kind: 'action', action: 'keep-plan', label: 'Keep the plan' } }
    const render = (compact: boolean) => renderToStaticMarkup(createElement(ReplanBanner, { view: replan, onAct: () => {}, onReadPlan: () => {}, compact } as never))
    expect(words(render(true))).toEqual(words(render(false)))
  })
})
