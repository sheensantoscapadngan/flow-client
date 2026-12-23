// The record in the Behaviour view (design.md section 19), through the view's slots: the chips on every behaviour row,
// and recording at the end of every conversation opened from it (Ask about this, Discuss, Comment on this): what the
// conversation settled, proposed after each turn, and Record a decision.
// Importing this module registers them.
import type { BehaviourRef } from '../../../../shared/behaviour'
import { behaviourFor } from '../../../../shared/record'
import { registerBehaviourSlots, type ConversationEnd } from '../behaviour/slots'
import { isBuilt } from '../../../../shared/change'
import { ChangeOffer } from '../ChangeThis'
import { ChatProposalCard } from '../ChatPlan'
import { useCardEngine } from '../Machines'
import { RowChipsFor } from './Chips'
import { RecordDecision } from './RecordDecision'
import { usePublished } from './store'

function RowChips({ b, task, open }: { b: BehaviourRef; task: string; open?: () => void }) {
  return <RowChipsFor task={task} row={{ id: b.id, kind: b.kind, statement: b.statement, under: b.under, ownResult: b.ownResult }} onEvidence={open} />
}

/** The row asked about, as the record knows it (a rule R4 may be the plan's A8). */
function useAbout(c: ConversationEnd): string[] {
  const pub = usePublished(c.task)
  const found = c.about && pub ? behaviourFor(pub.record, { id: c.about.id, kind: c.about.kind, statement: c.about.statement }) : null
  return found ? [found.id] : c.about ? [c.about.id] : []
}

/** The change its conversation worked out (design.md section 49), to say yes to: on the person's own change only. */
function ConversationOffer({ c }: { c: ConversationEnd }) {
  const about = useAbout(c)
  const build = usePublished(c.task)?.s?.task?.kind === 'build'
  return build && c.thread ? <ChangeOffer task={c.task} thread={c.thread} about={about} /> : null
}

function ConversationRecord({ c }: { c: ConversationEnd }) {
  const pub = usePublished(c.task)
  const about = useAbout(c)
  const session = c.thread ? `thread:${c.thread}` : c.session
  const engine = useCardEngine(c.task)
  const s = pub?.s
  return (
    // The conversation it ends: the item's own thread when it has one, which is what the draft reads.
    <RecordDecision task={c.task} from="conversation" session={session} quote={c.quote.text} about={about}
      topic={c.about?.statement ?? null} settles={c.about?.question ?? null}
      // What a chat would offer (a change to the plan, a note for the pull request) is offered here too: never dropped
      // without a word.
      chatProposal={s?.task?.kind === 'build' ? (p, done) => (
        <ChatProposalCard task={c.task} session={session} p={p} done={done} onChanged={() => {}} built={isBuilt(s) && engine.has('changeWhatItDoes')} />
      ) : undefined} />
  )
}

registerBehaviourSlots({
  trailing: (b, task, open) => <RowChips b={b} task={task} open={open} />,
  conversationEnd: (c) => <ConversationRecord c={c} />,
  conversationOffer: (c) => <ConversationOffer c={c} />
})
