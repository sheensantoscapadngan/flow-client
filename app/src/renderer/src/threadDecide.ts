// A finding decided in its own conversation is the same decision as a click on its row's button (design.md section 19,
// "Decided in conversation"): Flow records it through the thread agent's call, by the path the buttons take (bin/flow
// finding_decided), and the turn's `recorded` line lays it on the row here as that click's request, answered already.
// So the row shows it decided in the same frame and folds where it is (decideFold.ts: a decision made in this window),
// saying it was decided in conversation. One decided in a chat on the change (section 52) comes the same way, and its row
// says nothing of where, as after a click. Once every finding that needs the person is decided with a fix among them,
// the card's owner starts the fixes in the engine, as after a click (lib/flowintent.py DUE), whether or not the card
// is open.
import { decidedHere, threadDecision, triageDecided } from '../../shared/deciding'
import { onTurnLine } from './components/Chat'
import { runIntent } from './intent'

onTurnLine((task, _session, line) => {
  const d = threadDecision(line as Record<string, unknown>)
  if (!d) return
  runIntent(task, 'decide', { key: d.key, decision: d.decision, note: d.note, ...(d.said ? { said: d.said } : {}) }, {
    target: d.key, line: true,
    status: (v) => (d.review ? triageDecided(v, [{ key: d.key, decision: d.decision as 'comment' | 'drop', said: d.said, decided_in: d.decidedIn }])
      : decidedHere(v, d.key, d.decision, d.note, d.decidedIn)),
    // Recorded already: the request is answered as soon as it is laid on the row.
    via: async () => ({ ok: true })
  })
})
