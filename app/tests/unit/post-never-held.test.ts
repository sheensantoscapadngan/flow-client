// Nothing is blocked for no reason (Bug: Post replies and push greyed out while a chat answered): a click on Post is
// taken at once and waits, where it was clicked, only for what really conflicts with it, in plain words with Cancel;
// and Done discussing, which a chat names whenever the person is done, shows on every chat that may edit.
import { describe, expect, it } from 'vitest'
import { showsDone } from '../../src/shared/chats'
import { savedLine } from '../../src/shared/intent'
import { reasonLine } from '../../src/shared/reasons'

describe('a post that waits says for what', () => {
  it('names the work it waits behind, with its own verb', () => {
    expect(savedLine('post.replies', { res: 'entry', what: { code: 'running.chat' } })).toBe('Posting · Saved: posts when Flow’s reply finishes.')
    expect(savedLine('post.replies', { res: 'entry', what: { code: 'running.fixes.check' } })).toBe('Posting · Saved: posts when the check of the fixes finishes.')
    // Other requests keep theirs.
    expect(savedLine('test.again', { res: 'code', what: { code: 'running.chat' } })).toBe('Testing it again · Saved: starts when Flow’s reply finishes.')
  })

  it('says the step its click does first', () => {
    expect(savedLine('post.replies', { res: 'check', what: { code: 'running.fixes.check' } })).toBe('Checking your edits, then posting.')
    expect(savedLine('post.replies', { res: 'fixes', n: 2 })).toBe('Making the 2 fixes first, then posting.')
    expect(savedLine('post.replies', { res: 'fixes', n: 1 })).toBe('Making the fix first, then posting.')
  })

  it('says plainly when the check left the edits owed', () => {
    expect(reasonLine({ code: 'failed.check_unsettled' })).toMatch(/^The check of your edits didn’t come back clean, so nothing was posted\./)
  })
})

describe('Done discussing', () => {
  const card = (phase: string) => ({ phase, plan: { approved: true }, replan: { open: false } })
  it('shows on a chat that may edit at every stage, a finished card (its PR open) included', () => {
    for (const phase of ['approved', 'building', 'ready_to_test', 'needs_you', 'finished'])
      expect(showsDone(card(phase), 'chat:a1', true)).toBe(true)
    expect(showsDone(card('finished'), 'chat:a1', null)).toBe(true)
  })
  it('not on a chat that never may edit, or before the plan is approved', () => {
    expect(showsDone(card('finished'), 'chat:a1', false)).toBe(false)
    expect(showsDone({ phase: 'planning', plan: { approved: false } }, 'chat:a1', true)).toBe(false)
    expect(showsDone({ ...card('approved'), replan: { open: true } }, 'chat:a1', true)).toBe(false)
  })
})
