// A walkthrough choice's buttons say what they do, its row says what was recorded and what follows, and a built change
// back in Planning keeps its findings to decide (shared/choicewords.ts, src/main/fixtures-planning.ts).
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { CANT_RECORD, choiceDoneLine, choiceHint, opensConversation, riskFixOf } from '@shared/choicewords'
import { buildFindings } from '@shared/rungate'
import { nextView } from '@shared/stages'
import type { TaskStatus } from '@shared/types'
import { PLANNING_FINDINGS, planningStatus } from '../../src/main/fixtures-planning'

const FIX = join(__dirname, '..', '..', 'fixtures')
const status = (name: string): TaskStatus => JSON.parse(readFileSync(join(FIX, 'status', `${name}.json`), 'utf8'))

describe('a walkthrough choice says what each answer does', () => {
  it('names what happens on every button, the fix included', () => {
    expect(choiceHint('build', 'Fix it first')).toMatch(/adds this to the fixes Flow makes/)
    expect(choiceHint('build', 'Accept it')).toMatch(/Nothing in the code changes/)
    expect(choiceHint('build', 'Raise it')).toMatch(/opens a thread/)
    expect(choiceHint('build', 'Drop it')).not.toEqual(choiceHint('review', 'Drop it'))
    expect(choiceHint('review', 'Comment on it')).toMatch(/Nothing goes to GitHub until you post it/)
    for (const o of ['Fix it first', 'Accept it', 'Raise it', 'Drop it', 'Comment on it']) expect(choiceHint('build', o)).toMatch(/^Records /)
  })

  it('says once recorded what follows, from what the engine answered', () => {
    expect(choiceDoneLine('Fix it first', 'pending')).toBe('Recorded: Fix it first. Flow makes this fix with the other fixes you chose, or now with Make the fixes.')
    expect(choiceDoneLine('Fix it first', 'waiting')).toMatch(/once that work ends/)
    // An engine from before risk fixes says nothing about one: the row claims no fix.
    expect(choiceDoneLine('Fix it first', null)).toBe('Recorded: Fix it first')
    expect(choiceDoneLine('Accept it', null)).toBe('Recorded: Accept it. Nothing in the code changes.')
    expect(choiceDoneLine('Raise it', null)).toBe('Recorded: Raise it')
  })

  it('reads the fix from the recorded decision, and nothing else', () => {
    expect(riskFixOf({ recorded: true, decision: { id: 'rec:3', fix: 'pending' } })).toBe('pending')
    expect(riskFixOf({ recorded: true, decision: { id: 'rec:3', fix: 'waiting' } })).toBe('waiting')
    expect(riskFixOf({ recorded: true, decision: { id: 'rec:3' } })).toBeNull()
    expect(riskFixOf({ recorded: true, decision: { fix: 'later' } })).toBeNull()
    expect(riskFixOf(undefined)).toBeNull()
  })

  it('opens a conversation for the first answer, except a fix to make', () => {
    expect(opensConversation('Raise it', true)).toBe(true)
    expect(opensConversation('Comment on it', true)).toBe(true)
    expect(opensConversation('Fix it first', true)).toBe(false)
    expect(opensConversation('Accept it', false)).toBe(false)
    expect(CANT_RECORD).toMatch(/can't record that/)
  })
})

describe('a built change back in Planning', () => {
  const s = planningStatus({ decided: [] }, status('6-ready-to-test'))

  it('keeps its findings to decide, the serious one asking for a decision', () => {
    expect(s.phase).toBe('planning')
    expect(buildFindings(s).open.map((f) => f.key)).toEqual(PLANNING_FINDINGS.map((f) => f.key))
    expect(s.findings?.blocking).toEqual([PLANNING_FINDINGS[0].key])
    const next = nextView(s, {})
    expect(next.says).toBe('A serious finding needs your decision.')
    expect(next.primary).toMatchObject({ kind: 'tab', tab: 'decisions' })
  })

  it('takes a decision as in any stage, and a risk to fix waits with the fixes', () => {
    const decided = planningStatus({ decided: [{ subject: PLANNING_FINDINGS[0].key, choice: 'drop', reason: 'not worth it' }], riskFixes: ['Risk: A member list leaves the product'] }, status('6-ready-to-test'))
    expect(decided.findings?.open.map((f) => f.key)).toEqual([PLANNING_FINDINGS[1].key])
    expect(decided.findings?.blocking).toEqual([])
    const stop = decided.needs_you?.find((n) => n.code === 'fixes_pending')
    expect(stop?.detail).toContain('A member list leaves the product')
    expect(nextView(decided, {}).primary).toMatchObject({ kind: 'fix', label: 'Make the fixes' })
  })
})
