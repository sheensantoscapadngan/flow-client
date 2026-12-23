// Where the record (design.md section 19, components/record/*) hooks into the Behaviour view, without the view knowing
// about decisions or evidence: every behaviour row gives its BehaviourRef and a trailing slot for chips, and every
// conversation opened from the view (Ask about this, Discuss, Comment on this) gives a slot at its end for "Record a
// decision"; another module can put something to decide at the top of the Decisions tab. The record registers once, e.g. in its module's top level:
//
//   registerBehaviourSlots({
//     trailing: (b, task) => <RowChipsFor task={task} row={b} />,
//     conversationEnd: (c) => <RecordDecision task={c.task} from="conversation" session={c.session} quote={c.quote.text} about={c.about?.id ?? null} />
//   })
//
// Until it does, the slots render nothing.
import { useSyncExternalStore, type ReactNode } from 'react'
import type { BehaviourRef } from '../../../../shared/behaviour'
import type { TaskStatus } from '../../../../shared/types'
import { cn } from '../../ui/cn'
import { useBehaviour, type AskKind, type Quote } from './context'
export { rowAttrs } from './context'

export interface ConversationEnd {
  task: string
  /** The card's conversation the question went to; for an item's own thread, the card's current one. */
  session: 'plan' | 'discuss'
  /** The item's own thread (raise:2, disputed:rules:1, rules:R1), when the conversation is that thread. */
  thread?: string | null
  /** The part asked about, as quoted into the conversation. */
  quote: Quote
  kind: AskKind
  /** The behaviour the part is, when it is a row; null for a selection or a part with no row. */
  about: BehaviourRef | null
}

/** What an item on the Decisions tab is given (design.md section 19). */
export interface ToDecideProps {
  task: string
  kind: 'build' | 'review'
  s: TaskStatus
}

export interface BehaviourSlots {
  /** Something to decide at the top of the Decisions tab (the comments on the person's own pull request); render
   * nothing when there is nothing to decide. Return an element, so its hooks are its own. */
  toDecide?: (p: ToDecideProps) => ReactNode
  /** Chips at the end of a behaviour's row: what decided it, what proves it. Keep them small (20 px high). `open`: the
   * row shows its proof in place; what proves it opens it there rather than another tab. */
  trailing?: (b: BehaviourRef, task: string, open?: () => void) => ReactNode
  /** Under a conversation about a part: what it settled, proposed for the record, and Record a decision. */
  conversationEnd?: (c: ConversationEnd) => ReactNode
  /** The transcript's last word: a change its conversation worked out, to say yes to (design.md section 49). */
  conversationOffer?: (c: ConversationEnd) => ReactNode
}

let slots: BehaviourSlots = {}
const listeners = new Set<() => void>()

/** Sets the slots it names, leaving the others as they are (the record's chips, another module's item to decide);
 * the returned function takes back those it set. */
export function registerBehaviourSlots(next: BehaviourSlots): () => void {
  slots = { ...slots, ...next }
  listeners.forEach((l) => l())
  return () => {
    const keep = { ...slots }
    for (const k of Object.keys(next) as (keyof BehaviourSlots)[]) if (keep[k] === next[k]) delete keep[k]
    slots = keep
    listeners.forEach((l) => l())
  }
}

export function useBehaviourSlots(): BehaviourSlots {
  return useSyncExternalStore(
    (l) => (listeners.add(l), () => listeners.delete(l)),
    () => slots
  )
}

/** A behaviour row's trailing chips; nothing until the record registers them. */
export function Trailing({ b, className, onOpen }: { b: BehaviourRef; className?: string; onOpen?: () => void }) {
  const c = useBehaviour()
  const s = useBehaviourSlots()
  const chips = s.trailing?.(b, c.task, onOpen)
  if (chips == null || chips === false) return null
  return <span className={cn('inline-flex flex-none items-center gap-1', className)} data-slot="trailing" data-behaviour={b.id}>{chips}</span>
}
