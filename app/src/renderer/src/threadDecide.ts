// A finding decided in its own conversation is the same decision as a click on its row's button (design.md section 19,
// "Decided in conversation"): Flow records it through the thread agent's call, by the path the buttons take (bin/flow
// finding_decided), and the turn's `recorded` line lays it on the row here as that click's request, answered already.
// So the row shows it decided in the same frame and folds where it is (decideFold.ts: a decision made in this window),
// saying it was decided in conversation; and once every finding that needs the person is decided with a fix among them,
// the fixes start as after a click (views/Card.tsx gives its way to start them, useThreadFixes).
import { useEffect } from 'react'
import { decideOutcome, decidedHere, startFixesAfter, threadDecision, triageDecided } from '../../shared/deciding'
import { onTurnLine } from './components/Chat'
import { runIntent } from './intent'

// Each open card's way to start its fixes.
const fixers = new Map<string, () => void>()

/** The card's way to start its fixes, while it is open: a finding decided in its thread starts them as a click does. */
export function useThreadFixes(task: string, fix: () => void) {
  useEffect(() => {
    fixers.set(task, fix)
    return () => void (fixers.get(task) === fix && fixers.delete(task))
  }, [task, fix])
}

onTurnLine((task, _session, line) => {
  const d = threadDecision(line as Record<string, unknown>)
  if (!d) return
  runIntent(task, 'decide', { key: d.key, decision: d.decision, note: d.note, ...(d.said ? { said: d.said } : {}) }, {
    target: d.key, line: true,
    status: (v) => (d.review ? triageDecided(v, [{ key: d.key, decision: d.decision as 'comment' | 'drop', said: d.said, decided_in: 'thread' }])
      : decidedHere(v, d.key, d.decision, d.note, 'thread')),
    // Recorded already: the request is answered as soon as it is laid on the row.
    via: async () => ({ ok: true }),
    onAnswer: (a) => void (a.state === 'done' && !d.review && startFixesAfter(decideOutcome({ fixes_due: d.fixesDue }), d.decision) && fixers.get(task)?.())
  })
})
