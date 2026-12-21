// The Next panel offers what the card owes (design.md section 24): the engine's account (bin/flow card_owes), read by
// shared/owes.ts. With the reviews current and only the end-to-end pass owed, the way on is running the tests, never
// Review again, and "Flow's review didn't finish" is never said of reviews that did finish.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { onlyTestsOwed, owedSays, owesOf, reviewAgainSays, runScopes, runWay, testsOnly, type OwedTest, type OwedWhy, type Owes } from '@shared/owes'
import { mayRunCode } from '@shared/retest'
import { REVIEW_AGAIN, reviewView } from '@shared/review'
import { nextView, reviewNextView } from '@shared/stages'
import type { TaskStatus } from '@shared/types'
import { owesDemo } from '../../src/main/fixtures-owes'

const FIX = join(import.meta.dirname, '..', '..', 'fixtures')
const build = (n: string): TaskStatus => JSON.parse(readFileSync(join(FIX, 'status', `${n}.json`), 'utf8'))
const review = (n: string): TaskStatus => JSON.parse(readFileSync(join(FIX, 'review', 'status', `${n}.json`), 'utf8'))

const owed = (why: OwedWhy, more: Partial<OwedTest> = {}): OwedTest => ({ why, needs: null, said: null, ...more })
const owes = (more: Partial<Owes> = {}): Owes => ({ reviews: [], test: owed('older_code'), scopes: { all: 4, failing: [], unseen: [] }, ...more })
const WHYS: OwedWhy[] = ['not_allowed', 'no_setup', 'not_started', 'stand_in', 'stopped', 'older_code', 'never']

describe("the engine's account of what a card owes", () => {
  it('is read as given, and is nothing from an engine that keeps none', () => {
    expect(owesOf({ owes: owes() })?.test?.why).toBe('older_code')
    expect(owesOf({})).toBeNull()
    expect(owesOf({ owes: null })).toBeNull()
    expect(owesOf(null)).toBeNull()
    expect(owesOf({ owes: { test: owed('never') } as unknown as Owes })).toBeNull()
  })

  it('is tests only when the reviews are current and the pass is owed', () => {
    expect(onlyTestsOwed({ owes: owes() })).toBe(true)
    expect(onlyTestsOwed({ owes: owes({ reviews: ['security'] }) })).toBe(false)
    expect(onlyTestsOwed({ owes: owes({ test: null }) })).toBe(false)
    expect(onlyTestsOwed({})).toBe(false)
  })

  it('says why the pass is owed in one plain sentence, for every reason', () => {
    for (const why of WHYS) {
      const says = owedSays(owed(why))
      expect(says).toMatch(/\.$/)
      expect(says).not.toMatch(/review didn.t finish|_|\bid\b/i)
    }
    expect(owedSays(owed('older_code'))).toBe('The test results are of older code.')
    expect(owedSays(owed('not_started'))).toBe('The app didn’t start for the tests, so they haven’t run on this code.')
    expect(owedSays(owed('not_allowed', { needs: 'run_code', said: "devon isn't a member of this repository, so Flow hasn't run their code." })))
      .toBe("devon isn't a member of this repository, so Flow hasn't run their code.")
    // No way to run it yet, against a way that is there now.
    expect(owedSays(owed('no_setup', { needs: 'setup' }))).not.toBe(owedSays(owed('no_setup')))
  })
})

describe('the ways to run the tests', () => {
  const test = (scenarios: number): TaskStatus['test'] => ({ status: 'done', skipped: null, failed: [], report: null,
    scenarios: Array.from({ length: scenarios }, (_, i) => ({ id: `T${i + 1}`, result: 'pass' })) } as unknown as TaskStatus['test'])

  it('offers the whole pass alone when nothing narrower holds anything', () => {
    expect(runScopes({ owes: owes(), test: test(4) })).toEqual([{ id: 'all', label: 'Test everything again', ids: null }])
    expect(runScopes({ owes: owes(), test: test(0) })).toEqual([{ id: 'all', label: 'Run every test', ids: null }])
    // An engine that keeps no account: the whole pass, as before.
    expect(runScopes({ test: test(4) })).toHaveLength(1)
  })

  it('offers only the failing ones and only the ones not seen on this code, each when it holds something', () => {
    const s = { owes: owes({ scopes: { all: 4, failing: ['T2'], unseen: ['T1', 'T3'] } }), test: test(4) }
    expect(runScopes(s).map((x) => [x.id, x.label, x.ids])).toEqual([
      ['all', 'Test everything again', null],
      ['failing', 'Only the one that fails', ['T2']],
      ['unseen', 'Only the 2 not seen on this code', ['T1', 'T3']]
    ])
    expect(runScopes({ owes: owes({ scopes: { all: 4, failing: ['T2', 'T4'], unseen: [] } }), test: test(4) }).map((x) => x.label))
      .toEqual(['Test everything again', 'Only the 2 that fail'])
  })

  it('never offers a narrower way that is the whole pass', () => {
    const all = ['T1', 'T2', 'T3', 'T4']
    expect(runScopes({ owes: owes({ scopes: { all: 4, failing: all, unseen: all } }), test: test(4) })).toHaveLength(1)
  })

  it('leads to what stands before a pass: the person’s say, a way to run it, or nothing', () => {
    expect(runWay({ owes: owes() })).toBe('tests')
    expect(runWay({ owes: owes({ test: owed('not_allowed', { needs: 'run_code' }) }) })).toBe('run_code')
    expect(runWay({ owes: owes({ test: owed('no_setup', { needs: 'setup' }) }) })).toBe('setup')
    // Nothing owed, on a PR whose code Flow may not run.
    expect(runWay({ owes: owes({ test: null }), run_code: { allowed: false, by: null, authors: ['devon'], why: 'x' } })).toBe('run_code')
    expect(runWay({})).toBe('tests')
  })

  it('may run a card’s code unless the engine says it is not allowed', () => {
    expect(mayRunCode(null)).toBe(true)
    expect(mayRunCode({ ...review('2-ready-to-read'), run_code: { allowed: true, by: 'member', authors: [], why: null } })).toBe(true)
    expect(mayRunCode({ ...review('2-ready-to-read'), run_code: { allowed: false, by: null, authors: ['devon'], why: 'x' } })).toBe(false)
  })
})

describe('the Next panel on a review', () => {
  const next = (s: TaskStatus) => reviewNextView(s, reviewView(s))

  it('offers the tests first, in each situation where only the pass is owed, and keeps what it offered beside it', () => {
    const plain = next(review('2-ready-to-read'))
    for (const why of ['no_setup', 'not_started', 'stand_in', 'stopped', 'older_code', 'never'] as OwedWhy[]) {
      const s = { ...review('2-ready-to-read'), owes: owes({ test: owed(why) }) }
      const v = next(s)
      expect(v.primary, why).toMatchObject({ kind: 'tests' })
      expect(v.primary?.label).not.toBe(REVIEW_AGAIN)
      expect(v.says.startsWith(owedSays(owed(why))), why).toBe(true)
      expect(v.says).not.toContain("didn't finish")
      expect(v.secondary ?? null).toEqual(plain.primary ?? null)
    }
  })

  it('reads as before when nothing is owed, when the reviews are owed too, and from an engine with no account', () => {
    const base = review('2-ready-to-read')
    const plain = next(base)
    expect(next({ ...base, owes: owes({ test: null }) })).toEqual(plain)
    expect(next({ ...base, owes: owes({ reviews: ['security'] }) })).toEqual(plain)
    expect(next({ ...base, owes: null })).toEqual(plain)
    expect(testsOnly({ ...base, owes: owes({ reviews: ['security'] }) })).toBeNull()
  })

  it('leaves Run their code and the setup to their own lines, and says nothing while every test runs again', () => {
    const base = review('2-ready-to-read')
    expect(testsOnly({ ...base, owes: owes({ test: owed('not_allowed', { needs: 'run_code' }) }) })).toBeNull()
    expect(testsOnly({ ...base, owes: owes({ test: owed('no_setup', { needs: 'setup' }) }) })).toBeNull()
    const running = { ...base, owes: owes(), test: { ...base.test!, running: { only: null, progress: {} } } }
    expect(testsOnly(running)).toBeNull()
  })

  it('offers them in a line of their own once your review is up', () => {
    const s = { ...review('5-comments'), owes: owes({ test: owed('older_code') }) }
    const v = next(s)
    expect(v.primary).toEqual(next(review('5-comments')).primary)
    expect(v.notes?.find((n) => n.act?.kind === 'tests')).toMatchObject({ text: 'The test results are of older code', act: { label: 'Test everything again' } })
  })

  it('says a review that finished is of older code, never that it didn’t finish', () => {
    const base = review('1-reviewing')
    const idle = { ...base, running: [], working: null, stages: (base.stages ?? []).map((st) => (st.status === 'running' ? { ...st, status: 'pending' } : st)) } as TaskStatus
    const v = reviewView(idle)
    if (v.stage !== 'reviewing' || v.running) throw new Error('the fixture no longer reads as a review that is not running')
    expect(reviewNextView(idle, v).says).toBe("Flow's review didn't finish.")
    const changed = reviewNextView({ ...idle, owes: owes({ reviews: ['security', 'impact'], reviews_changed: true }) }, v)
    expect(changed.says).toBe("The code changed since Flow's review, so the review is of older code.")
    expect(changed.primary).toMatchObject({ kind: 'action', action: 'review', label: REVIEW_AGAIN })
  })

  it('past the Review step, reviews of older code are offered first and the step stays beside them', () => {
    // The findings they confirmed stay listed and decidable, so the card is where it was, never back at reviewing.
    const base = review('2-ready-to-read')
    const plain = next(base)
    const v = next({ ...base, owes: owes({ reviews: ['security', 'impact'], reviews_changed: true }) })
    expect(v.says).toBe(`The code changed since Flow's review, so the review is of older code. ${plain.says}`)
    expect(v.primary).toEqual({ kind: 'action', action: 'review', label: REVIEW_AGAIN })
    expect(v.secondary).toEqual(plain.primary)
    expect(v.state).toBe('needs_you')
    // Once your review is up, the author's commits are a follow-up round's: the panel is the round's.
    const posted = review('6-waiting')
    expect(next({ ...posted, owes: owes({ reviews: ['security'], reviews_changed: true }) })).toEqual(next(posted))
    // With comments drafted and none up yet, the drafts stay the button beside it.
    const drafted = next({ ...review('5-comments'), owes: owes({ reviews: ['security'], reviews_changed: true }) })
    expect(drafted).toMatchObject({ primary: { label: REVIEW_AGAIN }, secondary: next(review('5-comments')).primary })
  })

  it('never says the review is ready, or every finding decided, while one of its reviews has not finished', () => {
    const base = review('2-ready-to-read')
    const none = { ...base, findings: { ...base.findings!, open: [] }, triage: { ...base.triage!, groups: (base.triage?.groups ?? []).map((g) => ({ ...g, keys: [], by_likelihood: [] })), undecided: [] } } as TaskStatus
    if (next(none).says !== "Flow's review is ready. It found nothing to raise.") throw new Error(`the fixture no longer reads as a review that found nothing: ${next(none).says}`)
    const v = next({ ...none, owes: owes({ reviews: ['security'] }) })
    expect(v.says).toBe("Flow's review didn't finish.")
    expect(v.primary).toEqual({ kind: 'action', action: 'review', label: REVIEW_AGAIN })
  })

  it('says what Review again runs again and that decisions on findings are kept, with no time figure', () => {
    const both = reviewAgainSays({ owes: owes({ reviews: ['security', 'impact'] }) })
    expect(both.runs).toBe('Flow runs the 2 reviews that are not current for this code again, then the end-to-end tests, and writes the walkthrough again for the code as it is.')
    expect(reviewAgainSays({ owes: owes({ reviews: ['security'], test: null }) }).runs)
      .toBe('Flow runs the one review that is not current for this code again, and writes the walkthrough again for the code as it is. The test results are of this code and stay.')
    expect(reviewAgainSays({}).runs).toContain('the reviews that are not current for this code')
    for (const x of [both, reviewAgainSays({})]) {
      expect(x.keeps).toContain('The decisions you made on findings are kept.')
      // As the findings list does it during and after the rerun: nothing listed leaves until a newer review settles it.
      expect(x.keeps).toContain('The findings listed now stay')
      expect(x.keeps).toContain('one it no longer finds moves to No longer found, with why.')
      expect(`${x.runs} ${x.keeps}`).not.toMatch(/\d+\s*(min|sec|hour)|about \d/i)
    }
  })
})

describe('the Next panel on a change', () => {
  it('offers the tests in one line when only the pass is owed, and nothing when not', () => {
    for (const n of ['6-ready-to-test', '7-finished']) {
      const base = build(n)
      const plain = nextView(base)
      const v = nextView({ ...base, owes: owes({ test: owed('older_code') }) })
      expect(v.primary).toEqual(plain.primary)
      expect(v.notes?.filter((x) => x.act?.kind === 'tests')).toEqual([{ text: 'The test results are of older code', act: { kind: 'tests', label: expect.any(String) } }])
      expect(nextView({ ...base, owes: owes({ test: null }) })).toEqual(plain)
      expect(nextView({ ...base, owes: owes({ reviews: ['security'] }) })).toEqual(plain)
    }
  })

  it('does not offer them on a change still being planned or built', () => {
    for (const n of ['2-plan-ready', '4-building'])
      expect(nextView({ ...build(n), owes: owes() }).notes?.some((x) => x.act?.kind === 'tests') ?? false).toBe(false)
  })
})

describe('the demo’s account (FLOW_APP_DEMO_OWES)', () => {
  it('owes the pass until every test ran on this code, with the scopes the results give', () => {
    const before = process.env.FLOW_APP_DEMO_OWES
    process.env.FLOW_APP_DEMO_OWES = 'shop-a,shop-b:not_started'
    try {
      const base = build('7-finished')
      const scenarios = (base.test?.scenarios ?? []).map((x, i) => ({ ...x, result: i === 1 ? 'fail' : 'pass', fresh: i !== 0 }))
      const s = { ...base, test: { ...base.test!, scenarios } } as TaskStatus
      const a = owesDemo('shop-a', s).owes
      expect(a).toMatchObject({ reviews: [], test: { why: 'older_code', needs: null }, scopes: { all: scenarios.length, failing: [scenarios[1].id], unseen: [scenarios[0].id] } })
      expect(owesDemo('shop-b', s).owes?.test?.why).toBe('not_started')
      expect(owesDemo('shop-c', s).owes).toBeUndefined()
      expect(owesDemo('shop-a', { ...s, test: { ...s.test!, running: { only: null, progress: {} } } }).owes?.test).toBeNull()
      expect(owesDemo('shop-a', { ...s, test: { ...s.test!, full: { at: '2026-01-01T00:00:00Z', fresh: true } } }).owes?.test).toBeNull()
    } finally {
      if (before === undefined) delete process.env.FLOW_APP_DEMO_OWES
      else process.env.FLOW_APP_DEMO_OWES = before
    }
  })
})
