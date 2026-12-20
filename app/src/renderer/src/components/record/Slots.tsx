// The record in the Behaviour view (design.md section 19), through the view's slots: the chips on every behaviour row,
// and recording at the end of every conversation opened from it (Ask about this, Discuss, Comment on this): what the
// conversation settled, proposed after each turn, and Record a decision.
// Importing this module registers them.
import type { BehaviourRef } from '../../../../shared/behaviour'
import { behaviourFor } from '../../../../shared/record'
import { registerBehaviourSlots, type ConversationEnd } from '../behaviour/slots'
import { RowChipsFor } from './Chips'
import { RecordDecision } from './RecordDecision'
import { usePublished } from './store'

function RowChips({ b, task, open }: { b: BehaviourRef; task: string; open?: () => void }) {
  return <RowChipsFor task={task} row={{ id: b.id, kind: b.kind, statement: b.statement, under: b.under, ownResult: b.ownResult }} onEvidence={open} />
}

function ConversationRecord({ c }: { c: ConversationEnd }) {
  const pub = usePublished(c.task)
  // The row asked about, as the record knows it (a rule R4 may be the plan's A8).
  const found = c.about && pub ? behaviourFor(pub.record, { id: c.about.id, kind: c.about.kind, statement: c.about.statement }) : null
  const about = found ? [found.id] : c.about ? [c.about.id] : []
  return (
    // The conversation it ends: the item's own thread when it has one, which is what the draft reads.
    <RecordDecision task={c.task} from="conversation" session={c.thread ? `thread:${c.thread}` : c.session} quote={c.quote.text} about={about}
      topic={c.about?.statement ?? null} settles={c.about?.question ?? null} />
  )
}

registerBehaviourSlots({
  trailing: (b, task, open) => <RowChips b={b} task={task} open={open} />,
  conversationEnd: (c) => <ConversationRecord c={c} />
})
