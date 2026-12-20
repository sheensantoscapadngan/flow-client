// The Next panel says the same on every tab (Bug: "9 behaviours aren't proven yet" and the PR's comments line showed on
// Decisions but not on Chat): `compact`, the Chat tab's, tightens the spacing only. Rendered both ways, the panel's
// text, its lines and their buttons are the same.
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type { NextView } from '../../src/shared/stages'

vi.mock('../../src/renderer/src/intent', () => ({ cancelRequest: () => {}, stopWork: () => {} }))
const { NextPanel } = await import('../../src/renderer/src/components/Next')
const { ReplanBanner } = await import('../../src/renderer/src/components/Replan')

const view = {
  state: 'ready', says: 'Ready for review.', working: null, primary: null, secondary: null, fix: null,
  notes: [
    { text: '9 behaviours aren’t proven yet', needs: true, tab: 'behaviour' },
    { text: 'Flow handled 1 comment on the PR', needs: false, tab: 'decisions' },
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
    expect(words(tight)).toEqual(words(full))
    for (const n of view.notes) expect(tight).toContain(n.text)
    expect(tight.match(/data-testid="next-note"/g)?.length).toBe(3)
  })

  it('the plan banner says the same too', () => {
    const replan = { says: 'Say what to change in the chat.', primary: { kind: 'action', action: 'revise-plan', label: 'Done changing' }, secondary: { kind: 'action', action: 'keep-plan', label: 'Keep the plan' } }
    const render = (compact: boolean) => renderToStaticMarkup(createElement(ReplanBanner, { view: replan, onAct: () => {}, onReadPlan: () => {}, compact } as never))
    expect(words(render(true))).toEqual(words(render(false)))
  })
})
