// The boards and the sidebar take in a card's own clicks in the same tick as its page (renderer/src/intent.ts
// askedCards, shared/stages.ts withAsked): the work a click asked for is under way on its tile from the click, a
// review where that work puts it, read from the request as the card's page reads it (shared/intent.ts asked).
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { IntentAnswer, IntentBody } from '../../src/shared/intent'
import { underWay } from '../../src/shared/running'
import { columnOf, withAsked } from '../../src/shared/stages'
import type { TaskSummary } from '../../src/shared/types'

let answer: (body: IntentBody) => Promise<IntentAnswer>

beforeEach(() => {
  answer = () => new Promise(() => {})
  ;(globalThis as { window?: unknown }).window = {
    flow: { task: async () => ({}), intent: (_card: string, b: IntentBody) => answer(b), onCaughtUp: () => () => {} }
  }
})

afterEach(async () => {
  const { clearIntents } = await import('../../src/renderer/src/intent')
  const { taskStatus } = await import('../../src/renderer/src/resources')
  clearIntents()
  taskStatus.clear()
})

const tile = (name: string, phase: TaskSummary['phase']): TaskSummary => ({
  name, kind: 'review', pr: null, title: name, branch: name, worktree: `/w/${name}`, phase, needsYou: 0, running: false,
  next: { action: 'followup', why: '', state: 'needs_you' }
} as TaskSummary)
const flush = () => new Promise((r) => setTimeout(r, 0))

describe('a click on a card, on the boards', () => {
  it('takes a review’s round out of Your turn in the same tick, and says every card it starts work on is Running', async () => {
    const { runIntent, askedCards } = await import('../../src/renderer/src/intent')
    const round = tile('shop-round', 'round')
    const comments = tile('shop-comments', 'comments')
    const build = { ...tile('shop-build', 'ready_to_test'), kind: 'build', needsYou: 1 } as TaskSummary
    expect([round, comments].map(columnOf)).toEqual(['your_turn', 'your_turn'])
    runIntent('shop-round', 'start.followup')
    runIntent('shop-comments', 'start.draft-comments')
    runIntent('shop-build', 'start.test')
    const shown = [round, comments, build].map((t) => withAsked(t, askedCards().get(t.name)))
    // The round is Reviewing while Flow works on it; drafting the comments leaves the review in Your turn, as it does
    // once Flow holds it.
    expect(shown.slice(0, 2).map(columnOf)).toEqual(['reviewing', 'your_turn'])
    expect(shown.map(underWay)).toEqual([true, true, true])
  })

  it('says nothing for a click that starts no work on the card, nor for Flow’s reply in a chat', async () => {
    const { runIntent, askedCards } = await import('../../src/renderer/src/intent')
    runIntent('shop-round', 'decide', { key: 'k1', decision: 'drop' })
    runIntent('shop-round', 'chat.card_send', { text: 'Why?' })
    expect(askedCards().size).toBe(0)
  })

  it('shows a request saved behind other work as under way, the review where it was, and lets go once Flow refused it', async () => {
    const { runIntent, askedCards } = await import('../../src/renderer/src/intent')
    answer = async (b) => ({ id: b.id, state: 'saved', waits: { res: 'code', what: { code: 'running.test' } } })
    runIntent('shop-comments', 'start.run-code')
    await flush()
    expect(askedCards().get('shop-comments')).toEqual([{ command: 'review', intent: expect.any(String) }])
    const comments = withAsked(tile('shop-comments', 'comments'), askedCards().get('shop-comments'))
    expect([columnOf(comments), underWay(comments)]).toEqual(['your_turn', true])
    answer = async (b) => ({ id: b.id, state: 'failed', reason: { code: 'failed.worktree_gone' } })
    runIntent('shop-round', 'start.followup')
    expect(columnOf(withAsked(tile('shop-round', 'round'), askedCards().get('shop-round')))).toBe('reviewing')
    await flush()
    expect(askedCards().has('shop-round')).toBe(false)
    expect(columnOf(withAsked(tile('shop-round', 'round'), askedCards().get('shop-round')))).toBe('your_turn')
  })
})
