// A reply that still names one of Flow's ids shows the thing's name (issue 51): shared/chatrefs.ts makes the names,
// shared/chat.ts linkIds puts them in the Markdown.
import { describe, expect, it } from 'vitest'
import { linkIds } from '@shared/chat'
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
    expect(render('T1 failed')).toBe('[A refund sends a receipt](#flow/evidence/T1 "A refund sends a receipt") failed')
    expect(render('That is the case from PLAN-3.')).toContain('[The plan never says what an empty cart…](#flow/decisions/PLAN-3 "The plan never says what an empty cart shows")')
    // A finding's key with its version: the name stands for both.
    expect(render('See SEC-2@abc1234 first.')).toBe('See [Any member can download another shop’s orders](#flow/decisions/SEC-2 "Any member can download another shop’s orders") first.')
  })

  it('names the record’s decisions and evidence by their own ids and their full ones', () => {
    expect(render('Q5 and plan:Q5')).toBe('[Should a refund send a receipt too](#flow/decisions/Q5 "Should a refund send a receipt too?") and '
      + '[Should a refund send a receipt too](#flow/decisions/plan%3AQ5 "Should a refund send a receipt too?")')
    expect(render('T6 passed')).toMatch(/^\[An order over 100 items sends one receipt\]\(#flow\/evidence\/T6 /)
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

describe('Activity names a test Flow set up by its title, never its id', () => {
  it('says what Flow set up for a waiting test, and what it kept, without the scenario id', async () => {
    const { activity } = await import('@shared/logic')
    const notice = (seq: number, message: string) => ({ seq, at: `2026-01-0${seq}T10:00:00Z`, type: 'notice', message })
    const rows = activity([
      notice(1, 'Flow set up what T3 (A refund sends a receipt) needed by itself and tested it again: it passed.'),
      notice(2, "Flow couldn't set up what H1 (An emoji in the shop name) needed: the mail stand-in did not start."),
      notice(3, "Flow set up what T3 needed, but couldn't test it again: the run stopped"),
      notice(4, "Kept what Flow set up for T3 in the repository's stack profile (stack.json).")
    ])
    expect(rows.map((r) => r.text)).toEqual([
      'Flow set up what “A refund sends a receipt” needed by itself and tested it again: it passed.',
      "Flow couldn't set up what “An emoji in the shop name” needed: the mail stand-in did not start.",
      "Flow set up what the test needed, but couldn't test it again: the run stopped",
      "Kept what Flow set up for the test in the repository's stack profile (stack.json)."
    ])
  })
})
