import { describe, expect, it } from 'vitest'
import { finishedDetail, reviewersLine, toPrDetails } from '../../src/shared/github'

describe('a finished card in words', () => {
  const pr = (extra: object) => toPrDetails({ url: 'https://github.com/acme/app/pull/42', number: 42, state: 'open', ...extra })
  it('says what became of the PR', () => {
    expect(finishedDetail(pr({ state: 'merged' }))).toBe('Finished · PR #42 merged')
    expect(finishedDetail(pr({ review_decision: 'APPROVED' }))).toBe('Finished · PR #42 approved')
    expect(finishedDetail(pr({}))).toBe('Finished · PR #42 open')
    expect(finishedDetail(null)).toBe('Finished')
  })
})

describe("a task's PR as status has it", () => {
  it('reads what GitHub says from `details`, beside flow\'s own fields', () => {
    const d = toPrDetails({ url: 'https://github.com/acme/core/pull/12', number: 12, state: 'open', source: 'flow',
      details: { body: '## Context\nWhy.', review_decision: 'approved', checks: { state: 'passing', total: 2, passing: 2 }, additions: 12 } })
    expect([d?.number, d?.body, d?.reviewDecision, d?.checks?.state, d?.additions]).toEqual([12, '## Context\nWhy.', 'approved', 'passing', 12])
  })
})

describe('who reviewed, in words beside their faces (QA fresh P5)', () => {
  const r = (login: string, state: string | null, name: string | null = null) => ({ login, name, avatar: null, bot: false, team: false, state })
  it('groups the reviewers by what each did', () => {
    expect(reviewersLine([r('priya', 'approved'), r('sam', 'commented')])).toBe('Priya approved, Sam commented')
    expect(reviewersLine([r('devon', 'pending', 'Devon Park')])).toBe('Devon is reviewing')
    expect(reviewersLine([r('a', 'requested'), r('b', null)])).toBe('A and B are reviewing')
    expect(reviewersLine([r('a', 'changes_requested'), r('b', 'changes_requested'), r('c', 'changes_requested')])).toBe('A, B and 1 more asked for changes')
  })
})
