// Someone else's PR whose author Flow does not trust (lib/flowtrust.py), as the demo shows it (fixtures-trust.ts): the
// same status shape `flow status --json` gives, so the review card reads it the way it reads the engine.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { codeNotRun } from '@shared/logic'
import { reviewNextView as nextReview } from '@shared/stages'
import { reviewView } from '@shared/review'
import type { TaskStatus } from '@shared/types'
import { DemoTrust, UNTRUSTED } from '../../src/main/fixtures-trust'

const review = (n: string): TaskStatus =>
  JSON.parse(readFileSync(join(import.meta.dirname, '..', '..', 'fixtures', 'review', 'status', `${n}.json`), 'utf8'))

const before = process.env.FLOW_APP_DEMO_UNTRUSTED
afterEach(() => {
  if (before === undefined) delete process.env.FLOW_APP_DEMO_UNTRUSTED
  else process.env.FLOW_APP_DEMO_UNTRUSTED = before
})

describe("a review of someone else's PR, on demo data", () => {
  it("waits for Run their code: no test pass, no slot, why in one line, and a note that does not hold the review", () => {
    process.env.FLOW_APP_DEMO_UNTRUSTED = 'review-x'
    const trust = new DemoTrust()
    const s = trust.over('review-x', 'devon', review('5-comments'))
    const why = "devon isn't a member of this repository, so Flow hasn't run their code."
    expect(codeNotRun(s)).toBe(why)
    expect(s.slot).toBeNull()
    expect(s.test).toMatchObject({ skipped: why, skipped_code: UNTRUSTED, scenarios: [] })
    expect(s.needs_you?.find((n) => n.code === UNTRUSTED)).toMatchObject({ action: 'run-code', action_label: 'Run their code', blocks: false })
    const v = nextReview(s, reviewView(s))
    expect(v.primary?.label).toBe('Post review (3)')
    expect(v.notes?.some((n) => n.text === why.replace(/\.$/, '') && (n.tab as string) === 'read')).toBe(true)
  })

  it('reads as it always did once allowed, and a member\'s PR never waits', () => {
    process.env.FLOW_APP_DEMO_UNTRUSTED = 'review-x'
    const trust = new DemoTrust()
    expect(trust.allow('review-x')).toBe(true)
    expect(trust.allow('review-x')).toBe(false)
    const s = trust.over('review-x', 'devon', review('5-comments'))
    expect(s.run_code).toEqual({ allowed: true, by: 'you', authors: ['devon'], why: null })
    expect(codeNotRun(s)).toBeNull()
    expect(s.test).toEqual(review('5-comments').test)
    expect(trust.over('review-y', 'priya', review('5-comments')).run_code?.by).toBe('member')
    expect(trust.waiting('review-y')).toBe(false)
  })
})
