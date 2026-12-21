// What a card owes for the code as it is (design.md section 24, "The Next panel offers what the card owes"): the
// engine's one account (bin/flow card_owes), read here and nowhere worked out again. The Next panel, the Behaviour tab
// and the Try it pane all offer what it says is owed: when the reviews are current and only the end-to-end pass is
// owed, the way on is running the tests, never a review of everything again. No I/O: unit tested.
import type { NextAct, NextNote } from './stages'
import { fullLabel, runCovers } from './retest'
import type { TaskStatus } from './types'

/** Why the end-to-end pass is owed: Flow may not run this PR's code; there was no way to run it; the app did not
 * start; the project's own tests ran in place of the app; a pass ended part-way; the results are of code that changed
 * since; or nothing was tested yet. */
export type OwedWhy = 'not_allowed' | 'no_setup' | 'not_started' | 'stand_in' | 'stopped' | 'older_code' | 'never'

export interface OwedTest {
  why: OwedWhy
  /** What stands before a pass now: the person's say (Run their code), a way to run it (the setup), or nothing. */
  needs: 'run_code' | 'setup' | null
  /** The pass's own words for why it did not run. */
  said?: string | null
}

export interface Owes {
  /** The reviews that are not current for this code. */
  reviews: string[]
  /** Each of them finished, on code that changed since: never one that did not finish. */
  reviews_changed?: boolean
  test: OwedTest | null
  /** What a pass can be narrowed to, from the last results. */
  scopes: { all: number; failing: string[]; unseen: string[] }
}

type Status = Pick<TaskStatus, 'owes' | 'test'>

/** The engine's account, or null from an engine that keeps none (an older one, on another machine). */
export const owesOf = (s: Pick<TaskStatus, 'owes'> | null | undefined): Owes | null => {
  const o = s?.owes
  return o && Array.isArray(o.reviews) && o.scopes ? o : null
}

/** The end-to-end pass the card owes, or null. */
export const testOwed = (s: Pick<TaskStatus, 'owes'> | null | undefined): OwedTest | null => owesOf(s)?.test ?? null

/** Whether the reviews are current and only the end-to-end pass is owed. */
export function onlyTestsOwed(s: Pick<TaskStatus, 'owes'> | null | undefined): boolean {
  const o = owesOf(s)
  return Boolean(o && o.test && !o.reviews.length)
}

/** Why the pass is owed, in one plain sentence. */
export function owedSays(t: OwedTest): string {
  switch (t.why) {
    case 'not_allowed':
      return t.said?.trim() || 'Flow hasn’t run this pull request’s code.'
    case 'no_setup':
      return t.needs === 'setup' ? 'Flow can’t run it yet, so nothing was tested end to end.' : 'Nothing was tested end to end: there was no way to run it then, and there is now.'
    case 'not_started':
      return 'The app didn’t start for the tests, so they haven’t run on this code.'
    case 'stand_in':
      return t.needs === 'setup' ? 'Only the project’s own tests ran, without the app.' : 'Only the project’s own tests ran, without the app. It can run now.'
    case 'stopped':
      return 'The test pass stopped before it finished.'
    case 'older_code':
      return 'The test results are of older code.'
    default:
      return 'Nothing was tested end to end yet.'
  }
}

/**
 * Why the card owes reviews, or null when every review is current: each of them finished, on code that changed since
 * (`older`), or one of them never finished for this code (`unfinished`: stopped or failed part-way). An engine with
 * no account says nothing here.
 */
export function reviewsOwed(s: Pick<TaskStatus, 'owes'> | null | undefined): 'older' | 'unfinished' | null {
  const o = owesOf(s)
  if (!o || !o.reviews.length) return null
  return o.reviews_changed ? 'older' : 'unfinished'
}

/** One way to run the tests: every one (`ids` null), or just these. */
export interface RunScope {
  id: 'all' | 'failing' | 'unseen'
  label: string
  ids: string[] | null
}

const only = (n: number, one: string, many: string) => (n === 1 ? `Only the one ${one}` : `Only the ${n} ${many}`)

/**
 * The ways to run the tests now, the whole pass first. A narrower one is offered only when it holds something and is
 * narrower: the scenarios that fail, and the ones not seen running on this code (each maps to `flow test --only`).
 */
export function runScopes(s: Status | null | undefined): RunScope[] {
  const o = owesOf(s)
  const out: RunScope[] = [{ id: 'all', label: fullLabel(s), ids: null }]
  if (!o) return out
  const { all, failing, unseen } = o.scopes
  if (failing.length && failing.length < all) out.push({ id: 'failing', label: only(failing.length, 'that fails', 'that fail'), ids: failing })
  if (unseen.length && unseen.length < all) out.push({ id: 'unseen', label: only(unseen.length, 'not seen on this code', 'not seen on this code'), ids: unseen })
  return out
}

/** What stands between the card and a pass: nothing (`tests`), the person's say (`run_code`), or a way to run it. */
export type RunWay = 'tests' | 'run_code' | 'setup'

export function runWay(s: Pick<TaskStatus, 'owes' | 'run_code'> | null | undefined): RunWay {
  const needs = testOwed(s)?.needs
  if (needs) return needs
  return s?.run_code && s.run_code.allowed === false ? 'run_code' : 'tests'
}

/** The Next panel's button that runs the whole pass (the `test.again` request, as Test everything again is). */
export const runTestsAct = (s: Status | null | undefined): NextAct => ({ kind: 'tests', label: fullLabel(s) })

/**
 * What the Next panel offers for a pass that is owed and can start now, when nothing but the pass is owed: its
 * sentence and the button. Null when nothing of the kind is owed, when the reviews are owed too (the review itself is
 * the way on), when something stands before the pass (Run their code and the setup have their own lines), and while
 * every test already runs again.
 */
export function testsOnly(s: (Status & Pick<TaskStatus, 'run_code'>) | null | undefined): { says: string; act: NextAct } | null {
  const t = testOwed(s)
  if (!t || !onlyTestsOwed(s) || runWay(s) !== 'tests' || runCovers(s) === 'all') return null
  return { says: owedSays(t), act: runTestsAct(s) }
}

/** The same, as a quiet line with its button: where the panel's sentence is about something else. */
export function testsOnlyNote(s: (Status & Pick<TaskStatus, 'run_code'>) | null | undefined): NextNote | null {
  const x = testsOnly(s)
  return x ? { text: x.says.replace(/[.\s]+$/, ''), act: x.act } : null
}

/**
 * What Review again asks first (it is the full rerun): what it runs again for this card, and what becomes of the
 * findings already listed and the decisions made on them, as the engine does it (bin/flow cmd_review: only the
 * reviews that are not current run again; the pass runs when its results are not of this code; what a finished review
 * confirmed stays listed and decidable while it runs, keep_listed; a finding found again is the same row with its
 * decision, and one the newer review no longer finds moves to No longer found with the reason, listed_before). No
 * time is given: none is known that an earlier run measured.
 */
export function reviewAgainSays(s: Pick<TaskStatus, 'owes'> | null | undefined): { runs: string; keeps: string } {
  const o = owesOf(s)
  const n = o?.reviews.length ?? 0
  const reviews = !o || !n ? 'the reviews that are not current for this code' : n === 1 ? 'the one review that is not current for this code' : `the ${n} reviews that are not current for this code`
  const tests = !o || o.test ? ', then the end-to-end tests' : ''
  return {
    runs: `Flow runs ${reviews} again${tests}, and writes the walkthrough again for the code as it is.${o && !o.test ? ' The test results are of this code and stay.' : ''}`,
    keeps: 'The findings listed now stay, and you can go on deciding them while it runs. The decisions you made on findings are kept. A finding it finds again keeps its row and your decision, so only new findings are asked; one it no longer finds moves to No longer found, with why.'
  }
}
