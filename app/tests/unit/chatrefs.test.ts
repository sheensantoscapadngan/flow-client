// A reply that still names one of Flow's ids shows the thing's name (issue 51): shared/chatrefs.ts makes the names,
// shared/chat.ts linkIds puts them in the Markdown.
import { describe, expect, it } from 'vitest'
import { isFlowId, linkIds } from '@shared/chat'
import { chatRefs } from '@shared/chatrefs'
import type { CardRecord, RecBehaviour, RecDecision, RecEvidence } from '@shared/record'
import type { TaskStatus } from '@shared/types'

const status = {
  task: { name: 'acme-receipts', folder: '/tmp/acme-receipts', kind: 'build' },
  plan: {
    exists: true, valid: true,
    open_decisions: [{ id: 'Q2', question: 'How long should a download link last?', recommended: '24 hours', answer: null }],
    scenarios: [{ id: 'T1', name: 'A refund sends a receipt' }],
    review: { verdict: 'revise', findings: [{ id: 'PLAN-3', severity: 'medium', status: 'open', title: 'The plan never says what an empty cart shows' }] }
  },
  findings: { open: [{ key: 'SEC-2@abc1234', id: 'SEC-2', severity: 'high', title: 'Any member can download another shop’s orders' }] }
} as unknown as TaskStatus

const behaviour = (b: Partial<RecBehaviour>) => ({ question: null, before: null, after: null, status: 'intended', origin: 'intended', kind: 'criterion',
  decisions: [], evidence: [], refs: [], scenarios: [], at: null, card: null, ...b }) as RecBehaviour
const record: Pick<CardRecord, 'behaviours' | 'decisions' | 'evidence'> = {
  behaviours: [behaviour({ id: 'A4', statement: 'Every order sends the customer a receipt by email.', short: 'Every order sends a receipt' })],
  decisions: [{ id: 'plan:Q5', title: 'Should a refund send a receipt too?' } as RecDecision, { id: 'rec:1', title: 'Keep the old export' } as RecDecision],
  evidence: [{ id: 'test:T6', title: 'An order over 100 items sends one receipt' } as RecEvidence]
}

const render = (text: string) => linkIds(text, chatRefs(status, record))

describe('ids in a reply show as names', () => {
  it('names a behaviour, a question, a scenario, a plan review finding and a finding, keeping the id in the link', () => {
    expect(render('A4 holds for refunds.')).toBe('[Every order sends a receipt](#flow/behaviour/A4 "Every order sends the customer a receipt by email.") holds for refunds.')
    expect(render('We decided this (Q2).')).toBe('We decided this ([How long should a download link last](#flow/decisions/Q2 "How long should a download link last?")).')
    expect(render('T1 failed')).toBe('[A refund sends a receipt](#flow/tests/T1 "A refund sends a receipt") failed')
    expect(render('That is the case from PLAN-3.')).toContain('[The plan never says what an empty cart…](#flow/decisions/PLAN-3 "The plan never says what an empty cart shows")')
    // A finding's key with its version: the name stands for both.
    expect(render('See SEC-2@abc1234 first.')).toBe('See [Any member can download another shop’s orders](#flow/decisions/SEC-2 "Any member can download another shop’s orders") first.')
  })

  it('names the record’s decisions and evidence by their own ids and their full ones', () => {
    expect(render('Q5 and plan:Q5')).toBe('[Should a refund send a receipt too](#flow/decisions/Q5 "Should a refund send a receipt too?") and '
      + '[Should a refund send a receipt too](#flow/decisions/plan%3AQ5 "Should a refund send a receipt too?")')
    expect(render('T6 passed')).toMatch(/^\[An order over 100 items sends one receipt\]\(#flow\/tests\/T6 /)
  })

  it('leaves unknown ids, code spans and code blocks as they are', () => {
    expect(render('A9 and Q7 and T12 are not this card’s; XA4 and A4x are not ids.')).toBe('A9 and Q7 and T12 are not this card’s; XA4 and A4x are not ids.')
    expect(render('`A4` and `orders/A4.ts` stay code, ```\nQ2\n``` too')).toBe('`A4` and `orders/A4.ts` stay code, ```\nQ2\n``` too')
    expect(render('rec:1 is not named')).toBe('rec:1 is not named')
  })

  it('keeps a name from breaking the Markdown around it', () => {
    const refs = { A1: { panel: 'behaviour', name: 'A [draft] *order*', title: 'Says "hi"' } }
    expect(linkIds('A1', refs)).toBe('[A \\[draft\\] \\*order\\*](#flow/behaviour/A1 "Says \\"hi\\"")')
  })

  it('a thread on the card names what the record knows, without the status', () => {
    expect(linkIds('A4', chatRefs(null, record))).toMatch(/^\[Every order sends a receipt\]/)
    expect(linkIds('Q2', chatRefs(null, record))).toBe('Q2')
  })
})

// Issue: a reply's table said "same problem as D12" and "already fixed by D11".
describe('the discussion’s points and the walkthrough’s choices', () => {
  const withPoints = { ...status, discuss: { points: [{ id: 'D1', finding: 'SEC-2@abc1234', decision: 'change' }, { id: 'D2', summary: 'Keep refunds out of the export', decision: 'drop' }] } } as unknown as TaskStatus

  it('names a point by the finding it decides, else its own words', () => {
    const refs = chatRefs(withPoints, record)
    expect(linkIds('already fixed by D1', refs)).toBe('already fixed by [Any member can download another shop’s orders](#flow/decisions/D1 "Any member can download another shop’s orders")')
    expect(linkIds('same as D2', refs)).toMatch(/^same as \[Keep refunds out of the export\]/)
  })

  it('names a risk and a point worth raising by their titles', () => {
    const refs = chatRefs(status, record, [{ id: 'risk:RK1', title: 'Big exports time out' }, { id: 'raise:RP2', title: 'The link lasts a day' }])
    expect(linkIds('RK1 and raise:RP2', refs)).toBe('[Big exports time out](#flow/decisions/RK1 "Big exports time out") and [The link lasts a day](#flow/decisions/raise%3ARP2 "The link lasts a day")')
  })
})

// A reply's ordinary prose is never rewritten: "Paragraph 1 of answer 2." once read "Paragraph <a point's title> of
// answer <a risk's title>", because a positional item (raise:1) put its bare number among the ids.
describe('only id-shaped words are ever named', () => {
  const choices = [{ id: 'raise:1', title: 'Changes what people rely on' }, { id: 'raise:2', title: 'Reaches outside the feature' },
    { id: 'risk:1', title: 'Big exports time out' }, { id: 'risk:RK2', title: 'The link lasts a day' }]
  const numbered = { ...record, decisions: [...record.decisions, { id: 'rec:2', title: 'Two' } as RecDecision], evidence: [...record.evidence, { id: 'obs:3', title: 'Three' } as RecEvidence] }
  const withPoints = { ...status, discuss: { points: [{ id: 'D1', summary: 'Keep refunds out', decision: 'drop' }] } } as unknown as TaskStatus

  it('leaves prose full of numbers as written', () => {
    const refs = chatRefs(withPoints, numbered, choices)
    const prose = 'Paragraph 1 of answer 2. Step 3 of 4: 1, 2, 3 and 10 out of 100 orders; version 2.1 on 1 May; 1st, 2nd, #2, (1), 2x, 1-2.'
    expect(linkIds(prose, refs)).toBe(prose)
    // The same card still names its ids, raise:1 by its title.
    expect(linkIds('This is raise:1 and RK2.', refs)).toBe('This is [Changes what people rely on](#flow/decisions/raise%3A1 "Changes what people rely on") and '
      + '[The link lasts a day](#flow/decisions/RK2 "The link lasts a day").')
  })

  it('names nothing that is not shaped like an id, whatever a card holds', () => {
    const refs = chatRefs(withPoints, numbered, [...choices, { id: 'note:x', title: 'A word' }, { id: '7', title: 'Seven' }])
    expect(Object.keys(refs).filter((k) => !isFlowId(k))).toEqual([])
    // And the rewrite itself refuses a key that is a bare number or a word, wherever the keys come from.
    expect(linkIds('Answer 2 is the word', { 2: { panel: 'decisions', name: 'X' }, word: { panel: 'decisions', name: 'Y' } })).toBe('Answer 2 is the word')
  })

  it('knows an id from a number or a word', () => {
    for (const id of ['A4', 'Q2', 'T1', 'D12', 'X3', 'RK2', 'RP1', 'PLAN-3', 'BUG-1', 'plan:Q2', 'risk:RK2', 'raise:1', 'rec:4']) expect(isFlowId(id), id).toBe(true)
    for (const word of ['1', '42', '2.1', 'answer', 'Paragraph', 'raise', 'a1', 'Q', '1st', 'raise:', ':1', 'rec:x']) expect(isFlowId(word), word).toBe(false)
  })
})
