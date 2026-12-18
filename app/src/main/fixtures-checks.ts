// The demo's stand-in for a test pass that also ran the repository's own checks (`via: suite` scenarios with no
// behaviour: lint, type check), as a pass with no app to run does. FLOW_APP_DEMO_CHECKS names the cards
// (comma-separated); on each, lint passes and the type check fails. Behaviour shows behaviours only (0.4.3): neither
// shows anywhere, not even the failure, nor counts as out of date or unread. The proof card (FLOW_APP_DEMO_PROOF) has
// its own, all passing, from the real run.
import type { Scenario, TaskStatus } from '../shared/types'

const CHECKS: Scenario[] = [
  { id: 'X1', name: 'eslint on the changed files', via: 'suite', did: 'npx eslint src/reports', result: 'pass', actual: 'No problems.', screenshots: [], video: null },
  { id: 'X2', name: 'tsc type check', via: 'suite', did: 'npx tsc --noEmit', result: 'fail', actual: 'src/reports/average.ts(12,7): Type ‘number | undefined’ is not assignable to type ‘number’.', screenshots: [], video: null }
]

const cards = () => new Set((process.env.FLOW_APP_DEMO_CHECKS ?? '').split(',').map((s) => s.trim()).filter(Boolean))

/** The card's test pass with the code checks added, once it has a pass. */
export function withDemoChecks(name: string, s: TaskStatus): TaskStatus {
  if (!cards().has(name) || !s.test?.scenarios?.length) return s
  const have = new Set(s.test.scenarios.map((x) => x.id))
  return { ...s, test: { ...s.test, scenarios: [...s.test.scenarios, ...CHECKS.filter((c) => !have.has(c.id))] } }
}
