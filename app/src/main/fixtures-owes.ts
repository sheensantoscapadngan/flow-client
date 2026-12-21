// What a card owes (bin/flow card_owes, shared/owes.ts), on demo data: FLOW_APP_DEMO_OWES names the demo cards
// (comma-separated, each `<card>` or `<card>:<why>`) whose reviews are current and whose end-to-end pass is owed, for
// the reason given (the results are of older code when none is). As the engine's account: nothing is owed while a
// pass runs, nor once every test ran here on the code as it is; a pass can be narrowed to the tests that fail and to
// the ones not seen on this code. Every other card has no account, as from an engine that keeps none.
import type { OwedWhy, Owes } from '../shared/owes'
import type { TaskStatus } from '../shared/types'

const SAID: Partial<Record<OwedWhy, string>> = {
  not_started: 'The app didn’t start for the tests.',
  stopped: 'The test pass stopped before it finished.'
}

function owedCards(): Map<string, OwedWhy> {
  return new Map((process.env.FLOW_APP_DEMO_OWES ?? '').split(',').map((x) => x.trim()).filter(Boolean).map((x) => {
    const [name, why] = x.split(':')
    return [name, (why || 'older_code') as OwedWhy] as const
  }))
}

/** The card's status with the demo's account of what it owes. */
export function owesDemo(name: string, s: TaskStatus): TaskStatus {
  const why = owedCards().get(name)
  if (!why || !s.test) return s
  const scenarios = s.test.scenarios
  const done = Boolean(s.test.running) || s.test.full?.fresh === true
  const owes: Owes = {
    reviews: [],
    test: done ? null : { why, needs: null, said: SAID[why] ?? null },
    scopes: {
      all: scenarios.length,
      failing: scenarios.filter((x) => x.result === 'fail' && !(x as { accepted?: string }).accepted).map((x) => x.id),
      unseen: scenarios.filter((x) => x.fresh === false).map((x) => x.id)
    }
  }
  return { ...s, owes }
}
